import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmailNotification } from "./email";
import { getAppUrl } from "@/lib/app-url";
import { createServiceRoleSupabase } from "@/lib/supabase/server";

/* ================= TYPES ================= */

// NOTE: daily_endorsement_reminder / closure_reminder are handled by
// lib/notifications/daily-reminders.ts (via the /api/cron/* routes),
// NOT by this file.
type PermitEmailEvent =
  | "stage1_submitted"
  | "stage2_fit"
  | "stage2_not_fit"
  | "stage3_approved"
  | "stage3_rejected"
  | "daily_endorsement"
  | "stage4_closed";

type NotifyPermitInput = {
  supabase: SupabaseClient;
  permitId: string;
  event: PermitEmailEvent;
  note?: string;
};

type PermitRow = {
  id: string;
  serial_no: string;
  state: string;
  job_type: string | null;
  permit_type: string | null;
  vessel_project: string;
  location_of_work: string;
  description: string;
  company_id: string | null;
  site_id: string | null;
  applicant_id: string | null;
  assessor_id: string | null;
  srm_id: string | null;
};

type UserRow = {
  id: string;
  email: string | null;
  full_name: string | null;
  role: string | null;
  qualified_for?: string[] | null;
};

type CompanyRow = {
  id: string;
  code: string;
  name: string;
};

type Role = "applicant" | "assessor" | "srm";

/* ================= UTIL ================= */

function normalizeRole(role?: string | null): Role | "" {
  const r = role?.toLowerCase() || "";

  if (r.includes("applicant") || r.includes("foreman")) return "applicant";
  if (r.includes("assessor")) return "assessor";
  if (r.includes("srm")) return "srm";

  return "";
}

function uniqueEmails(list: string[]) {
  return Array.from(new Set(list.map((e) => e.toLowerCase().trim())));
}

/* ================= DB ================= */

async function getPermit(supabase: SupabaseClient, id: string) {
  const { data, error } = await supabase
    .from("permits")
    .select("*")
    .eq("id", id)
    .single();

  if (error) {
    console.error("getPermit ERROR:", error);
    return null;
  }

  return data as PermitRow;
}

async function getCompany(supabase: SupabaseClient, id: string | null) {
  if (!id) return null;

  const { data, error } = await supabase
    .from("companies")
    .select("id, code, name")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("getCompany ERROR:", error);
    return null;
  }

  return data as CompanyRow | null;
}

/**
 * Users directly assigned on the permit row itself (applicant_id /
 * assessor_id / srm_id). These are always included — the specific person
 * tied to this permit must always be notified, regardless of the "group"
 * logic below.
 */
async function getAssignedUsers(supabase: SupabaseClient, permit: PermitRow) {
  const ids = [permit.applicant_id, permit.assessor_id, permit.srm_id].filter(
    Boolean,
  ) as string[];

  if (ids.length === 0) return [];

  const { data, error } = await supabase
    .from("users")
    .select("id, email, full_name, role")
    .in("id", ids);

  if (error) {
    console.error("getAssignedUsers ERROR:", error);
    return [];
  }

  return data as UserRow[];
}

/**
 * "Group" email — computed directly from Supabase, not from an Outlook
 * distribution list. This is every ACTIVE user in `users` whose
 * company_id matches the permit's company AND whose role matches the
 * target role.
 *
 * This is intentionally the ENTIRE role+company pool, not just the one
 * person assigned to the permit — that's what makes it behave like a
 * "group" (everyone in that role for that company gets notified),
 * matching Alex's spec (srm@franklin.com.sg / assessor@franklin.com.sg /
 * srm@cfe.com.sg / assessor@cfe.com.sg / foreman@cfe.com.sg) without
 * needing a real DL address.
 */
async function getCompanyRoleGroup(
  supabase: SupabaseClient,
  companyId: string | null,
  role: Role,
  permitType: string | null,
) {
  if (!companyId) return [];

  const { data, error } = await supabase
    .from("users")
    .select("id, email, full_name, role, qualified_for")
    .eq("company_id", companyId)
    .eq("active", true);

  if (error) {
    console.error("getCompanyRoleGroup ERROR:", error);
    return [];
  }

  // Lifting and Hazardous Work use their own user pools (qualified_for).
  // Only notify people who can actually act on that permit type.
  const poolPrefix =
    permitType === "bunkering_operation"
      ? "bunkering_"
      : permitType === "lifting_operation"
        ? "lifting_"
        : null;

  return ((data ?? []) as UserRow[]).filter((u) => {
    if (!u.email) return false;
    if (poolPrefix) {
      return (u.qualified_for ?? []).includes(`${poolPrefix}${role}`);
    }
    return normalizeRole(u.role) === role;
  });
}

function filterByRole(users: UserRow[], role: Role) {
  return users.filter((u) => normalizeRole(u.role) === role && u.email);
}

/* ================= ROLE → EVENT ================= */

/**
 * Per Alex's workflow table:
 *   Stage 1 (submitted), Stage 2 (fit / not fit), Stage 3 (approved /
 *   rejected), stage4_closed → Applicant + Assessor + SRM, every time.
 *   daily_endorsement (manual endorsement action, NOT the 0900 cron
 *   reminder — that's daily-reminders.ts) → SRM + Assessor only.
 */
function resolveRolesByEvent(event: PermitEmailEvent): Role[] {
  switch (event) {
    case "daily_endorsement":
      return ["assessor", "srm"];
    default:
      return ["applicant", "assessor", "srm"];
  }
}

/**
 * Per Alex's spec (Image 2):
 *   - FOI applicant/foreman → INDIVIDUAL only, never the company-wide group
 *     ("Individual addressing supports permit-owner traceability").
 *   - Every other combination (FOI srm/assessor, CFE all three roles) →
 *     group behaviour (assigned user + everyone else in that role/company).
 */
function shouldUseGroup(companyCode: string | undefined, role: Role) {
  if (companyCode === "FOI" && role === "applicant") return false;
  return true;
}

/* ================= EMAIL CONTENT ================= */

function eventLabel(e: PermitEmailEvent) {
  return {
    stage1_submitted: "Permit Submitted",
    stage2_fit: "Fit To Work",
    stage2_not_fit: "Not Fit",
    stage3_approved: "Approved",
    stage3_rejected: "Rejected",
    daily_endorsement: "Daily Endorsement",
    stage4_closed: "Completed",
  }[e];
}

function buildSubject(p: PermitRow, e: PermitEmailEvent) {
  return `[ePermit] ${p.serial_no} - ${eventLabel(e)}`;
}

function permitUrl(id: string) {
  return `${getAppUrl()}/permits/${id}`;
}

/* ================= MAIN ================= */

async function notifyPermitEventInner(rawInput: NotifyPermitInput) {
  // Recipient lookups must see ALL users of the company. The caller's
  // session client is subject to RLS (an applicant cannot read the
  // assessor/SRM rows), which silently produced an empty recipient list.
  const input: NotifyPermitInput = {
    ...rawInput,
    supabase: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
      ? createServiceRoleSupabase()
      : rawInput.supabase,
  };

  const permit = await getPermit(input.supabase, input.permitId);

  if (!permit) {
    console.error("❌ PERMIT NOT FOUND", input.permitId);
    return;
  }

  const company = await getCompany(input.supabase, permit.company_id);

  if (!company) {
    console.warn("⚠️ company missing on permit, notifications will use assigned users only");
  }

  const assignedUsers = await getAssignedUsers(input.supabase, permit);
  const targetRoles = resolveRolesByEvent(input.event);

  // Built explicitly PER ROLE first, so it's unambiguous which email
  // belongs to which role before anything gets flattened/deduplicated.
  // Shape: { applicant: [...emails], assessor: [...emails], srm: [...emails] }
  const emailsByRole: Record<Role, string[]> = {
    applicant: [],
    assessor: [],
    srm: [],
  };

  for (const role of targetRoles) {
    // 1) Whoever is actually assigned on the permit itself for this role.
    const assigned = filterByRole(assignedUsers, role);
    emailsByRole[role].push(...assigned.map((u) => u.email!));

    // 2) If this role+company behaves as a group (everything except FOI
    //    applicant/foreman), also pull in every other active user of that
    //    role for that company. This is the "CC everyone in that role"
    //    behaviour, computed live from Supabase.
    if (shouldUseGroup(company?.code, role)) {
      const groupUsers = await getCompanyRoleGroup(
        input.supabase,
        permit.company_id,
        role,
        permit.permit_type,
      );
      emailsByRole[role].push(...groupUsers.map((u) => u.email!));
    }

    // Dedupe within each role so the log/print-out per role is clean.
    emailsByRole[role] = uniqueEmails(emailsByRole[role]);
  }

  // Clear, role-by-role breakdown — exactly "role apa -> emailnya siapa aja".
  console.log("📧 RECIPIENTS BY ROLE", {
    permit: permit.serial_no,
    event: input.event,
    company: company?.code,
    applicant: emailsByRole.applicant,
    assessor: emailsByRole.assessor,
    srm: emailsByRole.srm,
  });

  // Flatten + dedupe across roles only at the very end, for the actual send.
  const emails = uniqueEmails([
    ...emailsByRole.applicant,
    ...emailsByRole.assessor,
    ...emailsByRole.srm,
  ]);

  if (!emails.length) {
    console.error("[EMAIL] NO RECIPIENT - check users.email / company_id / qualified_for", {
      permit: permit.serial_no,
      event: input.event,
    });
    return;
  }

  // Human-readable "role: email, email" breakdown, included in the email
  // body itself so anyone opening the message can see who else is on it
  // and in what role — not just a flat "to" list.
  const roleBreakdownHtml = (Object.keys(emailsByRole) as Role[])
    .filter((role) => emailsByRole[role].length > 0)
    .map(
      (role) => `
        <p style="margin: 4px 0;">
          <b style="text-transform: capitalize;">${role}:</b>
          ${emailsByRole[role].join(", ")}
        </p>`,
    )
    .join("");

  const roleBreakdownText = (Object.keys(emailsByRole) as Role[])
    .filter((role) => emailsByRole[role].length > 0)
    .map((role) => `${role}: ${emailsByRole[role].join(", ")}`)
    .join("\n");

  return sendEmailNotification({
    to: emails,
    subject: buildSubject(permit, input.event),

    html: `
      <h2>${eventLabel(input.event)}</h2>
      <p><b>Permit:</b> ${permit.serial_no}</p>
      <p><b>Status:</b> ${permit.state}</p>
      <p><b>Location:</b> ${permit.location_of_work}</p>
      <p><b>Description:</b> ${permit.description}</p>
      ${input.note ? `<p><b>Note:</b> ${input.note}</p>` : ""}

      <hr style="margin: 16px 0; border: none; border-top: 1px solid #e2e8f0;" />
      <p style="font-size: 13px; color: #475569; margin: 0 0 8px 0;"><b>Recipients by role:</b></p>
      ${roleBreakdownHtml}

      <br/>

      <a href="${permitUrl(permit.id)}">
         Open Permit
      </a>
    `,

    text: `
${eventLabel(input.event)}
Permit: ${permit.serial_no}
Status: ${permit.state}
Location: ${permit.location_of_work}
Description: ${permit.description}
${input.note ? `Note: ${input.note}` : ""}

Recipients by role:
${roleBreakdownText}
    `,
  });
}

/**
 * Never throws: the permit action is already committed when this runs, so an
 * SMTP/lookup failure must be logged, not turned into a failed request.
 */
export async function notifyPermitEvent(input: NotifyPermitInput) {
  try {
    return await notifyPermitEventInner(input);
  } catch (error) {
    console.error("[EMAIL] notifyPermitEvent failed", {
      permitId: input.permitId,
      event: input.event,
      error,
    });
    return { error };
  }
}

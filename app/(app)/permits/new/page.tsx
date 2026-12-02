import type React from "react";
import { redirect } from "next/navigation";
import { canCreatePermitType } from "@/lib/permits/type-permissions";
import { requireUser } from "@/lib/auth/session";
import { NewPermitForm } from "@/components/permit/new-permit-form";
import { getCompaniesAndSites, getPermit } from "@/lib/permits/queries";
import {
  PERMIT_TYPE_HOT_WORK,
  PERMIT_TYPE_LIFTING,
} from "@/lib/permits/lifting";
import { PERMIT_TYPE_BUNKERING } from "@/lib/permits/bunkering";

export default async function NewPermitPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; copy_from?: string }>;
}) {
  const user = await requireUser();
  const { type, copy_from: copyFrom } = await searchParams;

  // /permits/new            -> Hot Work (unchanged)
  // /permits/new?type=lifting -> Lifting Permit
  // /permits/new?type=bunkering -> Hazardous Work Permit
  const permitType =
    type === "lifting"
      ? PERMIT_TYPE_LIFTING
      : type === "bunkering"
        ? PERMIT_TYPE_BUNKERING
        : PERMIT_TYPE_HOT_WORK;
  const isLifting = permitType === PERMIT_TYPE_LIFTING;
  const isBunkering = permitType === PERMIT_TYPE_BUNKERING;

  const allowedRoles = [
    "applicant",
    "guest_applicant",
    "contractor",
    "admin",
    "srm",
  ];

  if (!canCreatePermitType(user, permitType)) {
    redirect("/permits/access-denied?reason=role");
  }

  const { companies, sites } = await getCompaniesAndSites(user.id, user.role);

  // "Duplicate permit": pre-fill from an existing permit the user may view
  // (getPermit enforces RLS + permit-type visibility). Dates are not copied;
  // the applicant must set new dates and re-review hazards before submitting.
  let initial: React.ComponentProps<typeof NewPermitForm>["initial"];
  let duplicatedFrom: string | null = null;
  if (copyFrom && /^[0-9a-f-]{36}$/i.test(copyFrom)) {
    const source = await getPermit(copyFrom).catch(() => null);
    if (source && source.permit_type === permitType) {
      duplicatedFrom = source.serial_no;
      initial = {
        vessel_project: source.vessel_project,
        location_of_work: source.location_of_work,
        description: source.description,
        other_hazard_text: source.other_hazard_text ?? "",
        contractor: source.contractor,
        job_type: source.job_type ?? "",
        hazard_types: source.hazard_types ?? [],
        company_id: source.company_id ?? undefined,
        site_id: source.site_id ?? undefined,
      };
    }
  }

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">
          {isBunkering
            ? "New Hazardous Work Permit"
            : isLifting
              ? "New Lifting Permit"
              : "New Hot Work Permit"}
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          {isBunkering
            ? "Complete the details to create a new Hazardous Work Permit (Onshore). The Foreman / Supervisor completes Stage I, then the Safety Assessor and Ship-Repair Manager follow."
            : isLifting
            ? "Complete the lifting operation details to create a new Lifting Permit. A qualified Lifting Supervisor must complete Stage I before the permit can proceed."
            : "Complete the work details to create a new Hot Work Permit."}
        </p>
      </div>

      {duplicatedFrom ? (
        <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
          Duplicated from {duplicatedFrom}. Set the new dates and review the
          work description, hazards and other job-specific details before
          saving. Stage I must still be completed for this new permit.
        </div>
      ) : null}

      <NewPermitForm
        initial={initial}
        permitType={permitType}
        currentUser={{
          id: user.id,
          full_name: user.full_name,
          department: user.department ?? "",
          role: user.role,
        }}
        companies={companies}
        sites={sites}
      />
    </div>
  );
}

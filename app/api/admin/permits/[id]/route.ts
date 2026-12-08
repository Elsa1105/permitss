import { NextResponse } from "next/server";
import { createServerSupabase, createServiceRoleSupabase } from "@/lib/supabase/server";

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const supabase = await createServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: actor } = await supabase
    .from("users")
    .select("id,role,active")
    .eq("id", auth.user.id)
    .maybeSingle();

  if (!actor?.active || !(["admin", "srm"].includes(actor.role))) {
    return NextResponse.json({ error: "Admin or SRM required" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (body?.confirmation !== "DELETE") {
    return NextResponse.json({ error: "Type DELETE to confirm" }, { status: 400 });
  }

  const admin = createServiceRoleSupabase();

  if (actor.role === "srm") {
    // Require an active SRM assignment for the exact company and site.
    const { data: permit } = await supabase.from("permits")
      .select("id,company_id,site_id,state").eq("id", id).maybeSingle();
    if (!permit || permit.state !== "draft" || !permit.company_id || !permit.site_id) {
      return NextResponse.json({ error: "Accessible draft permit required" }, { status: 403 });
    }
    const { data: scope, error: scopeError } = await admin.from("user_site_roles")
      .select("id").eq("user_id", actor.id).eq("company_id", permit.company_id)
      .eq("site_id", permit.site_id).eq("role", "srm").eq("active", true).limit(1);
    if (scopeError || !scope?.length) {
      return NextResponse.json({ error: "SRM site assignment required" }, { status: 403 });
    }
  }

  // The database transaction validates the state and inserts its audit row atomically.
  const { data, error } = await admin.rpc("admin_archive_draft_permit", {
    p_permit_id: id,
    p_actor_id: auth.user.id,
    p_reason: `${actor.role.toUpperCase()} archived draft permit via confirmed DELETE action`,
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: error.code === "P0001" ? 409 : 400 });
  }
  return NextResponse.json({ ok: true, archived_id: data });
}

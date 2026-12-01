import { requireAdmin } from "./admin-auth";
import { fail } from "./http";

/**
 * This repo is now the Integration Kill Switch. The old lead-capture/lead-admin
 * endpoints are retired: they would write a `leads` collection into the sales
 * CRM DB (the app's DB is SALES_CRM_MONGODB_URI) or touch a source DB, which
 * the Kill Switch must never do. Admin routes still check the session first.
 */
export const RETIRED_MESSAGE = "retired: this app is now the Integration Kill Switch (/admin/killswitch)";

export async function retiredAdminRoute(req: Request): Promise<Response> {
  try {
    await requireAdmin(req);
  } catch {
    return fail(401, "unauthorized");
  }
  return fail(410, "gone", { message: RETIRED_MESSAGE });
}

export async function retiredPublicRoute(): Promise<Response> {
  return fail(410, "gone", { message: "lead capture is disabled on this deployment" });
}

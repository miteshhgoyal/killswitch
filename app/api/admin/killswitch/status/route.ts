import { adminRoute } from "@/src/lib/killswitch/route";
import { statusSnapshot } from "@/src/lib/killswitch/report";

export const dynamic = "force-dynamic";

export const GET = adminRoute(async ({ ctx }) => statusSnapshot(ctx));

import { adminRoute } from "@/src/lib/killswitch/route";
import { mustGetRun } from "@/src/lib/killswitch/runs";
import { publicRun } from "@/src/lib/killswitch/report";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ id: string }>(async ({ ctx, params }) => ({ run: publicRun(await mustGetRun(ctx, params.id)) }));

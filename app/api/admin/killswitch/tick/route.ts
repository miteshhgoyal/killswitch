import { adminRoute } from "@/src/lib/killswitch/route";
import { tick } from "@/src/lib/killswitch/runner";

export const dynamic = "force-dynamic";

/** Manual runner tick (the in-app interval and scripts/killswitch-worker.ts call tick() directly). */
export const POST = adminRoute(async ({ ctx }) => tick(ctx), { mutating: true });

import { readJson } from "@/lib/http";
import { adminRoute } from "@/src/lib/killswitch/route";
import { requestKill } from "@/src/lib/killswitch/runs";
import { publicRun } from "@/src/lib/killswitch/report";
import type { LinkId, Mode, RunOptions } from "@/src/lib/killswitch/config";

export const dynamic = "force-dynamic";

/** Preview / Kill: creates the run and its mandatory dry run. Nothing changes until confirm. */
export const POST = adminRoute(
  async ({ req, ctx, admin }) => {
    const body = (await readJson<{ mode: Mode; links: LinkId[]; options?: Partial<RunOptions> }>(req)) ?? ({} as any);
    const run = await requestKill(ctx, { mode: body.mode, links: body.links, options: body.options, by: admin.email });
    return { run: publicRun(run) };
  },
  { mutating: true }
);

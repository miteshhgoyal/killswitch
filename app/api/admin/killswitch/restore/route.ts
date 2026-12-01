import { readJson } from "@/lib/http";
import { adminRoute } from "@/src/lib/killswitch/route";
import { requestRestore } from "@/src/lib/killswitch/runs";
import { publicRun } from "@/src/lib/killswitch/report";
import type { RunOptions } from "@/src/lib/killswitch/config";

export const dynamic = "force-dynamic";

/** Restore (pick a backup / kill run): creates the restore run and its dry run. */
export const POST = adminRoute(
  async ({ req, ctx, admin }) => {
    const body = (await readJson<{ sourceRunId: string; options?: Partial<RunOptions> }>(req)) ?? ({} as any);
    const run = await requestRestore(ctx, { sourceRunId: String(body.sourceRunId ?? ""), options: body.options, by: admin.email });
    return { run: publicRun(run) };
  },
  { mutating: true }
);

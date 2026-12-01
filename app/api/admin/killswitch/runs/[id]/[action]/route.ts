import { fail, readJson } from "@/lib/http";
import { KsError } from "@/src/lib/killswitch/context";
import { adminRoute } from "@/src/lib/killswitch/route";
import { cancelRun, confirmRun, refreshDryRun, requestRestore, resumeRun } from "@/src/lib/killswitch/runs";
import { buildReport, publicRun } from "@/src/lib/killswitch/report";

export const dynamic = "force-dynamic";

type P = { id: string; action: string };

/** confirm | dry-run | resume | rollback | cancel */
export const POST = adminRoute<P>(
  async ({ req, ctx, admin, params }) => {
    const body = (await readJson<{ phrase?: string; ackHumanTouched?: boolean }>(req)) ?? {};
    switch (params.action) {
      case "confirm": {
        const r = await confirmRun(ctx, params.id, { phrase: body.phrase ?? "", ackHumanTouched: body.ackHumanTouched, by: admin.email });
        if (!r.ok) return fail(409, r.code, { message: r.message, run: publicRun(r.run) });
        return { run: publicRun(r.run) };
      }
      case "dry-run":
        return { run: publicRun(await refreshDryRun(ctx, params.id, admin.email)) };
      case "resume":
        return { run: publicRun(await resumeRun(ctx, params.id, admin.email)) };
      case "rollback":
        return { run: publicRun(await requestRestore(ctx, { sourceRunId: params.id, by: admin.email })) };
      case "cancel":
        return { run: publicRun(await cancelRun(ctx, params.id, admin.email)) };
      default:
        throw new KsError("BAD_ACTION", "unknown action", 404);
    }
  },
  { mutating: true }
);

/** report: masked, downloadable JSON */
export const GET = adminRoute<P>(async ({ ctx, params }) => {
  if (params.action !== "report") throw new KsError("BAD_ACTION", "unknown action", 404);
  const report = await buildReport(ctx, params.id);
  if (!report) throw new KsError("NOT_FOUND", "run not found", 404);
  return new Response(JSON.stringify(report, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="killswitch-${params.id.replace(/[^a-z0-9]/gi, "")}-report.json"`,
      "Cache-Control": "private, no-store",
    },
  });
});

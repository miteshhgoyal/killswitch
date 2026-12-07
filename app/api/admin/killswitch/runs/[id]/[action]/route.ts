import { readJson } from "@/lib/http";
import { KsError } from "@/src/lib/killswitch/context";
import { buildReport, publicRun } from "@/src/lib/killswitch/report";
import { assertOtpFor, otpScopeForRun } from "@/src/lib/killswitch/otp";
import { adminRoute } from "@/src/lib/killswitch/route";
import { applyRestore, cancelRun, mustGetRun, resumeRun } from "@/src/lib/killswitch/runs";

export const dynamic = "force-dynamic";

type P = { id: string; action: string };

/** resume | rollback (failed runs only) | cancel */
export const POST = adminRoute<P>(
  async ({ req, ctx, admin, params }) => {
    const body = await readJson<Record<string, unknown>>(req);
    const extra = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).filter((k) => k !== "otp") : [];
    if (extra.length > 0) {
      throw new KsError("BAD_OPTIONS", `unsupported field(s): ${extra.join(", ")}`, 400);
    }
    const otp = body && typeof body === "object" && !Array.isArray(body) ? body.otp : undefined;
    if (otp !== undefined && typeof otp !== "string") {
      throw new KsError("BAD_OPTIONS", "otp must be a string", 400);
    }
    // Google Authenticator step-up (no-op unless the matching switch is on):
    // resume/cancel follow the run's type, rollback is a restore.
    switch (params.action) {
      case "resume": {
        await assertOtpFor(ctx, otpScopeForRun(await mustGetRun(ctx, params.id)), otp, admin.email);
        return { run: publicRun(await resumeRun(ctx, params.id, admin.email)) };
      }
      case "rollback": {
        const source = await mustGetRun(ctx, params.id);
        if (source.state !== "FAILED") {
          throw new KsError("BAD_STATE", "rollback is only available on a failed run", 409);
        }
        await assertOtpFor(ctx, "restore", otp, admin.email);
        return { run: publicRun(await applyRestore(ctx, { sourceRunId: params.id, by: admin.email })) };
      }
      case "cancel": {
        await assertOtpFor(ctx, otpScopeForRun(await mustGetRun(ctx, params.id)), otp, admin.email);
        return { run: publicRun(await cancelRun(ctx, params.id, admin.email)) };
      }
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

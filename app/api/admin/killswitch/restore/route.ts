import { readJson } from "@/lib/http";
import { DEFAULT_OPTIONS } from "@/src/lib/killswitch/config";
import { KsError } from "@/src/lib/killswitch/context";
import { publicRun } from "@/src/lib/killswitch/report";
import { computeRestoreDryRun } from "@/src/lib/killswitch/restore";
import { assertOtpFor } from "@/src/lib/killswitch/otp";
import { adminRoute } from "@/src/lib/killswitch/route";
import { tick } from "@/src/lib/killswitch/runner";
import { applyRestore, listUnrestoredKills, validateRestoreSource } from "@/src/lib/killswitch/runs";

export const dynamic = "force-dynamic";

const ALLOWED_KEYS = new Set(["sourceRunId", "apply", "otp"]);

/** Preview (apply: false) or immediate Restore (apply: true) for one or all unrestored kill runs. */
export const POST = adminRoute(
  async ({ req, ctx, admin }) => {
    const body = await readJson<Record<string, unknown>>(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new KsError("BAD_REQUEST", "invalid JSON body", 400);
    }
    const extra = Object.keys(body).filter((k) => !ALLOWED_KEYS.has(k));
    if (extra.length) {
      throw new KsError("BAD_OPTIONS", `unsupported field(s): ${extra.join(", ")}`, 400);
    }
    if (body.sourceRunId !== undefined && (typeof body.sourceRunId !== "string" || !body.sourceRunId.trim())) {
      throw new KsError("BAD_SOURCE", "sourceRunId must be a non-empty string when provided", 400);
    }
    if (body.apply !== undefined && typeof body.apply !== "boolean") {
      throw new KsError("BAD_OPTIONS", "apply must be a boolean", 400);
    }
    if (body.otp !== undefined && typeof body.otp !== "string") {
      throw new KsError("BAD_OPTIONS", "otp must be a string", 400);
    }
    const sourceRunId = typeof body.sourceRunId === "string" ? body.sourceRunId.trim() : undefined;
    if (body.apply === true) {
      // Google Authenticator step-up (no-op unless the "Restore" switch is on).
      await assertOtpFor(ctx, "restore", body.otp, admin.email);
      const run = await applyRestore(ctx, { sourceRunId, by: admin.email });
      if (process.env.NODE_ENV !== "test") void tick(ctx).catch(() => {});
      return { run: publicRun(run) };
    }
    let sources;
    if (sourceRunId) {
      const source = await validateRestoreSource(ctx, sourceRunId);
      const earlier = (await listUnrestoredKills(ctx)).filter(
        (r) => r._id !== source._id && +new Date(r.createdAt) <= +new Date(source.createdAt)
      );
      sources = [...earlier, source].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
    } else {
      sources = await listUnrestoredKills(ctx);
      if (!sources.length) {
        throw new KsError("NOTHING_TO_RESTORE", "no unrestored kill runs to restore", 404);
      }
    }
    const restoreDryRun = await computeRestoreDryRun(ctx, sources, DEFAULT_OPTIONS);
    return { restoreDryRun };
  },
  { mutating: true }
);

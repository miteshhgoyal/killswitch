import { readJson } from "@/lib/http";
import { DEFAULT_OPTIONS, LINK_IDS, MODES, type Mode } from "@/src/lib/killswitch/config";
import { KsError } from "@/src/lib/killswitch/context";
import { computeDryRun } from "@/src/lib/killswitch/dryrun";
import { publicRun } from "@/src/lib/killswitch/report";
import { assertOtpFor } from "@/src/lib/killswitch/otp";
import { adminRoute } from "@/src/lib/killswitch/route";
import { tick } from "@/src/lib/killswitch/runner";
import { applyKill } from "@/src/lib/killswitch/runs";

export const dynamic = "force-dynamic";

const ALLOWED_KEYS = new Set(["mode", "apply", "otp"]);

/** Preview (apply: false) or immediate Kill (apply: true) across all 4 links with fixed policy. */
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
    const mode = body.mode as Mode;
    if (!MODES.includes(mode)) {
      throw new KsError("BAD_MODE", "invalid mode", 400);
    }
    if (body.apply !== undefined && typeof body.apply !== "boolean") {
      throw new KsError("BAD_OPTIONS", "apply must be a boolean", 400);
    }
    if (body.otp !== undefined && typeof body.otp !== "string") {
      throw new KsError("BAD_OPTIONS", "otp must be a string", 400);
    }
    if (body.apply === true) {
      // Google Authenticator step-up (no-op unless the "Kill" switch is on).
      await assertOtpFor(ctx, "kill", body.otp, admin.email);
      const run = await applyKill(ctx, { mode, by: admin.email });
      if (process.env.NODE_ENV !== "test") void tick(ctx).catch(() => {});
      return { run: publicRun(run) };
    }
    const dryRun = await computeDryRun(ctx, [...LINK_IDS], mode, DEFAULT_OPTIONS);
    return { dryRun };
  },
  { mutating: true }
);

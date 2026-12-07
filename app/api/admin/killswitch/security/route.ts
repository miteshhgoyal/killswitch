import { readJson } from "@/lib/http";
import { KsError } from "@/src/lib/killswitch/context";
import { configuredOtpSecret, getOtpSettings, updateOtpSettings } from "@/src/lib/killswitch/otp";
import { adminRoute } from "@/src/lib/killswitch/route";

export const dynamic = "force-dynamic";

const ALLOWED_KEYS = new Set(["requireForKill", "requireForRestore", "otp"]);

/** Google Authenticator switches. The secret itself is never returned. */
export const GET = adminRoute(async ({ ctx }) => {
  const s = await getOtpSettings(ctx);
  return { otp: { configured: configuredOtpSecret() !== null, ...s } };
});

/** Change one or both switches. Always needs a valid authenticator code. */
export const POST = adminRoute(
  async ({ req, ctx, admin }) => {
    const body = await readJson<Record<string, unknown>>(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new KsError("BAD_REQUEST", "invalid JSON body", 400);
    }
    const extra = Object.keys(body).filter((k) => !ALLOWED_KEYS.has(k));
    if (extra.length) throw new KsError("BAD_OPTIONS", `unsupported field(s): ${extra.join(", ")}`, 400);
    for (const k of ["requireForKill", "requireForRestore"] as const) {
      if (body[k] !== undefined && typeof body[k] !== "boolean") throw new KsError("BAD_OPTIONS", `${k} must be a boolean`, 400);
    }
    if (body.otp !== undefined && typeof body.otp !== "string") throw new KsError("BAD_OPTIONS", "otp must be a string", 400);
    const s = await updateOtpSettings(ctx, {
      requireForKill: body.requireForKill as boolean | undefined,
      requireForRestore: body.requireForRestore as boolean | undefined,
      code: body.otp,
      actor: admin.email,
    });
    return { otp: { configured: configuredOtpSecret() !== null, ...s } };
  },
  { mutating: true }
);

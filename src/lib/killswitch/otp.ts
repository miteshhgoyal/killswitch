import { getServerEnv } from "@/lib/env";
import { isValidTotpSecret, normalizeOtpCode, normalizeTotpSecret, verifyTotp } from "@/lib/totp";
import { audit } from "./audit";
import { KsError, type KsContext } from "./context";
import type { Run } from "./types";

/**
 * Google Authenticator (TOTP) step-up for Kill Switch actions.
 *
 * Two independent switches, stored in the CRM DB control collection
 * `ks_security` (doc `_id: "otp"`), both OFF by default:
 *   - requireForKill    → Kill apply (unlink / hide / backup+delete), resume / cancel of a KILL run
 *   - requireForRestore → Restore apply, roll back, resume / cancel of a RESTORE run
 *
 * The secret is ADMIN_TOTP_SECRET (env, never stored in the DB, never sent to
 * the browser). Changing either switch needs a valid code, so a stolen session
 * cookie alone can neither run a protected action nor switch the protection off.
 * If a switch is ON but the secret is missing, protected actions fail closed.
 *
 * This module only gates the API entry points. It does not touch the kill /
 * restore engine, the runner or any CRM data.
 */
export const OTP_COLL = "ks_security";
const DOC_ID = "otp";

export type OtpScope = "kill" | "restore";

export type OtpSettings = {
  requireForKill: boolean;
  requireForRestore: boolean;
  updatedAt: Date | null;
  updatedBy: string | null;
};

/** Failed-attempt limiter (per admin, per process): 5 wrong codes per 5 minutes. */
const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 5 * 60_000;
const g = globalThis as unknown as { _ksOtpFails?: Map<string, number[]> };
const fails = (g._ksOtpFails ??= new Map());

function recentFails(actor: string, nowMs: number): number[] {
  const list = (fails.get(actor) ?? []).filter((t: number) => t > nowMs - FAIL_WINDOW_MS);
  fails.set(actor, list);
  return list;
}

/** Test hook. */
export function resetOtpFailures(): void {
  fails.clear();
}

/** The configured secret, or null when ADMIN_TOTP_SECRET is not set / env not loadable. */
export function configuredOtpSecret(): string | null {
  try {
    const s = getServerEnv().ADMIN_TOTP_SECRET;
    return s && isValidTotpSecret(s) ? normalizeTotpSecret(s) : null;
  } catch {
    return null;
  }
}

async function ensureDoc(ctx: KsContext): Promise<void> {
  await ctx.crm.collection(OTP_COLL).updateOne(
    { _id: DOC_ID },
    { $setOnInsert: { requireForKill: false, requireForRestore: false, lastStep: 0, updatedAt: null, updatedBy: null } },
    { upsert: true }
  );
}

export async function getOtpSettings(ctx: KsContext): Promise<OtpSettings> {
  const d = await ctx.crm.collection(OTP_COLL).findOne({ _id: DOC_ID });
  return {
    requireForKill: d?.requireForKill === true,
    requireForRestore: d?.requireForRestore === true,
    updatedAt: d?.updatedAt ?? null,
    updatedBy: d?.updatedBy ?? null,
  };
}

export function otpScopeForRun(run: Pick<Run, "type">): OtpScope {
  return run.type === "RESTORE" ? "restore" : "kill";
}

/**
 * Verifies a code: format, rate limit, TOTP match (±30 s), and single use
 * (a code, or any older code, cannot be used again). Throws KsError.
 */
export async function verifyOtpCode(
  ctx: KsContext,
  input: { code: unknown; actor: string; purpose: string; secret: string | null }
): Promise<void> {
  if (!input.secret) {
    throw new KsError(
      "OTP_NOT_CONFIGURED",
      "Google Authenticator is required but ADMIN_TOTP_SECRET is not set on the server. Set it and restart, or run `pnpm killswitch:otp-reset`.",
      503
    );
  }
  if (input.code === undefined || input.code === null || input.code === "") {
    throw new KsError("OTP_REQUIRED", "Enter the 6-digit code from Google Authenticator.", 403);
  }
  const nowMs = ctx.now().getTime();
  if (recentFails(input.actor, nowMs).length >= FAIL_LIMIT) {
    throw new KsError("OTP_RATE_LIMITED", "Too many wrong authenticator codes. Wait 5 minutes and try again.", 429);
  }
  const code = normalizeOtpCode(input.code);
  const step = code ? verifyTotp(input.secret, code, nowMs, 1) : null;
  if (step === null) {
    recentFails(input.actor, nowMs).push(nowMs);
    await audit(ctx, { actor: input.actor, action: "otp.failed", details: { purpose: input.purpose } });
    throw new KsError("OTP_INVALID", "Wrong or expired authenticator code.", 403);
  }
  await ensureDoc(ctx);
  // Atomic single-use: only advances when this step is newer than the last used one.
  const r = await ctx.crm
    .collection(OTP_COLL)
    .updateOne({ _id: DOC_ID, lastStep: { $lt: step } }, { $set: { lastStep: step, lastUsedAt: ctx.now(), lastUsedBy: input.actor } });
  if (!r || (r.modifiedCount ?? r.matchedCount ?? 0) < 1) {
    throw new KsError("OTP_REPLAY", "This code was already used. Wait for the next code (max 30 s) and try again.", 403);
  }
  fails.delete(input.actor);
}

/** Gate for a protected action. No-op when the scope's switch is off. */
export async function assertOtpFor(
  ctx: KsContext,
  scope: OtpScope,
  code: unknown,
  actor: string,
  secret: string | null = configuredOtpSecret()
): Promise<void> {
  const s = await getOtpSettings(ctx);
  const required = scope === "kill" ? s.requireForKill : s.requireForRestore;
  if (!required) return;
  await verifyOtpCode(ctx, { code, actor, purpose: scope, secret });
}

/**
 * Changes one or both switches. Always needs a valid code (turning ON proves
 * the authenticator is set up; turning OFF cannot be done with a session alone).
 */
export async function updateOtpSettings(
  ctx: KsContext,
  input: { requireForKill?: boolean; requireForRestore?: boolean; code: unknown; actor: string },
  secret: string | null = configuredOtpSecret()
): Promise<OtpSettings> {
  const set: Record<string, unknown> = {};
  if (typeof input.requireForKill === "boolean") set.requireForKill = input.requireForKill;
  if (typeof input.requireForRestore === "boolean") set.requireForRestore = input.requireForRestore;
  if (!Object.keys(set).length) throw new KsError("BAD_OPTIONS", "nothing to change", 400);
  const before = await getOtpSettings(ctx);
  await verifyOtpCode(ctx, { code: input.code, actor: input.actor, purpose: "settings", secret });
  await ensureDoc(ctx);
  await ctx.crm.collection(OTP_COLL).updateOne({ _id: DOC_ID }, { $set: { ...set, updatedAt: ctx.now(), updatedBy: input.actor } });
  const after = await getOtpSettings(ctx);
  await audit(ctx, {
    actor: input.actor,
    action: "otp.settings_changed",
    details: {
      requireForKill: { from: before.requireForKill, to: after.requireForKill },
      requireForRestore: { from: before.requireForRestore, to: after.requireForRestore },
    },
  });
  return after;
}

/** Emergency switch-off from the server (scripts/otp-reset.ts). No code needed: server access is the root of trust. */
export async function resetOtpSettings(ctx: KsContext, actor: string): Promise<OtpSettings> {
  await ensureDoc(ctx);
  await ctx.crm
    .collection(OTP_COLL)
    .updateOne({ _id: DOC_ID }, { $set: { requireForKill: false, requireForRestore: false, updatedAt: ctx.now(), updatedBy: actor } });
  await audit(ctx, { actor, action: "otp.reset_from_server", details: {} });
  return getOtpSettings(ctx);
}

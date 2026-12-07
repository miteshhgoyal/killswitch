/** 12. Google Authenticator (TOTP) step-up: algorithm, switches, gates. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  isValidTotpSecret,
  otpauthUri,
  totpAtStep,
  totpNow,
  totpStep,
  verifyTotp,
} from "../../lib/totp";
import { assertOtpFor, getOtpSettings, otpScopeForRun, resetOtpFailures, resetOtpSettings, updateOtpSettings } from "../../src/lib/killswitch/otp";
import { setup, type TestEnv } from "./support/harness";

describe("TOTP algorithm (RFC 6238, SHA1)", () => {
  // RFC 6238 Appendix B test key "12345678901234567890".
  const key = Buffer.from("12345678901234567890", "ascii");
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
  ];
  for (const [t, code] of vectors) {
    it(`T=${t} -> ${code}`, () => {
      assert.equal(totpAtStep(key, Math.floor(t / 30), 8), code);
      assert.equal(totpAtStep(key, Math.floor(t / 30)), code.slice(-6));
    });
  }

  it("base32 round trip and validation", () => {
    const s = generateTotpSecret();
    assert.equal(s.length, 32);
    assert.ok(isValidTotpSecret(s));
    assert.equal(base32Encode(base32Decode(s)), s);
    assert.ok(isValidTotpSecret(s.toLowerCase().match(/.{1,4}/g)!.join(" ")));
    assert.equal(isValidTotpSecret("short"), false);
    assert.equal(isValidTotpSecret("0189ABCDEFGHIJKLMNOP"), false);
    assert.match(otpauthUri({ secret: s, account: "a@b.c", issuer: "OSA Kill Switch" }), /^otpauth:\/\/totp\/.+secret=/);
  });

  it("accepts ±1 step drift, rejects older/newer codes and bad formats", () => {
    const s = generateTotpSecret();
    const now = Date.UTC(2026, 11, 7, 10, 0, 15);
    const step = totpStep(now);
    assert.equal(verifyTotp(s, totpNow(s, now), now), step);
    assert.equal(verifyTotp(s, totpAtStep(s, step - 1), now), step - 1);
    assert.equal(verifyTotp(s, totpAtStep(s, step + 1), now), step + 1);
    assert.equal(verifyTotp(s, totpAtStep(s, step - 3), now), null);
    assert.equal(verifyTotp(s, "12345", now), null);
    assert.equal(verifyTotp(s, 123456 as unknown as string, now), null);
    const c = totpNow(s, now);
    assert.equal(verifyTotp(s, `${c.slice(0, 3)} ${c.slice(3)}`, now), step);
  });
});

describe("OTP switches and gates", () => {
  let env: TestEnv;
  const secret = generateTotpSecret();
  const code = (offsetSteps = 0) => totpAtStep(secret, totpStep(env.ctx.now()) + offsetSteps);
  beforeEach(() => resetOtpFailures());
  afterEach(async () => env?.close());

  it("both switches are OFF by default: gates are no-ops (existing behaviour unchanged)", async () => {
    env = await setup({ seed: false });
    const s = await getOtpSettings(env.ctx);
    assert.equal(s.requireForKill, false);
    assert.equal(s.requireForRestore, false);
    await assertOtpFor(env.ctx, "kill", undefined, "a@x", null);
    await assertOtpFor(env.ctx, "restore", undefined, "a@x", null);
  });

  it("changing a switch needs a configured secret and a valid code", async () => {
    env = await setup({ seed: false });
    await assert.rejects(updateOtpSettings(env.ctx, { requireForKill: true, code: "123456", actor: "a@x" }, null), /OTP_NOT_CONFIGURED|ADMIN_TOTP_SECRET/);
    await assert.rejects(updateOtpSettings(env.ctx, { requireForKill: true, code: undefined, actor: "a@x" }, secret), (e: any) => e.code === "OTP_REQUIRED");
    const wrong = code() === "000000" ? "111111" : "000000";
    await assert.rejects(updateOtpSettings(env.ctx, { requireForKill: true, code: wrong, actor: "a@x" }, secret), (e: any) => e.code === "OTP_INVALID");
    assert.equal((await getOtpSettings(env.ctx)).requireForKill, false);
    const s = await updateOtpSettings(env.ctx, { requireForKill: true, code: code(), actor: "a@x" }, secret);
    assert.equal(s.requireForKill, true);
    assert.equal(s.requireForRestore, false);
    const audit = await env.crm.collection("ks_audit").find({ action: "otp.settings_changed" }).toArray();
    assert.equal(audit.length, 1);
  });

  it("kill switch ON gates kill only; restore switch ON gates restore only", async () => {
    env = await setup({ seed: false });
    await updateOtpSettings(env.ctx, { requireForKill: true, code: code(), actor: "a@x" }, secret);
    await assertOtpFor(env.ctx, "restore", undefined, "a@x", secret); // still off
    await assert.rejects(assertOtpFor(env.ctx, "kill", undefined, "a@x", secret), (e: any) => e.code === "OTP_REQUIRED" && e.status === 403);
    env.clock.advance(30_000);
    await assertOtpFor(env.ctx, "kill", code(), "a@x", secret);

    env.clock.advance(30_000);
    await updateOtpSettings(env.ctx, { requireForKill: false, requireForRestore: true, code: code(), actor: "a@x" }, secret);
    await assertOtpFor(env.ctx, "kill", undefined, "a@x", secret);
    await assert.rejects(assertOtpFor(env.ctx, "restore", "", "a@x", secret), (e: any) => e.code === "OTP_REQUIRED");
  });

  it("a code can be used once; older codes are rejected after a newer one", async () => {
    env = await setup({ seed: false });
    await updateOtpSettings(env.ctx, { requireForKill: true, requireForRestore: true, code: code(), actor: "a@x" }, secret);
    await assert.rejects(assertOtpFor(env.ctx, "kill", code(), "a@x", secret), (e: any) => e.code === "OTP_REPLAY");
    await assertOtpFor(env.ctx, "kill", code(1), "a@x", secret); // next step (within drift) is fine once
    await assert.rejects(assertOtpFor(env.ctx, "restore", code(), "a@x", secret), (e: any) => e.code === "OTP_REPLAY");
  });

  it("fails closed when a switch is ON but the secret is missing", async () => {
    env = await setup({ seed: false });
    await updateOtpSettings(env.ctx, { requireForRestore: true, code: code(), actor: "a@x" }, secret);
    await assert.rejects(assertOtpFor(env.ctx, "restore", "123456", "a@x", null), (e: any) => e.code === "OTP_NOT_CONFIGURED" && e.status === 503);
  });

  it("locks out after 5 wrong codes", async () => {
    env = await setup({ seed: false });
    await updateOtpSettings(env.ctx, { requireForKill: true, code: code(), actor: "b@x" }, secret);
    const wrong = (n: number) => String((Number(code(5)) + n) % 1_000_000).padStart(6, "0");
    for (let i = 0; i < 5; i++) {
      await assert.rejects(assertOtpFor(env.ctx, "kill", wrong(i), "b@x", secret), (e: any) => e.code === "OTP_INVALID");
    }
    env.clock.advance(30_000);
    await assert.rejects(assertOtpFor(env.ctx, "kill", code(), "b@x", secret), (e: any) => e.code === "OTP_RATE_LIMITED" && e.status === 429);
  });

  it("server reset turns both switches off; run type maps to the right switch", async () => {
    env = await setup({ seed: false });
    await updateOtpSettings(env.ctx, { requireForKill: true, requireForRestore: true, code: code(), actor: "a@x" }, secret);
    const s = await resetOtpSettings(env.ctx, "server");
    assert.equal(s.requireForKill, false);
    assert.equal(s.requireForRestore, false);
    assert.equal(otpScopeForRun({ type: "KILL" }), "kill");
    assert.equal(otpScopeForRun({ type: "RESTORE" }), "restore");
  });
});

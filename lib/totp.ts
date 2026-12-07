import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * RFC 6238 TOTP (the algorithm Google Authenticator, Microsoft Authenticator,
 * Authy, 1Password, etc. use): HMAC-SHA1, 6 digits, 30 second steps.
 * No third-party dependency.
 */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Uppercases and strips spaces, dashes and padding from a base32 secret. */
export function normalizeTotpSecret(secret: string): string {
  return secret.toUpperCase().replace(/[\s=-]/g, "");
}

export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(secret: string): Buffer {
  const clean = normalizeTotpSecret(secret);
  if (!/^[A-Z2-7]+$/.test(clean)) throw new Error("invalid base32 secret");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A secret is usable when it is base32 and at least 16 characters (80 bits). */
export function isValidTotpSecret(secret: string | null | undefined): boolean {
  if (!secret) return false;
  const clean = normalizeTotpSecret(secret);
  return /^[A-Z2-7]{16,}$/.test(clean);
}

/** New random 160-bit secret, base32 (32 characters). */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export function totpStep(now: Date | number): number {
  const ms = typeof now === "number" ? now : now.getTime();
  return Math.floor(ms / 1000 / TOTP_PERIOD_SECONDS);
}

/** HOTP value for one time step. `secret` is base32 or the raw key bytes. */
export function totpAtStep(secret: string | Buffer, step: number, digits = TOTP_DIGITS): string {
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(counter).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin =
    ((h[offset] & 0x7f) << 24) | ((h[offset + 1] & 0xff) << 16) | ((h[offset + 2] & 0xff) << 8) | (h[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function totpNow(secret: string | Buffer, now: Date | number = Date.now()): string {
  return totpAtStep(secret, totpStep(now));
}

/** Strips spaces from a typed code; returns null unless it is exactly 6 digits. */
export function normalizeOtpCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const c = code.replace(/\s/g, "");
  return /^\d{6}$/.test(c) ? c : null;
}

/**
 * Checks a code against the current step and `window` steps either side
 * (default ±1 = ±30 s clock drift). Returns the matching step or null.
 * Constant-time compare per candidate.
 */
export function verifyTotp(secret: string, code: unknown, now: Date | number = Date.now(), window = 1): number | null {
  const c = normalizeOtpCode(code);
  if (!c || !isValidTotpSecret(secret)) return null;
  const key = base32Decode(secret);
  const base = totpStep(now);
  let matched: number | null = null;
  for (let d = -window; d <= window; d++) {
    const expected = totpAtStep(key, base + d);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(c)) && matched === null) matched = base + d;
  }
  return matched;
}

/** otpauth:// URI that authenticator apps accept (QR code content or manual entry). */
export function otpauthUri(opts: { secret: string; account: string; issuer: string }): string {
  const label = encodeURIComponent(`${opts.issuer}:${opts.account}`);
  const params = new URLSearchParams({
    secret: normalizeTotpSecret(opts.secret),
    issuer: opts.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

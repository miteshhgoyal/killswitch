/** PII masking for logs, UI, audit and reports. Never log a raw value. */

export function maskPhone(v: unknown): string {
  const s = String(v ?? "").replace(/\D/g, "");
  if (!s) return "";
  return `${"*".repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`;
}

export function maskEmail(v: unknown): string {
  const s = String(v ?? "");
  const at = s.indexOf("@");
  if (at < 1) return s ? "***" : "";
  return `${s[0]}***@${s.slice(at + 1)}`;
}

export function maskName(v: unknown): string {
  const s = String(v ?? "").trim();
  return s ? `${s[0]}***` : "";
}

const PII_KEYS = /^(phone|phoneKey|phoneLast10|mobile|email|emailKey|name|nameLower|ip|userAgent|searchText|crmNotes|notes|text|customFields|address)$/i;

/** Deep-mask any object before it reaches a log, the audit or the UI. */
export function maskDeep(value: unknown, depth = 0): unknown {
  if (depth > 6 || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => maskDeep(v, depth + 1));
  if (typeof value === "object") {
    const ctor = (value as object).constructor?.name;
    if (ctor && ctor !== "Object") return String(value); // ObjectId, Date, ...
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PII_KEYS.test(k)) {
        out[k] = /phone|mobile/i.test(k) ? maskPhone(v) : /email/i.test(k) ? maskEmail(v) : /name/i.test(k) ? maskName(v) : "<masked>";
      } else out[k] = maskDeep(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return redactSecrets(value);
  return value;
}

/** Remove credentials from connection strings and obvious secrets in error text. */
export function redactSecrets(s: string): string {
  return s
    .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]+@/gi, "$1<redacted>@")
    .replace(/(password|secret|token|key)=([^&\s]+)/gi, "$1=<redacted>");
}

/** Error to a short, safe string for the run doc / audit / UI. */
export function safeError(e: unknown): string {
  const msg = e instanceof Error ? `${e.name === "Error" ? "" : e.name + ": "}${e.message}` : String(e);
  return redactSecrets(msg).slice(0, 500);
}

/** Standard JSON and security helpers for route handlers */

export function json(data: object, status = 200, headers?: Record<string, string>): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
      ...headers,
    },
  });
}

export const fail = (status: number, error: string, extra: object = {}): Response =>
  json({ ok: false, error, ...extra }, status);

/**
 * CSRF guard for mutating routes: Origin header must match our application.
 * In development, allows localhost/127.0.0.1.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;

  const allowed = new Set<string>();

  try {
    allowed.add(new URL(req.url).origin);
  } catch {
    /* ignore */
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://simpleadmin.com";
  try {
    const u = new URL(siteUrl);
    allowed.add(u.origin);
    const twin = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
    allowed.add(`${u.protocol}//${twin}${u.port ? `:${u.port}` : ""}`);
  } catch {
    /* ignore */
  }

  // Allow localhost in development
  if (process.env.NODE_ENV !== "production") {
    allowed.add("http://localhost:3000");
    allowed.add("http://127.0.0.1:3000");
  }

  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) {
    const proto =
      req.headers.get("x-forwarded-proto") ?? (process.env.NODE_ENV === "production" ? "https" : "http");
    allowed.add(`${proto}://${host}`);
  }

  return allowed.has(origin);
}

export async function readJson<T = unknown>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { getServerEnv } from "./env";
import { fail } from "./http";

export const ADMIN_COOKIE = "osa_admin";
const SESSION_MAX_AGE = 12 * 60 * 60; // 12 hours

/**
 * Validates admin credentials directly against environment variables:
 * ADMIN_EMAIL and ADMIN_PASSWORD.
 * Simple, direct matching. No database queries, no hashing complexity.
 */
export function verifyCredentials(emailInput: string, passwordInput: string): boolean {
  const env = getServerEnv();
  const inputEmail = emailInput.trim().toLowerCase();
  const inputPassword = passwordInput.trim();

  const isEmailValid = inputEmail === env.ADMIN_EMAIL.trim().toLowerCase();
  const isPasswordValid = inputPassword === env.ADMIN_PASSWORD.trim();

  return isEmailValid && isPasswordValid;
}

function getJwtSecret(): Uint8Array {
  const env = getServerEnv();
  return new TextEncoder().encode(env.SESSION_SECRET.padEnd(32, "0"));
}

export async function signAdminToken(payload: { email: string }): Promise<string> {
  return new SignJWT({ sub: "admin", email: payload.email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(getJwtSecret());
}

export async function createAdminSession(payload: { email: string }): Promise<void> {
  const token = await signAdminToken(payload);

  const cookieJar = await cookies();
  cookieJar.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearAdminSession(): Promise<void> {
  const cookieJar = await cookies();
  cookieJar.set(ADMIN_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export async function requireAdmin(tokenOrReq?: string | Request | null): Promise<{ email: string }> {
  let token: string | undefined;

  if (typeof tokenOrReq === "string") {
    token = tokenOrReq;
  } else if (tokenOrReq && "headers" in tokenOrReq) {
    const cookieHeader = tokenOrReq.headers.get("cookie") || "";
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
    if (match) token = match[1];
  }

  if (!token) {
    try {
      const cookieJar = await cookies();
      token = cookieJar.get(ADMIN_COOKIE)?.value;
    } catch {
      // Outside Next.js request store context (e.g. testing)
    }
  }

  if (!token) {
    throw Object.assign(new Error("unauthorized"), { status: 401 });
  }

  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ["HS256"] });
    return { email: (payload.email as string) || "credentials" };
  } catch (e) {
    if (e instanceof Error && (e as { status?: number }).status) throw e;
    throw Object.assign(new Error("unauthorized"), { status: 401 });
  }
}

export async function adminOr401(tokenOrReq?: string | Request | null): Promise<{ email: string } | Response> {
  try {
    return await requireAdmin(tokenOrReq);
  } catch (e) {
    if (e instanceof Error && (e as { status?: number }).status === 401) {
      return fail(401, "unauthorized");
    }
    return fail(500, "internal_error");
  }
}

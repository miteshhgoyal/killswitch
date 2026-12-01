import { z } from "zod";
import { fail, json, readJson, sameOrigin } from "@/lib/http";
import { createAdminSession, verifyCredentials } from "@/lib/admin-auth";
import { hit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request";

const LoginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) {
    return fail(403, "forbidden");
  }

  const ip = getClientIp(req);

  // Rate limit: 5 attempts per 15 minutes per IP
  const ipRl = hit(`admin_login_ip_${ip}`, 5, 900);
  if (!ipRl.ok) {
    return fail(429, "rate_limited", {
      message: `Too many login attempts. Please try again in ${Math.ceil(ipRl.retryAfter / 60)} minutes.`,
      retryAfter: ipRl.retryAfter,
    });
  }

  const body = await readJson(req);
  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "invalid_credentials", { message: "Invalid email or password format." });
  }

  const { email, password } = parsed.data;

  // Rate limit: 5 attempts per 15 minutes per email
  const emailRl = hit(`admin_login_email_${email.toLowerCase()}`, 5, 900);
  if (!emailRl.ok) {
    return fail(429, "rate_limited", {
      message: `Too many login attempts for this account. Try again in ${Math.ceil(
        emailRl.retryAfter / 60
      )} minutes.`,
      retryAfter: emailRl.retryAfter,
    });
  }

  const ok = verifyCredentials(email, password);

  if (!ok) {
    // Constant delay to mitigate timing brute-force
    await new Promise((r) => setTimeout(r, 600));
    return fail(401, "invalid_credentials", { message: "Invalid email or password." });
  }

  await createAdminSession({ email });
  return json({ ok: true, email });
}

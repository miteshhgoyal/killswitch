import { z } from "zod";

/**
 * Fail-fast server env loader. These are the ONLY env vars the app reads
 * (plus NODE_ENV / NEXT_RUNTIME set by the platform). Messages name the
 * variable and the problem, never the value.
 */
const mongoUri = (name: string) =>
  z
    .string({ message: `${name} is required` })
    .min(1, `${name} is required`)
    .refine((v) => /^mongodb(\+srv)?:\/\//.test(v.trim()), `${name} must start with mongodb:// or mongodb+srv://`);

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  SALES_CRM_MONGODB_URI: mongoUri("SALES_CRM_MONGODB_URI"),
  LEADS_CAPTURE_MONGODB_URI: mongoUri("LEADS_CAPTURE_MONGODB_URI"),
  SOCIAL_LEADS_MONGODB_URI: mongoUri("SOCIAL_LEADS_MONGODB_URI"),
  BACKUP_MONGODB_URI: mongoUri("BACKUP_MONGODB_URI"),
  ADMIN_EMAIL: z.string().email("ADMIN_EMAIL must be a valid email"),
  ADMIN_PASSWORD: z.string().min(1, "ADMIN_PASSWORD is required"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  NEXT_PUBLIC_SITE_URL: z.string().url().default("https://simpleadmin.com"),
  /** Optional. Base32 Google Authenticator secret (`pnpm killswitch:totp-setup`). Unset = OTP switches cannot be turned on. */
  ADMIN_TOTP_SECRET: z
    .string()
    .optional()
    .transform((v) => (v ? v.toUpperCase().replace(/[\s=-]/g, "") : undefined) || undefined)
    .refine((v) => v === undefined || /^[A-Z2-7]{16,}$/.test(v), "ADMIN_TOTP_SECRET must be a base32 secret of at least 16 characters (run pnpm killswitch:totp-setup)"),
  KILLSWITCH_ALLOW_DESTRUCTIVE: z
    .enum(["true", "false", ""], { message: "KILLSWITCH_ALLOW_DESTRUCTIVE must be true or false" })
    .default("false")
    .transform((v) => v === "true"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

export function readRawEnv(source: NodeJS.ProcessEnv = process.env) {
  return {
    NODE_ENV: source.NODE_ENV,
    SALES_CRM_MONGODB_URI: source.SALES_CRM_MONGODB_URI,
    LEADS_CAPTURE_MONGODB_URI: source.LEADS_CAPTURE_MONGODB_URI,
    SOCIAL_LEADS_MONGODB_URI: source.SOCIAL_LEADS_MONGODB_URI,
    BACKUP_MONGODB_URI: source.BACKUP_MONGODB_URI,
    ADMIN_EMAIL: source.ADMIN_EMAIL,
    ADMIN_PASSWORD: source.ADMIN_PASSWORD,
    SESSION_SECRET: source.SESSION_SECRET,
    NEXT_PUBLIC_SITE_URL: source.NEXT_PUBLIC_SITE_URL || "https://simpleadmin.com",
    ADMIN_TOTP_SECRET: source.ADMIN_TOTP_SECRET,
    KILLSWITCH_ALLOW_DESTRUCTIVE: (source.KILLSWITCH_ALLOW_DESTRUCTIVE ?? "false").trim().toLowerCase(),
  };
}

export function parseServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const parsed = serverEnvSchema.safeParse(readRawEnv(source));
  if (!parsed.success) {
    const errors = parsed.error.issues
      .map((issue) => ` - ${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Environment validation failed:\n${errors}`);
  }
  return parsed.data;
}

export function getServerEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;
  try {
    cachedEnv = parseServerEnv();
  } catch (e) {
    console.error(`\n❌ [env] ${(e as Error).message}\n`);
    throw e;
  }
  return cachedEnv;
}

/** Test hook: forget the cached env so a test can change process.env. */
export function resetServerEnvCache(): void {
  cachedEnv = null;
}

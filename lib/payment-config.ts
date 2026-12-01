import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_THEME_COLOR, isValidHex, normalizeHex } from "./theme-color";

export const coursePaymentConfigSchema = z.object({
  paymentUrl: z.string().trim().default(""),
  showCoupon: z.boolean().default(false),
  couponCode: z.string().trim().default(""),
  couponText: z.string().trim().default("Special Discount Code:"),
  passCouponInUrl: z.boolean().default(true),
});

export type CoursePaymentConfig = z.infer<typeof coursePaymentConfigSchema>;

/**
 * Shape persisted in data/payment-configs.json.
 * Legacy files may still contain extra per-variant keys; only `default` is read.
 */
export interface StoredAppConfig {
  default: CoursePaymentConfig;
  themeColor?: string;
}

const CONFIG_FILE_PATH = path.join(process.cwd(), "data", "payment-configs.json");

export function getDefaultPaymentConfig(): CoursePaymentConfig {
  return {
    paymentUrl: process.env.DEFAULT_PAYMENT_URL || "",
    showCoupon: false,
    couponCode: "",
    couponText: "Special Discount Code:",
    passCouponInUrl: true,
  };
}

function readStoredFile(): Record<string, unknown> | null {
  try {
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  } catch (err) {
    console.error("Failed to read payment-configs.json:", err);
  }
  return null;
}

/**
 * Loads the single course payment configuration.
 * Tolerates the legacy four-key shape by reading its `default` entry.
 */
export function getPaymentConfig(): CoursePaymentConfig {
  const stored = readStoredFile();
  if (stored && stored.default !== undefined) {
    const validated = coursePaymentConfigSchema.safeParse(stored.default);
    if (validated.success) return validated.data;
  }
  return getDefaultPaymentConfig();
}

/**
 * Returns the stored brand colour (lowercase #rrggbb) or the default.
 * Never throws.
 */
export function getThemeColor(): string {
  const stored = readStoredFile();
  const raw = stored?.themeColor;
  if (typeof raw === "string" && isValidHex(raw)) return normalizeHex(raw);
  return DEFAULT_THEME_COLOR;
}

/**
 * Persists config. Fields not provided keep their current stored value.
 * Legacy keys are dropped on write.
 */
export function saveAppConfig(update: { paymentConfig?: CoursePaymentConfig; themeColor?: string }): void {
  const next: StoredAppConfig = {
    default: update.paymentConfig ?? getPaymentConfig(),
  };
  const theme = update.themeColor ?? readStoredFile()?.themeColor;
  if (typeof theme === "string" && isValidHex(theme)) {
    next.themeColor = normalizeHex(theme);
  }
  const dir = path.dirname(CONFIG_FILE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(next, null, 2), "utf-8");
}

/**
 * Constructs the payment redirect URL, appending coupon codes and
 * attribution if configured.
 */
export function buildPaymentRedirectUrl(
  lead?: { email?: string; phone?: string; name?: string }
): string | null {
  const courseConfig = getPaymentConfig();

  if (!courseConfig || !courseConfig.paymentUrl || !courseConfig.paymentUrl.trim()) {
    return null;
  }

  const rawUrl = courseConfig.paymentUrl.trim();
  try {
    // Validate whether it's a full URL
    const url = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);

    // If coupon is enabled and passCouponInUrl is true, append coupon param
    if (courseConfig.showCoupon && courseConfig.couponCode && courseConfig.passCouponInUrl) {
      url.searchParams.set("coupon", courseConfig.couponCode.trim());
    }

    if (lead?.email) {
      url.searchParams.set("email", lead.email.trim());
    }
    if (lead?.phone) {
      url.searchParams.set("phone", lead.phone.trim());
    }

    return url.toString();
  } catch {
    let result = rawUrl;
    if (courseConfig.showCoupon && courseConfig.couponCode && courseConfig.passCouponInUrl) {
      const sep = result.includes("?") ? "&" : "?";
      result += `${sep}coupon=${encodeURIComponent(courseConfig.couponCode.trim())}`;
    }
    return result;
  }
}

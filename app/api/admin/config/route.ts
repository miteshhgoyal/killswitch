import { revalidatePath, revalidateTag } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import {
  getPaymentConfig,
  getThemeColor,
  saveAppConfig,
  coursePaymentConfigSchema,
} from "@/lib/payment-config";
import { isValidHex, normalizeHex } from "@/lib/theme-color";
import { THEME_CACHE_TAG } from "@/lib/theme-server";
import { json, fail, sameOrigin } from "@/lib/http";

const patchSchema = z.object({
  paymentConfigs: z.object({ default: coursePaymentConfigSchema }).optional(),
  themeColor: z.string().optional(),
});

function payload() {
  return { ok: true, data: { default: getPaymentConfig() }, themeColor: getThemeColor() };
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    return json(payload());
  } catch (err: any) {
    if (err?.message === "unauthorized" || err?.status === 401) {
      return fail(401, "unauthorized");
    }
    console.error("GET /api/admin/config error:", err);
    return fail(500, "internal_error");
  }
}

export async function PATCH(req: Request) {
  try {
    await requireAdmin(req);

    if (!sameOrigin(req)) {
      return fail(403, "forbidden");
    }

    const body = await req.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return fail(400, "invalid_config", { issues: parsed.error.issues });
    }

    const { paymentConfigs, themeColor } = parsed.data;

    if (themeColor !== undefined && !isValidHex(themeColor)) {
      return fail(400, "invalid_theme_color", {
        message: "themeColor must be a 6-digit hex colour like #7c3aed",
      });
    }

    if (paymentConfigs !== undefined || themeColor !== undefined) {
      saveAppConfig({
        paymentConfig: paymentConfigs?.default,
        themeColor: themeColor !== undefined ? normalizeHex(themeColor) : undefined,
      });
      // Root layout injects the theme: expire the cached colour and every page under it.
      try {
        revalidateTag(THEME_CACHE_TAG, { expire: 0 });
        revalidatePath("/", "layout");
      } catch {
        // Outside a Next.js request scope (e.g. verify script)
      }
    }

    return json(payload());
  } catch (err: any) {
    if (err?.message === "unauthorized" || err?.status === 401) {
      return fail(401, "unauthorized");
    }
    console.error("PATCH /api/admin/config error:", err);
    return fail(500, "internal_error");
  }
}

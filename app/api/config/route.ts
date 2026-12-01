import { getPaymentConfig } from "@/lib/payment-config";
import { hit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request";
import { json, fail } from "@/lib/http";

export async function GET(req: Request) {
  const ip = getClientIp(req);
  const rl = hit(`config_get_${ip}`, 60, 60);
  if (!rl.ok) {
    return fail(429, "rate_limited", { retryAfter: rl.retryAfter });
  }

  const config = getPaymentConfig();

  return json(
    {
      ok: true,
      data: {
        default: {
          hasPaymentUrl: Boolean(config.paymentUrl?.trim()),
          showCoupon: config.showCoupon,
          couponCode: config.couponCode,
          couponText: config.couponText,
        },
      },
    },
    200,
    {
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    }
  );
}

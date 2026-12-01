import { requireAdmin } from "@/lib/admin-auth";
import { fail, json, sameOrigin } from "@/lib/http";
import { KsError, type KsContext } from "./context";
import { getKsContext } from "./mongo";
import { ensureKillSwitchIndexes } from "./indexes";
import { safeError } from "./pii";

const g = globalThis as unknown as { _ksIndexes?: Promise<void> | null };

type Handler<P> = (args: { req: Request; ctx: KsContext; admin: { email: string }; params: P }) => Promise<Response | object>;

/**
 * Every Kill Switch route goes through here: the admin session is re-checked
 * server-side on every call (401), mutating calls must be same-origin (403).
 */
export function adminRoute<P = Record<string, never>>(handler: Handler<P>, opts: { mutating?: boolean } = {}) {
  return async (req: Request, routeCtx?: { params?: Promise<P> }): Promise<Response> => {
    let admin: { email: string };
    try {
      admin = await requireAdmin(req);
    } catch {
      return fail(401, "unauthorized");
    }
    if (opts.mutating && !sameOrigin(req)) return fail(403, "forbidden");
    try {
      const ctx = await getKsContext();
      g._ksIndexes ??= ensureKillSwitchIndexes(ctx).catch((e) => {
        g._ksIndexes = null;
        throw e;
      });
      await g._ksIndexes;
      const params = (routeCtx?.params ? await routeCtx.params : {}) as P;
      const out = await handler({ req, ctx, admin, params });
      return out instanceof Response ? out : json({ ok: true, ...out });
    } catch (e) {
      if (e instanceof KsError) return fail(e.status, e.code, { message: e.message });
      console.error("[killswitch] route error:", safeError(e));
      return fail(500, "internal_error", { message: safeError(e) });
    }
  };
}

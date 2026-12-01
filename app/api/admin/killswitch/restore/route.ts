import { readJson } from "@/lib/http";
import { DEFAULT_OPTIONS } from "@/src/lib/killswitch/config";
import { KsError } from "@/src/lib/killswitch/context";
import { publicRun } from "@/src/lib/killswitch/report";
import { computeRestoreDryRun } from "@/src/lib/killswitch/restore";
import { adminRoute } from "@/src/lib/killswitch/route";
import { applyRestore, validateRestoreSource } from "@/src/lib/killswitch/runs";

export const dynamic = "force-dynamic";

const ALLOWED_KEYS = new Set(["sourceRunId", "apply"]);

/** Preview (apply: false) or immediate Restore (apply: true) of a finished/paused kill run. */
export const POST = adminRoute(
  async ({ req, ctx, admin }) => {
    const body = await readJson<Record<string, unknown>>(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new KsError("BAD_REQUEST", "invalid JSON body", 400);
    }
    const extra = Object.keys(body).filter((k) => !ALLOWED_KEYS.has(k));
    if (extra.length) {
      throw new KsError("BAD_OPTIONS", `unsupported field(s): ${extra.join(", ")}`, 400);
    }
    const sourceRunId = typeof body.sourceRunId === "string" ? body.sourceRunId.trim() : "";
    if (!sourceRunId) {
      throw new KsError("BAD_SOURCE", "sourceRunId is required", 400);
    }
    if (body.apply !== undefined && typeof body.apply !== "boolean") {
      throw new KsError("BAD_OPTIONS", "apply must be a boolean", 400);
    }
    if (body.apply === true) {
      const run = await applyRestore(ctx, { sourceRunId, by: admin.email });
      return { run: publicRun(run) };
    }
    const source = await validateRestoreSource(ctx, sourceRunId);
    const restoreDryRun = await computeRestoreDryRun(ctx, source, DEFAULT_OPTIONS);
    return { restoreDryRun };
  },
  { mutating: true }
);

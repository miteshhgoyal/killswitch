import assert from "node:assert/strict";
import { LINK_IDS, type LinkId, type Mode, type RunOptions } from "../../../src/lib/killswitch/config";
import { confirmRun, confirmationPhrase, getRun, requestKill, requestRestore } from "../../../src/lib/killswitch/runs";
import type { Run } from "../../../src/lib/killswitch/types";
import type { TestEnv } from "./harness";

export const ALL_LINKS = [...LINK_IDS] as LinkId[];

export async function startKill(env: TestEnv, mode: Mode, links: LinkId[] = ALL_LINKS, options: Partial<RunOptions> = {}): Promise<Run> {
  const run = await requestKill(env.ctx, { mode, links, options, by: "admin@test" });
  const r = await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), ackHumanTouched: true, by: "admin@test" });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code}: ${r.message}`);
  return r.run;
}

export async function kill(env: TestEnv, mode: Mode, links: LinkId[] = ALL_LINKS, options: Partial<RunOptions> = {}): Promise<Run> {
  const run = await startKill(env, mode, links, options);
  await env.drain();
  return (await getRun(env.ctx, run._id))!;
}

export async function restore(env: TestEnv, sourceRunId: string, options: Partial<RunOptions> = {}): Promise<Run> {
  const run = await requestRestore(env.ctx, { sourceRunId, options, by: "admin@test" });
  const r = await confirmRun(env.ctx, run._id, { phrase: confirmationPhrase(run), by: "admin@test" });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code}: ${r.message}`);
  await env.drain();
  return (await getRun(env.ctx, run._id))!;
}

export async function ids(env: TestEnv, coll: string, filter: Record<string, unknown> = {}): Promise<string[]> {
  const docs = await env.crm.collection(coll).find(filter, { projection: { _id: 1 } }).toArray();
  return docs.map((d) => String(d._id)).sort();
}

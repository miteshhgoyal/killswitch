/** 2. Gate helper: paused -> blocked, active -> pass, registry down -> fail closed. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { GATE_CACHE_MS, isTombstoned, linkGate, resetLinkGateCache } from "../../src/lib/killswitch/gate";
import { KS } from "../../src/lib/killswitch/config";

function registry(rows: Record<string, any>, opts: { down?: boolean } = {}) {
  let reads = 0;
  return {
    reads: () => reads,
    collection(name: string) {
      return {
        async findOne(filter: any) {
          reads++;
          if (opts.down) throw new Error("connection refused");
          if (name === "ks_links") return rows[filter._id] ?? null;
          if (name === "ks_tombstones") return rows[`${filter.linkId}|${filter.collection}|${filter.sourceKey}`] ?? null;
          return null;
        },
      };
    },
  };
}

describe("CRM gate helper", () => {
  beforeEach(() => resetLinkGateCache());

  it("uses the configured 10 s cache", () => assert.equal(GATE_CACHE_MS, KS.GATE_CACHE_MS));

  it("active -> pass", async () => {
    const r = await linkGate(registry({ "crm.ads_leads_pull": { desiredState: "active" } }), "crm.ads_leads_pull");
    assert.deepEqual(r, { allowed: true, reason: "active" });
  });

  it("paused -> blocked", async () => {
    const r = await linkGate(registry({ "crm.ads_leads_pull": { desiredState: "paused" } }), "crm.ads_leads_pull");
    assert.deepEqual(r, { allowed: false, reason: "paused" });
  });

  it("registry down -> fail closed", async () => {
    const r = await linkGate(registry({}, { down: true }), "crm.meta_export_sheets");
    assert.deepEqual(r, { allowed: false, reason: "registry_unreadable" });
  });

  it("missing link row -> fail closed", async () => {
    const r = await linkGate(registry({}), "crm.meta_ad_sheets");
    assert.equal(r.allowed, false);
  });

  it("caches for 10 s, then re-reads", async () => {
    const rows: Record<string, any> = { l: { desiredState: "active" } };
    const reg = registry(rows);
    let now = 1_000_000;
    assert.equal((await linkGate(reg, "l", () => now)).allowed, true);
    rows.l = { desiredState: "paused" };
    now += GATE_CACHE_MS - 1;
    assert.equal((await linkGate(reg, "l", () => now)).allowed, true, "still cached");
    now += 2;
    assert.equal((await linkGate(reg, "l", () => now)).allowed, false, "re-read after TTL");
    assert.equal(reg.reads(), 2);
  });

  it("tombstone check throws when the registry is down (callers must not advance cursors)", async () => {
    await assert.rejects(isTombstoned(registry({}, { down: true }), "crm.ads_leads_pull", "social_leads", "x"));
    assert.equal(await isTombstoned(registry({ "crm.ads_leads_pull|social_leads|x": { _id: 1 } }), "crm.ads_leads_pull", "social_leads", "x"), true);
  });
});

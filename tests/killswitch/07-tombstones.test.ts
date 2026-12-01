/** 7. Tombstones block resurrection by sync; after Restore sync behaves normally. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { backfillAdsBatch } from "../../src/lib/killswitch/backfill";
import { isTombstoned } from "../../src/lib/killswitch/gate";
import { setup, type TestEnv } from "./support/harness";
import { kill, restore } from "./support/flows";

describe("tombstones", () => {
  let env: TestEnv;
  afterEach(async () => env?.close());

  it("a full re-sync after a permanent delete does not resurrect deleted leads", async () => {
    env = await setup();
    const k = await kill(env, "UNLINK_BACKUP_DELETE", ["crm.ads_leads_pull"], { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" });
    assert.equal(k.state, "DONE", k.error ?? "");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 0);
    const ext = String(env.fx.ids.f2.length ? (await env.socialLeads.collection("leads").findOne({}))!._id : "");
    assert.equal(await isTombstoned(env.crm, "crm.ads_leads_pull", "social_leads", ext), true);

    // "resync all": cursor reset to the beginning
    const r = await backfillAdsBatch(env.ctx, "manual-resync", null);
    assert.equal(r.skippedTombstoned, 6);
    assert.equal(r.inserted, 0);
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 0);

    const back = await restore(env, k._id);
    assert.equal(back.state, "DONE", back.error ?? "");
    assert.equal(await env.crm.collection("ks_tombstones").countDocuments({}), 0, "cleared after verified restore");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 6);

    const r2 = await backfillAdsBatch(env.ctx, "after-restore", null);
    assert.equal(r2.skippedTombstoned, 0);
    assert.equal(r2.inserted, 0, "matched by externalId, no duplicates");
    assert.equal(await env.crm.collection("social_leads").countDocuments({ externalId: { $exists: true } }), 6);
  });

  it("extraction tombstones block re-extraction of deleted leads", async () => {
    env = await setup();
    const k = await kill(env, "UNLINK_BACKUP_DELETE", ["crm.leads_capture_extraction"], { callsPolicy: "DELETE_WITH_LEADS", humanTouchedPolicy: "INCLUDE" });
    assert.equal(k.state, "DONE", k.error ?? "");
    const keys = await env.crm.collection("ks_tombstones").find({ linkId: "crm.leads_capture_extraction" }).toArray();
    assert.equal(keys.length, 5);
    assert.ok(keys.every((t) => t.collection === "extracted_leads"));
  });
});

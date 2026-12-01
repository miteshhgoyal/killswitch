/** 1. Filters never match native / AppX / 50crclub / old-CRM / seed / member-shared fixtures. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DEFAULT_OPTIONS } from "../../src/lib/killswitch/config";
import { resolveScopes } from "../../src/lib/killswitch/scope";
import { FILTERS } from "../../src/lib/killswitch/filters";
import { setup, type TestEnv } from "./support/harness";
import { ALL_LINKS } from "./support/flows";

describe("provenance filters", () => {
  let env: TestEnv;
  before(async () => {
    env = await setup();
  });
  after(async () => env.close());

  it("every primary and child filter excludes fromOldCrm and isSeed", () => {
    for (const f of Object.values(FILTERS)) {
      assert.deepEqual(f.primary.filter.fromOldCrm, { $ne: true }, f.linkId);
      assert.deepEqual(f.primary.filter.isSeed, { $ne: true }, f.linkId);
      for (const c of f.children) {
        const cf = c.filter([]);
        assert.deepEqual(cf.fromOldCrm, { $ne: true }, `${f.linkId}/${c.collection}`);
        assert.deepEqual(cf.isSeed, { $ne: true }, `${f.linkId}/${c.collection}`);
      }
    }
  });

  it("never selects a protected record (including member-shared calls/messages/identities)", async () => {
    const scopes = await resolveScopes(env.ctx, ALL_LINKS, DEFAULT_OPTIONS);
    const selected = new Set<string>();
    for (const s of scopes) {
      for (const t of s.targets) selected.add(String(t.id));
      for (const d of s.detached) selected.add(String(d.id));
      for (const c of s.children) for (const id of c.ids) selected.add(String(id));
    }
    for (const [coll, list] of Object.entries(env.fx.neverTouch)) {
      for (const id of list) assert.ok(!selected.has(String(id)), `${coll} ${id} must never be selected`);
    }
    const kept = scopes.reduce((a, s) => a + s.memberSharedCallsKept, 0);
    assert.equal(kept, 3, "1 call + 1 telegram message + 1 telegram identity with member phone kept");
  });

  it("selects exactly the target-origin records and their non-member children", async () => {
    const scopes = await resolveScopes(env.ctx, ALL_LINKS, DEFAULT_OPTIONS);
    const by = Object.fromEntries(scopes.map((s) => [s.linkId, s]));
    const tid = (l: string) => by[l].targets.map((t: any) => String(t.id)).sort();
    assert.deepEqual(tid("crm.leads_capture_extraction"), env.fx.ids.f1.map(String).sort());
    assert.deepEqual(tid("crm.ads_leads_pull"), env.fx.ids.f2.map(String).sort());
    // shared lead (touchpoints from both paths) is in scope because both meta links are in the run
    assert.deepEqual(tid("crm.meta_export_sheets"), [...env.fx.ids.f3a, ...env.fx.ids.f3Shared].map(String).sort());
    assert.deepEqual(tid("crm.meta_ad_sheets"), env.fx.ids.f3b.map(String).sort());

    const f1Children = by["crm.leads_capture_extraction"].children;
    assert.deepEqual(
      f1Children.find((c) => c.collection === "telegramidentities")?.ids.map(String),
      env.fx.ids.tgIdentity.map(String)
    );
    assert.deepEqual(
      f1Children.find((c) => c.collection === "raw_queries")?.ids.map(String),
      env.fx.ids.rawQuery.map(String)
    );
  });

  it("records with no usable provenance are skipped, never targeted", async () => {
    const scopes = await resolveScopes(env.ctx, ALL_LINKS, DEFAULT_OPTIONS);
    const skipped = scopes.flatMap((s) => s.skipped.map((x) => String(x.id)));
    assert.ok(skipped.includes(String(env.fx.ids.f1Skipped[0])));
    assert.ok(skipped.includes(String(env.fx.ids.f2Skipped[0])));
  });

  it("a lead shared by both Meta paths is 'shared' when only one path is killed", async () => {
    const [s] = await resolveScopes(env.ctx, ["crm.meta_export_sheets"], DEFAULT_OPTIONS);
    assert.ok(s.shared.some((x) => String(x.id) === String(env.fx.ids.f3Shared[0])));
    assert.ok(!s.targets.some((x) => String(x.id) === String(env.fx.ids.f3Shared[0])));
  });

  it("human-touched records are counted for info and included in targets", async () => {
    const scopes = await resolveScopes(env.ctx, ALL_LINKS, DEFAULT_OPTIONS);
    const total = scopes.reduce((a, s) => a + s.humanTouched, 0);
    assert.equal(total, 1 + 2 + 2); // F1:1, F2:2, F3a:2 (fixtures)
    assert.equal(scopes.reduce((a, s) => a + s.detached.length, 0), 0);
  });
});

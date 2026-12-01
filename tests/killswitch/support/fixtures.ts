/**
 * Synthetic fixtures shaped like the real collections (fields and ratios from
 * investigation/results-latest.md). No real PII: names "Lead N", phones 9100000NNN.
 */
import mongoose from "mongoose";
import type { Doc, KsContext } from "../../../src/lib/killswitch/context";

const { ObjectId, Long, Decimal128 } = mongoose.mongo;

let seq = 0;
export function oid(prefix: string): InstanceType<typeof ObjectId> {
  seq++;
  const hex = (prefix.replace(/[^0-9a-f]/g, "") + "000000000000000000000000").slice(0, 12) + seq.toString(16).padStart(12, "0");
  return new ObjectId(hex);
}
const phone = (n: number) => `91${(9100000000 + n).toString()}`;
const p10 = (n: number) => (9100000000 + n).toString();

export type Fixture = {
  ids: Record<string, any[]>;
  /** Everything that must never be touched (by collection). */
  neverTouch: Record<string, any[]>;
  adsCursor: Date;
  pausedSourceLeadIds: string[];
};

export async function seedFixtures(ctx: KsContext, now: Date): Promise<Fixture> {
  seq = 0; // deterministic _ids per setup()
  const crm = ctx.crm;
  const t = (mins: number) => new Date(now.getTime() - mins * 60_000);
  const ids: Record<string, any[]> = {};
  const never: Record<string, any[]> = {};
  const add = (bag: Record<string, any[]>, k: string, v: any) => (bag[k] ??= []).push(v);

  // Unique indexes that exist live (results-latest.md).
  await crm.collection("extracted_leads").createIndex({ sourceLeadId: 1 }, { unique: true, name: "sourceLeadId_1" });
  await crm.collection("social_leads").createIndex({ externalId: 1 }, { unique: true, name: "externalId_1" });
  await crm.collection("meta_leads").createIndex({ leadgen_id: 1 }, { unique: true, name: "leadgen_id_1" });

  /* ── sources (read-only) ── */
  const lcLeads: Doc[] = [];
  const f1Source: any[] = [];
  for (let i = 0; i < 5; i++) {
    const _id = oid("1c");
    f1Source.push(_id);
    lcLeads.push({ _id, name: `Lead LC${i}`, phone: phone(100 + i), email: `lc${i}@example.test`, partnerSlug: "rajat-sharma", isDuplicate: false, createdAt: t(5000 - i), updatedAt: t(5000 - i) });
  }
  // two leads captured "while paused" (createdAt in the future of the kill)
  const pausedSourceLeadIds: string[] = [];
  for (let i = 0; i < 2; i++) {
    const _id = oid("1d");
    pausedSourceLeadIds.push(String(_id));
    lcLeads.push({ _id, name: `Lead LCP${i}`, phone: phone(150 + i), partnerSlug: "ayush-singh", isDuplicate: false, createdAt: new Date(now.getTime() + 3_600_000 + i), updatedAt: new Date(now.getTime() + 3_600_000 + i) });
  }
  await ctx.leadsCapture!.collection("leads").insertMany(lcLeads);

  const adsCursor = t(60);
  const slSource: Doc[] = [];
  const f2Source: any[] = [];
  for (let i = 0; i < 6; i++) {
    const _id = oid("2a");
    f2Source.push(_id);
    slSource.push({ _id, name: `Lead AD${i}`, phone: phone(200 + i), email: `ad${i}@example.test`, age: 24 + i, city: "Pune", occupation: "Student", consent: true, status: "new", notes: "", tracking: { landingUrl: "https://lead.example.test/?online" }, createdAt: t(3000 - i), updatedAt: t(3000 - i) });
  }
  await ctx.socialLeads!.collection("leads").insertMany(slSource);

  /* ── extracted_leads (F1 + old CRM + seed) ── */
  const ex: Doc[] = [];
  f1Source.forEach((src, i) => {
    const _id = oid("e1");
    add(ids, "f1", _id);
    ex.push({
      _id,
      sourceLeadId: String(src),
      extractionBatchId: "batch-1",
      extractionSource: "New CRM",
      extractedBy: oid("aa"),
      extractedAt: t(4000),
      assignedTo: i === 0 ? oid("aa") : null,
      name: `Lead LC${i}`,
      nameLower: `lead lc${i}`,
      phone: phone(100 + i),
      phoneLast10: p10(100 + i),
      partnerSlug: "rajat-sharma",
      status: i === 0 ? "CONTACTED" : "NEW",
      crmNotes: "",
      callCount: i === 0 ? 1 : 0,
      profile: { city: null },
      isSeed: false,
      inPool: i !== 0,
      createdAt: t(4000),
      updatedAt: t(3500),
    });
  });
  const noProv = oid("e9");
  ex.push({ _id: noProv, sourceLeadId: null, extractionSource: "New CRM", name: "Lead NOPROV", phone: phone(190), phoneLast10: p10(190), status: "NEW", callCount: 0, isSeed: false, createdAt: t(4000), updatedAt: t(4000) });
  add(ids, "f1Skipped", noProv);
  for (let i = 0; i < 6; i++) {
    const _id = oid("0c");
    add(never, "extracted_leads", _id);
    ex.push({ _id, sourceLeadId: `old-${i}`, extractionSource: "Old CRM", partnerSlug: "old-crm", fromOldCrm: true, isSeed: false, name: `Old ${i}`, phone: phone(300 + i), phoneLast10: p10(300 + i), status: "NEW", callCount: 3, createdAt: t(90000), updatedAt: t(90000) });
  }
  for (let i = 0; i < 2; i++) {
    const _id = oid("5e");
    add(never, "extracted_leads", _id);
    ex.push({ _id, sourceLeadId: `seed-${i}`, extractionSource: "New CRM", isSeed: true, name: `Seed ${i}`, phone: phone(350 + i), status: "NEW", callCount: 0, createdAt: t(100), updatedAt: t(100) });
  }
  await crm.collection("extracted_leads").insertMany(ex);

  /* ── social_leads (F2) ── */
  const so: Doc[] = [];
  f2Source.forEach((src, i) => {
    const _id = oid("50");
    add(ids, "f2", _id);
    so.push({
      _id,
      externalId: String(src),
      name: `Lead AD${i}`,
      email: `ad${i}@example.test`,
      phone: phone(200 + i),
      phoneLast10: p10(200 + i),
      phoneKey: p10(200 + i),
      hasPhoneMatch: false,
      matchingSources: [],
      age: 24 + i,
      leadSource: "social_media",
      originalSource: "Online",
      registeredAt: t(3000 - i),
      attribution: { utm_source: null, landingUrl: "https://lead.example.test/?online" },
      duplicateCount: 0,
      sourceStatus: "new",
      isTest: false,
      assignedTo: oid("aa"),
      assignedBy: i < 2 ? oid("ab") : null,
      status: i < 2 ? "interested" : "new",
      crmNotes: "",
      callCount: i < 2 ? 2 : 0,
      createdAt: t(2900),
      updatedAt: t(2800),
    });
  });
  const soNoProv = oid("59");
  so.push({ _id: soNoProv, name: "Lead SNP", phone: phone(299), phoneKey: p10(299), status: "new", callCount: 0, createdAt: t(100), updatedAt: t(100) });
  add(ids, "f2Skipped", soNoProv);
  await crm.collection("social_leads").insertMany(so);

  /* ── meta_leads (F3a export + F3b ad + shared + seed) ── */
  const me: Doc[] = [];
  for (let i = 0; i < 6; i++) {
    const _id = oid("3e");
    add(ids, "f3a", _id);
    me.push({
      _id,
      leadgen_id: `27243603213${String(i).padStart(5, "0")}`,
      sourceKey: "sheetA:0",
      sourceLabel: "Offline Leads Ad 1",
      adId: "sheetA:0",
      sourceRowKey: `27243603213${String(i).padStart(5, "0")}`,
      name: `Lead M${i}`,
      phone: phone(400 + i),
      phoneKey: p10(400 + i),
      leadChannel: "offline",
      customFields: { budget: Long.fromNumber(500000 + i), score: Decimal128.fromString(`0.${i}5`) },
      status: i < 2 ? "follow_up" : "new",
      callCount: i < 2 ? 1 : 0,
      notes: [],
      tags: [],
      history: [{ at: t(2000), type: "created", by: null }],
      touchpoints: [{ channel: "offline", sourceKey: "sheetA:0", refs: [`27243603213${String(i).padStart(5, "0")}`] }],
      firstContactedAt: i < 2 ? t(1500) : null,
      isSeed: false,
      createdAt: t(2000),
      updatedAt: t(1400),
    });
  }
  const adLead = oid("3f");
  add(ids, "f3b", adLead);
  me.push({ _id: adLead, leadgen_id: "ad:123:r1", sourceKey: "ad:123", adId: "123", sourceRowKey: "r1", name: "Lead AD-SHEET", phone: phone(450), phoneKey: p10(450), status: "new", callCount: 0, notes: [], tags: [], touchpoints: [{ channel: "online", sourceKey: "ad:123", refs: ["ad:123:r1"] }], isSeed: false, createdAt: t(1000), updatedAt: t(1000) });
  const shared = oid("3d");
  add(ids, "f3Shared", shared);
  me.push({ _id: shared, leadgen_id: "2724360321399999", sourceKey: "sheetA:0", name: "Lead SHARED", phone: phone(460), phoneKey: p10(460), status: "new", callCount: 0, notes: [], tags: [], touchpoints: [{ sourceKey: "sheetA:0", refs: ["2724360321399999"] }, { sourceKey: "ad:123", refs: ["ad:123:r9"] }], isSeed: false, createdAt: t(900), updatedAt: t(900) });
  for (let i = 0; i < 2; i++) {
    const _id = oid("5f");
    add(never, "meta_leads", _id);
    me.push({ _id, leadgen_id: `seed-${i}`, sourceKey: "seed:0", isSeed: true, name: `Seed M${i}`, phone: phone(480 + i), status: "new", createdAt: t(50), updatedAt: t(50) });
  }
  await crm.collection("meta_leads").insertMany(me);

  /* ── members / payments (AppX, 50crclub: KEEP) ── */
  const members: Doc[] = [
    { _id: oid("ee"), phone: phone(201), source: "APPX_EXPORT", name: "Member A", assignedTo: oid("aa"), isSeed: false },
    { _id: oid("ee"), phone: phone(901), source: "APPX_WEBHOOK", name: "Member B", isSeed: false },
    { _id: oid("ee"), phone: phone(902), source: "CLUB50", name: "Member C", isSeed: false },
  ];
  members.forEach((m) => add(never, "members", m._id));
  await crm.collection("members").insertMany(members);
  const payments: Doc[] = members.map((m, i) => ({ _id: oid("fa"), member: m._id, amount: Decimal128.fromString(`${4999 + i}.00`), status: "SUCCESS", paidAt: t(10000 + i) }));
  payments.forEach((p) => add(never, "payments", p._id));
  await crm.collection("payments").insertMany(payments);
  const hooks: Doc[] = [
    { _id: oid("fb"), provider: "appx", dedupeKey: "appx-1", receivedAt: t(500), outcome: "processed" },
    { _id: oid("fb"), provider: "club50", dedupeKey: "club50-1", receivedAt: t(400), outcome: "processed" },
  ];
  hooks.forEach((h) => add(never, "webhookevents", h._id));
  await crm.collection("webhookevents").insertMany(hooks);
  const pr = { _id: oid("fc"), transactionId: "tx-1", member: members[2]._id, kind: "CLUB50", purchasedAt: t(300) };
  add(never, "purchaserecords", pr._id);
  await crm.collection("purchaserecords").insertOne(pr);

  /* ── calls ── */
  const calls: Doc[] = [];
  const call = (bag: Record<string, any[]> | null, key: string, doc: Doc) => {
    const _id = oid("ca");
    if (bag) add(bag, key, _id);
    calls.push({ _id, calledAt: t(1200), rm: oid("aa"), outcome: "Connected", isSeed: false, ...doc });
  };
  call(ids, "callsF1", { leadSource: "extracted_lead", targetType: "LEAD", leadId: ids.f1[0], lead: ids.f1[0], phoneKey: p10(100) });
  call(never, "calllogs", { leadSource: "extracted_lead", targetType: "LEAD", lead: never.extracted_leads[0], fromOldCrm: true });
  call(never, "calllogs", { leadSource: "extracted_lead", targetType: "LEAD", lead: ids.f1[1], leadId: ids.f1[1], fromOldCrm: true }); // old-CRM call on an F1 lead
  call(ids, "callsF2", { leadSource: "social_media", targetType: "LEAD", leadId: ids.f2[0], phoneKey: p10(200) });
  // This call is on an F2 lead whose phone belongs to members[0] -> member-shared: must NEVER be hidden or deleted.
  call(never, "calllogs", { leadSource: "social_ads_lead", targetType: "LEAD", leadId: ids.f2[1], phoneKey: p10(201) });
  call(ids, "callsF3", { leadSource: "meta_ads_lead", targetType: "LEAD", leadId: ids.f3a[0], phoneKey: p10(400) });
  call(ids, "callsF3", { leadSource: "meta_ads_lead", targetType: "LEAD", leadId: ids.f3a[1], phoneKey: p10(401) });
  call(never, "calllogs", { leadSource: "meta_ads_lead", targetType: "LEAD", leadId: ids.f3a[1], fromOldCrm: true });
  call(never, "calllogs", { leadSource: "member", targetType: "MEMBER", member: members[0]._id, phoneKey: p10(201) });
  call(never, "calllogs", { leadSource: "member", targetType: "MEMBER", member: members[2]._id, fromOldCrm: true });
  call(never, "calllogs", { leadSource: "meta_ads_lead", targetType: "LEAD", leadId: never.meta_leads[0], isSeed: true });
  await crm.collection("calllogs").insertMany(calls);

  const attempts: Doc[] = [
    { _id: oid("cb"), rm: oid("aa"), leadId: ids.f3a[0], destinationNumber: phone(400), createdAt: t(1100) },
    { _id: oid("cb"), rm: oid("aa"), leadId: null, destinationNumber: phone(999), createdAt: t(1100) },
  ];
  add(ids, "attemptsF3", attempts[0]._id);
  add(never, "call_attempts", attempts[1]._id);
  await crm.collection("call_attempts").insertMany(attempts);

  const audits: Doc[] = [
    { _id: oid("ad"), entity: "lead", leadId: ids.f3a[0], action: "assigned", at: t(1900) },
    { _id: oid("ad"), entity: "lead", leadId: ids.f3a[2], action: "created", at: t(1900) },
    { _id: oid("ad"), entity: "settings", action: "settings_changed", at: t(1900) },
  ];
  add(ids, "metaAudit", audits[0]._id);
  add(ids, "metaAudit", audits[1]._id);
  add(never, "meta_lead_audit", audits[2]._id);
  await crm.collection("meta_lead_audit").insertMany(audits);

  const notifs: Doc[] = [
    { _id: oid("ae"), userId: oid("aa"), leadIds: [ids.f3a[0], ids.f3a[1]], createdAt: t(100) },
    { _id: oid("ae"), userId: oid("aa"), leadIds: [ids.f3a[0], never.meta_leads[0]], createdAt: t(100) }, // mixed: kept
  ];
  add(ids, "metaNotif", notifs[0]._id);
  add(never, "meta_lead_notifications", notifs[1]._id);
  await crm.collection("meta_lead_notifications").insertMany(notifs);

  const sAudits: Doc[] = [{ _id: oid("af"), leadIds: [ids.f2[0], ids.f2[1]], action: "bulk_assign", performedAt: t(1000) }];
  add(ids, "socialAudit", sAudits[0]._id);
  await crm.collection("social_lead_audits").insertMany(sAudits);

  const tgMsgs: Doc[] = [
    { _id: oid("ba"), chatId: 1, telegramMessageId: 1, lead: ids.f1[0], direction: "in", sentAt: t(800) },
    // Member-shared Telegram message (phone matches members[0]): never hidden or deleted.
    { _id: oid("ba"), chatId: 2, telegramMessageId: 2, lead: ids.f1[1], phoneKey: p10(201), direction: "in", sentAt: t(800) },
  ];
  add(ids, "tgMsg", tgMsgs[0]._id);
  add(never, "telegrammessages", tgMsgs[1]._id);
  await crm.collection("telegrammessages").insertMany(tgMsgs);

  const tgIds: Doc[] = [
    { _id: oid("bc"), telegramUserId: 1001, chatId: 1001, lead: ids.f1[0], phoneKey: p10(100), status: "LINKED", lastMessageAt: t(800) },
    // Member-shared Telegram identity (phone matches members[0]): never hidden or deleted.
    { _id: oid("bc"), telegramUserId: 1002, chatId: 1002, lead: ids.f1[1], phoneKey: p10(201), status: "LINKED", lastMessageAt: t(800) },
  ];
  add(ids, "tgIdentity", tgIds[0]._id);
  add(never, "telegramidentities", tgIds[1]._id);
  await crm.collection("telegramidentities").insertMany(tgIds);

  const tgr = { _id: oid("bb"), telegramUserId: 1, leadId: ids.f1[0], decision: "routed", timestamp: t(800) };
  add(ids, "tgRouting", tgr._id);
  await crm.collection("telegramroutingaudits").insertOne(tgr);

  const rawQueries: Doc[] = [
    { _id: oid("bd"), phoneKey: p10(100), matchedSource: "extracted", matchedLeadId: ids.f1[0], status: "open", createdAt: t(700) },
    { _id: oid("bd"), phoneKey: p10(201), matchedSource: "member", matchedLeadId: members[0]._id, status: "open", createdAt: t(700) },
  ];
  add(ids, "rawQuery", rawQueries[0]._id);
  add(never, "raw_queries", rawQueries[1]._id);
  await crm.collection("raw_queries").insertMany(rawQueries);

  /* ── support / checkpoints ── */
  const settings: Doc[] = [
    { _id: oid("5a"), key: "lead_extraction", value: { enabled: true, watermarkCreatedAt: null, watermarkLeadId: null }, updatedAt: t(5000) },
    { _id: oid("5a"), key: "lead_extraction_lock", value: { lockedUntil: t(600) }, updatedAt: t(600) },
    { _id: oid("5a"), key: "member_data_source", value: "club50", updatedAt: t(9000) },
    { _id: oid("5a"), key: "club50_poll_checkpoint", value: { at: t(1) }, updatedAt: t(1) },
    { _id: oid("5a"), key: "meta_leads", value: { initialStatus: "new" }, updatedAt: t(9000) },
    { _id: oid("5a"), key: "social_leads_settings", value: { strategy: "round_robin" }, updatedAt: t(9000) },
  ];
  add(never, "settings", settings[2]._id);
  add(never, "settings", settings[3]._id);
  await crm.collection("settings").insertMany(settings);
  await crm.collection("social_lead_syncs").insertMany([
    { _id: oid("5b"), status: "success", cursor: t(120), pulled: 1, inserted: 1, updated: 0, triggeredBy: "cron", createdAt: t(119) },
    { _id: oid("5b"), status: "success", cursor: adsCursor, pulled: 0, inserted: 0, updated: 0, triggeredBy: "cron", createdAt: t(59) },
  ]);
  await crm.collection("social_lead_counters").insertMany([{ _id: "Online", seq: 4 }]);
  await crm.collection("meta_lead_counters").insertMany([{ _id: "offline", seq: 7 }]);
  await crm.collection("lead_sources").insertMany([{ _id: oid("5c"), key: "sheetA:0", enabled: true, label: "Offline Leads Ad 1", lastSyncAt: t(30), leadCount: 6 }]);
  await crm.collection("ad_sources").insertMany([{ _id: oid("5d"), adId: "sheetA:0", channel: "offline", lastSyncAt: t(30), leadCount: 6 }]);

  return { ids, neverTouch: never, adsCursor, pausedSourceLeadIds };
}

/** Byte snapshot of whole collections (map _id -> canonical bytes). */
export async function snapshotCollections(db: { collection(n: string): any }, names: string[]): Promise<Record<string, Map<string, string>>> {
  const { BSON } = mongoose.mongo;
  const out: Record<string, Map<string, string>> = {};
  for (const n of names) {
    const docs = await db.collection(n).find({}, { promoteLongs: false, promoteValues: false, promoteBuffers: false, bsonRegExp: true }).toArray();
    const m = new Map<string, string>();
    for (const d of docs) m.set(String(d._id), Buffer.from(BSON.serialize(d)).toString("base64"));
    out[n] = m;
  }
  return out;
}

export const TARGET_COLLECTIONS = [
  "extracted_leads",
  "social_leads",
  "meta_leads",
  "calllogs",
  "call_attempts",
  "meta_lead_audit",
  "meta_lead_notifications",
  "social_lead_audits",
  "telegrammessages",
  "telegramidentities",
  "telegramroutingaudits",
  "raw_queries",
];

export const NATIVE_COLLECTIONS = ["members", "payments", "webhookevents", "purchaserecords"];

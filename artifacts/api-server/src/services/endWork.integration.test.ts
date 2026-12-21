// «Закінчити роботу» (21.12.2026): одна дія біля умов. Превʼю пояснює документи; умова, підписана лише
// працівником, спершу отримує підпис фірми; закрито все — звільнення, закрито фабрику — робота на ній
// закінчується, решта фабрик лишається; майбутня дата — крон по умовах і профільне виповідзення.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, seedAdmin, seedRole, db, app,
  workersTable, factoriesTable, companiesTable, contractsTable, documentTemplatesTable, tasksTable, workerChangesTable,
} from "../test/harness.ts";
import { workerFactoriesTable } from "@workspace/db";
import { ensureUploadDirs } from "../lib/uploads.ts";
import { closeBrowser } from "./contracts.ts";
import { ensureAutoRules, runAutoTasks } from "./taskAutoRules.ts";
import { runTaskAction } from "./taskResolve.ts";
import { fireDueTerminations } from "./workerFire.ts";
import { applyDueContractTerminations } from "./contractTermination.ts";
import { addDaysStr } from "../lib/dates.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const H = { "X-Requested-With": "grafik" };

before(() => { if (hasTestDb) ensureUploadDirs(); });
beforeEach(async () => { if (hasTestDb) { await resetDb(); await ensureAutoRules(); } });
after(async () => { if (hasTestDb) { await new Promise(r => setTimeout(r, 2500)); await closeBrowser(); await closeDb(); } });

async function seed() {
  const sig = (k: string) => `<div style="width:200px;height:60px;border:1px dashed #999;">{%${k}%}</div>`;
  await db.insert(documentTemplatesTable).values([
    { kind: "zaswiadczenie", title: "Zaświadczenie", isBase: true, scope: "all", body: { pl: `<p>Zaświadczenie {%Nazwisko%} {%Data rozpoczęcia pracy%}–{%Data zakończenia pracy%}</p>${sig("Podpis odręczny pracownika")}` } },
    { kind: "wypowiedzenie", title: "Wypowiedzenie", isBase: true, scope: "all", body: { pl: `<p>Wypowiadam umowę z dnia {%Data zawarcia umowy%} ze skutkiem {%Data zakończenia pracy%}</p>${sig("Podpis odręczny pracownika")}` } },
  ]);
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [kl] = await db.insert(companiesTable).values({ name: "Klinex" }).returning();
  const [a] = await db.insert(factoriesTable).values({ name: "AGRAM", companyId: es!.id }).returning();
  const [b] = await db.insert(factoriesTable).values({ name: "SUSHI", companyId: kl!.id }).returning();
  const [c] = await db.insert(factoriesTable).values({ name: "INPOST", companyId: es!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Ivan Petrenko", firstName: "Ivan", lastName: "Petrenko", factoryId: a!.id, companyId: es!.id, isActive: true } as any).returning();
  await db.insert(workerFactoriesTable).values([
    { workerId: w!.id, factoryId: b!.id, companyId: kl!.id, validFrom: addDaysStr(today, -100) },
    { workerId: w!.id, factoryId: c!.id, companyId: es!.id, validFrom: addDaysStr(today, -100) },
  ] as any);
  const from = addDaysStr(today, -100), to = addDaysStr(today, 200);
  const [ca] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: a!.id, companyId: es!.id, status: "signed", dateFrom: from, dateTo: to, data: {} }).returning();
  const [cb] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: b!.id, companyId: kl!.id, status: "worker_signed", dateFrom: from, dateTo: to, data: {} }).returning();
  const [cs] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: a!.id, companyId: es!.id, status: "sent", dateFrom: from, dateTo: to, data: {} }).returning();
  return { es: es!, kl: kl!, a: a!, b: b!, c: c!, w: w!, ca: ca!, cb: cb!, cs: cs! };
}
const waitTasks = async (pred: (t: typeof tasksTable.$inferSelect) => boolean, n: number) => {
  for (let i = 0; i < 80; i++) { if ((await db.select().from(tasksTable)).filter(pred).length >= n) return; await new Promise(r => setTimeout(r, 250)); }
};

test("превʼю: документи й причини по кожній умові; фабрика без умови; без права на документи умову «лише працівник» не вибрати", opts, async () => {
  const s = await seed();
  await seedRole("lifecycle_only", ["workerLifecycle"], ["/workers"]);
  const { cookie } = await seedAdmin({ role: "lifecycle_only" });
  const r = await request(app).get(`/api/workers/${s.w.id}/end-work?date=${today}`).set("Cookie", cookie);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const f = (id: number) => r.body.factories.find((x: any) => x.factoryId === id);
  assert.equal(f(s.a.id).primary, true); assert.equal(f(s.a.id).unsigned, 1, "непідписана умова лишається — попередження");
  const ca = f(s.a.id).contracts.find((c: any) => c.id === s.ca.id);
  assert.deepEqual([ca.selectable, ca.wypowiedzenie, ca.zaswiadczenie], [true, true, true]);
  const cs = f(s.a.id).contracts.find((c: any) => c.id === s.cs.id);
  assert.equal(cs.selectable, false); assert.ok(cs.notes.includes("notSignedByWorker"));
  const cb = f(s.b.id).contracts[0];
  assert.equal(cb.selectable, false); assert.ok(cb.notes.includes("needsCompanySign") && cb.notes.includes("noSignPermission"));
  assert.equal(f(s.c.id).noContract, true);
  const post = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H).send({ date: today, contractIds: [s.cb.id] });
  assert.equal(post.status, 403, "підпис фірми — лише з правом на документи");
});

test("закрито все сьогодні: фірма дописує підпис, wypowiedzenie на кожну умову, людину звільнено; нотатка в журналі", opts, async () => {
  const s = await seed();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const r = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H)
    .send({ date: today, by: "worker", contractIds: [s.ca.id, s.cb.id], factoryIds: [s.c.id], note: "переїхав" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.errors, []); assert.equal(r.body.whole, true); assert.equal(r.body.firedNow, true);
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, false);
  const cs = await db.select().from(contractsTable).where(eq(contractsTable.workerId, s.w.id));
  const cb = cs.find(c => c.id === s.cb.id)!;
  assert.equal(cb.status, "signed", "умова «лише працівник» — тепер підписана обома"); assert.equal(cb.dateTo, today);
  assert.ok((cb.data as any)._closedByFire, "закрито звільненням — «звільнили помилково» поверне кінець");
  assert.ok(r.body.contracts.every((c: any) => c.wypowiedzenieDocId), JSON.stringify(r.body.contracts));
  assert.equal(r.body.contracts.find((c: any) => c.id === s.cb.id).signedNow, true);
  const notes = await db.select().from(workerChangesTable).where(eq(workerChangesTable.workerId, s.w.id));
  assert.ok(notes.some(n => n.field === "fireNote" && n.newValue === "переїхав"));
  await waitTasks(t => t.source === "auto:termination_doc" && (t.autoParams as any)?.docKind === "zaswiadczenie", 2);
  const docs = (await db.select().from(tasksTable)).filter(t => t.source === "auto:termination_doc");
  assert.equal(docs.filter(t => (t.autoParams as any).docKind === "wypowiedzenie").length, 2, "wypowiedzenie не дублюється ланцюжком звільнення");
  assert.equal(docs.filter(t => (t.autoParams as any).docKind === "zaswiadczenie").length, 2);
});

test("закрито одну фабрику сьогодні: робота на ній закінчена, людина активна на решті; без вибору всіх «не приступив» — 400", opts, async () => {
  const s = await seed();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const bad = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H).send({ date: today, contractIds: [s.ca.id], notStarted: true, note: "x" });
  assert.equal(bad.status, 400);
  const r = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H).send({ date: today, contractIds: [s.ca.id] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.whole, false); assert.deepEqual(r.body.factories, [{ factoryId: s.a.id, endedNow: true }]);
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, true); assert.notEqual(w!.factoryId, s.a.id, "основною стала інша фабрика");
  const [ca] = await db.select().from(contractsTable).where(eq(contractsTable.id, s.ca.id));
  assert.equal(ca!.dateTo, today); assert.equal(ca!.terminationDate, today);
  const [cb] = await db.select().from(contractsTable).where(eq(contractsTable.id, s.cb.id));
  assert.equal(cb!.status, "worker_signed", "чужу умову не чіпали");
});

test("майбутня дата для всього: план у профілі й на умовах; крон закриває все одним звільненням", opts, async () => {
  const s = await seed();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const d = addDaysStr(today, 5);
  // друга підписана умова на тій самій фабриці — крон не має закрити її окремо «лише умовою»
  const [ca2] = await db.insert(contractsTable).values({ workerId: s.w.id, factoryId: s.a.id, companyId: s.kl.id, status: "signed", dateFrom: addDaysStr(today, -10), dateTo: addDaysStr(today, 100), data: {} }).returning();
  const r = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H)
    .send({ date: d, contractIds: [s.ca.id, ca2!.id, s.cb.id], factoryIds: [s.c.id] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.planned, true); assert.equal(r.body.firedNow, false);
  let [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, true); assert.equal(w!.terminationDate, d); assert.equal(w!.terminationFactoryId, null);
  // повтор з іншою датою — слот зайнятий: 409, нічого не міняється
  const again = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H).send({ date: addDaysStr(today, 3), factoryIds: [s.c.id] });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  await applyDueContractTerminations(d);
  await fireDueTerminations(d);
  [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, false);
  const cs = await db.select().from(contractsTable).where(eq(contractsTable.workerId, s.w.id));
  for (const id of [s.ca.id, ca2!.id, s.cb.id]) {
    const c = cs.find(x => x.id === id)!;
    assert.equal(c.dateTo, d); assert.ok((c.data as any)._closedByFire, `#${id} закрито звільненням`);
  }
});

test("задача «кінець умови» → «Звільнити» закінчує лише фабрику цієї умови, людина лишається на іншій", opts, async () => {
  const s = await seed();
  const { adminId } = await seedAdmin({ role: "owner", isMain: true });
  const end = addDaysStr(today, -2);
  // умова на SUSHI (додаткова фабрика) скінчилась позавчора й не продовжена
  await db.update(contractsTable).set({ status: "signed", dateTo: end }).where(eq(contractsTable.id, s.cb.id));
  await runAutoTasks(today);
  const [task] = (await db.select().from(tasksTable)).filter(t => t.source === "auto:contract_end" && t.contractId === s.cb.id);
  assert.ok(task, "задача-рішення є");
  const msg = await runTaskAction(task!, "fire_at_end", { adminId, name: "Main" });
  assert.match(msg, /інших фабриках/);
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, true, "не звільнено цілком");
  const [wf] = await db.select().from(workerFactoriesTable).where(eq(workerFactoriesTable.factoryId, s.b.id));
  assert.equal(wf!.validTo, end, "SUSHI закінчено датою кінця умови");
});

test("умова, що й так закінчується в день звільнення, при іншій живій умові на фабриці: zaświadczenie без wypowiedzenia, фабрика лишається", opts, async () => {
  const s = await seed();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  await db.update(contractsTable).set({ dateTo: today }).where(eq(contractsTable.id, s.ca.id));
  await db.insert(contractsTable).values({ workerId: s.w.id, factoryId: s.a.id, companyId: s.es.id, status: "signed", dateFrom: addDaysStr(today, -10), dateTo: addDaysStr(today, 100), data: {} });
  const r = await request(app).post(`/api/workers/${s.w.id}/end-work`).set("Cookie", cookie).set(H).send({ date: today, contractIds: [s.ca.id] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.errors, []); assert.equal(r.body.whole, false); assert.deepEqual(r.body.factories, []);
  await waitTasks(t => t.source === "auto:termination_doc" && (t.autoParams as any)?.forContractId === s.ca.id && t.contractId != null, 1);
  const docs = (await db.select().from(tasksTable)).filter(t => t.source === "auto:termination_doc");
  assert.deepEqual(docs.map(t => [(t.autoParams as any).forContractId, (t.autoParams as any).docKind]), [[s.ca.id, "zaswiadczenie"]], "лише zaświadczenie на цю умову");
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(w!.isActive, true); assert.equal(w!.factoryId, s.a.id, "фабрика лишається основною");
  const [ca] = await db.select().from(contractsTable).where(eq(contractsTable.id, s.ca.id));
  assert.equal((ca!.data as any)._endedAtFactory, today, "маркер кінця — нічне «кінець умови» не питає вдруге");
  assert.equal((await db.select().from(tasksTable)).filter(t => t.source === "auto:termination_zus").length, 0, "з ES людина працює далі за другою умовою — ZWUA не потрібна");
});

test("«не приступив»: умова, що ще не почалась, не заважає звільнити з усіх — її анульовано", opts, async () => {
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [a] = await db.insert(factoriesTable).values({ name: "AGRAM", companyId: es!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Olha Nova", firstName: "Olha", lastName: "Nova", factoryId: a!.id, companyId: es!.id, isActive: true } as any).returning();
  const [c] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: a!.id, companyId: es!.id, status: "signed", dateFrom: addDaysStr(today, 3), dateTo: addDaysStr(today, 200), data: {} }).returning();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const pv = await request(app).get(`/api/workers/${w!.id}/end-work?date=${today}`).set("Cookie", cookie);
  assert.ok(pv.body.factories[0].contracts[0].notes.includes("startsLater"));
  const r = await request(app).post(`/api/workers/${w!.id}/end-work`).set("Cookie", cookie).set(H).send({ date: today, contractIds: [], notStarted: true, note: "не вийшов" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.whole, true); assert.equal(r.body.firedNow, true);
  const [after] = await db.select().from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after!.isActive, false);
  const [ca] = await db.select().from(contractsTable).where(eq(contractsTable.id, c!.id));
  assert.equal(ca!.status, "cancelled");
});

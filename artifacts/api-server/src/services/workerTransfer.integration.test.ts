// «Перевести на іншу фабрику» (зголошення #58/#63/#55, 04.12.2026) — services/workerTransfer.ts:
//  • одразу: стара фабрика закінчується днем раніше (умова закрита датою, нерозісланий графік — геть),
//    нова стає основною, фірма — за новою; у межах фірми ZWUA НЕ створюється, зі зміною фірми — так;
//  • планово (дата в майбутньому): людина лишається на старій, нова — додатковою з дати, виповідзення по
//    фабриці в останній день; крон завершує переведення з тими самими правилами (маркер — журнал `transfer`);
//  • скоуп-адмін — лише між фабриками свого доступу; уже чинна фабрика / мультифірмова без фірми — 400.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import {
  app, hasTestDb, resetDb, closeDb, seedAdmin, seedRole, db,
  workersTable, factoriesTable, companiesTable, contractsTable, tasksTable, workerChangesTable, scheduleWeeksTable, scheduleEntriesTable, adminsTable,
} from "../test/harness.ts";
import { workerFactoriesTable } from "@workspace/db";
import { fireDueTerminations } from "./workerFire.ts";
import { ensureAutoRules } from "./taskAutoRules.ts";
import { addDaysStr } from "../lib/dates.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const H = { "X-Requested-With": "grafik" };
const mondayOf = (d: string) => { const x = new Date(`${d}T12:00:00Z`); const wd = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - wd); return x.toISOString().slice(0, 10); };
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const dayOf = (d: string) => DAYS[((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7)]!;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

beforeEach(async () => { if (hasTestDb) { await resetDb(); await ensureAutoRules(); } });
after(async () => { if (hasTestDb) await closeDb(); });

async function seed() {
  const owner = await seedAdmin({ role: "owner", name: "Main", isMain: true });
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [eso] = await db.insert(companiesTable).values({ name: "ESO" }).returning();
  const [a] = await db.insert(factoriesTable).values({ name: "AGRAM", companyId: es!.id, shiftCount: 2 }).returning();
  const [b] = await db.insert(factoriesTable).values({ name: "LST", companyId: es!.id, shiftCount: 2 }).returning();
  const [c] = await db.insert(factoriesTable).values({ name: "ANDROS", companyId: eso!.id, shiftCount: 2 }).returning();
  const [m] = await db.insert(factoriesTable).values({ name: "SUSHI", companyId: es!.id, multiFirm: true, shiftCount: 2 }).returning();
  const mk = async (fullName: string) => {
    const [w] = await db.insert(workersTable).values({ fullName, factoryId: a!.id, companyId: es!.id, isActive: true } as any).returning();
    const [ct] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: a!.id, companyId: es!.id, status: "signed", dateFrom: addDaysStr(today, -100), dateTo: addDaysStr(today, 60), data: {} }).returning();
    return { w: w!, ct: ct! };
  };
  return { owner, es: es!, eso: eso!, a: a!, b: b!, c: c!, m: m!, mk };
}
const zwua = (workerId: number) => db.select().from(tasksTable).where(and(eq(tasksTable.workerId, workerId), eq(tasksTable.source, "auto:termination_zus")));
const worker = async (id: number) => (await db.select().from(workersTable).where(eq(workersTable.id, id)))[0]!;
const transfer = (cookie: string, id: number, body: Record<string, unknown>) => request(app).post(`/api/workers/${id}/transfer`).set("Cookie", cookie).set(H).send(body);

test("одразу: у межах фірми — нова основна, умова закрита, графік прибрано, ZWUA нема; зі зміною фірми — ZWUA є", opts, async () => {
  const { owner, es, eso, a, b, c, mk } = await seed();
  const x = await mk("Same Firm"), y = await mk("Other Firm");
  const d = addDaysStr(today, 2);
  const [wk] = await db.insert(scheduleWeeksTable).values({ weekStart: mondayOf(d), status: "draft" }).returning();
  await db.insert(scheduleEntriesTable).values({ weekId: wk!.id, workerId: x.w.id, factoryId: a.id, dayOfWeek: dayOf(d), shift: "1", status: "scheduled" });
  const lastDay = addDaysStr(today, -1);

  const r = await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: b.id, date: today });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.transfer.planned, r.body.transfer.lastDay, r.body.transfer.toFactoryId, r.body.transfer.companyId, r.body.transfer.closedContracts, r.body.transfer.removedEntries], [false, lastDay, b.id, es.id, 1, 1]);
  let w = await worker(x.w.id);
  assert.deepEqual([w.isActive, w.factoryId, w.companyId], [true, b.id, es.id]);
  assert.equal(String((await db.select().from(contractsTable).where(eq(contractsTable.id, x.ct.id)))[0]!.dateTo), lastDay);
  assert.equal((await db.select().from(workerFactoriesTable).where(eq(workerFactoriesTable.workerId, x.w.id))).length, 0, "нова фабрика стала основною — рядок додаткової прибрано");
  const j = (await db.select().from(workerChangesTable).where(eq(workerChangesTable.workerId, x.w.id))).map(c => `${c.field}:${c.oldValue ?? ""}>${c.newValue ?? ""}`);
  for (const k of [`transfer:${a.id}>${b.id}`, `factoryId:${a.id}>${b.id}`, `factoryAdded:>${b.id}`, `factoryEnded:${a.id}>${lastDay}`]) assert.ok(j.includes(k), `журнал ${k}: ${j.join(" | ")}`);

  const r2 = await transfer(owner.cookie, y.w.id, { fromFactoryId: a.id, toFactoryId: c.id, date: today });
  assert.equal(r2.status, 200, r2.text);
  w = await worker(y.w.id);
  assert.deepEqual([w.factoryId, w.companyId], [c.id, eso.id]);
  await wait(900); // ланцюжок закінчення фабрики (ZWUA / документи) — після відповіді
  assert.equal((await zwua(x.w.id)).length, 0, "та сама фірма — ZWUA не потрібна");
  const z = await zwua(y.w.id);
  assert.equal(z.length, 1, "інша фірма — виреєструвати зі старої");
  assert.equal((z[0]!.autoParams as any).companyId, es.id);
});

test("планово: до дати людина на старій фабриці; крон у останній день завершує — нова основна, без ZWUA", opts, async () => {
  const { owner, es, a, b, c, mk } = await seed();
  const x = await mk("Planned One");
  const date = addDaysStr(today, 5), lastDay = addDaysStr(today, 4);
  const r = await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: b.id, date });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.transfer.planned, true);
  let w = await worker(x.w.id);
  assert.deepEqual([w.factoryId, String(w.terminationDate), w.terminationFactoryId], [a.id, lastDay, a.id]);
  const [wf] = await db.select().from(workerFactoriesTable).where(eq(workerFactoriesTable.workerId, x.w.id));
  assert.deepEqual([wf?.factoryId, String(wf?.validFrom)], [b.id, date]);
  assert.equal(await fireDueTerminations(today), 0);
  // повторне переведення на ту саму фабрику — вже є
  assert.equal((await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: b.id, date })).status, 400);
  // друге планове переведення з тієї ж фабрики, поки перше не знято, — відмова, і нічого не додано
  const again = await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: c.id, date: addDaysStr(today, 9) });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /заплановане/);
  assert.deepEqual((await db.select().from(workerFactoriesTable).where(eq(workerFactoriesTable.workerId, x.w.id))).map(r => r.factoryId), [b.id]);

  assert.equal(await fireDueTerminations(lastDay), 1);
  w = await worker(x.w.id);
  assert.deepEqual([w.isActive, w.factoryId, w.companyId, w.terminationDate, w.terminationFactoryId], [true, b.id, es.id, null, null]);
  assert.equal(String((await db.select().from(contractsTable).where(eq(contractsTable.id, x.ct.id)))[0]!.dateTo), lastDay);
  await wait(900);
  assert.equal((await zwua(x.w.id)).length, 0);
});

test("перевірки: мультифірмова без фірми, та сама фабрика, не своя фабрика, скоуп-адмін поза доступом", opts, async () => {
  const { owner, eso, a, b, c, m, mk } = await seed();
  const x = await mk("Checks One");
  assert.equal((await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: a.id, date: today })).status, 400);
  assert.equal((await transfer(owner.cookie, x.w.id, { fromFactoryId: b.id, toFactoryId: c.id, date: today })).status, 400, "з фабрики, де людина не працює");
  assert.equal((await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: m.id, date: today })).status, 400, "мультифірмова — потрібна фірма");
  assert.equal((await transfer(owner.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: b.id, date: "2026-13-40" })).status, 400);

  await seedRole("office_manager", ["viewWorkers", "workerLifecycle"], ["/workers"]);
  const om = await seedAdmin({ role: "office_manager", name: "OM" });
  await db.update(adminsTable).set({ scopeFactoryIds: [a.id, b.id] }).where(eq(adminsTable.id, om.adminId));
  assert.equal((await transfer(om.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: c.id, date: today })).status, 403, "нова фабрика поза скоупом");

  // мультифірмова з фірмою: роботодавець — вибрана фірма
  const r = await transfer(om.cookie, x.w.id, { fromFactoryId: a.id, toFactoryId: b.id, date: today });
  assert.equal(r.status, 200, r.text);
  const y = await mk("Multi Firm");
  const r2 = await transfer(owner.cookie, y.w.id, { fromFactoryId: a.id, toFactoryId: m.id, companyId: eso.id, date: today });
  assert.equal(r2.status, 200, r2.text);
  const w = await worker(y.w.id);
  assert.deepEqual([w.factoryId, w.companyId], [m.id, eso.id]);
});

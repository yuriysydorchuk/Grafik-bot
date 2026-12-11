// Анулювання дозволу на працю після звільнення (08.12.2026) — services/permitEnd.ts:
//  • звільнення ставить задачу на КОЖЕН чинний oświadczenie / zezwolenie na pracę виконавцю правила;
//  • прострочений документ, інший тип і справа без рішення задачі не дають;
//  • нічний синк задачу не закриває; «звільнили помилково» скасовує, нове звільнення ставить знову;
//  • виконану задачу (документ анульовано) повторно не просимо;
//  • вихід з однієї фірми — лише документи цієї фірми.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, factoriesTable, companiesTable, contractsTable, tasksTable } from "../test/harness.ts";
import { documentTypesTable, workerDocumentsTable, taskAutoRulesTable } from "@workspace/db";
import { ensureAutoRules, runAutoTasks } from "./taskAutoRules.ts";
import { startPermitEndTasks, refreshPermitEndTasks } from "./permitEnd.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" };
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const year = Number(today.slice(0, 4));
beforeEach(async () => { if (hasTestDb) { await resetDb(); await ensureAutoRules(); } });
after(async () => { if (hasTestDb) await closeDb(); });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const permitTasks = async (workerId: number) => (await db.select().from(tasksTable).where(eq(tasksTable.workerId, workerId))).filter(t => t.source === "auto:permit_end").sort((a, b) => a.id - b.id);

async function seed() {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const anton = await seedAdmin({ role: "scheduler" });
  await db.update(taskAutoRulesTable).set({ fallbackAdminId: anton.adminId }).where(eq(taskAutoRulesTable.code, "permit_end"));
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [kl] = await db.insert(companiesTable).values({ name: "Klinex" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: es!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Jan Testowy", factoryId: fa!.id, companyId: es!.id, isActive: true } as any).returning();
  await db.insert(contractsTable).values({ workerId: w!.id, factoryId: fa!.id, companyId: es!.id, status: "signed", dateFrom: `${year}-01-01`, dateTo: `${year}-12-31`, data: { imported: true } });
  const ty = async (code: string, name: string) => (await db.insert(documentTypesTable).values({ code, name, required: false, hasExpiry: true }).returning())[0]!;
  const osw = await ty("oswiadczenie", "Oświadczenie o powierzeniu wykonywania pracy");
  const zez = await ty("zezwolenie_a", "Zezwolenie na pracę typ A");
  const trc = await ty("trc", "Karta pobytu");
  const doc = async (docTypeId: number, extra: Record<string, unknown> = {}) =>
    (await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId, title: "x", status: "present", expiresAt: `${year + 1}-06-30`, employerCompanyId: es!.id, ...extra } as any).returning())[0]!;
  return { owner, anton, es: es!, kl: kl!, fa: fa!, w: w!, osw, zez, trc, doc };
}

test("звільнення: задача на кожен чинний дозвіл виконавцю правила; живе після нічного синку; помилкове звільнення скасовує", opts, async () => {
  const s = await seed();
  const a = await s.doc(s.osw.id, { number: "PUP/1" });
  const b = await s.doc(s.zez.id);
  await s.doc(s.osw.id, { expiresAt: `${year - 1}-12-31` });           // прострочений
  await s.doc(s.trc.id);                                                 // не дозвіл на працю
  await s.doc(s.zez.id, { caseStatus: "submitted" });                    // справа без рішення
  const r = await request(app).post(`/api/workers/${s.w.id}/fire`).set("Cookie", s.owner.cookie).set(H).send({ date: today });
  assert.equal(r.status, 200, r.text);
  await wait(900);
  let ts = await permitTasks(s.w.id);
  assert.deepEqual(ts.map(t => t.documentId).sort(), [a.id, b.id].sort());
  const ta = ts.find(t => t.documentId === a.id)!;
  assert.deepEqual([ta.status, ta.assigneeAdminId, String(ta.dueAt).slice(0, 10), ta.title], ["open", s.anton.adminId, today, "Анулювати oświadczenie (ES): Jan Testowy"]);
  assert.match(ta.description ?? "", /Документ: Oświadczenie o powierzeniu wykonywania pracy № PUP\/1/);
  assert.equal((ta.checklist as unknown[]).length, 2);

  await runAutoTasks();
  ts = await permitTasks(s.w.id);
  assert.deepEqual(ts.map(t => t.status), ["open", "open"], "нічний синк не закриває — лише офіс вручну");

  const back = await request(app).post(`/api/workers/${s.w.id}/restore`).set("Cookie", s.owner.cookie).set(H).send({ mistaken: true });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual((await permitTasks(s.w.id)).map(t => t.status), ["cancelled", "cancelled"]);

  // повернутому (активному) задач не ставимо — захист від гонки з «звільнили помилково»
  const [act] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(await startPermitEndTasks(act!, today, s.owner.adminId), 0);
  // справжнє звільнення після помилкового — задачі знову
  await db.update(workersTable).set({ isActive: false } as any).where(eq(workersTable.id, s.w.id));
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(await startPermitEndTasks(w!, today, s.owner.adminId), 2);
  // анульований документ (задача виконана) повторно не просимо
  const open = (await permitTasks(s.w.id)).filter(t => t.status === "open");
  await db.update(tasksTable).set({ status: "done" }).where(eq(tasksTable.id, open[0]!.id));
  assert.equal(await startPermitEndTasks(w!, today, s.owner.adminId), 0);
});

test("вихід з однієї фірми: лише документи цієї фірми (і без фірми — з попередженням)", opts, async () => {
  const s = await seed();
  const mine = await s.doc(s.osw.id);
  await s.doc(s.osw.id, { employerCompanyId: s.kl.id });
  const noCo = await s.doc(s.zez.id, { employerCompanyId: null });
  assert.equal(await startPermitEndTasks(s.w, today, s.owner.adminId, { companyIds: [], factoryEnd: true }), 0, "з жодної фірми не пішов");
  assert.equal(await startPermitEndTasks(s.w, today, s.owner.adminId, { companyIds: [s.es.id], factoryEnd: true }), 2);
  const ts = await permitTasks(s.w.id);
  assert.deepEqual(ts.map(t => t.documentId).sort(), [mine.id, noCo.id].sort());
  assert.match(ts.find(t => t.documentId === noCo.id)!.description ?? "", /⚠ У документі не вказано фірму/);
  // правило вимкнено — задач нема
  await db.delete(tasksTable).where(eq(tasksTable.workerId, s.w.id));
  await db.update(taskAutoRulesTable).set({ enabled: false }).where(eq(taskAutoRulesTable.code, "permit_end"));
  assert.equal(await startPermitEndTasks(s.w, today, s.owner.adminId), 0);
});

test("зміна статусу документа задачу не закриває; виправлена дата звільнення — новий строк і задача на документ, чинний за новою датою", opts, async () => {
  const s = await seed();
  const a = await s.doc(s.osw.id);
  const late = await s.doc(s.zez.id, { expiresAt: `${year - 1}-12-15` }); // чинний лише до середини грудня минулого року
  await db.update(workersTable).set({ isActive: false, firedAt: new Date() } as any).where(eq(workersTable.id, s.w.id));
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, s.w.id));
  assert.equal(await startPermitEndTasks(w!, today, s.owner.adminId), 1);
  await db.update(workerDocumentsTable).set({ status: "expired" }).where(eq(workerDocumentsTable.id, a.id));
  await runAutoTasks();
  assert.deepEqual((await permitTasks(s.w.id)).map(t => t.status), ["open"], "офіс змінив статус документа — задача лишається");

  const earlier = `${year - 1}-12-01`;
  await refreshPermitEndTasks(s.w.id, earlier);
  const ts = await permitTasks(s.w.id);
  assert.deepEqual(ts.map(t => t.documentId), [a.id, late.id], "за новою датою чинний і другий документ");
  assert.equal(String(ts[0]!.dueAt).slice(0, 10), today, "дата в минулому — строк сьогодні");
  assert.match(ts[0]!.description ?? "", new RegExp(`Дата звільнення: 01\\.12\\.${year - 1}`));
});

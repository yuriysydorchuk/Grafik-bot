// Звільнення «не приступив до роботи» (зголошення #50, 04.12.2026) — services/workerFire.ts:
//  • нотатка обовʼязкова; підтверджена робота (явка) — відмова;
//  • живі умови цього найму АНУЛЮЮТЬСЯ (cancelled + маркери), задачі «зголосити до ZUS» скасовуються,
//    ZWUA-задачі нема, доки людину не зголошено; уже зголошений — лише ZWUA;
//  • нотатка — у журналі (`fireNote`); «звільнили помилково» повертає умовам попередній статус.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import {
  app, hasTestDb, resetDb, closeDb, seedAdmin, db,
  workersTable, factoriesTable, companiesTable, contractsTable, workerChangesTable, tasksTable, scheduleWeeksTable, scheduleEntriesTable,
} from "../test/harness.ts";
import { documentTypesTable, workerDocumentsTable } from "@workspace/db";
import { ensureAutoRules } from "./taskAutoRules.ts";
import { createTask } from "./tasks.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" };
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
beforeEach(async () => { if (hasTestDb) { await resetDb(); await ensureAutoRules(); } });
after(async () => { if (hasTestDb) await closeDb(); });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const fire = (cookie: string, id: number, body: Record<string, unknown>) => request(app).post(`/api/workers/${id}/fire`).set("Cookie", cookie).set(H).send(body);

async function seed() {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const mk = async (fullName: string) => {
    const [w] = await db.insert(workersTable).values({ fullName, factoryId: fa!.id, companyId: co!.id, isActive: true } as any).returning();
    const [signed] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: fa!.id, companyId: co!.id, status: "signed", dateFrom: today, dateTo: `${today.slice(0, 4)}-12-31`, data: { keep: "x", imported: true } }).returning(); // imported — умова рахується як umowa (hireRegistration.umowaContracts)
    const [sent] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: null, companyId: co!.id, status: "sent", data: {} }).returning();
    return { w: w!, signed: signed!, sent: sent! };
  };
  return { owner, co: co!, fa: fa!, mk };
}

test("не приступив: умови анульовано, задача зголошення скасована, документів і ZWUA нема; нотатка в журналі; помилкове — назад", opts, async () => {
  const { owner, fa, mk } = await seed();
  const a = await mk("Nie Przyszedl");
  await createTask({ kind: "task", title: "Зголосити нового працівника", assigneeAdminId: owner.adminId, workerId: a.w.id, factoryId: fa.id, source: "auto:hire_zus", sourceKey: `hire:${a.w.id}:1` } as any, owner.adminId);

  assert.equal((await fire(owner.cookie, a.w.id, { date: today, notStarted: true })).status, 400, "без нотатки — відмова");
  const r = await fire(owner.cookie, a.w.id, { date: today, notStarted: true, note: "не вийшов на першу зміну" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.notStarted, r.body.annulledContracts, r.body.cancelledHireTasks, r.body.zwuaNeeded], [true, 2, 1, false]);
  const cs = await db.select().from(contractsTable).where(eq(contractsTable.workerId, a.w.id));
  for (const c of cs) assert.equal(c.status, "cancelled");
  const sg = cs.find(c => c.id === a.signed.id)!;
  assert.deepEqual([(sg.data as any)._annulledNotStarted, (sg.data as any)._statusBeforeAnnul, (sg.data as any).keep], [today, "signed", "x"]);
  assert.equal(String(sg.dateTo), `${today.slice(0, 4)}-12-31`, "умова анульована, а не закрита датою");
  const w = (await db.select().from(workersTable).where(eq(workersTable.id, a.w.id)))[0]!;
  assert.deepEqual([w.isActive, w.status, w.firstWorkDate], [false, "fired", null]);
  const note = (await db.select().from(workerChangesTable).where(and(eq(workerChangesTable.workerId, a.w.id), eq(workerChangesTable.field, "fireNote"))))[0]!;
  assert.deepEqual([note.oldValue, note.newValue], ["notStarted", "не вийшов на першу зміну"]);
  await wait(700);
  const tasks = await db.select().from(tasksTable).where(eq(tasksTable.workerId, a.w.id));
  assert.equal(tasks.find(t => t.source === "auto:hire_zus")!.status, "cancelled");
  assert.equal(tasks.filter(t => t.source === "auto:termination_zus" || t.source === "auto:termination_doc").length, 0, "ні ZWUA, ні документів звільнення");

  // звільнили помилково → умови повертають попередній статус
  const back = await request(app).post(`/api/workers/${a.w.id}/restore`).set("Cookie", owner.cookie).set(H).send({ mistaken: true });
  assert.equal(back.status, 200, back.text);
  const after = await db.select().from(contractsTable).where(eq(contractsTable.workerId, a.w.id));
  assert.deepEqual(after.sort((x, y) => x.id - y.id).map(c => c.status), ["signed", "sent"]);
  // скасована задача зголошення повертається разом з підписаною умовою (ревʼю agy 04.12.2026)
  const hire = (await db.select().from(tasksTable).where(eq(tasksTable.workerId, a.w.id))).filter(t => t.source === "auto:hire_zus");
  assert.ok(hire.some(t => t.status === "open"), `після помилкового звільнення є відкрита задача зголошення: ${hire.map(t => t.status).join(",")}`);
});

test("не приступив: є явка — відмова; уже зголошений до ZUS — лише задача ZWUA з позначкою", opts, async () => {
  const { owner, co, fa, mk } = await seed();
  const worked = await mk("Byl Raz");
  const [wk] = await db.insert(scheduleWeeksTable).values({ weekStart: "2026-11-02", status: "approved" }).returning();
  await db.insert(scheduleEntriesTable).values({ weekId: wk!.id, workerId: worked.w.id, factoryId: fa.id, dayOfWeek: "tue", shift: "1", status: "present" });
  const bad = await fire(owner.cookie, worked.w.id, { date: today, notStarted: true, note: "помилка" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /підтверджена робота/);
  assert.equal((await db.select().from(workersTable).where(eq(workersTable.id, worked.w.id)))[0]!.isActive, true, "відмова нічого не змінює");

  const reg = await mk("Zgloszony Juz");
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();
  await db.insert(workerDocumentsTable).values({ workerId: reg.w.id, docTypeId: zua!.id, title: "ZUS ZUA", status: "present", issuedAt: today, employerCompanyId: co.id } as any);
  const r = await fire(owner.cookie, reg.w.id, { date: today, notStarted: true, note: "передумав" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.zwuaNeeded, true);
  await wait(500);
  const z = (await db.select().from(tasksTable).where(eq(tasksTable.workerId, reg.w.id))).filter(t => t.source === "auto:termination_zus");
  assert.equal(z.length, 1);
  assert.equal((z[0]!.autoParams as any).notStarted, true);
  assert.match(z[0]!.description ?? "", /Не приступив до роботи/);
});

// Ревʼю codex/agy 04.12.2026: для ПОВЕРНЕНОГО працівника (є журнал restored) умова «згенеровано після
// повернення» йшла сирим «… or …» без дужок і розривала весь WHERE — анулювались би умови ІНШИХ людей.
test("не приступив після повернення: анулюється лише умова цього найму; умови інших працівників і попередній найм — цілі; нічний синк ZWUA не просить", opts, async () => {
  const { owner, co, fa, mk } = await seed();
  const other = await mk("Inny Pracownik");
  await db.update(contractsTable).set({ generatedAt: new Date() }).where(eq(contractsTable.workerId, other.w.id));
  const back = await mk("Wrocil Potem");
  const floor = new Date(Date.now() - 10 * 86400000).toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  await db.insert(workerChangesTable).values({ workerId: back.w.id, field: "restored", oldValue: null, newValue: "1", effectiveDate: floor, adminId: owner.adminId });
  // умова попереднього найму (згенерована до повернення, безстрокова) і умова цього найму
  const [old] = await db.insert(contractsTable).values({ workerId: back.w.id, factoryId: fa.id, companyId: co.id, status: "signed", dateFrom: "2026-01-01", dateTo: null, generatedAt: new Date(Date.now() - 200 * 86400000), data: {} }).returning();
  await db.update(contractsTable).set({ generatedAt: new Date() }).where(eq(contractsTable.id, back.signed.id));
  await db.update(contractsTable).set({ generatedAt: new Date() }).where(eq(contractsTable.id, back.sent.id));

  const r = await fire(owner.cookie, back.w.id, { date: today, notStarted: true, note: "не вийшов після повернення" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.annulledContracts, 2);
  const st = async (id: number) => (await db.select().from(contractsTable).where(eq(contractsTable.id, id)))[0]!.status;
  assert.deepEqual([await st(back.signed.id), await st(back.sent.id), await st(old!.id)], ["cancelled", "cancelled", "signed"]);
  assert.deepEqual([await st(other.signed.id), await st(other.sent.id)], ["signed", "sent"], "умови іншого працівника не зачеплено");

  const { collectCandidates } = await import("./taskAutoRules.ts");
  const cands = (await collectCandidates(today)).filter(c => c.rule === "termination_zus" && c.workerId === back.w.id);
  assert.equal(cands.length, 0, "не приступив і не зголошений — нічний синк ZWUA не створює");
});

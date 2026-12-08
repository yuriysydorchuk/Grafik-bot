// Задачі ZWUA по фірмі (08.12.2026, зголошення графікових): у стопці «ZWUA, ES» були люди фабрик інших фірм —
// задача ставилась на кожну фірму з будь-якою підписаною умовою, навіть якщо та скінчилась місяці тому.
//  • звільнення ставить задачу лише на фірму, умова з якою дожила до дати звільнення (lib/zwuaCompanies.ts);
//  • нічний синк прибирає вже створені хибні задачі по фірмі й не ставить загальну zwua:<w> поруч із задачами по фірмі.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, seedAdmin, db,
  workersTable, factoriesTable, companiesTable, contractsTable, tasksTable,
} from "../test/harness.ts";
import { fireWorker } from "./workerFire.ts";
import { loadFiringCompanies } from "./terminationFlow.ts";
import { warsawToday } from "./taskUtils.ts";
import { addDaysStr } from "../lib/dates.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

test("ZWUA по фірмі: стара умова з іншою фірмою задачі не дає; нічний синк прибирає хибну задачу й дубль", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const today = warsawToday();
  const fireDate = addDaysStr(today, -10);
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [klinex] = await db.insert(companiesTable).values({ name: "Klinex" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "PREMIUM FRUITS", companyId: klinex!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Stary Umow", factoryId: fa!.id, companyId: klinex!.id, isActive: true } as any).returning();
  // умова з ES скінчилась за три місяці до звільнення; умова з Klinex — чинна
  await db.insert(contractsTable).values([
    { workerId: w!.id, factoryId: null, companyId: es!.id, status: "signed", dateFrom: addDaysStr(fireDate, -140), dateTo: addDaysStr(fireDate, -90), data: { imported: true } },
    { workerId: w!.id, factoryId: fa!.id, companyId: klinex!.id, status: "signed", dateFrom: addDaysStr(fireDate, -60), dateTo: null, data: { imported: true } },
    // сталий пакет ES «до кінця року» умовою не є — фірму не додає
    { workerId: w!.id, factoryId: null, companyId: es!.id, status: "signed", dateFrom: addDaysStr(fireDate, -140), dateTo: null, data: { importedPackage: true } },
  ]);

  assert.equal((await fireWorker({ workerId: w!.id, date: fireDate, adminId: owner.adminId, source: "web" })).ok, true);
  await wait(600); // ланцюжок звільнення — після відповіді
  assert.deepEqual(await loadFiringCompanies(w!.id, fireDate), [klinex!.id]);
  const open = () => db.select().from(tasksTable).where(and(eq(tasksTable.workerId, w!.id), eq(tasksTable.source, "auto:termination_zus"), inArray(tasksTable.status, ["open", "in_progress"])));
  const created = await open();
  assert.equal(created.length, 1, "одна задача — лише на фірму чинної умови");
  assert.equal((created[0]!.autoParams as { companyId?: number }).companyId, klinex!.id);
  assert.match(created[0]!.title, /ZWUA, Klinex/);

  // стан до фіксу: задачі по фірмі на обидві фірми + загальна від нічного синку
  await db.update(tasksTable).set({ sourceKey: `zwua:${w!.id}:${klinex!.id}` }).where(eq(tasksTable.id, created[0]!.id));
  const mkTask = (sourceKey: string, title: string, autoParams: Record<string, unknown>) => db.insert(tasksTable).values({
    kind: "task", title, status: "open", priority: "high", dueAt: addDaysStr(fireDate, 7), workerId: w!.id, factoryId: fa!.id,
    source: "auto:termination_zus", sourceKey, autoParams, createdBy: owner.adminId,
  } as any);
  await mkTask(`zwua:${w!.id}:${es!.id}`, "Виреєструвати з ZUS (ZWUA, ES): Stary Umow", { fireDate, companyId: es!.id, docTypeCode: "zus_zwua" });
  await mkTask(`zwua:${w!.id}`, "Виреєструвати з ZUS (ZWUA): Stary Umow", { fireDate, docTypeCode: "zus_zwua" });

  const { collectCandidates } = await import("./taskAutoRules.ts");
  const keys = (await collectCandidates(today)).filter(c => c.rule === "termination_zus" && c.workerId === w!.id).map(c => c.sourceKey);
  assert.deepEqual(keys, [`zwua:${w!.id}:${klinex!.id}`], "лишається лише задача фірми чинної умови — хибна й загальна зникнуть як «причина зникла»");

  // офіс закрив задачу по фірмі вручну (напр. студент до 26 — виреєстрування не потрібне): загальна не повертається
  await db.update(tasksTable).set({ status: "done", completedAt: new Date() }).where(eq(tasksTable.sourceKey, `zwua:${w!.id}:${klinex!.id}`));
  const after = (await collectCandidates(today)).filter(c => c.rule === "termination_zus" && c.workerId === w!.id).map(c => c.sourceKey);
  assert.deepEqual(after, [], "задачі по фірмі цього звільнення закриті — загальну zwua:<w> синк не ставить і не оживляє");
});

test("ZWUA по фірмі: є лише хибна задача по фірмі — загальна лишається, людина не зостається без задачі", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const today = warsawToday();
  const fireDate = addDaysStr(today, -10);
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [klinex] = await db.insert(companiesTable).values({ name: "Klinex" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "PREMIUM FRUITS", companyId: klinex!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Tylko Ogolna", factoryId: fa!.id, companyId: klinex!.id, isActive: false, status: "fired", firedAt: new Date(`${fireDate}T12:00:00`) } as any).returning();
  await db.insert(contractsTable).values([
    { workerId: w!.id, factoryId: null, companyId: es!.id, status: "signed", dateFrom: addDaysStr(fireDate, -140), dateTo: addDaysStr(fireDate, -90), data: { imported: true } },
    { workerId: w!.id, factoryId: fa!.id, companyId: klinex!.id, status: "signed", dateFrom: addDaysStr(fireDate, -60), dateTo: fireDate, data: { imported: true } },
  ]);
  const mkTask = (sourceKey: string, autoParams: Record<string, unknown>) => db.insert(tasksTable).values({
    kind: "task", title: "Виреєструвати з ZUS (ZWUA): Tylko Ogolna", status: "open", priority: "high", dueAt: addDaysStr(fireDate, 7), workerId: w!.id, factoryId: fa!.id,
    source: "auto:termination_zus", sourceKey, autoParams, createdBy: owner.adminId,
  } as any);
  // загальна задача покриває фірму профілю (Klinex), задача по фірмі — лише на ES, з якою умова давно скінчилась
  await mkTask(`zwua:${w!.id}`, { fireDate, docTypeCode: "zus_zwua" });
  await mkTask(`zwua:${w!.id}:${es!.id}`, { fireDate, companyId: es!.id, docTypeCode: "zus_zwua" });
  const { collectCandidates } = await import("./taskAutoRules.ts");
  const keys = (await collectCandidates(today)).filter(c => c.rule === "termination_zus" && c.workerId === w!.id).map(c => c.sourceKey);
  assert.deepEqual(keys, [`zwua:${w!.id}`], "хибна задача ES зникає, загальна — єдина задача людини — лишається");
});

test("ZWUA по фірмі: без умов і зголошень правило бере фірму профілю — задача на іншу фірму (зі сталого пакета) гаситься", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const today = warsawToday();
  const fireDate = addDaysStr(today, -10);
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [klinex] = await db.insert(companiesTable).values({ name: "Klinex" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "PREMIUM FRUITS", companyId: klinex!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Bez Umowy", factoryId: fa!.id, companyId: klinex!.id, isActive: false, status: "fired", firedAt: new Date(`${fireDate}T12:00:00`) } as any).returning();
  // лише сталий пакет ES — умовою не є
  await db.insert(contractsTable).values({ workerId: w!.id, factoryId: null, companyId: es!.id, status: "signed", dateFrom: addDaysStr(fireDate, -30), dateTo: fireDate, data: { importedPackage: true } });
  await db.insert(tasksTable).values({
    kind: "task", title: "Виреєструвати з ZUS (ZWUA, ES): Bez Umowy", status: "open", priority: "high", dueAt: addDaysStr(fireDate, 7), workerId: w!.id, factoryId: fa!.id,
    source: "auto:termination_zus", sourceKey: `zwua:${w!.id}:${es!.id}`, autoParams: { fireDate, companyId: es!.id, docTypeCode: "zus_zwua" }, createdBy: owner.adminId,
  } as any);
  const { zwuaCompaniesFor } = await import("./terminationFlow.ts");
  assert.deepEqual(await zwuaCompaniesFor(w!.id, fireDate), [klinex!.id]);
  const { collectCandidates } = await import("./taskAutoRules.ts");
  const keys = (await collectCandidates(today)).filter(c => c.rule === "termination_zus" && c.workerId === w!.id).map(c => c.sourceKey);
  assert.deepEqual(keys, [`zwua:${w!.id}`], "задача ES зникає, натомість загальна (фірма профілю)");
});

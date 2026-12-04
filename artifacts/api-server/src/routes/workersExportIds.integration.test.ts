// Експорт конкретних працівників (`ids`, зголошення #2 30.10.2026): пачка вибраних незалежно від
// режиму active/fired; решта фільтрів звужує пачку.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, factoriesTable, companiesTable, contractsTable } from "../test/harness.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

test("export preview: ids обмежує список; звільнений у пачці теж іде; фільтр фабрики звужує пачку", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const [fa] = await db.insert(factoriesTable).values({ name: "LST" }).returning();
  const [fb] = await db.insert(factoriesTable).values({ name: "ALMIZ" }).returning();
  const ws = await db.insert(workersTable).values([
    { fullName: "Adam A", factoryId: fa!.id, isActive: true }, { fullName: "Bogdan B", factoryId: fb!.id, isActive: true },
    { fullName: "Cezary C", factoryId: fa!.id, isActive: false, status: "fired" }, { fullName: "Dawid D", factoryId: fa!.id, isActive: true },
  ]).returning();
  const names = async (qs: string) => { const r = await request(app).get(`/api/workers/export/preview?cols=fullName&${qs}`).set("Cookie", owner.cookie); assert.equal(r.status, 200, r.text); return r.body.rows.map((x: any[]) => String(x[0]).toUpperCase()).sort(); }; // імена в експорті — капсом (nameCaps)
  assert.deepEqual(await names("mode=active"), ["ADAM A", "BOGDAN B", "DAWID D"]);
  assert.deepEqual(await names(`mode=active&ids=${ws[0]!.id},${ws[2]!.id}`), ["ADAM A", "CEZARY C"], "звільнений у пачці експортується попри mode=active");
  assert.deepEqual(await names(`mode=all&ids=${ws[0]!.id},${ws[1]!.id}&factoryIds=${fa!.id}`), ["ADAM A"], "фільтр фабрики звужує пачку");
  assert.deepEqual(await names("mode=all&ids=999999"), []);
});

// Зголошення #52 (04.12.2026): фільтр фірми бере й людей, що мають живу umowę з цією фірмою, хоч у профілі
// інша фірма; на кожну вибрану фірму — окремий рядок зі «своєю» умовою й фабрикою.
test("export preview: фільтр фірми — по фірмах живих умов, рядок на кожну фірму", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true });
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [eso] = await db.insert(companiesTable).values({ name: "ESO" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: es!.id }).returning();
  const [fb] = await db.insert(factoriesTable).values({ name: "ANDROS", companyId: eso!.id }).returning();
  const [two] = await db.insert(workersTable).values({ fullName: "Dwie Firmy", factoryId: fa!.id, companyId: es!.id, isActive: true }).returning();
  await db.insert(workersTable).values({ fullName: "Jedna Firma", factoryId: fa!.id, companyId: es!.id, isActive: true });
  await db.insert(contractsTable).values([
    { workerId: two!.id, factoryId: fa!.id, companyId: es!.id, status: "signed", dateFrom: "2026-09-01", dateTo: "2026-12-31", data: {} },
    { workerId: two!.id, factoryId: fb!.id, companyId: null, status: "signed", dateFrom: "2026-10-01", dateTo: "2026-12-31", data: {} }, // фірма — з фабрики
  ]);
  const rows = async (qs: string) => { const r = await request(app).get(`/api/workers/export/preview?mode=active&cols=fullName,company,factory,umowaCompany,umowaFrom&${qs}`).set("Cookie", owner.cookie); assert.equal(r.status, 200, r.text); return r.body as { count: number; rowCount: number; rows: string[][]; columns: { key: string }[] }; };
  const all = await rows("");
  assert.deepEqual([all.count, all.rowCount], [2, 2], "без фільтра фірми — рядок на людину");
  const onlyEso = await rows(`companyIds=${eso!.id}`);
  assert.equal(onlyEso.columns.length, 5, "колонки тесту існують у каталозі");
  assert.deepEqual(onlyEso.rows, [["DWIE FIRMY", "ESO", "ANDROS", "ESO", "2026-10-01"]]);
  const both = await rows(`companyIds=${es!.id},${eso!.id}`);
  assert.deepEqual([both.count, both.rowCount], [2, 3], "людина одна, рядків — по фірмах");
  assert.deepEqual(both.rows.filter(r => r[0] === "DWIE FIRMY").map(r => [r[1], r[2], r[3]]).sort(), [["ES", "LST", "ES"], ["ESO", "ANDROS", "ESO"]]);
});

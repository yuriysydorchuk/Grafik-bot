import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { app, hasTestDb, resetDb, seedAdmin, seedRole, closeDb, db, svodniRowsTable, workersTable, monthlyReportsTable, factoriesTable, companiesTable, positionsTable, factoryPositionsTable, payrollSourcesTable, payrollFactoryMonthsTable, advanceRequestsTable, workerChangesTable, factoryPayoutRulesTable, svodniClearsTable, svodniLocksTable, workerBadaniaTable, clothingItemsTable, penaltiesTable } from "../test/harness.ts";

// Гейти сводних: сторінка — capability `svodni`; закритий шар (księgowość,
// готівка, конто) віддається ЛИШЕ з `svodniSensitive` — перевіряємо фільтрацію
// в самій відповіді API, не в UI. Плюс ручна привʼязка людини до працівника.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;

beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

async function seedRow(over: Record<string, unknown> = {}) {
  await db.insert(svodniRowsTable).values({
    periodMonth: "2026-06", city: "Люблін", firm: "ES", factoryLabel: "TESTOWA",
    rawName: "KOWALSKI JAN", linkStatus: "unmatched",
    hours: 160, rateBrutto: 31.4, rateNetto: 25.35, doWyplaty: 4056,
    hoursDeclared: 100, ksiegBrutto: 3140, ksiegNetto: 2535, gotowka: 1521, konto: 2535,
    extras: {}, hr: {}, sheetValues: {},
    ...over,
  } as any);
}

// Місто фабрики from-hours бере з історії сводних або з регіону «Зарплат» —
// сідимо мінімальний рядок payroll_factory_months (реєстр + зведення вкладки)
async function seedPayrollRegion(factory: string, region: string) {
  const [src] = await db.insert(payrollSourcesTable).values({
    periodMonth: "2026-05", region, spreadsheetId: `test-${factory}-${region}`,
  } as any).returning();
  await db.insert(payrollFactoryMonthsTable).values({
    sourceId: src!.id, periodMonth: "2026-05", region, factory,
  } as any);
}

test("без capability svodni — 403; з нею — 200", opts, async () => {
  await seedRow();
  await seedRole("editor", ["editData"], ["/workers"]);
  const editor = (await seedAdmin({ role: "editor" })).cookie;
  assert.equal((await request(app).get("/api/svodni?month=2026-06").set("Cookie", editor)).status, 403);

  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const res = await request(app).get("/api/svodni?month=2026-06").set("Cookie", base);
  assert.equal(res.status, 200);
  assert.equal(res.body.rows.length, 1);
});

test("закритий шар: базовий кап НЕ бачить готівку/księgowość, sensitive і owner — бачать", opts, async () => {
  await seedRow({ extras: { kontoH: 100, workListHours: 180 }, hr: { kontoNr: "12 3456 7890", stanowisko: "Lider" } });
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const owner = (await seedAdmin({ role: "owner", name: "Own" })).cookie;

  const rBase = (await request(app).get("/api/svodni?month=2026-06").set("Cookie", base)).body;
  assert.equal(rBase.sensitive, false);
  assert.equal(rBase.rows[0].gotowka, undefined, "готівка не має віддаватись без svodniSensitive");
  assert.equal(rBase.rows[0].ksiegNetto, undefined);
  assert.equal(rBase.rows[0].konto, undefined);
  assert.equal(rBase.rows[0].hours, 160, "відкритий шар (фактичні години) — видно");
  assert.equal(rBase.rows[0].doWyplaty, 4056);
  assert.equal(rBase.rows[0].extras.kontoH, undefined, "чутливі extras фільтруються");
  assert.equal(rBase.rows[0].extras.workListHours, 180, "відкриті extras — видно");
  assert.equal(rBase.rows[0].hr.kontoNr, undefined, "номер рахунку — лише з sensitive");
  assert.equal(rBase.rows[0].hr.stanowisko, "Lider", "відкриті hr-поля — видно");

  const rFull = (await request(app).get("/api/svodni?month=2026-06").set("Cookie", full)).body;
  assert.equal(rFull.sensitive, true);
  assert.equal(rFull.rows[0].gotowka, 1521);
  assert.equal(rFull.rows[0].ksiegNetto, 2535);
  assert.equal(rFull.rows[0].extras.kontoH, 100);
  assert.equal(rFull.rows[0].hr.kontoNr, "12 3456 7890");

  const rOwner = (await request(app).get("/api/svodni?month=2026-06").set("Cookie", owner)).body;
  assert.equal(rOwner.rows[0].gotowka, 1521, "owner завжди бачить усе");
});

test("редагування: перерахунок до виплати, manual, sensitive-гейт і фільтрація відповіді", opts, async () => {
  await seedRow();
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);

  // базовий кап: редагує години → do wypłaty перераховано (150×25.35 = 3802.5)
  const r1 = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H)
    .send({ field: "hours", value: 150 });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.hours, 150);
  assert.equal(r1.body.doWyplaty, 3802.5);
  assert.equal(r1.body.manual, true);
  assert.equal(r1.body.gotowka, undefined, "відповідь PATCH теж фільтрує закритий шар");

  // чутливе поле без svodniSensitive — 403; з ним — ок
  assert.equal((await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H)
    .send({ field: "gotowka", value: 1000 })).status, 403);
  assert.equal((await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H)
    .send({ field: "extras.kontoH", value: 50 })).status, 403, "чутливий extra — теж під гейтом");
  assert.equal((await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H)
    .send({ field: "hr.kontoNr", value: "11 2222" })).status, 403, "номер рахунку — теж під гейтом");
  const rHr = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H)
    .send({ field: "hr.stanowisko", value: "Brygadzista" });
  assert.equal(rHr.status, 200, "фабричні hr-колонки (Stanowisko/Linia/…) редагуються базовим капом");
  assert.equal(rHr.body.hr.stanowisko, "Brygadzista");
  const r2 = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H)
    .send({ field: "ksiegNetto", value: 2000 });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.gotowka, 1802.5, "готівка = до виплати − конто");

  // księgowe години: netto/brutto зі ставок, konto, готівка — як формули таблиці
  const r3 = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H)
    .send({ field: "hoursDeclared", value: 100 });
  assert.equal(r3.status, 200);
  assert.equal(r3.body.ksiegNetto, 2535, "ksiegNetto = 100 × 25.35");
  assert.equal(r3.body.ksiegBrutto, 3140, "ksiegBrutto = 100 × 31.4");
  assert.equal(r3.body.konto, 2535);
  assert.equal(r3.body.gotowka, 1267.5, "готівка = 3802.5 − 2535");

  // невідоме поле не редагується
  assert.equal((await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H)
    .send({ field: "workerId", value: 1 })).status, 400);
});

test("реімпорт не перезаписує ручні рядки", opts, async () => {
  const { importSvodniGrids } = await import("../services/svodniSync.ts");
  const grid = new Map<string, unknown[][]>([["TESTOWA", [
    ["", "Ilość godz w powiadomieniu", "Ilość godzin", "Stawka brutto", "Stawka netto", "Do wypłaty Netto"],
    ["KOWALSKI JAN", "", 160, 31.4, 25.35, 4056],
    ["NOWAK ANNA", "", 100, 31.4, 31.4, 3140],
    ["Suma Godzin", "", 260, "", "", 7196],
  ]]]);
  await importSvodniGrids({ sourceId: null, periodMonth: "2026-06", city: "Люблін", firm: null, grids: grid });
  // ручна правка Kowalski
  const [kowalski] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.rawName, "KOWALSKI JAN"));
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  await request(app).patch(`/api/svodni/rows/${kowalski!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 200 });
  // реімпорт: Kowalski (manual) лишається з 200 год, Nowak оновлюється
  await importSvodniGrids({ sourceId: null, periodMonth: "2026-06", city: "Люблін", firm: null, grids: grid });
  const rows = await db.select().from(svodniRowsTable);
  const k = rows.find(r => r.rawName === "KOWALSKI JAN")!;
  assert.equal(rows.filter(r => r.rawName === "KOWALSKI JAN").length, 1, "без дублікатів");
  assert.equal(k.hours, 200, "ручні години пережили реімпорт");
  assert.equal(k.manual, true);
  assert.ok(rows.some(r => r.rawName === "NOWAK ANNA" && !r.manual));
});

test("офісні вкладки і «Додаткові студенти» — лише з svodniSensitive", opts, async () => {
  await seedRow({ factoryLabel: "OFFICE ES", rawName: "OFFICE PERSON", linkStatus: "office" });
  await seedRow({ factoryLabel: "Додаткові студенти", rawName: "OPT STUDENT" });
  await seedRow(); // звичайна фабрика TESTOWA
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;

  const rBase = (await request(app).get("/api/svodni?month=2026-06").set("Cookie", base)).body;
  assert.deepEqual([...new Set(rBase.rows.map((r: any) => r.factoryLabel))], ["TESTOWA"], "спецвкладки приховані без sensitive");

  const rFull = (await request(app).get("/api/svodni?month=2026-06").set("Cookie", full)).body;
  const labels = new Set(rFull.rows.map((r: any) => r.factoryLabel));
  assert.ok(labels.has("OFFICE ES") && labels.has("Додаткові студенти"));

  // додавання в спецвкладку без sensitive — 403
  const deny = await request(app).post("/api/svodni/rows").set("Cookie", base).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "Додаткові студенти", newWorkerName: "X Y" });
  assert.equal(deny.status, 403);
});

test("додавання людини: префіл із профілю; новий — авто-створення профілю; правки синхронізуються назад", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  // наявний працівник із властивостями в профілі
  const [w] = await db.insert(workersTable).values({
    fullName: "Duda Piotr", hourlyRate: 32.9, hourlyRateNetto: 26.55, isStudent: false, birthDate: "2003-05-10",
  }).returning();
  const r1 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", workerId: w!.id });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.rawName, "Duda Piotr");
  assert.equal(r1.body.rateBrutto, 32.9, "ставка брутто префілиться з профілю");
  assert.equal(r1.body.rateNetto, 26.55);
  assert.equal(r1.body.under26, true, "до-26 виводиться з дати народження");
  assert.equal(r1.body.manual, true);

  // формули на доданому рядку: години → до виплати
  const r2 = await request(app).patch(`/api/svodni/rows/${r1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 100 });
  assert.equal(r2.body.doWyplaty, 2655, "100 × 26.55");

  // правка ставки в таблиці → профіль оновлюється (підтягнеться в наступні місяці)
  await request(app).patch(`/api/svodni/rows/${r1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "rateNetto", value: 27 });
  const [wAfter] = await db.select().from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(wAfter!.hourlyRateNetto, 27, "профіль синхронізовано зі сводною");

  // новий працівник: створюється профіль
  const r3 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", newWorkerName: "Nowicki Adam" });
  assert.equal(r3.status, 200);
  assert.ok(r3.body.workerId, "новому створено профіль");
  const [nw] = await db.select().from(workersTable).where(eq(workersTable.id, r3.body.workerId));
  assert.equal(nw!.fullName, "Nowicki Adam");
  assert.ok(nw!.workerCode, "код призначено автоматично");

  // видалення рядка
  const r4 = await request(app).delete(`/api/svodni/rows/${r3.body.id}`).set("Cookie", owner).set(H);
  assert.equal(r4.status, 200);
});

test("додавання людини без профільної ставки: ставка з правил фабрики (посада → найдешевша посада → базова), як у from-hours", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "ANDROSIK", usesPositions: true, rateBrutto: 30, rateNetto: 24 } as any).returning();
  const [posCheap] = await db.insert(positionsTable).values({ name: "Pracownik produkcji" }).returning();
  const [posMech] = await db.insert(positionsTable).values({ name: "Pomoc mechanika" }).returning();
  await db.insert(factoryPositionsTable).values([
    { factoryId: fac!.id, positionId: posCheap!.id, rate: 31.4, rateNetto: 25.35 },
    { factoryId: fac!.id, positionId: posMech!.id, rate: 34.5, rateNetto: 34.5 },
  ]);
  // посада в профілі → пара посади; профільної ставки нема («авто»)
  const [w1] = await db.insert(workersTable).values({
    fullName: "Mechanik Jan", positionId: posMech!.id, legalStatus: "dyplom", birthDate: "1990-01-01",
  } as any).returning();
  const r1 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "ANDROSIK", workerId: w1!.id });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.rateBrutto, 34.5, "брутто з пари посади");
  assert.equal(r1.body.rateNetto, 34.5, "нетто з пари посади");
  assert.equal(r1.body.section, "Pomoc mechanika", "секція — посада профілю");

  // без посади → найдешевша посада фабрики
  const [w2] = await db.insert(workersTable).values({
    fullName: "Nowy Bez Posady", legalStatus: "dyplom", birthDate: "1990-01-01",
  } as any).returning();
  const r2 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "ANDROSIK", workerId: w2!.id });
  assert.equal(r2.body.rateBrutto, 31.4);
  assert.equal(r2.body.rateNetto, 25.35);
  assert.equal(r2.body.section, "Pracownik produkcji");

  // студент до 26 → нетто = брутто
  const [w3] = await db.insert(workersTable).values({
    fullName: "Student Mlody", positionId: posMech!.id, isStudent: true, birthDate: "2005-01-01",
  } as any).returning();
  const r3 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "ANDROSIK", workerId: w3!.id });
  assert.equal(r3.body.rateBrutto, 34.5);
  assert.equal(r3.body.rateNetto, 34.5, "студент до 26: нетто = брутто");

  // профільна ставка лишається override-ом
  const [w4] = await db.insert(workersTable).values({
    fullName: "Override Piotr", positionId: posMech!.id, hourlyRate: 40, hourlyRateNetto: 33, birthDate: "1990-01-01",
  } as any).returning();
  const r4 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "ANDROSIK", workerId: w4!.id });
  assert.equal(r4.body.rateBrutto, 40);
  assert.equal(r4.body.rateNetto, 33);
});

test("бонусна фабрика: стажовий бонус ручного рядка перечитується від годин місяця (stazMinHours)", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "AGRAMEK", rateBrutto: 31.4, rateNetto: 25.35 } as any).returning();
  await db.insert(factoryPayoutRulesTable).values({
    factoryId: fac!.id, effectiveFrom: "2026-01-01", cashBonus: 1, stazBonus: true, stazMinHours: 160,
    stazSteps: [{ days: 0, add: 0.5 }, { days: 365, add: 1 }],
  } as any);
  const [w] = await db.insert(workersTable).values({
    fullName: "Stazowy Jan", legalStatus: "dyplom", birthDate: "1990-01-01",
    agramCashBonus: true, agramStazBonus: true, employmentStartDate: "2026-03-01",
  } as any).returning();
  // без годин стажовий бонус ще не гейтиться: 25.35 + 1 нал + 0.5 стаж
  const r1 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "AGRAMEK", workerId: w!.id });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.rateNetto, 26.85);
  assert.equal(r1.body.extras.facBonus, 1.5);
  // 100 год < 160 → стажовий знімається, нал лишається: 25.35 + 1
  const r2 = await request(app).patch(`/api/svodni/rows/${r1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 100 });
  assert.equal(r2.body.rateNetto, 26.35, "стажовий бонус знято нижче порога годин");
  assert.equal(r2.body.extras.facBonus, 1);
  assert.equal(r2.body.doWyplaty, 2635, "100 × 26.35");
  // 170 год ≥ 160 → стажовий повертається
  const r3 = await request(app).patch(`/api/svodni/rows/${r1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 170 });
  assert.equal(r3.body.rateNetto, 26.85);
  assert.equal(r3.body.extras.facBonus, 1.5);
  assert.equal(r3.body.doWyplaty, 4564.5, "170 × 26.85");
  // профільна ставка від правки годин не чіпається
  const [wAfter] = await db.select().from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(wAfter!.hourlyRateNetto, null);

  // стаж-only: нижче порога бонус 0, але маркер лишається → вище порога повертається
  const [w2] = await db.insert(workersTable).values({
    fullName: "Stazowy Piotr", legalStatus: "dyplom", birthDate: "1990-01-01",
    agramCashBonus: false, agramStazBonus: true, employmentStartDate: "2026-03-01",
  } as any).returning();
  const s1 = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "AGRAMEK", workerId: w2!.id });
  assert.equal(s1.body.rateNetto, 25.85);
  const s2 = await request(app).patch(`/api/svodni/rows/${s1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 100 });
  assert.equal(s2.body.rateNetto, 25.35);
  assert.equal(s2.body.extras.facBonus, 0, "маркер лишається з нулем");
  const s3 = await request(app).patch(`/api/svodni/rows/${s1.body.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 170 });
  assert.equal(s3.body.rateNetto, 25.85, "стажовий повернувся вище порога");
  assert.equal(s3.body.extras.facBonus, 0.5);

  // рядок БЕЗ маркера facBonus (бонус уже вшитий у ставку, як у legacy-рядків
  // до 20.08.2026) правка годин не чіпає — інакше бонус подвоївся б
  const [legacy] = await db.insert(svodniRowsTable).values({
    periodMonth: "2026-06", city: "Люблін", firm: "ES", factoryLabel: "AGRAMEK", factoryId: fac!.id,
    sortIdx: 9, rawName: "Stazowy Jan", workerId: w!.id, linkStatus: "confirmed", manual: true,
    hours: 10, rateBrutto: 31.4, rateNetto: 26.35, extras: {}, hr: {}, sheetValues: {},
  } as any).returning();
  const r5 = await request(app).patch(`/api/svodni/rows/${legacy!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 170 });
  assert.equal(r5.body.rateNetto, 26.35, "без маркера ставка не рухається");
  assert.equal(r5.body.extras.facBonus, undefined);
  assert.equal(r5.body.doWyplaty, 4479.5, "170 × 26.35");
});

test("привʼязка: POST /svodni/link підвʼязує всі рядки імені в місті", opts, async () => {
  await seedRow();
  await seedRow({ periodMonth: "2026-05" }); // та сама людина, інший місяць
  const [w] = await db.insert(workersTable).values({ fullName: "Kowalski Jan" }).returning();
  const owner = (await seedAdmin({ role: "owner" })).cookie;

  const un = (await request(app).get("/api/svodni/unmatched").set("Cookie", owner)).body;
  assert.equal(un.people.length, 1);
  assert.deepEqual(un.people[0].months, ["2026-05", "2026-06"]);

  const link = await request(app).post("/api/svodni/link").set("Cookie", owner).set(H)
    .send({ rawName: "KOWALSKI JAN", city: "Люблін", workerId: w!.id, status: "confirmed" });
  assert.equal(link.status, 200);
  assert.equal(link.body.updated, 2, "обидва місяці підвʼязано");

  const rows = await db.select().from(svodniRowsTable);
  assert.ok(rows.every(r => r.workerId === w!.id && r.linkStatus === "confirmed"));
});

test("«Години підтверджені → до сводної»: рядок із профільними даними і формулами; повтор — оновлення", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Kowalski Jan", workerCode: "00001", hourlyRate: 31.4, hourlyRateNetto: 31.4,
    isStudent: true, under26: true, legalStatus: "student", notifyHours: 40, birthDate: "2004-05-05",
  }).returning();
  // місто фабрики відоме із «Зарплат» (регіон вкладки) — сводних ще нема
  const [fac] = await db.insert(factoriesTable).values({ name: "ZAKLAD T" } as any).returning();
  await seedPayrollRegion("ZAKLAD T", "Люблін");
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 100 });

  const r1 = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.created, 1);

  const [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.workerId, w!.id);
  assert.equal(row!.hours, 100);
  assert.equal(row!.rateNetto, 31.4, "ставка з профілю");
  assert.equal(row!.hoursNotified, 40, "год. повідомлення з профілю");
  assert.equal(row!.doWyplaty, 3140, "формула: години × ставка нетто");
  assert.equal(row!.konto, 3140, "студент до 26 → все на конто");
  assert.equal(row!.gotowka, 0);
  assert.equal(row!.manual, true, "сайт — джерело: синк не перезапише");
  assert.equal((row!.hr as any).dataUrodzenia, "05.05.2004");

  // повторне підтвердження з новими годинами → update, не дубль
  await db.update(monthlyReportsTable).set({ hoursReported: 120 }).where(eq(monthlyReportsTable.workerId, w!.id));
  const r2 = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r2.body.updated, 1);
  assert.equal(r2.body.created, 0);
  const rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.hours, 120);
  assert.equal(rows[0]!.doWyplaty, 3768);
});

test("залічки: from-hours Zaliczka НЕ пише; масове перенесення цілить у фабрику запиту, відміна віднімає", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [w] = await db.insert(workersTable).values({ fullName: "Dwie Fabryki", hourlyRate: 25, hourlyRateNetto: 25 }).returning();
  const [facA] = await db.insert(factoriesTable).values({ name: "FAB A" } as any).returning();
  const [facB] = await db.insert(factoriesTable).values({ name: "FAB B" } as any).returning();
  await seedPayrollRegion("FAB A", "Люблін");
  await seedPayrollRegion("FAB B", "Люблін");
  // A — основна (більше годин), B — друга
  await db.insert(monthlyReportsTable).values([
    { workerId: w!.id, month: "2026-05", factoryId: facA!.id, hoursReported: 120 },
    { workerId: w!.id, month: "2026-05", factoryId: facB!.id, hoursReported: 40 },
  ] as any);
  // виплачені аванси: 400 просили з FAB B (factory_id), 100 — легасі без привʼязки
  const [advB] = await db.insert(advanceRequestsTable).values(
    { workerId: w!.id, factoryId: facB!.id, amount: 400, status: "paid", paidAt: new Date("2026-05-20T12:00:00Z") } as any).returning();
  const [advLegacy] = await db.insert(advanceRequestsTable).values(
    { workerId: w!.id, amount: 100, status: "paid", paidAt: new Date("2026-05-22T12:00:00Z") } as any).returning();

  const r = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 2);

  // from-hours залічки не чіпає — переносяться окремою масовою дією
  let rows = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  assert.equal(rows.find(x => x.factoryLabel === "FAB A")?.zaliczka, null);
  assert.equal(rows.find(x => x.factoryLabel === "FAB B")?.zaliczka, null);

  const ap = await request(app).post("/api/svodni/apply-zaliczki").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(ap.status, 200);
  assert.equal(ap.body.updated, 2);
  assert.equal(ap.body.itemsMarked, 2);
  assert.equal(ap.body.verifyMismatches.length, 0);

  rows = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  assert.equal(rows.find(x => x.factoryLabel === "FAB B")?.zaliczka, 400, "аванс із фабрикою запиту — у її рядок");
  assert.equal(rows.find(x => x.factoryLabel === "FAB A")?.zaliczka, 100, "легасі-аванс без привʼязки — у основну фабрику");

  // аванси позначені перенесеними; повторний прогін не задвоює
  const marked = await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.workerId, w!.id));
  assert.ok(marked.every(a => a.svodniMonth === "2026-05"));
  const again = await request(app).post("/api/svodni/apply-zaliczki").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(again.status, 400, "без непереннесених залічок — 400");

  // відміна легасі-авансу: 100 знімається з рядка основної фабрики (A), позначка чиста
  const undo = await request(app).post("/api/svodni/undo-zaliczka").set("Cookie", full).set(H).send({ id: advLegacy!.id });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.subtracted.factoryLabel, "FAB A");
  assert.equal(undo.body.subtracted.newValue, null, "100 − 100 = 0 → клітинка порожня");
  rows = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  assert.equal(rows.find(x => x.factoryLabel === "FAB A")?.zaliczka, null);
  assert.equal(rows.find(x => x.factoryLabel === "FAB B")?.zaliczka, 400, "перенесення B не зачеплене");
  const [legacyFresh] = await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.id, advLegacy!.id));
  assert.equal(legacyFresh!.svodniMonth, null);
  void advB;
});

test("from-hours: мінусова виплата M−1 авто-переноситься в ту ж колонку M; ідемпотентно; мінус зник — борг знято", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [w] = await db.insert(workersTable).values({ fullName: "Minusowy Adam", hourlyRate: 31.4, hourlyRateNetto: 25.35, legalStatus: "zus" }).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "FAB MINUS" } as any).returning();
  await seedPayrollRegion("FAB MINUS", "Люблін");
  // квітень: заробив 20 × 25,35 = 507, аванс 800 → до виплати −293
  const [apr] = await db.insert(svodniRowsTable).values({
    periodMonth: "2026-04", city: "Люблін", factoryLabel: "FAB MINUS", factoryId: fac!.id,
    sortIdx: 0, rawName: "Minusowy Adam", workerId: w!.id, linkStatus: "confirmed", manual: true,
    hours: 20, rateNetto: 25.35, zaliczka: 800, doWyplaty: -293,
    extras: {}, hr: {}, sheetValues: {},
  } as any).returning();
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 100 });

  const r = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r.status, 200);
  assert.equal(r.body.debtCarried?.length, 1, "борг у звіті перенесених");
  const may1 = (await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.periodMonth, "2026-05")))[0]!;
  assert.equal(may1.zaliczka, 293, "борг — у ту ж колонку (Zaliczka)");
  assert.equal(may1.doWyplaty, 100 * 25.35 - 293);
  assert.deepEqual((may1.extras as any).debtIn, { from: "2026-04", cols: { zaliczka: 293 } });
  const aprAfter = (await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, apr!.id)))[0]!;
  assert.deepEqual((aprAfter.extras as any).debtOut, { to: "2026-05", amount: 293 }, "маркер на джерелі");

  // повторний прогін — не задвоює
  await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  const may2 = (await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.periodMonth, "2026-05")))[0]!;
  assert.equal(may2.zaliczka, 293, "ідемпотентність: борг не задвоївся");

  // мінус джерела виправили → наступний прогін знімає борг і маркери
  await db.update(svodniRowsTable).set({ zaliczka: 300, doWyplaty: 207 }).where(eq(svodniRowsTable.id, apr!.id));
  await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  const may3 = (await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.periodMonth, "2026-05")))[0]!;
  assert.equal(may3.zaliczka, null, "борг знято разом із маркером");
  assert.equal((may3.extras as any).debtIn, undefined);
  const apr3 = (await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, apr!.id)))[0]!;
  assert.equal((apr3.extras as any).debtOut, undefined, "маркер джерела знято");
});

test("from-hours після перейменування фабрики оновлює стару вкладку, не плодить дублікат", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Nowak Piotr", workerCode: "00002", hourlyRate: 31.4, hourlyRateNetto: 25.35,
  }).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "Scandic Food" } as any).returning();
  await seedPayrollRegion("Scandic Food", "Люблін");
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 12 });

  const r1 = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r1.body.created, 1);

  // фабрику перейменували (КАПС) уже ПІСЛЯ заповнення сводної — кейс Scandic
  // Food → SCANDIC FOOD (08.2026): матч лише по label плодив другу вкладку
  await db.update(factoriesTable).set({ name: "SCANDIC FOOD" }).where(eq(factoriesTable.id, fac!.id));
  await db.update(monthlyReportsTable).set({ hoursReported: 20 }).where(eq(monthlyReportsTable.workerId, w!.id));
  const r2 = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r2.body.updated, 1);
  assert.equal(r2.body.created, 0, "дублю вкладки немає");
  assert.equal(r2.body.verifyMismatches.length, 0, "самозвірка знаходить рядок під фактичним label");
  const rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.hours, 20);
  assert.equal(rows[0]!.factoryLabel, "Scandic Food", "вкладка лишається під своєю назвою");
});

test("from-hours: multi_firm — ОДНА вкладка, фірма в рядку; Sushi ES — конто максимум 80 год", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [es] = await db.insert(companiesTable).values({ name: "ES" } as any).returning();
  const [eso] = await db.insert(companiesTable).values({ name: "ESO" } as any).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "Sushi&Food Factory", multiFirm: true, usesPositions: true } as any).returning();
  await seedPayrollRegion("Sushi&Food Factory", "Познань");
  // три посади з ОДНАКОВОЮ мінімальною ставкою (Reepack вставлений першим):
  // секція безпосадних — «найдешевша» посада, тай-брейк — алфавіт → Pracownik
  for (const name of ["Reepack", "Skoczek", "Pracownik"]) {
    const [pos] = await db.insert(positionsTable).values({ name }).returning();
    await db.insert(factoryPositionsTable).values({ factoryId: fac!.id, positionId: pos!.id, rate: 31.4, rateNetto: 25.35 });
  }
  const [wEs] = await db.insert(workersTable).values({
    fullName: "Esowy Adam", workerCode: "00011", hourlyRate: 31.4, hourlyRateNetto: 25.35,
    legalStatus: "zus", companyId: es!.id,
  }).returning();
  const [wEso] = await db.insert(workersTable).values({
    fullName: "Esowa Ewa", workerCode: "00012", hourlyRate: 31.4, hourlyRateNetto: 25.35,
    legalStatus: "zus", companyId: eso!.id,
  }).returning();
  await db.insert(monthlyReportsTable).values([
    { workerId: wEs!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 227 },
    { workerId: wEso!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 200 },
  ]);

  const r = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 2);
  const rows = await db.select().from(svodniRowsTable);
  assert.deepEqual([...new Set(rows.map(x => x.factoryLabel))], ["Sushi&Food Factory"], "вкладка одна, без фірмових суфіксів");
  const rEs = rows.find(x => x.workerId === wEs!.id)!;
  const rEso = rows.find(x => x.workerId === wEso!.id)!;
  assert.equal(rEs.firm, "ES");
  assert.equal(rEso.firm, "ESO");
  assert.equal(rEs.section, "Pracownik", "безпосадний → найдешевша посада, тай-брейк за алфавітом (не Reepack)");
  assert.equal(rEso.section, "Pracownik");
  // ES: конто максимум 80 год × 25.35, решта готівкою
  assert.equal(rEs.hoursDeclared, 80);
  assert.equal(rEs.konto, 2028);
  assert.equal(rEs.gotowka, Math.round((227 * 25.35 - 2028) * 100) / 100);
  // ESO: без стелі — все на конто
  assert.equal(rEso.hoursDeclared, 200);
  assert.equal(rEso.gotowka, 0);

  // legacy-рядок під старою суфіксованою вкладкою: оновлюється, дубля немає
  await db.update(svodniRowsTable).set({ factoryLabel: "Sushi&Food Factory EURO SUPORT" })
    .where(eq(svodniRowsTable.id, rEs.id));
  await db.update(monthlyReportsTable).set({ hoursReported: 100 }).where(eq(monthlyReportsTable.workerId, wEs!.id));
  const r2 = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  assert.equal(r2.body.created, 0, "legacy-вкладка не плодить дубль");
  assert.equal(r2.body.updated, 2);
  const [rEs2] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, rEs.id));
  assert.equal(rEs2!.hours, 100);
  assert.equal(rEs2!.factoryLabel, "Sushi&Food Factory EURO SUPORT", "рядок лишає свій label (переносить міграція)");
  assert.equal(rEs2!.hoursDeclared, 80, "стеля діє й під legacy-назвою (фірма з рядка)");
});

test("from-hours: лок вкладки під СТАРОЮ назвою фабрики теж блокує оновлення", opts, async () => {
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Wojcik Adam", workerCode: "00003", hourlyRate: 31.4, hourlyRateNetto: 25.35,
  }).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "Stara Nazwa" } as any).returning();
  await seedPayrollRegion("Stara Nazwa", "Люблін");
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 12 });
  await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });

  // лок вкладки, потім повне перейменування фабрики (не лише регістр) —
  // лок-фільтр по поточній назві його не бачить, гард у циклі мусить
  const lock = await request(app).post("/api/svodni/lock").set("Cookie", full).set(H)
    .send({ month: "2026-05", city: "Люблін", factoryLabel: "Stara Nazwa" });
  assert.equal(lock.body.locked, true);
  await db.update(factoriesTable).set({ name: "CALKIEM NOWA" }).where(eq(factoriesTable.id, fac!.id));
  await db.update(monthlyReportsTable).set({ hoursReported: 20 }).where(eq(monthlyReportsTable.workerId, w!.id));
  const r = await request(app).post("/api/svodni/from-hours").set("Cookie", full).set(H).send({ month: "2026-05" });
  // назва вкладки резолвиться з живих рядків місяця (legacyLabelByFactory), тож
  // лок під старою назвою ловиться ще лок-фільтром: єдина пара відкинута →
  // «усе вибране затверджено» (400), як і для лока під поточною назвою
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /затверджено/);
  const rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 1, "дубль поруч не створюється");
  assert.equal(rows[0]!.hours, 12, "години під локом недоторкані");
});

test("правка «Год. повід.» розписує конто/готівку правилом oświadczenia", opts, async () => {
  // зі статусом Powiadomienie: notify-години йдуть на конто, решта готівкою
  await seedRow({ hoursDeclared: null, ksiegBrutto: null, ksiegNetto: null, gotowka: null, konto: null, isStudent: false, under26: false, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26" } });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  // 160 год факту, ставка 25.35, до виплати 4056; oświadczenie 100 год
  const r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hoursNotified", value: 100 });
  assert.equal(r.status, 200);
  assert.equal(r.body.hoursDeclared, 100, "офіційно — години oświadczenia");
  assert.equal(r.body.ksiegNetto, 2535, "конто = 100 × 25.35");
  assert.equal(r.body.konto, 2535);
  assert.equal(r.body.gotowka, 1521, "решта готівкою: 4056 − 2535");
});

test("«Год. повід.» БЕЗ статусу легалізації конто не відкривають — усе готівкою", opts, async () => {
  // правило з червневої звірки: не оформлений/без статусу → все готівкою,
  // навіть якщо колись вписані notify-години
  await seedRow({ hoursDeclared: null, ksiegBrutto: null, ksiegNetto: null, gotowka: null, konto: null, isStudent: false, under26: false });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hoursNotified", value: 100 });
  assert.equal(r.status, 200);
  assert.equal(r.body.konto, 0, "без статусу конто не відкривається");
  assert.equal(r.body.hoursDeclared, 0);
  assert.equal(r.body.gotowka, 4056, "усе готівкою");
});

test("зміна легалізації оживляє рядок без ставки: нетто з бази фабрики, до виплати і розклад перераховано", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "TESTOWA", rateBrutto: 31.4, rateNetto: 25.35 } as any).returning();
  // профіль без ставок і без форми легалізації; рядок доданий вручну, поки
  // людина була «не оформлена» — нетто-ставки і «до виплати» в ньому нема
  const [w] = await db.insert(workersTable).values({ fullName: "Songe Oscar", isStudent: false, under26: false }).returning();
  await seedRow({
    workerId: w!.id, linkStatus: "confirmed", factoryId: fac!.id,
    hours: 30, rateBrutto: 31.4, rateNetto: null, brutto: 942, doWyplaty: null,
    hoursDeclared: null, ksiegBrutto: null, ksiegNetto: null, gotowka: null, konto: null,
  });
  const [row] = await db.select().from(svodniRowsTable);

  const ap = await request(app).post("/api/svodni/profile-apply").set("Cookie", owner).set(H)
    .send({ workerId: w!.id, from: "2026-06-01", rowIds: [row!.id], changes: { legalStatus: "dyplom" } });
  assert.equal(ap.status, 200);
  assert.equal(ap.body.applied, 1);

  const [r] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, row!.id));
  assert.equal(r!.rateNetto, 25.35, "нетто підставлено з базової пари фабрики");
  assert.equal(r!.doWyplaty, 760.5, "30 × 25.35");
  // dyplom без powiadomienia-годин → усе на конто
  assert.equal(r!.konto, 760.5);
  assert.equal(r!.ksiegNetto, 760.5);
  assert.equal(r!.ksiegBrutto, 942, "конто ÷ нетто × брутто");
  assert.equal(r!.hoursDeclared, 30);
  assert.equal(r!.gotowka, 0);
});

test("затвердження (лок): фабрика і місто блокують правки, toggle знімає", opts, async () => {
  await seedRow();
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);

  // лок фабрики → PATCH/DELETE 409
  let r = await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(r.status, 200);
  assert.equal(r.body.locked, true);
  r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 100 });
  assert.equal(r.status, 409, "правка залоченої фабрики має відхилятись");
  assert.equal((await request(app).delete(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)).status, 409);
  // GET віддає лок
  const g = await request(app).get("/api/svodni?month=2026-06").set("Cookie", owner);
  assert.deepEqual(g.body.locks, [{ city: "Люблін", factoryLabel: "TESTOWA" }]);

  // повторний виклик — розлочує, правка проходить
  r = await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(r.body.locked, false);
  r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 100 });
  assert.equal(r.status, 200);

  // лок цілого міста ("" = місто) блокує будь-яку фабрику міста
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін" });
  r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H)
    .send({ field: "hours", value: 120 });
  assert.equal(r.status, 409, "лок міста накриває всі його фабрики");
  // додавання людини в залочену фабрику — теж 409
  r = await request(app).post("/api/svodni/rows").set("Cookie", owner).set(H)
    .send({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", newWorkerName: "Nowak Piotr", force: true });
  assert.equal(r.status, 409);
});

test("ревʼю при розблокуванні: lock-pending бачить зміни під локом, unlock застосовує прийняті", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Kowalski Jan", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false });

  // затвердили вкладку → зміна профілю (студент + дата народження) в неї не потрапляє
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  const ap = await request(app).post("/api/svodni/profile-apply").set("Cookie", owner).set(H)
    .send({ workerId: w!.id, from: "2026-06-01", rowIds: [], changes: { legalStatus: "student", birthDate: "2004-05-05" } });
  assert.equal(ap.status, 200);
  assert.equal(ap.body.skippedLocked.length, 1, "залочена область зафіксована в журналі");
  const [rowBefore] = await db.select().from(svodniRowsTable);
  assert.equal(rowBefore!.isStudent, false, "залочений рядок не змінився");

  // lock-pending: обидві зміни в списку, з дифами по нашому рядку
  const p = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.changes.map((c: any) => c.field).sort(), ["birthDate", "legalStatus"]);
  assert.ok(p.body.changes.every((c: any) => c.propagatable && c.workerName === "Kowalski Jan"));
  assert.ok(p.body.changes.some((c: any) => c.items?.some((it: any) => it.diffs.length)), "превʼю має дифи рядка");

  // розблокування з прийняттям обох змін → рядок перерахований як студент до 26
  const ids = p.body.changes.map((c: any) => c.id);
  const un = await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", applyChangeIds: ids });
  assert.equal(un.status, 200);
  assert.equal(un.body.locked, false);
  assert.equal(un.body.applied, 1, "один рядок області оновлено");
  const [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.isStudent, true);
  assert.equal(row!.under26, true);
  assert.equal(row!.rateNetto, 31.4, "студент до 26: нетто = брутто");
  assert.equal(row!.doWyplaty, 5024, "160 × 31.4");
  assert.equal(row!.konto, 5024, "студент до 26 → все на конто");
  assert.equal(row!.gotowka, 0);
  // журнал: прийнята зміна отримала appliedRows, скоуп зник зі skippedLocked
  const changes = await db.select().from(workerChangesTable);
  assert.ok(changes.every(c => (c.appliedRows as any[])?.length === 1 && c.skippedLocked == null));
});

test("ревʼю при розблокуванні: відхилення лишає рядок як є; повторний лок не докучає старими змінами", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Nowak Anna", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false });
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  await request(app).post("/api/svodni/profile-apply").set("Cookie", owner).set(H)
    .send({ workerId: w!.id, from: "2026-06-01", rowIds: [], changes: { legalStatus: "student", birthDate: "2004-05-05" } });

  // розблокування БЕЗ прийняття (усі відхилені) → рядок недоторканий
  const un = await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", applyChangeIds: [] });
  assert.equal(un.body.applied, 0);
  const [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.isStudent, false, "відхилена зміна рядок не чіпає");
  assert.equal(row!.rateNetto, 25.35);

  // повторний лок → у ревʼю лише зміни ПІСЛЯ нового локу (старі відхилені не вертаються)
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  const p2 = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(p2.body.changes.length, 0, "старі відхилені зміни не показуються знову");
  // незалочена область — 400
  const bad = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "INNA" });
  assert.equal(bad.status, 400);
});

test("ревʼю при розблокуванні: незастосовані зміни, зроблені ДО поточного лока, теж у списку (дірка перелочування)", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Sadovyi Kyryl", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false });

  // зміна профілю БЕЗ застосування до рядків, поки область ще НЕ залочена
  // (аналог бекфілу: журнал є, appliedRows порожній) → потім область лочать
  await request(app).post("/api/svodni/profile-apply").set("Cookie", owner).set(H)
    .send({ workerId: w!.id, from: "2026-06-01", rowIds: [], changes: { legalStatus: "student", birthDate: "2004-05-05" } });
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });

  // старий критерій (createdAt > lockedAt) дав би 0 — зміни старіші за лок.
  // birthDate у списку НЕМАЄ свідомо: freezeUnder26AtLock при встановленні
  // лока вже проставив рядку under26 — залишкового ефекту нуль, показувати
  // нічого; весь грошовий ефект (студентська ставка) несе legalStatus.
  const p = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.deepEqual(p.body.changes.map((c: any) => c.field), ["legalStatus"],
    "незастосована до-локова зміна з реальним дифом показується");
  assert.ok(p.body.changes.every((c: any) => c.items?.some((it: any) => it.diffs.length)), "лише з реальними дифами");

  // прийняття при розлоку → рядок студентський, журнал накритий appliedRows
  const un = await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", applyChangeIds: p.body.changes.map((c: any) => c.id) });
  assert.equal(un.body.applied, 1);
  const [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.isStudent, true);
  assert.equal(row!.rateNetto, 31.4, "студент до 26: нетто = брутто");

  // повторний цикл лок→ревʼю: застосоване в цю область більше не вертається
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  const p2 = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(p2.body.changes.length, 0);
});

test("from-hours пропускає залочену фабрику і рахує skippedLocked", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  // працівник з рапортом за місяць — джерело годин для from-hours
  const [w] = await db.insert(workersTable).values({
    fullName: "Testowy Adam", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  } as any).returning();
  const facRes = await request(app).post("/api/factories").set("Cookie", owner).set(H)
    .send({ name: "ZAKLAD X" });
  const facId = facRes.body.id ?? (facRes.body.factory?.id);
  await seedPayrollRegion("ZAKLAD X", "Люблін"); // місто — з регіону «Зарплат»
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-06", factoryId: facId, hoursReported: 100 } as any);

  // без лока — рядок створюється
  let r = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-06", factoryId: facId });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 1);

  // лок фабрики → повторний from-hours цієї фабрики не проходить
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "ZAKLAD X" });
  r = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-06", factoryId: facId });
  assert.equal(r.status, 400, "усе вибране залочено → 400 з поясненням");
});

test("from-hours: фабрика без міста (нема ні в сводних, ні в Зарплатах) — пропуск і чесний звіт, не Люблін", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Nowak Piotr", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  } as any).returning();
  const [known] = await db.insert(factoriesTable).values({ name: "ZNANA" } as any).returning();
  const [unknown] = await db.insert(factoriesTable).values({ name: "TAJEMNICZA" } as any).returning();
  await seedPayrollRegion("ZNANA", "Познань");
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-06", factoryId: known!.id, hoursReported: 50 } as any);

  // лише невідома фабрика → 400 зі списком, рядки не створюються
  const [w2] = await db.insert(workersTable).values({
    fullName: "Wisniewski Adam", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false,
  } as any).returning();
  await db.insert(monthlyReportsTable).values({ workerId: w2!.id, month: "2026-06", factoryId: unknown!.id, hoursReported: 60 } as any);
  const solo = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-06", factoryId: unknown!.id });
  assert.equal(solo.status, 400);
  assert.match(solo.body.error, /TAJEMNICZA/, "помилка називає фабрику без міста");

  // весь місяць: відома створюється з містом із Зарплат, невідома — у noCity
  const r = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-06" });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 1);
  assert.deepEqual(r.body.noCity, ["TAJEMNICZA"]);
  const rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.city, "Познань", "місто взято з регіону «Зарплат», не фолбек-Люблін");
});

test("from-hours: вибір джерела годин (reports/factory) і самозвірка verified", opts, async () => {
  const { factoryHoursTable } = await import("../test/harness.ts");
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Nowak Piotr", workerCode: "00002", hourlyRate: 30, hourlyRateNetto: 25,
  }).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "ZAKLAD Z" } as any).returning();
  await seedPayrollRegion("ZAKLAD Z", "Люблін");
  // рапорт працівника: 100 год; години з фабрики (евіденція): 90 год
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 100 });
  await db.insert(factoryHoursTable).values({ workerId: w!.id, month: "2026-05", factoryId: fac!.id, hours: 90, source: "excel" });

  // джерело «години з фабрики» → у сводній РІВНО 90, самозвірка чиста
  const rf = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-05", source: "factory" });
  assert.equal(rf.status, 200);
  assert.equal(rf.body.created, 1);
  assert.equal(rf.body.verified, 1, "самозвірка перевірила записаний рядок");
  assert.deepEqual(rf.body.verifyMismatches, [], "передані години = години в сводній");
  let rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.hours, 90, "узято години фабрики, не рапорт");

  // рапорт із НУЛЕМ: джерело авторитетне — у сводну їде РІВНО 0 год
  // (кейс Samushonga 06.2026; модалка попереджає про такі рядки до перенесення)
  const [wz] = await db.insert(workersTable).values({ fullName: "Zerowy Raport", workerCode: "00003" }).returning();
  await db.insert(monthlyReportsTable).values({ workerId: wz!.id, month: "2026-05", factoryId: fac!.id, hoursReported: 0 });

  // джерело «рапорти працівників» (дефолт) → оновлення тим самим рядком на 100
  const rr = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-05", source: "reports" });
  assert.equal(rr.body.updated, 1);
  assert.deepEqual(rr.body.verifyMismatches, []);
  rows = await db.select().from(svodniRowsTable);
  assert.equal(rows.length, 2, "0-рапорт теж переноситься — окремим рядком");
  const main = rows.find(r => r.workerId === w!.id)!;
  assert.equal(main.hours, 100, "узято рапорт працівника");
  assert.equal(main.doWyplaty, 2500, "виплата перерахована: 100 × 25 нетто");
  const zero = rows.find(r => r.workerId === wz!.id)!;
  assert.equal(zero.hours, 0, "джерело авторитетне: 0 з рапорту = 0 у сводній");
  assert.deepEqual(rr.body.verifyMismatches, [], "самозвірка бачить і 0-рядок");

  // workerIds звужує скоуп до людей видимої вкладки (фірмові вкладки, сміттєві
  // пари поза списком) — переноситься лише хто в списку
  const rw = await request(app).post("/api/svodni/from-hours").set("Cookie", owner).set(H)
    .send({ month: "2026-05", source: "reports", workerIds: [w!.id] });
  assert.equal(rw.body.workers, 1, "лише людина зі списку workerIds");
});

test("cashWarnings: нал-бонус, а готівки < 500 — попередження вкладки; гейт sensitive", opts, async () => {
  // explicit id 12 = AGRAM_FACTORY_IDS: legacy-правило з нал-бонусом без версії в БД
  await db.insert(factoriesTable).values({ id: 12, name: "AGRAM MOTYCZ", city: "Люблін" } as any);
  const mk = async (name: string, over: Record<string, unknown> = {}) => {
    const [w] = await db.insert(workersTable).values({ fullName: name, agramCashBonus: true, legalStatus: "zus", ...over } as any).returning();
    return w!;
  };
  const wWarn = await mk("MALO GOTOWKI");                    // готівка 84 < 500 → попередження
  const wOk = await mk("DUZO GOTOWKI");                      // готівка 570 ≥ 500 → ні
  const wStud = await mk("STUDENT MLODY", { isStudent: true, under26: true }); // бонус не належить → ні
  const wSmall = await mk("CALA GOTOWKA");                   // вся мала виплата готівкою → ні
  const agram = (workerId: number, over: Record<string, unknown>) =>
    seedRow({ periodMonth: "2026-07", factoryLabel: "AGRAM MOTYCZ", factoryId: 12, workerId, linkStatus: "confirmed", ...over });
  await agram(wWarn.id, { rawName: "MALO GOTOWKI", hours: 84, rateNetto: 26.35, doWyplaty: 2143.4, konto: 2059.4, gotowka: 84, extras: { facBonus: 1 } });
  await agram(wOk.id, { rawName: "DUZO GOTOWKI", hours: 228, rateNetto: 27.85, doWyplaty: 6269.8, konto: 5699.8, gotowka: 570, extras: { facBonus: 2.5 } });
  await agram(wStud.id, { rawName: "STUDENT MLODY", isStudent: true, under26: true, hours: 100, rateNetto: 31.4, doWyplaty: 3140, konto: 3140, gotowka: 0 });
  await agram(wSmall.id, { rawName: "CALA GOTOWKA", hours: 12, rateNetto: 26.35, doWyplaty: 316.2, konto: 0, gotowka: 316.2, extras: { facBonus: 1 } });

  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const full = (await request(app).get("/api/svodni?month=2026-07").set("Cookie", owner)).body;
  assert.deepEqual(full.cashWarnings, [{ city: "Люблін", factoryLabel: "AGRAM MOTYCZ", name: "MALO GOTOWKI", gotowka: 84 }],
    "лише людина з нал-галочкою і готівкою < 500 (не студент, не повна мала виплата налом)");

  // без svodniSensitive попереджень нема (готівка — закритий шар)
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const rBase = (await request(app).get("/api/svodni?month=2026-07").set("Cookie", base)).body;
  assert.deepEqual(rBase.cashWarnings, [], "без sensitive — порожньо");
});

// ── «Очистити вкладку» з журналом і відновленням ─────────────────────────────
test("clear: рядки області (з сегментами) → журнал, вкладка порожня; restore повертає їх з перемапленим segment_of; лок — 409", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  await seedRow({ rawName: "KOWALSKI JAN" });
  await seedRow({ rawName: "NOWAK ANNA" });
  await seedRow({ rawName: "INNA WKLADKA", factoryLabel: "DRUGA" }); // інша вкладка — не чіпається
  const [parent] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.rawName, "NOWAK ANNA"));
  await seedRow({ rawName: "NOWAK ANNA", segmentOf: parent!.id, segmentLabel: "seg", hours: 60 });

  const scope = { month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" };
  const cleared = await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send(scope);
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.rowCount, 2, "лічить лише батьків");
  const left = await db.select().from(svodniRowsTable);
  assert.deepEqual(left.map(r => r.factoryLabel), ["DRUGA"], "лишилась лише інша вкладка");

  const list = await request(app).get("/api/svodni/clears?month=2026-06").set("Cookie", base);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].rowCount, 2);
  assert.deepEqual(list.body[0].preview, ["KOWALSKI JAN", "NOWAK ANNA"]);
  assert.equal(list.body[0].restoredAt, null);

  // повторне очищення порожньої вкладки — 400
  assert.equal((await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send(scope)).status, 400);

  // відновлення: батьки + сегмент із новим segment_of
  const restored = await request(app).post(`/api/svodni/clears/${list.body[0].id}/restore`).set("Cookie", base).set(H).send({});
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.body.restored, 2);
  assert.equal(restored.body.replaced, 0);
  const back = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.factoryLabel, "TESTOWA"));
  assert.equal(back.length, 3);
  const newParent = back.find(r => r.rawName === "NOWAK ANNA" && r.segmentOf == null)!;
  const seg = back.find(r => r.segmentOf != null)!;
  assert.equal(seg.segmentOf, newParent.id, "сегмент привʼязано до нового id батька");
  assert.equal(seg.hours, 60);
  assert.notEqual(newParent.id, parent!.id);
  const [snap] = await db.select().from(svodniClearsTable);
  assert.ok(snap!.restoredAt, "знімок позначено відновленим");
  assert.equal((await request(app).post(`/api/svodni/clears/${snap!.id}/restore`).set("Cookie", base).set(H).send({})).status, 409, "двічі не відновлюється");

  // лок → 409 і на clear, і на restore
  await db.insert(svodniLocksTable).values({ periodMonth: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" } as any);
  assert.equal((await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send(scope)).status, 409);
});

test("restore у непорожню вкладку: поточні рядки витісняються в журнал (restore_replace), не губляться", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  await seedRow({ rawName: "STARY RZAD" });
  const scope = { month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" };
  const c1 = await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send(scope);
  assert.equal(c1.status, 200);
  await seedRow({ rawName: "NOWY RZAD" });
  const r = await request(app).post(`/api/svodni/clears/${c1.body.id}/restore`).set("Cookie", base).set(H).send({});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.restored, 1);
  assert.equal(r.body.replaced, 1);
  const rows = await db.select().from(svodniRowsTable);
  assert.deepEqual(rows.map(x => x.rawName), ["STARY RZAD"]);
  const snaps = await request(app).get("/api/svodni/clears?month=2026-06&factoryLabel=TESTOWA").set("Cookie", base);
  assert.equal(snaps.body.length, 2);
  const replaced = snaps.body.find((s: any) => s.reason === "restore_replace");
  assert.ok(replaced, "витіснені рядки — окремим знімком");
  assert.deepEqual(replaced.preview, ["NOWY RZAD"]);
  assert.equal(replaced.restoredAt, null, "його теж можна відновити");
});

// ── очищення/видалення рядка повертає джерела знять у «до зняття» ────────────
async function seedMarkedSources() {
  const [w] = await db.insert(workersTable).values({ fullName: "Marked Zrodla" } as any).returning();
  const [fac] = await db.insert(factoriesTable).values({ name: "TESTOWA", city: "Люблін" } as any).returning();
  const [b] = await db.insert(workerBadaniaTable).values({ workerId: w!.id, amount: 150, enteredAt: "2026-05-01", deducted: true, deductedAt: "2026-06-30", deductedMonth: "2026-06" }).returning();
  const [c] = await db.insert(clothingItemsTable).values({ workerId: w!.id, itemType: "boots", price: 30, deducted: true, deductedMonth: "2026-06", deductedAmount: 30 } as any).returning();
  const [p] = await db.insert(penaltiesTable).values({ periodMonth: "2026-06", workerId: w!.id, factoryId: fac!.id, factoryLabel: "TESTOWA", city: "Люблін", amount: 100, deducted: true, deductedAt: "2026-06-30", deductedMonth: "2026-06" } as any).returning();
  const [a] = await db.insert(advanceRequestsTable).values({ workerId: w!.id, factoryId: fac!.id, amount: 500, status: "paid", svodniMonth: "2026-06", svodniAppliedAt: "2026-06-30" } as any).returning();
  // інша людина з позначкою в тому ж місяці — не чіпається
  const [w2] = await db.insert(workersTable).values({ fullName: "Inna Osoba" } as any).returning();
  const [b2] = await db.insert(workerBadaniaTable).values({ workerId: w2!.id, amount: 90, enteredAt: "2026-05-01", deducted: true, deductedMonth: "2026-06" }).returning();
  await seedRow({ rawName: "Marked Zrodla", workerId: w!.id, factoryId: fac!.id, linkStatus: "confirmed", zaliczkaBd: 150, odziez: 30, kara: 100, zaliczka: 500 });
  await seedRow({ rawName: "Inna Osoba", workerId: w2!.id, factoryId: fac!.id, linkStatus: "confirmed", zaliczkaBd: 90, factoryLabel: "DRUGA" });
  return { w: w!, fac: fac!, b: b!, c: c!, p: p!, a: a!, b2: b2! };
}
const markers = async (s: Awaited<ReturnType<typeof seedMarkedSources>>) => ({
  badania: (await db.select().from(workerBadaniaTable).where(eq(workerBadaniaTable.id, s.b.id)))[0]!,
  clothing: (await db.select().from(clothingItemsTable).where(eq(clothingItemsTable.id, s.c.id)))[0]!,
  penalty: (await db.select().from(penaltiesTable).where(eq(penaltiesTable.id, s.p.id)))[0]!,
  advance: (await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.id, s.a.id)))[0]!,
  other: (await db.select().from(workerBadaniaTable).where(eq(workerBadaniaTable.id, s.b2.id)))[0]!,
});

test("clear: бадання/одяг/штраф/залічка рядків → «не знято»; restore ставить позначки назад; перенесене тим часом деінде — пропускається", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const s = await seedMarkedSources();
  const scope = { month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" };
  const cleared = await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send(scope);
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.released, 4);
  let m = await markers(s);
  assert.equal(m.badania.deducted, false); assert.equal(m.badania.deductedMonth, null);
  assert.equal(m.clothing.deducted, false); assert.equal(m.clothing.deductedMonth, null); assert.equal(m.clothing.deductedAmount, null);
  assert.equal(m.penalty.deducted, false); assert.equal(m.penalty.deductedMonth, null);
  assert.equal(m.advance.svodniMonth, null); assert.equal(m.advance.svodniAppliedAt, null);
  assert.equal(m.other.deducted, true, "чужа вкладка — позначка лишилась");
  const list = await request(app).get("/api/svodni/clears?month=2026-06&factoryLabel=TESTOWA").set("Cookie", base);
  assert.equal(list.body[0].released, 4);
  assert.equal(list.body[0].sources, undefined, "тіло позначок у список не йде");

  // тим часом бадання перенесли в інший місяць — restore відмовляє (409), нічого не змінює
  await db.update(workerBadaniaTable).set({ deducted: true, deductedMonth: "2026-07" }).where(eq(workerBadaniaTable.id, s.b.id));
  const conflict = await request(app).post(`/api/svodni/clears/${list.body[0].id}/restore`).set("Cookie", base).set(H).send({});
  assert.equal(conflict.status, 409, conflict.text);
  assert.match(conflict.body.error, /бадання Marked Zrodla → 2026-07/);
  assert.equal((await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.factoryLabel, "TESTOWA"))).length, 0, "рядки не вставлено");
  assert.equal((await db.select().from(svodniClearsTable))[0]!.restoredAt, null, "знімок не позначено відновленим (транзакція відкотилась)");
  m = await markers(s);
  assert.equal(m.clothing.deducted, false, "решта позначок не чіпалась");
  // відмінили те перенесення → restore проходить, усі 4 позначки назад
  await db.update(workerBadaniaTable).set({ deducted: false, deductedMonth: null }).where(eq(workerBadaniaTable.id, s.b.id));
  const restored = await request(app).post(`/api/svodni/clears/${list.body[0].id}/restore`).set("Cookie", base).set(H).send({});
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.body.remarked, 4);
  m = await markers(s);
  assert.equal(m.badania.deducted, true); assert.equal(m.badania.deductedMonth, "2026-06"); assert.equal(m.badania.deductedAt, "2026-06-30");
  assert.equal(m.clothing.deducted, true); assert.equal(m.clothing.deductedMonth, "2026-06"); assert.equal(m.clothing.deductedAmount, 30);
  assert.equal(m.penalty.deducted, true); assert.equal(m.penalty.deductedAt, "2026-06-30");
  assert.equal(m.advance.svodniMonth, "2026-06"); assert.equal(m.advance.svodniAppliedAt, "2026-06-30");
});

test("DELETE /svodni/rows/:id теж повертає джерела рядка у «до зняття»", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const s = await seedMarkedSources();
  const [row] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.rawName, "Marked Zrodla"));
  const r = await request(app).delete(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.released, 4);
  const m = await markers(s);
  assert.equal(m.badania.deducted, false); assert.equal(m.clothing.deducted, false);
  assert.equal(m.penalty.deducted, false); assert.equal(m.advance.svodniMonth, null);
  assert.equal(m.other.deducted, true);
});

test("DELETE рядка: бадання/одяг без фабрики НЕ звільняються, коли в людини лишається інший рядок місяця з тією ж колонкою (неоднозначно)", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const s = await seedMarkedSources();
  // другий рядок тієї ж людини в іншій вкладці — теж із Zaliczka BD і Kara (штраф має фабрику → однозначний)
  await seedRow({ rawName: "Marked Zrodla", workerId: s.w.id, factoryId: null, linkStatus: "confirmed", zaliczkaBd: 150, kara: 50, factoryLabel: "DRUGA" });
  const [row] = await db.select().from(svodniRowsTable).where(and(eq(svodniRowsTable.rawName, "Marked Zrodla"), eq(svodniRowsTable.factoryLabel, "TESTOWA")));
  const r = await request(app).delete(`/api/svodni/rows/${row!.id}`).set("Cookie", base).set(H);
  assert.equal(r.status, 200, r.text);
  const m = await markers(s);
  assert.equal(m.badania.deducted, true, "бадання — неоднозначно, лишилось «знято»");
  assert.equal(m.clothing.deducted, false, "одяг — лише в видаленому рядку, звільнено");
  assert.equal(m.advance.svodniMonth, null, "залічка з фабрикою — однозначна");
  assert.equal(m.penalty.deducted, true, "штраф: у DRUGA factory_id NULL матчить будь-яку фабрику → неоднозначно");
  assert.equal(r.body.released, 2);
  assert.equal(r.body.ambiguous, 2);
});

test("PATCH: стерта брутто-ставка обнуляє brutto, навіть коли «до виплати» від нетто ще рахується", opts, async () => {
  await seedRow();
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H).send({ field: "rateBrutto", value: "" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.brutto, null);
  assert.equal(r.body.doWyplaty, 4056, "нетто-база ціла — виплата лишилась");
});

test("PATCH: стерті години/ставка обнуляють «до виплати», brutto, konto, готівку (не лишають старих)", opts, async () => {
  await seedRow({ extras: { nocneH: 10, doplataNocna: 3.5 } });
  await seedRole("svodniFull", ["svodni", "svodniSensitive"], ["/svodni"]);
  const full = (await seedAdmin({ role: "svodniFull", name: "Full" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const r = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H).send({ field: "hours", value: "" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.hours, null);
  assert.equal(r.body.doWyplaty, null);
  assert.equal(r.body.brutto, null);
  assert.equal(r.body.konto, null);
  assert.equal(r.body.gotowka, null);
  // години повернули — похідні знову рахуються
  const r2 = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", full).set(H).send({ field: "hours", value: 100 });
  assert.equal(r2.body.doWyplaty, 2570, "100×25.35 + 10×3.5");
  assert.equal(r2.body.brutto, 3140);
});

test("from-hours після «Очистити вкладку»: рядки повертаються у вкладку зі старою (легасі) назвою, не в нову з назвою фабрики", opts, async () => {
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase", name: "Base" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "AGRAM LUBLIN", city: "Люблін", rateBrutto: 31.4, rateNetto: 25.35 } as any).returning();
  await seedPayrollRegion("AGRAM LUBLIN", "Люблін");
  const [w] = await db.insert(workersTable).values({ fullName: "Legacy Tab", factoryId: fac!.id, legalStatus: "oswiadczenie" } as any).returning();
  await db.insert(monthlyReportsTable).values({ workerId: w!.id, month: "2026-06", factoryId: fac!.id, hoursReported: 100 });
  // вкладка місяця під старою Google-назвою «AGRAM» (рядок іншої людини)
  const [w2] = await db.insert(workersTable).values({ fullName: "Other Person" } as any).returning();
  await seedRow({ rawName: "Other Person", workerId: w2!.id, factoryId: fac!.id, factoryLabel: "AGRAM", linkStatus: "confirmed" });
  // поки вкладка жива — from-hours кладе нову людину в неї
  let r = await request(app).post("/api/svodni/from-hours").set("Cookie", base).set(H).send({ month: "2026-06", factoryId: fac!.id });
  assert.equal(r.status, 200, r.text);
  let mine = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  assert.equal(mine[0]?.factoryLabel, "AGRAM", "живі рядки місяця задають назву вкладки");
  // очистили вкладку → знову from-hours → та сама назва, не «AGRAM LUBLIN»
  const cleared = await request(app).post("/api/svodni/clear").set("Cookie", base).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "AGRAM" });
  assert.equal(cleared.status, 200, cleared.text);
  r = await request(app).post("/api/svodni/from-hours").set("Cookie", base).set(H).send({ month: "2026-06", factoryId: fac!.id });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.created, 1);
  mine = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.factoryLabel, "AGRAM");
  assert.equal(mine[0]!.hours, 100);
});

// ── Авто-застосування зміни статусу за документами (29.09.2026) ─────────────
import { autoApplyEffectiveChange } from "./svodni.ts";
test("зміна за документами: незалочений рядок отримує статус одразу; dismiss застосованої — 400", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Kowalski Jan", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false, birthDate: "2004-05-05",
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false });
  // запис журналу, який пише движок (adminId NULL, ще не застосований)
  const [c] = await db.insert(workerChangesTable).values({ workerId: w!.id, field: "effectiveLegalStatus", oldValue: null, newValue: "student", effectiveDate: "2026-06-01", adminId: null }).returning();
  const r = await autoApplyEffectiveChange(c!.id);
  assert.deepEqual(r, { applied: 1, skippedLocked: 0 });
  const [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.legalStatus, "student"); assert.equal(row!.legalSource, "documents");
  assert.equal(row!.isStudent, true); assert.equal(row!.konto, 5024, "студент до 26 → все на конто");
  const [entry] = await db.select().from(workerChangesTable).where(eq(workerChangesTable.id, c!.id));
  assert.equal((entry!.appliedRows as any[]).length, 1); assert.equal(entry!.skippedLocked, null); assert.equal(entry!.adminId, null, "автоматично");
  // повторний виклик — ідемпотентний (уже застосовано)
  assert.deepEqual(await autoApplyEffectiveChange(c!.id), { applied: 0, skippedLocked: 0 });
  const d = await request(app).post(`/api/svodni/profile-change/${c!.id}/dismiss`).set("Cookie", owner).set(H);
  assert.equal(d.status, 400, "застосовану зміну не відхиляють — лише «Видалити зміну»");
});

test("зміна за документами під локом: чекає розлоку; відхилена при розлоку має admin_id і повертається кнопкою «Повернути»", opts, async () => {
  const { cookie: owner, adminId } = await seedAdmin({ role: "owner" });
  const [w] = await db.insert(workersTable).values({
    fullName: "Nowak Anna", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false, birthDate: "2004-05-05",
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false });
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  const [c] = await db.insert(workerChangesTable).values({ workerId: w!.id, field: "effectiveLegalStatus", oldValue: null, newValue: "student", effectiveDate: "2026-06-01", adminId: null }).returning();
  assert.deepEqual(await autoApplyEffectiveChange(c!.id), { applied: 0, skippedLocked: 1 });
  let [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.isStudent, false, "залочений рядок не чіпаємо");
  // у ревʼю при розлоку зміна є; розлок без прийняття → відхилено з admin_id
  const p = await request(app).post("/api/svodni/lock-pending").set("Cookie", owner).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal(p.body.changes.length, 1); assert.equal(p.body.changes[0].field, "effectiveLegalStatus");
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA", applyChangeIds: [] });
  let [entry] = await db.select().from(workerChangesTable).where(eq(workerChangesTable.id, c!.id));
  assert.ok(entry!.reviewDismissedAt, "відхилено при розлоку"); assert.equal(entry!.adminId, adminId, "хто відхилив — записано");
  // «Повернути»: область уже незалочена → застосовується одразу
  const rs = await request(app).post(`/api/svodni/profile-change/${c!.id}/restore`).set("Cookie", owner).set(H);
  assert.equal(rs.status, 200); assert.equal(rs.body.applied, 1);
  [entry] = await db.select().from(workerChangesTable).where(eq(workerChangesTable.id, c!.id));
  assert.equal(entry!.reviewDismissedAt, null); assert.equal((entry!.appliedRows as any[]).length, 1);
  [row] = await db.select().from(svodniRowsTable);
  assert.equal(row!.legalStatus, "student"); assert.equal(row!.konto, 5024);
  // повторне «Повернути» — 400 (не відхилена)
  assert.equal((await request(app).post(`/api/svodni/profile-change/${c!.id}/restore`).set("Cookie", owner).set(H)).status, 400);
});

test("зміна за документами: авто в незалочену A, залочена B відхилена при розлоку → «Повернути» добирає лише B", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [w] = await db.insert(workersTable).values({
    fullName: "Wisniewski Piotr", hourlyRate: 31.4, hourlyRateNetto: 25.35, isStudent: false, under26: false, birthDate: "2004-05-05",
  }).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false, factoryLabel: "TESTOWA" });
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", isStudent: false, under26: false, factoryLabel: "DRUGA" });
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "DRUGA" });
  const [c] = await db.insert(workerChangesTable).values({ workerId: w!.id, field: "effectiveLegalStatus", oldValue: null, newValue: "student", effectiveDate: "2026-06-01", adminId: null }).returning();
  assert.deepEqual(await autoApplyEffectiveChange(c!.id), { applied: 1, skippedLocked: 1 });
  const rowsA = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.factoryLabel, "TESTOWA"));
  assert.equal(rowsA[0]!.isStudent, true, "незалочена A застосована одразу");
  // розлок B без прийняття → відхилено; повторний авто-прохід нічого не робить
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H).send({ month: "2026-06", city: "Люблін", factoryLabel: "DRUGA", applyChangeIds: [] });
  assert.deepEqual(await autoApplyEffectiveChange(c!.id), { applied: 0, skippedLocked: 0 });
  let rowsB = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.factoryLabel, "DRUGA"));
  assert.equal(rowsB[0]!.isStudent, false);
  // «Повернути» → добирає лише B (A не переписується вдруге)
  const rs = await request(app).post(`/api/svodni/profile-change/${c!.id}/restore`).set("Cookie", owner).set(H);
  assert.equal(rs.status, 200); assert.equal(rs.body.applied, 1);
  rowsB = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.factoryLabel, "DRUGA"));
  assert.equal(rowsB[0]!.isStudent, true);
  const [entry] = await db.select().from(workerChangesTable).where(eq(workerChangesTable.id, c!.id));
  assert.equal((entry!.appliedRows as any[]).length, 2); assert.equal(entry!.skippedLocked, null);
});

// ── «Усе на конто» (08.12.2026): кнопка рядка на цей місяць і правило фабрики ──
test("POST /svodni/rows/:id/konto-all: уся виплата на конто, години понад відпрацьовані; скасування повертає розклад до кліку", opts, async () => {
  // оформлений, 100 год на конто з 160: 2535 конто + 1521 готівкою (розклад вписано вручну)
  await seedRow({ isStudent: false, under26: false, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26" } });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const on = await request(app).post(`/api/svodni/rows/${row!.id}/konto-all`).set("Cookie", owner).set(H).send({ on: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.konto, 4056, "уся виплата на конто");
  assert.equal(on.body.ksiegNetto, 4056);
  assert.equal(on.body.gotowka, 0);
  assert.equal(on.body.hoursDeclared, 160, "4056 ÷ 25,35 = 160");
  assert.ok(on.body.extras.kontoAll?.by, "позначка з автором");
  // правка клітинки позначку не скидає: премія 300 → на конто 4356, години 171,83 > 160 відпрацьованих
  const edit = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H).send({ field: "premia", value: 300 });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.konto, 4356);
  assert.equal(edit.body.gotowka, 0);
  assert.equal(edit.body.hoursDeclared, 171.83, "księg. години понад відпрацьовані");
  assert.ok(edit.body.extras.kontoAll, "позначка на місці");
  // повторне «увімкнути» нічого не ламає
  const again = await request(app).post(`/api/svodni/rows/${row!.id}/konto-all`).set("Cookie", owner).set(H).send({ on: true });
  assert.equal(again.status, 200);
  assert.equal(again.body.konto, 4356);
  // скасування після зміни виплати — перерахунок за звичайними правилами (премія понад години — готівкою)
  const off = await request(app).post(`/api/svodni/rows/${row!.id}/konto-all`).set("Cookie", owner).set(H).send({ on: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.extras.kontoAll, undefined);
  assert.equal(off.body.konto, 4056, "стеля: 160 год × 25,35");
  assert.equal(off.body.gotowka, 300);
});

test("konto-all: скасування без змін у рядку повертає розклад точно як був (вкл. ручні księgowe); гейти", opts, async () => {
  await seedRow({ isStudent: false, under26: false, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26" } });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  await seedRole("svodniBase", ["svodni"], ["/svodni"]);
  const base = (await seedAdmin({ role: "svodniBase" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const url = `/api/svodni/rows/${row!.id}/konto-all`;
  // без закритого шару — 403; без CSRF-заголовка — 403
  assert.equal((await request(app).post(url).set("Cookie", base).set(H).send({ on: true })).status, 403);
  assert.equal((await request(app).post(url).set("Cookie", owner).send({ on: true })).status, 403);
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: true }).expect(200);
  const off = await request(app).post(url).set("Cookie", owner).set(H).send({ on: false });
  assert.equal(off.status, 200);
  for (const [k, v] of [["hoursDeclared", 100], ["ksiegBrutto", 3140], ["ksiegNetto", 2535], ["konto", 2535], ["gotowka", 1521]] as const)
    assert.equal(off.body[k], v, `${k} як до кліку`);
  // немає готівки (уже все на конто) — 409; затверджена вкладка — 409
  await db.update(svodniRowsTable).set({ konto: 4056, ksiegNetto: 4056, gotowka: 0 }).where(eq(svodniRowsTable.id, row!.id));
  assert.equal((await request(app).post(url).set("Cookie", owner).set(H).send({ on: true })).status, 409);
  await db.update(svodniRowsTable).set({ konto: 2535, ksiegNetto: 2535, gotowka: 1521 }).where(eq(svodniRowsTable.id, row!.id));
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H)
    .send({ month: "2026-06", city: "Люблін", factoryLabel: "TESTOWA" }).expect(200);
  assert.equal((await request(app).post(url).set("Cookie", owner).set(H).send({ on: true })).status, 409);
});

test("правило фабрики kontoAll: версія з «діє з» кладе на конто всю виплату; раніший місяць не чіпає", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "TESTOWA", city: "Люблін" } as any).returning();
  // нетто 26,24 > księg. 25,35 + нічні: до виплати 228 × 26,24 + 89 × 3,50 = 6 294,22
  const mk = (periodMonth: string) => seedRow({
    periodMonth, factoryId: fac!.id, hours: 228, rateBrutto: 32.5, rateNetto: 26.24, doWyplaty: 6294.22,
    hoursDeclared: 228, ksiegBrutto: 7159.2, ksiegNetto: 5779.8, konto: 5779.8, gotowka: 514.42,
    isStudent: false, under26: false, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26", nocneH: 89, doplataNocna: 3.5 },
  });
  await mk("2026-10"); await mk("2026-11");
  const created = await request(app).post("/api/svodni/factory-rules").set("Cookie", owner).set(H)
    .send({ factoryId: fac!.id, effectiveFrom: "2026-11-01", kontoAll: true });
  assert.equal(created.status, 200);
  assert.equal(created.body.kontoAll, true);
  const impact = await request(app).post("/api/svodni/factory-rules/impact").set("Cookie", owner).set(H)
    .send({ factoryId: fac!.id, fromMonth: "2026-10" });
  assert.equal(impact.status, 200);
  assert.deepEqual(impact.body.rows.map((r: any) => r.month), ["2026-11"], "жовтень — за старими правилами, без змін");
  await request(app).post("/api/svodni/factory-rules/recompute").set("Cookie", owner).set(H)
    .send({ factoryId: fac!.id, fromMonth: "2026-10" }).expect(200);
  const rows = await db.select().from(svodniRowsTable).orderBy(svodniRowsTable.periodMonth);
  assert.equal(rows[0]!.konto, 5779.8, "жовтень не зачеплено");
  assert.equal(rows[1]!.konto, 6294.22, "листопад: усе на конто");
  assert.equal(rows[1]!.gotowka, 0);
  assert.equal(rows[1]!.hoursDeclared, 248.29, "6294,22 ÷ 25,35");
  // галочку зняли — листопад повертається під стелю відпрацьованих годин
  await request(app).patch(`/api/svodni/factory-rules/${created.body.id}`).set("Cookie", owner).set(H).send({ kontoAll: false }).expect(200);
  await request(app).post("/api/svodni/factory-rules/recompute").set("Cookie", owner).set(H)
    .send({ factoryId: fac!.id, fromMonth: "2026-11" }).expect(200);
  const [, nov] = await db.select().from(svodniRowsTable).orderBy(svodniRowsTable.periodMonth);
  assert.equal(nov!.konto, 5779.8);
  assert.equal(nov!.gotowka, 514.42);
});

test("konto-all: змінився ввід (год. повідомлення) — скасування не повертає застарілий знімок; ручна правка конто знімає позначку; Лодзь — доплата теж на конто", opts, async () => {
  await seedRow({ isStudent: false, under26: false, hoursNotified: 100, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26" } });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const url = `/api/svodni/rows/${row!.id}/konto-all`;
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: true }).expect(200);
  // під позначкою міняємо години повідомлення 100 → 120: знімок (100 год на конто) застарів
  await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H).send({ field: "hoursNotified", value: 120 }).expect(200);
  const off = await request(app).post(url).set("Cookie", owner).set(H).send({ on: false });
  assert.equal(off.body.hoursDeclared, 120, "перераховано за новими годинами повідомлення");
  assert.equal(off.body.konto, 3042);
  assert.equal(off.body.gotowka, 1014);
  // ручна правка конто на позначеному рядку знімає позначку
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: true }).expect(200);
  const manual = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H).send({ field: "konto", value: 2000 });
  assert.equal(manual.status, 200);
  assert.equal(manual.body.extras.kontoAll, undefined, "ручний розклад сильніший");
  assert.equal(manual.body.gotowka, 2056);
  // Лодзь: Dopłata ES поверх «до виплати» — з позначкою на конто йде і вона, готівки нуль і після правки
  await db.update(svodniRowsTable).set({ city: "Лодзь", konto: 2535, ksiegNetto: 2535, gotowka: 1671, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26", doplataEs: 150 } }).where(eq(svodniRowsTable.id, row!.id));
  const lodz = await request(app).post(url).set("Cookie", owner).set(H).send({ on: true });
  assert.equal(lodz.body.konto, 4206, "4056 + 150 доплати");
  assert.equal(lodz.body.gotowka, 0);
  const lodzEdit = await request(app).patch(`/api/svodni/rows/${row!.id}`).set("Cookie", owner).set(H).send({ field: "extras.doplataEs", value: 300 });
  assert.equal(lodzEdit.status, 200);
  assert.equal(lodzEdit.body.konto, 4356);
  assert.equal(lodzEdit.body.gotowka, 0);
});

test("konto-all: побажання в профілі змінили, поки стояла позначка, — скасування перераховує, а не повертає старий знімок; ознака «правили на сайті» повертається", opts, async () => {
  const [w] = await db.insert(workersTable).values({ fullName: "KOWALSKI JAN", language: "pl", isActive: true } as any).returning();
  await seedRow({ workerId: w!.id, linkStatus: "confirmed", manual: false, isStudent: false, under26: false, extras: { zusStatus: "Zgłoszony, Powiadomienie, Wyżej 26" } });
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [row] = await db.select().from(svodniRowsTable);
  const url = `/api/svodni/rows/${row!.id}/konto-all`;
  // без змін: скасування повертає і розклад, і manual=false (рядок, якого на сайті не правили)
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: true }).expect(200);
  assert.equal((await db.select().from(svodniRowsTable))[0]!.manual, true, "поки позначка стоїть — рядок сайту");
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: false }).expect(200);
  const [back] = await db.select().from(svodniRowsTable);
  assert.equal(back!.konto, 2535); assert.equal(back!.gotowka, 1521); assert.equal(back!.manual, false);
  // позначка стоїть, у профілі зʼявилось побажання «1000 на конто»: знімок 2535/1521 застарів
  await request(app).post(url).set("Cookie", owner).set(H).send({ on: true }).expect(200);
  await db.update(workersTable).set({ payoutPrefKind: "amount", payoutPrefValue: 1000 } as any).where(eq(workersTable.id, w!.id));
  const off = await request(app).post(url).set("Cookie", owner).set(H).send({ on: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.konto, 1000, "за новим побажанням профілю");
  assert.equal(off.body.gotowka, 3056);
});

test("#82: статус з дати початку роботи не ріже рядок; кнопка «усі оформлені» зшиває частини й скасовується", opts, async () => {
  const owner = (await seedAdmin({ role: "owner" })).cookie;
  const [fac] = await db.insert(factoriesTable).values({ name: "TESTOWA", rateBrutto: 31.4, rateNetto: 25.35 } as any).returning();
  // (1) почав 24.11, явок нема, рапорт 8 год: зміна статусу з 24.11 → увесь місяць з новим статусом
  const [w] = await db.insert(workersTable).values({ fullName: "Start Late", isStudent: false, under26: false, firstWorkDate: "2026-11-24" } as any).returning();
  await seedRow({ periodMonth: "2026-11", workerId: w!.id, linkStatus: "confirmed", factoryId: fac!.id, rawName: "START LATE",
    hours: 8, doWyplaty: 202.8, hoursDeclared: null, ksiegBrutto: null, ksiegNetto: null, gotowka: 202.8, konto: 0 });
  const [row] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w!.id));
  const ap = await request(app).post("/api/svodni/profile-apply").set("Cookie", owner).set(H)
    .send({ workerId: w!.id, from: "2026-11-24", rowIds: [row!.id], changes: { legalStatus: "karta_pobytu" } });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const segs1 = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.segmentOf, row!.id));
  assert.equal(segs1.length, 0, "до першого робочого дня годин нема — рядок не ріжеться");
  const [r1] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, row!.id));
  assert.equal(r1!.legalStatus, "karta_pobytu");
  assert.equal(r1!.konto, 202.8, "усі 8 год оформлені — на конто");

  // (2) уже порізаний рядок (частина без статусу + karta_pobytu) → «усі оформлені»
  const [w2] = await db.insert(workersTable).values({ fullName: "Cut Row", isStudent: false, under26: false } as any).returning();
  await seedRow({ periodMonth: "2026-11", workerId: w2!.id, linkStatus: "confirmed", factoryId: fac!.id, rawName: "CUT ROW",
    hours: 8, doWyplaty: 202.8, legalStatus: "karta_pobytu", legalSource: "documents" });
  const [p] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.workerId, w2!.id));
  const base = { periodMonth: "2026-11", city: "Люблін", firm: "ES", factoryLabel: "TESTOWA", rawName: "CUT ROW", workerId: w2!.id, linkStatus: "confirmed",
    factoryId: fac!.id, rateBrutto: 31.4, rateNetto: 25.35, isStudent: false, under26: false, hr: {}, sheetValues: {}, segmentOf: p!.id, manual: true };
  await db.insert(svodniRowsTable).values([
    { ...base, hours: 6.13, segmentFrom: "2026-11-01", segmentTo: "2026-11-23", extras: { segLegal: "" } },
    { ...base, hours: 1.87, segmentFrom: "2026-11-24", segmentTo: "2026-11-30", extras: { segLegal: "karta_pobytu" } },
  ] as any);
  const on = await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({});
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.merged, true); assert.equal(on.body.legal, "karta_pobytu");
  assert.equal((await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.segmentOf, p!.id))).length, 0, "частини зшито");
  const [p2] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, p!.id));
  assert.equal(p2!.legalStatus, "karta_pobytu"); assert.equal(p2!.konto, 202.8); assert.equal(p2!.gotowka, 0);
  assert.ok((p2!.extras as any).legalAll, "позначка для скасування");
  // повторно — 409 (нема частин)
  assert.equal((await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({})).status, 409);
  // скасувати → порізку повернуто
  const off = await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({ on: false });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const back = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.segmentOf, p!.id));
  assert.deepEqual(back.map(s => [s.segmentFrom, s.hours, (s.extras as any).segLegal]).sort(), [["2026-11-01", 6.13, ""], ["2026-11-24", 1.87, "karta_pobytu"]]);
  const [p3] = await db.select().from(svodniRowsTable).where(eq(svodniRowsTable.id, p!.id));
  assert.equal((p3!.extras as any).legalAll, undefined);
  // ще раз «усі оформлені», потім правка ставки → скасування відмовляє (не затирає нову правку)
  assert.equal((await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({})).status, 200);
  assert.equal((await request(app).patch(`/api/svodni/rows/${p!.id}`).set("Cookie", owner).set(H).send({ field: "rateNetto", value: 26 })).status, 200);
  assert.equal((await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({ on: false })).status, 409);
  // лок → 409
  await request(app).post("/api/svodni/lock").set("Cookie", owner).set(H).send({ month: "2026-11", city: "Люблін", factoryLabel: "TESTOWA" });
  assert.equal((await request(app).post(`/api/svodni/rows/${p!.id}/legal-all`).set("Cookie", owner).set(H).send({})).status, 409);
});

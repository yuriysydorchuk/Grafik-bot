// «Люди фабрики» = основна ∪ чинна додаткова (lib/factoryPeople.ts, 06.12.2026): людину з кількома
// фабриками списки знаходили лише по основній — фільтри працівників, пул графіку, вибір фабрики рапорту.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import {
  app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, factoriesTable, companiesTable,
  scheduleWeeksTable, scheduleEntriesTable,
} from "../test/harness.ts";
import { workerFactoriesTable } from "@workspace/db";
import { sendText, resetSent, sentText } from "../test/botHarness.ts";
import { worksAtFactorySql } from "../lib/factoryPeople.ts";
import { clearState } from "../bot/state.ts";
import { reportMonthFor, nowWarsaw } from "../bot/time.ts";
import { t } from "../bot/i18n.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const TG = "850100";
beforeEach(async () => { if (hasTestDb) { await resetDb(); resetSent(); clearState(TG); } });
after(async () => { if (hasTestDb) await closeDb(); });

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toLocaleDateString("sv-SE"); };
async function factory(name: string, companyId: number | null = null) { const [f] = await db.insert(factoriesTable).values({ name, companyId } as any).returning(); return f!; }
const idsAt = async (factoryId: number, from: string, to?: string) => (await db.select({ id: workersTable.id }).from(workersTable)
  .where(and(eq(workersTable.isActive, true), worksAtFactorySql(factoryId, from, to)))).map(r => r.id);

test("предикат: основна, чинна додаткова — так; закрита й ще не почата додаткова — ні (а в тижні початку — так)", opts, async () => {
  const [a, b, c, d] = [await factory("A"), await factory("B"), await factory("C"), await factory("D")];
  const [w] = await db.insert(workersTable).values({ fullName: "Multi Anna", isActive: true, factoryId: a.id }).returning();
  const now = today();
  await db.insert(workerFactoriesTable).values([
    { workerId: w!.id, factoryId: b.id, validFrom: addDays(now, -30) },
    { workerId: w!.id, factoryId: c.id, validFrom: addDays(now, -60), validTo: addDays(now, -1) },
    { workerId: w!.id, factoryId: d.id, validFrom: addDays(now, 3) },
  ]);
  assert.deepEqual(await idsAt(a.id, now), [w!.id]);
  assert.deepEqual(await idsAt(b.id, now), [w!.id]);
  assert.deepEqual(await idsAt(c.id, now), [], "закрита вчора — сьогодні не людина фабрики");
  assert.deepEqual(await idsAt(c.id, addDays(now, -1)), [], "valid_to — перший день БЕЗ фабрики");
  assert.deepEqual(await idsAt(c.id, addDays(now, -2)), [w!.id]);
  assert.deepEqual(await idsAt(d.id, now), [], "ще не почалась");
  assert.deepEqual(await idsAt(d.id, now, addDays(now, 6)), [w!.id], "тиждень, у якому фабрика починається");
});

test("GET /workers: фільтр фабрики й фірми знаходить по додатковій; GET /schedule: пул «доступні» додаткової фабрики", opts, async () => {
  const owner = await seedAdmin({ role: "owner" });
  const [es] = await db.insert(companiesTable).values({ name: "ES" } as any).returning();
  const [kx] = await db.insert(companiesTable).values({ name: "KX" } as any).returning();
  const a = await factory("A", es!.id), b = await factory("B", kx!.id);
  const [w] = await db.insert(workersTable).values({ fullName: "Multi Anna", isActive: true, factoryId: a.id, companyId: es!.id }).returning();
  const [solo] = await db.insert(workersTable).values({ fullName: "Solo Piotr", isActive: true, factoryId: a.id, companyId: es!.id }).returning();
  await db.insert(workerFactoriesTable).values({ workerId: w!.id, factoryId: b.id });

  const list = await request(app).get("/api/workers").set("Cookie", owner.cookie);
  const row = list.body.find((r: any) => r.id === w!.id);
  assert.deepEqual(row.extraFactoryIds, [b.id]);
  assert.deepEqual(row.extraCompanyIds, [kx!.id], "фірма додаткової фабрики — фірма фабрики, коли в рядку не вказана");
  assert.deepEqual(list.body.find((r: any) => r.id === solo!.id).extraCompanyIds, []);
  const byB = await request(app).get(`/api/workers?factoryId=${b.id}`).set("Cookie", owner.cookie);
  assert.deepEqual(byB.body.map((r: any) => r.id), [w!.id]);

  const sch = await request(app).get(`/api/schedule?weekStart=2026-12-14&factoryId=${b.id}`).set("Cookie", owner.cookie);
  assert.equal(sch.status, 200, JSON.stringify(sch.body));
  assert.deepEqual(sch.body.available.mon.map((x: any) => x.workerId), [w!.id], "людина з додатковою фабрикою — у пулі цієї фабрики");
});

test("бот, місячний рапорт: фабрика з розісланої зміни draft-тижня є у виборі; нерозіслана чернетка — ні", opts, async () => {
  const a = await factory("A"), b = await factory("B"), c = await factory("C");
  const [w] = await db.insert(workersTable).values({ fullName: "Multi Anna", workerCode: "90100", telegramId: TG, isActive: true, factoryId: a.id, language: "uk" }).returning();
  await db.insert(workerFactoriesTable).values({ workerId: w!.id, factoryId: b.id });
  // понеділок усередині місяця рапорту (щоб тиждень цілком лежав у ньому)
  const month = reportMonthFor(nowWarsaw());
  let mon = `${month}-10`; while (new Date(mon + "T12:00:00").getDay() !== 1) mon = addDays(mon, 1);
  const [week] = await db.insert(scheduleWeeksTable).values({ weekStart: mon, status: "draft" } as any).returning();
  await db.insert(scheduleEntriesTable).values({ weekId: week!.id, workerId: w!.id, factoryId: c.id, dayOfWeek: "tue", shift: "1", status: "scheduled" } as any);

  await sendText(TG, t("uk", "menu.report"));
  assert.ok(!sentText().includes("Оберіть фабрику"), "нерозіслана чернетка на C не додає фабрику — лишається одна (основна)");

  resetSent(); clearState(TG);
  await db.insert(scheduleEntriesTable).values({ weekId: week!.id, workerId: w!.id, factoryId: b.id, dayOfWeek: "mon", shift: "1", status: "scheduled", sentAt: new Date() } as any);
  await sendText(TG, t("uk", "menu.report"));
  assert.ok(sentText().includes("Оберіть фабрику"), `розіслана зміна на B у draft-тижні → вибір фабрики; бот відповів: ${sentText()}`);
});

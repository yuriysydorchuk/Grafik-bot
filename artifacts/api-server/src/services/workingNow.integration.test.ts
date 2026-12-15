// «Працює зараз» (#89, 15.12.2026): слід роботи за 20 днів, зміна в графіку наперед або новий найм —
// сторінка «Легалізація» типово показує лише таких, плитка дашборду рахує лише їх.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import {
  app, hasTestDb, resetDb, closeDb, seedAdmin, db,
  workersTable, factoriesTable, scheduleWeeksTable, scheduleEntriesTable, factoryHoursTable, workerChangesTable,
} from "../test/harness.ts";
import { loadWorkNow, WORKING_NOW_DAYS } from "./workingNow.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

test("loadWorkNow: слід за 20 днів, зміна наперед, новий найм і повернення — працює; давній слід, відсутність і порожньо — ні", opts, async () => {
  const today = "2026-12-15";
  const [f] = await db.insert(factoriesTable).values({ name: "SUSHI" } as any).returning();
  const old = new Date("2026-06-01T10:00:00");
  const mk = async (fullName: string, createdAt: Date = old) => (await db.insert(workersTable).values({ fullName, factoryId: f!.id, isActive: true, createdAt } as any).returning())[0]!;
  const recent = await mk("Aaa Recent"), stale = await mk("Bbb Stale"), planned = await mk("Ccc Planned"), empty = await mk("Ddd Empty");
  const fresh = await mk("Eee Fresh", new Date("2026-12-05T10:00:00")), back = await mk("Fff Back"), absent = await mk("Ggg Absent"), hours = await mk("Hhh Hours");
  const week = async (weekStart: string) => (await db.insert(scheduleWeeksTable).values({ weekStart, status: "approved" }).returning())[0]!;
  const w1 = await week("2026-12-07"), w0 = await week("2026-11-09"), w2 = await week("2026-12-14");
  const entry = (weekId: number, workerId: number, dayOfWeek: string, status: string) =>
    db.insert(scheduleEntriesTable).values({ weekId, workerId, factoryId: f!.id, dayOfWeek, shift: "1", status } as any);
  await entry(w1.id, recent.id, "thu", "present");   // 10.12 — 5 днів тому
  await entry(w0.id, stale.id, "tue", "present");    // 10.11 — 35 днів тому
  await entry(w2.id, planned.id, "thu", "scheduled"); // 17.12 — зміна наперед
  await entry(w2.id, absent.id, "wed", "absent");    // 16.12, але «відсутній» — не зміна
  await db.insert(workerChangesTable).values({ workerId: back.id, field: "restored", oldValue: null, newValue: "1", effectiveDate: "2026-12-01" } as any);
  await db.insert(factoryHoursTable).values({ workerId: hours.id, month: "2026-12", factoryId: f!.id, hours: 16, days: { "2026-12-02": 8, "2026-12-03": 8 } } as any);

  const m = await loadWorkNow([recent, stale, planned, empty, fresh, back, absent, hours].map(w => w.id), today);
  assert.equal(WORKING_NOW_DAYS, 20);
  assert.deepEqual([m.get(recent.id)!.now, m.get(recent.id)!.last, m.get(recent.id)!.lastSource], [true, "2026-12-10", "явка"]);
  assert.deepEqual([m.get(stale.id)!.now, m.get(stale.id)!.last], [false, "2026-11-10"]);
  assert.deepEqual([m.get(planned.id)!.now, m.get(planned.id)!.last, m.get(planned.id)!.next], [true, null, "2026-12-17"]);
  assert.deepEqual([m.get(empty.id)!.now, m.get(empty.id)!.last, m.get(empty.id)!.next, m.get(empty.id)!.hired], [false, null, null, null]);
  assert.deepEqual([m.get(fresh.id)!.now, m.get(fresh.id)!.hired], [true, "2026-12-05"]);
  assert.deepEqual([m.get(back.id)!.now, m.get(back.id)!.hired], [true, "2026-12-01"]);
  assert.deepEqual([m.get(absent.id)!.now, m.get(absent.id)!.next], [false, null]);
  assert.deepEqual([m.get(hours.id)!.now, m.get(hours.id)!.last, m.get(hours.id)!.lastSource], [true, "2026-12-03", "години фабрики"]);
  // межа: рівно 20 днів тому — ще працює, 21 — уже ні
  assert.equal((await loadWorkNow([recent.id], "2026-12-30")).get(recent.id)!.now, true);
  assert.equal((await loadWorkNow([recent.id], "2026-12-31")).get(recent.id)!.now, false);
});

test("GET /legalization віддає «працює зараз» по кожній людині і довжину вікна", opts, async () => {
  const owner = await seedAdmin({ role: "owner", isMain: true, name: "Roman" });
  const [f] = await db.insert(factoriesTable).values({ name: "LST" } as any).returning();
  await db.insert(workersTable).values([
    { fullName: "Aaa New", factoryId: f!.id, isActive: true },
    { fullName: "Bbb Idle", factoryId: f!.id, isActive: true, createdAt: new Date("2026-01-10T10:00:00") },
  ] as any);
  const r = await request(app).get("/api/legalization").set("Cookie", owner.cookie);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.workingDays, 20);
  const by = Object.fromEntries(r.body.rows.map((x: any) => [x.fullName, x.work]));
  assert.equal(by["Aaa New"].now, true, "щойно створений профіль — новий найм");
  assert.deepEqual([by["Bbb Idle"].now, by["Bbb Idle"].last, by["Bbb Idle"].hired], [false, null, null]);
});

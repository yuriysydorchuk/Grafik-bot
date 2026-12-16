// Ліміт агенційної праці 18 з 36 місяців (#90, рішення власника 15.12.2026): рахуються умови на фабриках агенції
// (KRAZ) одного клієнта (NIP) і вписаний офісом стаж; аутсорсинг — ні. Графік людину з вичерпаним лімітом не бере,
// умову ліміт лише попереджає; графіковій — автозадача за 30 днів.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import request from "supertest";
import { tasksTable, adminsTable, scheduleEntriesTable, workerClientSinceTable, workerFactoriesTable } from "@workspace/db";
import { hasTestDb, resetDb, closeDb, db, app, seedAdmin, seedRole, workersTable, factoriesTable, companiesTable, contractsTable } from "../test/harness.ts";
import { addDaysStr } from "../lib/dates.ts";
import { warsawToday } from "./taskUtils.ts";
import { loadAptLimits, aptGuard, aptForContract } from "./aptLimit.ts";
import { runAutoTasks } from "./taskAutoRules.ts";
import { mergeWorkers } from "./workerMerge.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

const today = warsawToday();
const day = (n: number) => addDaysStr(today, n);
const mondayOf = (d: string) => addDaysStr(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

async function seed() {
  const [es] = await db.insert(companiesTable).values({ name: "ES", kraz: "12345" } as any).returning();
  const [kl] = await db.insert(companiesTable).values({ name: "Klinex" } as any).returning();
  const fac = async (name: string, companyId: number, extra: Record<string, unknown> = {}) =>
    (await db.insert(factoriesTable).values({ name, companyId, ...extra } as any).returning())[0]!;
  const a = await fac("INPOST A", es!.id, { clientNip: "1234563218", legalName: "InPost" });
  const b = await fac("INPOST B", es!.id, { clientNip: "123-456-32-18" });
  const other = await fac("LST", es!.id);
  const out = await fac("KLINEX FAB", kl!.id);
  const serwis = await fac("SERWIS PLUS", es!.id, { cooperationForm: "outsourcing" });
  const worker = async (name: string, factoryId: number, companyId = es!.id) =>
    (await db.insert(workersTable).values({ fullName: name, factoryId, companyId } as any).returning())[0]!;
  const contract = async (workerId: number, factoryId: number, companyId: number, from: string, to: string | null, extra: Record<string, unknown> = {}) =>
    (await db.insert(contractsTable).values({ workerId, factoryId, companyId, status: "signed", dateFrom: from, dateTo: to, signedAt: new Date(`${from}T10:00:00`), data: {}, ...extra } as any).returning())[0]!;
  return { es: es!, kl: kl!, a, b, other, out, serwis, worker, contract };
}

test("рахунок: один клієнт по NIP, аутсорсинг і «SERWIS PLUS» — ні, стаж до системи додається", opts, async () => {
  const s = await seed();
  const w = await s.worker("Anna", s.a.id);
  await s.contract(w.id, s.a.id, s.es.id, day(-300), day(-201)); // 100 днів
  await s.contract(w.id, s.b.id, s.es.id, day(-99), day(200)); // 100 днів по сьогодні
  await s.contract(w.id, s.out.id, s.kl.id, day(-400), null);
  await s.contract(w.id, s.serwis.id, s.es.id, day(-400), null);
  await s.contract(w.id, s.a.id, s.es.id, day(-400), null, { status: "cancelled" });
  let list = (await loadAptLimits([w.id])).get(w.id)!;
  assert.equal(list.length, 1); assert.equal(list[0]!.clientName, "InPost");
  assert.deepEqual(list[0]!.factories.map(f => f.id).sort(), [s.a.id, s.b.id].sort());
  assert.equal(list[0]!.usedDays, 200); assert.equal(list[0]!.level, "ok"); assert.equal(list[0]!.contractExceeds, false);
  assert.equal(list[0]!.contractTo, day(200));
  // стаж з −640-го дня до дня перед першою умовою в системі: 640−300 = 340 днів → разом 540: сьогодні ще останній дозволений
  await db.insert(workerClientSinceTable).values({ workerId: w.id, factoryId: s.a.id, since: day(-640) });
  list = (await loadAptLimits([w.id])).get(w.id)!;
  assert.equal(list[0]!.usedDays, 540); assert.equal(list[0]!.blockedFrom, day(1)); assert.equal(list[0]!.level, "soon"); assert.equal(list[0]!.contractExceeds, true);
  const g = await aptGuard([w.id]);
  assert.equal(g(w.id, s.a.id, today), false); assert.equal(g(w.id, s.b.id, day(1)), true, "інша фабрика того ж клієнта");
  assert.equal(g(w.id, s.other.id, day(1)), false, "інший клієнт"); assert.equal(g(w.id, s.serwis.id, day(1)), false, "аутсорсинг");
  // нова умова
  assert.deepEqual(await aptForContract(w.id, s.a.id, s.es.id, day(1)), { applies: true, usedDays: 540, blockedFrom: day(1) });
  assert.equal((await aptForContract(w.id, s.out.id, s.kl.id, today)).applies, false);
  assert.equal((await aptForContract(w.id, s.other.id, s.es.id, today)).blockedFrom, day(540));
});

test("графік: вручну — 400, у відповіді GET /schedule позначка, після переведення на аутсорсинг — можна", opts, async () => {
  const s = await seed();
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const w = await s.worker("Bogdan", s.a.id);
  await s.contract(w.id, s.a.id, s.es.id, day(-600), null);
  const weekStart = mondayOf(day(7));
  const add = () => request(app).post("/api/schedule/entry").set("Cookie", cookie).set(H).send({ weekStart, workerId: w.id, factoryId: s.a.id, day: "wed", shift: "1" });
  const bad = await add();
  assert.equal(bad.status, 400); assert.match(bad.body.error, /18 місяців/);
  assert.equal((await db.select().from(scheduleEntriesTable)).length, 0);
  const sch = await request(app).get(`/api/schedule?weekStart=${weekStart}&factoryId=${s.a.id}`).set("Cookie", cookie);
  assert.equal(sch.status, 200); assert.equal(sch.body.aptBlocked[s.a.id][w.id].length, 7);
  const form = await request(app).patch(`/api/contract-data/factories/${s.a.id}`).set("Cookie", cookie).set(H).send({ cooperationForm: "outsourcing" });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  assert.equal((await request(app).patch(`/api/contract-data/factories/${s.a.id}`).set("Cookie", cookie).set(H).send({ cooperationForm: "x" })).status, 400);
  assert.ok((await add()).status < 300);
});

test("профіль: стан, «працює в цього клієнта з» — перевірка дати й скоупу", opts, async () => {
  const s = await seed();
  await db.update(factoriesTable).set({ city: "Познань" }).where(eq(factoriesTable.id, s.a.id));
  const { cookie } = await seedAdmin({ role: "owner", isMain: true });
  const w = await s.worker("Celina", s.a.id);
  const first = await request(app).get(`/api/workers/${w.id}/apt-limit`).set("Cookie", cookie);
  assert.deepEqual(first.body, { clients: [], addable: [{ id: s.a.id, name: "INPOST A" }], canEdit: true });
  const put = (c: string, factoryId: number, since: unknown) => request(app).put(`/api/workers/${w.id}/apt-since`).set("Cookie", c).set(H).send({ factoryId, since });
  for (const bad of [day(1), "2026-02-30", "abc", 5]) assert.equal((await put(cookie, s.a.id, bad)).status, 400, String(bad));
  assert.equal((await put(cookie, s.a.id, day(-99))).status, 200);
  assert.equal((await put(cookie, s.a.id, day(-199))).status, 200, "повторне — оновлює");
  const st = await request(app).get(`/api/workers/${w.id}/apt-limit`).set("Cookie", cookie);
  assert.equal(st.body.clients[0].usedDays, 200); assert.equal(st.body.clients[0].factories[0].since, day(-199)); assert.deepEqual(st.body.addable, []);
  const hint = await request(app).get(`/api/workers/${w.id}/apt-limit?factoryId=${s.a.id}&companyId=${s.es.id}&from=${day(1)}`).set("Cookie", cookie);
  assert.equal(hint.body.contract.usedDays, 200); assert.equal(hint.body.contract.blockedFrom, day(341));
  // скоуп: Познань бачить людину, але чужу фабрику не вписує; без права — 403
  await seedRole("office_manager", ["viewWorkers", "workerDocs"], ["/workers"]);
  const om = await seedAdmin({ role: "office_manager", name: "OM" });
  await db.update(adminsTable).set({ scopeCities: ["Познань"] }).where(eq(adminsTable.id, om.adminId));
  assert.equal((await put(om.cookie, s.other.id, day(-10))).status, 403);
  assert.equal((await put(om.cookie, s.a.id, null)).status, 200);
  assert.equal((await db.select().from(workerClientSinceTable)).length, 0);
  const alien = await s.worker("Cudzy", s.other.id); // людина поза скоупом — ні читати, ні вписати навіть свою фабрику
  assert.equal((await request(app).get(`/api/workers/${alien.id}/apt-limit`).set("Cookie", om.cookie)).status, 403);
  assert.equal((await request(app).put(`/api/workers/${alien.id}/apt-since`).set("Cookie", om.cookie).set(H).send({ factoryId: s.a.id, since: day(-10) })).status, 403);
  await seedRole("viewer", ["viewWorkers"], ["/workers"]);
  const v = await seedAdmin({ role: "viewer", name: "V" });
  assert.equal((await put(v.cookie, s.a.id, day(-10))).status, 403);
});

test("автозадача за 30 днів до вичерпання; закривається, коли чинної умови більше нема", opts, async () => {
  const s = await seed();
  await seedAdmin({ role: "owner", isMain: true });
  const soon = await s.worker("Dorota", s.a.id), far = await s.worker("Eryk", s.a.id), ended = await s.worker("Filip", s.a.id);
  const c = await s.contract(soon.id, s.a.id, s.es.id, day(-520), null); // 521 день → вичерпається через 20
  await s.contract(far.id, s.a.id, s.es.id, day(-400), null);
  await s.contract(ended.id, s.a.id, s.es.id, day(-600), day(-5));
  await runAutoTasks();
  const mine = async () => (await db.select().from(tasksTable).where(eq(tasksTable.source, "auto:apt_limit")));
  let ts = await mine();
  assert.deepEqual(ts.map(t => t.workerId), [soon.id]); assert.equal(ts[0]!.factoryId, s.a.id); assert.match(ts[0]!.title, /InPost/);
  await runAutoTasks(); assert.equal((await mine()).length, 1, "повторний прогін не дублює");
  await db.update(contractsTable).set({ dateTo: day(-1) }).where(eq(contractsTable.id, c.id));
  await runAutoTasks(); ts = await mine();
  assert.ok(!["open", "in_progress", "review"].includes(ts[0]!.status), ts[0]!.status);
});

// ревʼю codex 16.12.2026
test("крайні випадки: умова наперед після перерви, правка дат без самої умови, прострочена привʼязка, злиття дублів", opts, async () => {
  const s = await seed();
  // 530 днів у минулому, наступна умова — через 100 днів: перерву не рахуємо, задачі ще нема
  const w = await s.worker("Gap", s.a.id);
  await s.contract(w.id, s.a.id, s.es.id, day(-629), day(-100)); // 530 днів
  await s.contract(w.id, s.a.id, s.es.id, day(100), day(300));
  const c = (await loadAptLimits([w.id])).get(w.id)![0]!;
  assert.equal(c.usedDays, 530); assert.equal(c.blockedFrom, day(110)); assert.equal(c.contractExceeds, true); assert.equal(c.level, "ok");
  // правка дати початку: стара версія тієї ж умови в рахунок не йде
  const e = await s.worker("Edit", s.a.id);
  const own = await s.contract(e.id, s.a.id, s.es.id, day(-60), day(100));
  assert.equal((await aptForContract(e.id, s.a.id, s.es.id, day(-30))).usedDays, 30);
  assert.equal((await aptForContract(e.id, s.a.id, s.es.id, day(-30), undefined, own.id)).usedDays, 0);
  // прострочена привʼязка через аутсорсингову фірму не знімає ліміту
  const x = await s.worker("Stale", s.b.id);
  await s.contract(x.id, s.a.id, s.es.id, day(-600), null);
  await db.insert(workerFactoriesTable).values({ workerId: x.id, factoryId: s.a.id, companyId: s.kl.id, validTo: day(-10) } as any);
  assert.equal((await aptGuard([x.id]))(x.id, s.a.id, day(1)), true);
  // стаж на аутсорсинговій фабриці в ліміт не йде; до умови наперед рахується лише по сьогодні
  const o = await s.worker("Since", s.out.id, s.kl.id), fut = await s.worker("Future", s.a.id);
  await db.insert(workerClientSinceTable).values([{ workerId: o.id, factoryId: s.out.id, since: day(-600) }, { workerId: fut.id, factoryId: s.a.id, since: day(-99) }]);
  await s.contract(fut.id, s.a.id, s.es.id, day(200), day(300));
  const m = await loadAptLimits([o.id, fut.id]);
  assert.equal(m.get(o.id), undefined); assert.equal(m.get(fut.id)![0]!.usedDays, 100);
  assert.equal((await aptForContract(fut.id, s.a.id, s.es.id, day(200))).usedDays, 100);
  // злиття: лишається раніша дата
  const keep = await s.worker("Dubl", s.a.id), drop = await s.worker("Dubl", s.a.id);
  await db.insert(workerClientSinceTable).values([{ workerId: keep.id, factoryId: s.a.id, since: day(-50) }, { workerId: drop.id, factoryId: s.a.id, since: day(-400) }]);
  await mergeWorkers(keep.id, drop.id);
  assert.deepEqual((await db.select().from(workerClientSinceTable).where(eq(workerClientSinceTable.workerId, keep.id))).map(r => r.since), [day(-400)]);
});

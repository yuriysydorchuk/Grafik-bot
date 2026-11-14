import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { hasTestDb, resetDb, closeDb, db, sendText, pressButton, resetSent, sentText } from "../test/botHarness.ts";
import {
  workersTable, adminsTable, factoriesTable, scheduleWeeksTable, scheduleEntriesTable,
  scheduleApprovalsTable, availabilityTable, notificationsTable, rolesTable,
} from "../test/harness.ts";
import { invalidateRolesCache } from "../lib/auth.ts";
import { getCurrentMonday, getNextMonday } from "../services/scheduleGenerator.ts";
import { setState } from "./state.ts";
import { eq } from "drizzle-orm";

// «Мій графік» працівника: день без розісланого запису фабрики — це «⏳ ще не
// затверджено», а НЕ «вихідний» (затвердження дня = розсилка, слід — sent_at).
// Догруз диспозиційності після першого подання / після затвердження тижня має
// пінгувати графікову (notifyRoles → дзвіночок + Telegram).
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };

beforeEach(async () => { if (hasTestDb) { await resetDb(); resetSent(); } });
after(async () => { if (hasTestDb) await closeDb(); });

const TID = "800300";

async function seedWorkerWithFactory() {
  const [f] = await db.insert(factoriesTable).values({ name: "SchedFab" }).returning({ id: factoriesTable.id });
  const [w] = await db.insert(workersTable)
    .values({ fullName: "Jan Testowy", telegramId: TID, isActive: true, factoryId: f!.id })
    .returning({ id: workersTable.id });
  return { factoryId: f!.id, workerId: w!.id };
}

test("draft week with unsent entries → «ще не затверджено», not «вихідний»", opts, async () => {
  const { factoryId, workerId } = await seedWorkerWithFactory();
  const [wk] = await db.insert(scheduleWeeksTable)
    .values({ weekStart: getCurrentMonday(), status: "draft" })
    .returning({ id: scheduleWeeksTable.id });
  await db.insert(scheduleEntriesTable)
    .values({ weekId: wk!.id, workerId, factoryId, dayOfWeek: "mon", shift: "1", status: "scheduled" });

  await sendText(TID, "📅 Мій графік на тиждень");

  assert.match(sentText(), /ще не затверджений/, "unapproved week says so explicitly");
  assert.doesNotMatch(sentText(), /вихідний/, "no day reads as a day off before approval");
});

test("per-day: sent day → shift, released empty day → day off, unsent day → pending", opts, async () => {
  const { factoryId, workerId } = await seedWorkerWithFactory();
  const [other] = await db.insert(workersTable)
    .values({ fullName: "Inny Pracownik", isActive: true, factoryId })
    .returning({ id: workersTable.id });
  const [wk] = await db.insert(scheduleWeeksTable)
    .values({ weekStart: getCurrentMonday(), status: "approved", approvedAt: new Date() })
    .returning({ id: scheduleWeeksTable.id });
  await db.insert(scheduleApprovalsTable).values({ weekId: wk!.id, factoryId });
  // Пн — розісланий запис працівника; Вт — запис іншої людини БЕЗ розсилки;
  // Ср — записів фабрики нема взагалі (фабрика не працює → вихідний).
  await db.insert(scheduleEntriesTable).values([
    { weekId: wk!.id, workerId, factoryId, dayOfWeek: "mon", shift: "1", status: "scheduled", sentAt: new Date() },
    { weekId: wk!.id, workerId: other!.id, factoryId, dayOfWeek: "tue", shift: "1", status: "scheduled" },
  ]);

  await sendText(TID, "📅 Мій графік на тиждень");
  const txt = sentText();

  assert.match(txt, /1 зміна — 🏭 SchedFab/, "sent Monday entry shows the shift");
  assert.match(txt, /ще не затверджено/, "Tuesday with only unsent entries is pending");
  assert.match(txt, /вихідний/, "empty Wednesday on a released week is a day off");
});

test("availability top-up after first submission pings the scheduler", opts, async () => {
  const { factoryId, workerId } = await seedWorkerWithFactory();
  await db.insert(adminsTable).values({ name: "Owner", role: "owner", telegramId: "999888" });
  // Telegram-пінг іде лише ролям, у чиїх notify-префах є цей тип (bba28e1)
  await db.insert(rolesTable).values({ key: "owner", label: "owner", caps: [], pages: [], notify: ["availability_change"] }).onConflictDoNothing();
  invalidateRolesCache();
  const weekStart = getNextMonday();
  // тиждень уже затверджений для фабрики працівника
  const [wk] = await db.insert(scheduleWeeksTable)
    .values({ weekStart, status: "approved", approvedAt: new Date() })
    .returning({ id: scheduleWeeksTable.id });
  await db.insert(scheduleApprovalsTable).values({ weekId: wk!.id, factoryId });
  // перше подання вже було (tue зм1) — воно «locked» у стані діалогу
  await db.insert(availabilityTable).values({
    fullNameRaw: "Jan Testowy", workerId, source: "telegram", weekStart,
    dayOfWeek: "tue", shift: "1", submittedAt: new Date(Date.now() - 3600_000),
  });
  setState(TID, "avail:filling", {
    weekStart, shiftCount: 3, lang: "uk", locked: ["tue-1"],
    responses: { mon: ["2"], tue: ["1"], wed: null, thu: null, fri: null, sat: null, sun: null },
  });

  await pressButton(TID, `avail_save_${weekStart}`);

  const rows = await db.select().from(availabilityTable).where(eq(availabilityTable.workerId, workerId));
  assert.equal(rows.length, 2, "only the NEW pair was inserted");
  const notifs = await db.select().from(notificationsTable);
  assert.equal(notifs.length, 1, "scheduler bell notification stored");
  assert.equal(notifs[0]!.type, "availability_change");
  assert.match(sentText(), /Диспозиційність/, "Telegram ping about the change went out");
  assert.match(sentText(), /затверджений\/розісланий/, "warning that the schedule is already in work");
});

// ── Мінімум днів доступності (factories.min_days_per_week) ────────────────────
test("availability confirm below the factory's min days is rejected and nothing is saved", opts, async () => {
  const { factoryId, workerId } = await seedWorkerWithFactory();
  await db.update(factoriesTable).set({ minDaysPerWeek: 3 }).where(eq(factoriesTable.id, factoryId));
  const weekStart = getNextMonday();
  setState(TID, "avail:filling", {
    weekStart, shiftCount: 3, lang: "uk", locked: [], minDays: 3, factoryName: "SchedFab",
    responses: { mon: ["1"], tue: ["2"], wed: null, thu: null, fri: null, sat: null, sun: null },
  });
  await pressButton(TID, `avail_confirm_${weekStart}`);
  assert.match(sentText(), /мінімум на \*3\* дні/, "explains the factory rule");
  assert.match(sentText(), /Ви обрали: \*2\*/, "shows how many days were picked");
  const rows = await db.select().from(availabilityTable).where(eq(availabilityTable.workerId, workerId));
  assert.equal(rows.length, 0, "nothing saved");
  // достатньо днів → зберігається (Ср..Нд вихідні → екран підтвердження вихідних → зберегти)
  resetSent();
  setState(TID, "avail:filling", {
    weekStart, shiftCount: 3, lang: "uk", locked: [], minDays: 3, factoryName: "SchedFab",
    responses: { mon: ["1"], tue: ["2"], wed: ["1"], thu: null, fri: null, sat: null, sun: null },
  });
  await pressButton(TID, `avail_confirm_${weekStart}`);
  assert.doesNotMatch(sentText(), /Замало днів/);
  await pressButton(TID, `avail_save_${weekStart}`);
  assert.equal((await db.select().from(availabilityTable).where(eq(availabilityTable.workerId, workerId))).length, 3);
});

test("availability toggle accepts shifts 4–6 (factory with 6 shifts)", opts, async () => {
  await seedWorkerWithFactory();
  const weekStart = getNextMonday();
  setState(TID, "avail:filling", {
    weekStart, shiftCount: 6, lang: "uk", locked: [],
    responses: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
  });
  await pressButton(TID, "avail_mon_5");
  const { getState } = await import("./state.ts");
  assert.deepEqual(getState(TID)?.data.responses.mon, ["5"]);
});

// ── Квоти доступності (#39, factories.availability_mode) ──────────────────────
test("квоти доступності: дні без замовлення сховані, лічильник вільно/усього, повна зміна → «у запас»; гонка при збереженні → запас", opts, async () => {
  const { sent } = await import("../test/botHarness.ts");
  const { factoryOrdersTable } = await import("../test/harness.ts");
  const { factoryId, workerId } = await seedWorkerWithFactory();
  await db.update(factoriesTable).set({ availabilityMode: "quota", shiftCount: 2 }).where(eq(factoriesTable.id, factoryId));
  await db.update(workersTable).set({ gender: "female" }).where(eq(workersTable.id, workerId));
  const weekStart = getNextMonday();
  // замовлення: Пн 1 зм — 1 жінка, Пн 2 зм — 2 any; Вт — нічого
  await db.insert(factoryOrdersTable).values([
    { factoryId, weekStart, dayOfWeek: "mon", shift: "1", workersNeeded: 1, requirements: [{ positionId: null, gender: "female", count: 1 }] },
    { factoryId, weekStart, dayOfWeek: "mon", shift: "2", workersNeeded: 2, requirements: [] },
  ] as any);
  // інша жінка вже зайняла жіноче місце Пн 1 зм
  const [other] = await db.insert(workersTable).values({ fullName: "Inna Kobieta", isActive: true, factoryId, gender: "female" }).returning({ id: workersTable.id });
  await db.insert(availabilityTable).values({ fullNameRaw: "Inna Kobieta", workerId: other!.id, weekStart, dayOfWeek: "mon", shift: "1", submittedAt: new Date() });
  // щоб не вискочило питання «цей тиждень від завтра» — запис графіку на поточний тиждень
  const [wk] = await db.insert(scheduleWeeksTable).values({ weekStart: getCurrentMonday(), status: "approved" }).returning({ id: scheduleWeeksTable.id });
  await db.insert(scheduleEntriesTable).values({ weekId: wk!.id, workerId, factoryId, dayOfWeek: "mon", shift: "1", status: "present" });

  await sendText(TID, "📋 Заповнити доступність");
  const kb = sent.at(-1)?.extra?.reply_markup?.inline_keyboard as { text: string; callback_data: string }[][];
  assert.ok(kb, "клавіатура");
  const dayRows = kb.filter(r => r.some(b => /^avail_[a-z]{3}_/.test(b.callback_data)));
  assert.equal(dayRows.length, 1, "лише понеділок (вторник без замовлення схований)");
  const texts = dayRows[0]!.map(b => b.text);
  assert.ok(texts.some(x => x.includes("⏳") && x.includes("1зм")), `1 зм повна → запас: ${texts.join(" | ")}`);
  assert.ok(texts.some(x => x.includes("2зм · 2/2")), `2 зм вільно 2/2: ${texts.join(" | ")}`);
  assert.match(sentText(), /вільні місця/);

  // тик 1 зм → у запас; 2 зм → звичайна
  await pressButton(TID, "avail_mon_1"); await pressButton(TID, "avail_mon_2");
  const kb2 = sent.at(-1)?.extra?.reply_markup?.inline_keyboard as { text: string }[][];
  assert.ok(kb2[0]!.some(b => b.text.startsWith("⏳✅")), "запас позначено");
  // поки людина думала, 2 зм зайняли двоє → при збереженні її пара лягає в запас
  const [m1] = await db.insert(workersTable).values({ fullName: "Pierwszy", isActive: true, factoryId, gender: "male" }).returning({ id: workersTable.id });
  const [m2] = await db.insert(workersTable).values({ fullName: "Drugi", isActive: true, factoryId, gender: "male" }).returning({ id: workersTable.id });
  await db.insert(availabilityTable).values([m1, m2].map(m => ({ fullNameRaw: "x", workerId: m!.id, weekStart, dayOfWeek: "mon", shift: "2", submittedAt: new Date() })) as any);
  resetSent();
  await pressButton(TID, `avail_confirm_${weekStart}`);
  const rows = await db.select().from(availabilityTable).where(eq(availabilityTable.workerId, workerId));
  assert.deepEqual(rows.map(r => [r.shift, r.waitlist]).sort(), [["1", true], ["2", true]], "обидві пари — у запасі");
  assert.match(sentText(), /щойно зайняли/, "пояснення про гонку");
  assert.match(sentText(), /⏳/);
});

test("квоти доступності: без замовлення на тиждень — повідомлення, стану немає; режим hint — усе можна, лише підписи", opts, async () => {
  const { sent } = await import("../test/botHarness.ts");
  const { factoryOrdersTable } = await import("../test/harness.ts");
  const { factoryId, workerId } = await seedWorkerWithFactory();
  await db.update(factoriesTable).set({ availabilityMode: "quota" }).where(eq(factoriesTable.id, factoryId));
  const [wk] = await db.insert(scheduleWeeksTable).values({ weekStart: getCurrentMonday(), status: "approved" }).returning({ id: scheduleWeeksTable.id });
  await db.insert(scheduleEntriesTable).values({ weekId: wk!.id, workerId, factoryId, dayOfWeek: "mon", shift: "1", status: "present" });
  await sendText(TID, "📋 Заповнити доступність");
  assert.match(sentText(), /ще не подала замовлення/);
  assert.ok(!sent.at(-1)?.extra?.reply_markup?.inline_keyboard, "клавіатури немає");
  // hint: замовлення лише на Пн 1 зм (1 місце), але вибрати можна будь-що
  await db.update(factoriesTable).set({ availabilityMode: "hint" }).where(eq(factoriesTable.id, factoryId));
  await db.insert(factoryOrdersTable).values({ factoryId, weekStart: getNextMonday(), dayOfWeek: "mon", shift: "1", workersNeeded: 1, requirements: [] } as any);
  resetSent();
  await sendText(TID, "📋 Заповнити доступність");
  const kb = sent.at(-1)?.extra?.reply_markup?.inline_keyboard as { text: string; callback_data: string }[][];
  const dayRows = kb.filter(r => r.some(b => /^avail_[a-z]{3}_/.test(b.callback_data)));
  assert.equal(dayRows.length, 7, "усі дні видно");
  assert.ok(dayRows[0]!.some(b => b.text.includes("1зм · 1/1")));
  assert.ok(dayRows[1]!.some(b => b.text === "1зм"), "вторник без підпису — звичайна кнопка");
});

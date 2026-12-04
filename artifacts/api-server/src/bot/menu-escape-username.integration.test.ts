import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { hasTestDb, resetDb, closeDb, db, sendText, resetSent, sentText, usernames } from "../test/botHarness.ts";
import { workersTable, factoriesTable } from "../test/harness.ts";
import { restoreWorker } from "../services/workerRehire.ts";
import { getState, setState, clearState } from "./state.ts";
import { t } from "./i18n.ts";

// 04.12.2026: (1) забутий стан рапорту за тиждень зʼїдав кнопки меню («Вкажіть число годин…» на «Доступність»);
// (2) #48 — бот зберігає @нік працівника для лінка t.me у профілі.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const TG = "840100", TG2 = "840200";

beforeEach(async () => { if (hasTestDb) { await resetDb(); resetSent(); usernames.clear(); for (const id of [TG, TG2]) clearState(id); } });
after(async () => { if (hasTestDb) await closeDb(); });

async function seed(tg: string, name = "Nowak Adam") {
  const [f] = await db.insert(factoriesTable).values({ name: `F-${tg}` } as any).returning();
  const [w] = await db.insert(workersTable).values({ fullName: name, workerCode: `9${tg.slice(-4)}`, telegramId: tg, factoryId: f!.id, language: "uk" }).returning();
  return w!;
}

test("кнопка меню посеред рапорту за тиждень скидає стан, а не читається як години", opts, async () => {
  await seed(TG);
  setState(TG, "wkr:total", { lang: "uk", repId: 1, days: {} });
  await sendText(TG, t("uk", "menu.availability"));
  assert.equal(getState(TG)?.action.startsWith("wkr:") ?? false, false, "стан рапорту мав зникнути");
  assert.ok(!sentText().includes(t("uk", "wkr.badTotal")), "бот не мав просити число годин");

  // «Мої пропуски» має власний hears без next — тижневий облік мусить побачити кнопку раніше за нього
  setState(TG, "wkr:total", { lang: "uk", repId: 1, days: {} });
  await sendText(TG, t("uk", "menu.myAbsences"));
  assert.equal(getState(TG)?.action.startsWith("wkr:") ?? false, false, "«Мої пропуски» теж скидає стан рапорту");

  // а звичайний нечисловий текст у стані рапорту й далі просить число
  resetSent();
  setState(TG, "wkr:total", { lang: "uk", repId: 1, days: {} });
  await sendText(TG, "абракадабра");
  assert.ok(sentText().includes(t("uk", "wkr.badTotal")));
  assert.equal(getState(TG)?.action, "wkr:total");
});

test("@нік працівника зберігається з повідомлення й оновлюється при зміні", opts, async () => {
  const w = await seed(TG2, "Kowal Ewa");
  const read = async () => (await db.select({ u: workersTable.telegramUsername }).from(workersTable).where(eq(workersTable.id, w.id)))[0]!.u;
  await sendText(TG2, "привіт");
  assert.equal(await read(), null, "без ніка — порожньо");
  usernames.set(TG2, "ewa_kowal");
  await sendText(TG2, "привіт");
  assert.equal(await read(), "ewa_kowal");
  usernames.set(TG2, "ewa_new");
  await sendText(TG2, "привіт");
  assert.equal(await read(), "ewa_new");
  usernames.delete(TG2);
  await sendText(TG2, "привіт");
  assert.equal(await read(), null, "нік прибрали — лінк зникає");
});

test("привʼязка з ботом: нік одразу після привʼязки профілю; повернення з іншим Telegram скидає старий нік", opts, async () => {
  // профіль зʼявився вже після першого повідомлення людини — наступна дія мусить записати нік (без «кешу на 10 хв»)
  usernames.set(TG2, "late_bind");
  await sendText(TG2, "привіт");
  const w = await seed(TG2, "Lis Olga");
  await sendText(TG2, "привіт");
  const row = async () => (await db.select().from(workersTable).where(eq(workersTable.id, w.id)))[0]!;
  assert.equal((await row()).telegramUsername, "late_bind");

  // звільнений повертається з НОВОГО Telegram: старий нік показував би лінк на чужу людину
  await db.update(workersTable).set({ isActive: false, status: "fired", firedAt: new Date() }).where(eq(workersTable.id, w.id));
  const r = await restoreWorker({ workerId: w.id, telegramId: "840300", adminId: null });
  assert.equal(r.ok, true);
  const after = await row();
  assert.equal(after.telegramId, "840300");
  assert.equal(after.telegramUsername, null);
});

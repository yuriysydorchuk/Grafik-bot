import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { hasTestDb, resetDb, closeDb, db, pressButton, sendText, sendStart } from "../test/botHarness.ts";
import { botEventsTable } from "@workspace/db";
import { drainBatchWriters } from "../lib/batchWriter";

// Журнал подій бота: кожен апдейт приватного чату лягає рядком; у підписі — кнопка/команда/шаблон
// callback, а не введений текст. У тестах журнал вимкнено (test-hooks) — тут вмикаємо явно.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const prev = process.env.ACTIVITY_LOG_ENABLED;

before(async () => { if (hasTestDb) { await resetDb(); await db.delete(botEventsTable); } });
after(async () => { process.env.ACTIVITY_LOG_ENABLED = prev; if (hasTestDb) { await db.delete(botEventsTable); await closeDb(); } });

test("апдейти бота пишуться в bot_events без вільного тексту", opts, async () => {
  process.env.ACTIVITY_LOG_ENABLED = "1";
  const tid = "999000111";
  await sendStart(tid);
  await sendText(tid, "Jan Kowalski");
  await pressButton(tid, "tsk:done:55");
  await new Promise(r => setTimeout(r, 300)); // підпис «хто це» дописується після обробки, не чекаючи
  await drainBatchWriters();
  const rows = await db.select().from(botEventsTable).orderBy(botEventsTable.at, botEventsTable.id);
  assert.deepEqual(rows.map(r => [r.telegramId, r.actor, r.kind, r.label]), [
    [tid, "unknown", "command", "/start"],
    [tid, "unknown", "text", "[текст:12]"],
    [tid, "unknown", "callback", "tsk:done:#"],
  ]);
  assert.ok(rows.every(r => r.ms >= 0));
});

test("вимкнений журнал нічого не пише", opts, async () => {
  process.env.ACTIVITY_LOG_ENABLED = "0";
  await db.delete(botEventsTable);
  await sendText("999000111", "📅 Мій графік");
  await new Promise(r => setTimeout(r, 300));
  await drainBatchWriters();
  assert.equal((await db.select().from(botEventsTable)).length, 0);
});

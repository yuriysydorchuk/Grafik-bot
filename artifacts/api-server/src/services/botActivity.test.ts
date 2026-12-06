// Журнал подій бота: у підпис рядка йде кнопка меню/команда/шаблон callback, а введений людиною
// текст, токени привʼязки й id — ні.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Context } from "telegraf";
import { labelOf } from "./botActivity";
import { tb, isKnownBotText } from "../bot/i18n";

const msg = (m: Record<string, unknown>) => ({ message: m }) as unknown as Context;
const cb = (data: string) => ({ callbackQuery: { data } }) as unknown as Context;

test("кнопка меню (статичний текст бота будь-якою мовою) — як є", () => {
  const btn = tb("uk", "✖️ Скасувати");
  assert.equal(isKnownBotText(btn), true);
  assert.deepEqual(labelOf(msg({ text: btn })), { kind: "text", label: btn });
});

test("введене людиною не зберігається, навіть якщо починається з емодзі чи символу", () => {
  assert.deepEqual(labelOf(msg({ text: "Kowalski Jan, запізнюсь на годину" })), { kind: "text", label: "[текст:33]" });
  assert.deepEqual(labelOf(msg({ text: "😔 захворів, не вийду" })), { kind: "text", label: "[текст:21]" });
  assert.deepEqual(labelOf(msg({ text: "+48 501 234 567" })), { kind: "text", label: "[текст:15]" });
  assert.deepEqual(labelOf(msg({ text: "168,5" })), { kind: "text", label: "[число]" });
});

test("команда: лише назва, payload /start не пишеться", () => {
  assert.deepEqual(labelOf(msg({ text: "/start empABCDEFGHJKLMNP" })), { kind: "command", label: "/start" });
  assert.deepEqual(labelOf(msg({ text: "/start abc" })), { kind: "command", label: "/start" });
  assert.deepEqual(labelOf(msg({ text: "/help@some_bot" })), { kind: "command", label: "/help" });
  assert.deepEqual(labelOf(msg({ text: "/my-secret-123" })), { kind: "command", label: "[команда]" });
});

test("callback: лишаються слова дії, id і токени будь-якої довжини — «#»", () => {
  assert.deepEqual(labelOf(cb("tsk:done:1234")), { kind: "callback", label: "tsk:done:#" });
  assert.deepEqual(labelOf(cb("auth:AbCdEfGhIjKl")), { kind: "callback", label: "auth:#" });
  assert.deepEqual(labelOf(cb("wmerge_12_34")), { kind: "callback", label: "wmerge_#_#" });
  assert.deepEqual(labelOf(cb("sign:ABCDEFGHJKLMNPQRSTUV")), { kind: "callback", label: "sign:#" });
});

test("вкладення — лише тип", () => {
  assert.deepEqual(labelOf(msg({ photo: [{}] })), { kind: "photo", label: null });
  assert.deepEqual(labelOf(msg({ sticker: {} })), { kind: "other", label: null });
});

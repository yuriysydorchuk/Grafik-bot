import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHistory, type DataChange } from "./dataPeriods.ts";

const ch = (field: string, oldValue: string | null, newValue: string | null, effectiveDate: string, createdAt: string, extra: Partial<DataChange> = {}): DataChange =>
  ({ field, oldValue, newValue, effectiveDate, createdAt, adminName: null, byAdmin: true, source: null, note: null, ...extra });

test("без змін — один період з нинішнім значенням", () => {
  const h = buildHistory(["phone"], [], { phone: "1" });
  assert.deepEqual(h, { events: [], periods: [{ from: null, value: { phone: "1" } }] });
});

test("зміна прізвища: старе діяло до дати «діє з»", () => {
  const h = buildHistory(["lastName"], [ch("lastName", "OLD", "NEW", "2026-10-28", "2026-11-03 10:42")], { lastName: "NEW" });
  assert.deepEqual(h.periods, [{ from: null, value: { lastName: "OLD" } }, { from: "2026-10-28", value: { lastName: "NEW" } }]);
  assert.equal(h.events[0]!.source, "office");
});

test("частини, записані разом, — одна подія; незмінені частини лишаються", () => {
  const at = "2026-10-18 19:05";
  const h = buildHistory(["ulica", "dom", "miasto"], [ch("ulica", "A", "B", "2026-10-15", at), ch("dom", "1", "2", "2026-10-15", at)], { ulica: "B", dom: "2", miasto: "Lublin" });
  assert.equal(h.events.length, 1);
  assert.deepEqual(h.events[0]!.old, { ulica: "A", dom: "1", miasto: "Lublin" });
  assert.deepEqual(h.periods[1], { from: "2026-10-15", value: { ulica: "B", dom: "2", miasto: "Lublin" } });
});

test("пізніший запис з ранішою датою перекриває періоди після неї", () => {
  const h = buildHistory(["x"], [ch("x", "A", "B", "2026-10-10", "1"), ch("x", "B", "C", "2026-10-05", "2")], { x: "C" });
  assert.deepEqual(h.periods, [{ from: null, value: { x: "A" } }, { from: "2026-10-05", value: { x: "C" } }]);
  assert.equal(h.events.length, 2); // у журналі обидві події лишаються
});

test("виправлена заднім числом одна частина не переносить у минуле іншу", () => {
  const h = buildHistory(["no", "exp"], [ch("no", "AA1", "BB2", "2026-10-20", "1"), ch("exp", "2030", "2031", "2026-10-01", "2")], { no: "BB2", exp: "2031" });
  assert.deepEqual(h.periods, [
    { from: null, value: { no: "AA1", exp: "2030" } }, { from: "2026-10-01", value: { no: "AA1", exp: "2031" } }, { from: "2026-10-20", value: { no: "BB2", exp: "2031" } }]);
});

test("порожнє поле заповнили повз журнал — «було» в наступній події справжнє", () => {
  const h = buildHistory(["x"], [ch("x", "A", null, "2026-10-10", "1"), ch("x", "B", "C", "2026-10-20", "2")], { x: "C" });
  assert.equal(h.events[1]!.old.x, "B");
  assert.deepEqual(h.periods.map(p => p.value.x), ["A", "B", "C"]);
});

test("значення вписане повз журнал — окремий період без дати", () => {
  const h = buildHistory(["x"], [ch("x", "A", "B", "2026-10-10", "1")], { x: "Z" });
  assert.deepEqual(h.periods.at(-1), { from: null, value: { x: "Z" } });
});

test("повернули як було того ж дня — періоду з помилкою нема", () => {
  const h = buildHistory(["x"], [ch("x", "A", "B", "2026-10-10", "1"), ch("x", "B", "A", "2026-10-10", "2")], { x: "A" });
  assert.deepEqual(h.periods, [{ from: null, value: { x: "A" } }]);
});

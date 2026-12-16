import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeRanges, usedDays, overLimitOn, firstBlockedDay, windowStart, aptMonths, APT_LIMIT_DAYS } from "./aptLimit.ts";

test("вікно 36 місяців: межі включно, 29 лютого", () => {
  assert.equal(windowStart("2026-12-16"), "2023-12-17");
  assert.equal(windowStart("2028-02-29"), "2025-03-01"); // 28.02.2025 + 1
  assert.equal(windowStart("2027-01-31"), "2024-02-01");
});

test("періоди зливаються: перекриття, суміжні, перевернутий відкидається", () => {
  assert.deepEqual(mergeRanges([{ from: "2026-02-01", to: "2026-02-10" }, { from: "2026-01-01", to: "2026-01-31" }, { from: "2026-02-05", to: "2026-02-20" }, { from: "2026-05-02", to: "2026-05-01" }]),
    [{ from: "2026-01-01", to: "2026-02-20" }]);
  assert.deepEqual(mergeRanges([{ from: "2026-01-01", to: null }, { from: "2026-03-01", to: "2026-04-01" }]), [{ from: "2026-01-01", to: null }]);
});

test("дні рахуються включно й лише всередині вікна", () => {
  assert.equal(usedDays([{ from: "2026-07-01", to: "2026-07-31" }], "2026-12-31"), 31);
  assert.equal(usedDays([{ from: "2026-07-01", to: null }], "2026-07-01"), 1);
  assert.equal(usedDays([{ from: "2026-07-02", to: null }], "2026-07-01"), 0);
  assert.equal(usedDays([{ from: "2020-01-01", to: "2023-12-18" }], "2026-12-16"), 2); // 17 і 18.12.2023
});

test("безперервна праця: 540-й день ще дозволено, 541-й — ні", () => {
  const blocked = firstBlockedDay([], "2026-07-01")!;
  assert.equal(blocked, "2027-12-23");
  const ranges = [{ from: "2026-07-01", to: null }];
  assert.equal(usedDays(ranges, "2027-12-22"), APT_LIMIT_DAYS);
  assert.equal(overLimitOn(ranges, "2027-12-22"), false);
  assert.equal(overLimitOn(ranges, "2027-12-23"), true);
  assert.equal(firstBlockedDay(ranges, "2026-12-16"), "2027-12-23"); // з будь-якого дня всередині — той самий
});

test("перерва відсуває ліміт; вичерпаний — блок одразу, звільняється, коли старе вийде з вікна", () => {
  assert.equal(firstBlockedDay([{ from: "2026-01-01", to: "2026-01-31" }], "2026-07-01"), "2027-11-22");
  const full = [{ from: "2025-01-01", to: "2026-06-24" }]; // рівно 540
  assert.equal(usedDays(full, "2026-06-24"), 540);
  assert.equal(firstBlockedDay(full, "2026-07-01"), "2026-07-01");
  assert.equal(overLimitOn(full, "2028-01-01"), false); // 01.01.2025 вже поза вікном
});

test("місяці й дні по 30", () => assert.deepEqual(aptMonths(432), { months: 14, days: 12 }));

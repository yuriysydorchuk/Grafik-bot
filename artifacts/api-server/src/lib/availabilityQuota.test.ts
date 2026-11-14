import { test } from "node:test";
import assert from "node:assert/strict";
import { cellQuota, freeFor, cellOpen } from "./availabilityQuota.ts";

test("квота клітинки: жорстко по статі, any — спільний пул, без статі — лише спільний, extra додає спільні місця", () => {
  // 3 жінки + 1 чоловік + 2 any; зайнято: 2 жінки, 2 чоловіки (1 переливає в any), 1 без статі
  const q = cellQuota([{ gender: "female", count: 3 }, { gender: "male", count: 1 }, { gender: "any", count: 2 }], ["female", "female", "male", "male", null]);
  assert.equal(q.total, 6); assert.equal(q.takenTotal, 5);
  assert.deepEqual(q.free, { female: 1 + 0, male: 0, any: 0 }); // спільний пул: 2 − перелив чол 1 − без статі 1 = 0
  assert.equal(freeFor(q, "female"), 1); assert.equal(freeFor(q, "male"), 0); assert.equal(freeFor(q, null), 0);
  // порожнє замовлення — клітинка закрита; extra відкриває спільні місця
  assert.equal(cellOpen(cellQuota([], [])), false); assert.equal(cellOpen(undefined), false);
  const e = cellQuota([], ["male"], 2);
  assert.equal(e.total, 2); assert.equal(freeFor(e, "female"), 1); assert.equal(freeFor(e, null), 1);
  // жінок більше за квоту й спільних нема → 0, не відʼємне; чоловікам своє лишається
  const o = cellQuota([{ gender: "female", count: 1 }, { gender: "male", count: 2 }], ["female", "female", "female"]);
  assert.deepEqual(o.free, { female: 0, male: 2, any: 0 });
  // лише any: усі статі ділять пул
  const a = cellQuota([{ gender: "any", count: 3 }], ["male", null], 0, 2);
  assert.equal(freeFor(a, "female"), 1); assert.equal(a.waitlist, 2);
});

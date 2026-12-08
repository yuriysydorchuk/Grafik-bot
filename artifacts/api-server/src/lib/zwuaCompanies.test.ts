import { test } from "node:test";
import assert from "node:assert/strict";
import { firingCompanies } from "./zwuaCompanies";

const ES = 2, ESO = 3, KLINEX = 1;

test("умова з іншою фірмою, що скінчилась задовго до звільнення, задачі ZWUA не дає", () => {
  // ES 09.06–24.08, Klinex 16.09–25.10 (закрита звільненням 25.10)
  assert.deepEqual(firingCompanies([
    { companyId: ES, dateFrom: "2026-06-09", dateTo: "2026-08-24" },
    { companyId: KLINEX, dateFrom: "2026-09-16", dateTo: "2026-10-25" },
  ], "2026-10-25"), [KLINEX]);
});

test("дві чинні умови з різними фірмами — обидві фірми", () => {
  assert.deepEqual(firingCompanies([
    { companyId: ES, dateFrom: "2026-09-01", dateTo: "2026-11-30" },
    { companyId: ESO, dateFrom: "2026-10-01", dateTo: null },
  ], "2026-11-30").sort(), [ES, ESO]);
});

test("умова, закрита раніше, ніж почалась, не рахується", () => {
  // ES 24.11→19.11 (не діяла), ESO 24.11–24.11
  assert.deepEqual(firingCompanies([
    { companyId: ES, dateFrom: "2026-11-24", dateTo: "2026-11-19" },
    { companyId: ESO, dateFrom: "2026-11-24", dateTo: "2026-11-24" },
  ], "2026-11-24"), [ESO]);
});

test("жодна умова не дожила до звільнення — останній роботодавець", () => {
  // ESO 08.10–29.10, ES 30.10–25.11, звільнення 26.11
  assert.deepEqual(firingCompanies([
    { companyId: ESO, dateFrom: "2026-10-08", dateTo: "2026-10-29" },
    { companyId: ES, dateFrom: "2026-10-30", dateTo: "2026-11-25" },
  ], "2026-11-26"), [ES]);
});

test("умова, що мала початись після звільнення, не рахується; без умов — порожньо", () => {
  assert.deepEqual(firingCompanies([{ companyId: ES, dateFrom: "2026-12-01", dateTo: null }], "2026-11-20"), []);
  assert.deepEqual(firingCompanies([], "2026-11-20"), []);
  assert.deepEqual(firingCompanies([{ companyId: null, dateFrom: null, dateTo: null }], "2026-11-20"), []);
});

test("чинне зголошення до ZUS: фірма рахується; останній роботодавець — лише коли немає ні чинної умови, ні зголошення", () => {
  // умова ES давно скінчилась, у Klinex є зголошення, але умова ще не підписана — лише Klinex, без ES
  assert.deepEqual(firingCompanies([{ companyId: ES, dateFrom: "2026-06-01", dateTo: "2026-08-24" }], "2026-10-25", [KLINEX]), [KLINEX]);
  assert.deepEqual(firingCompanies([{ companyId: ESO, dateFrom: "2026-09-01", dateTo: "2026-10-25" }], "2026-10-25", [ES]).sort(), [ES, ESO]);
});

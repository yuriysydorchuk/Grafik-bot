// Назва банку з номера рахунку (#86): перелік NBP + побайтова копія у вебі.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bankNameFromIban } from "./bankCodes.ts";

test("bankCodes: веб — побайтова копія", () => {
  const api = readFileSync(new URL("./bankCodes.ts", import.meta.url), "utf8");
  const web = readFileSync(new URL("../../../web/src/lib/bankCodes.ts", import.meta.url), "utf8");
  assert.equal(web, api);
});

test("bankCodes: банк за numerem rozliczeniowym, PL і пробіли не заважають; чуже — null", () => {
  assert.equal(bankNameFromIban("PL61 1090 1014 0000 0712 1981 2874"), bankNameFromIban("61109010140000071219812874"));
  assert.match(bankNameFromIban("61109010140000071219812874") ?? "", /Bank/);
  assert.match(bankNameFromIban("12 1020 1026 0000 0000 0000 0000") ?? "", /Powszechna Kasa Oszczędności/);
  assert.match(bankNameFromIban("12 1140 9999 0000 0000 0000 0000") ?? "", /mBank/, "невідоме відділення — за ідентифікатором банку");
  assert.equal(bankNameFromIban("DE89370400440532013000"), null);
  assert.equal(bankNameFromIban(""), null);
});

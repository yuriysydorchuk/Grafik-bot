import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanNip, lookupCompanyByNip, RegistryUnavailable } from "./companyRegistry";

const reply = (body: unknown, ok = true) => (async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as unknown as typeof fetch;

test("cleanNip: 10 цифр з контрольною сумою, розділювачі ігноруються", () => {
  assert.equal(cleanNip("946-256-66-86"), "9462566686");
  assert.equal(cleanNip("PL 9462566686"), "9462566686");
  assert.equal(cleanNip("9462566687"), null); // контрольна сума
  assert.equal(cleanNip("12345"), null);
  assert.equal(cleanNip(null), null);
});

test("lookupCompanyByNip: назва й адреса одним рядком; невідомий NIP — null; реєстр мовчить — RegistryUnavailable", async () => {
  const found = await lookupCompanyByNip("7791906082", reply({ isValid: true, name: "EUROCASH  SPÓŁKA AKCYJNA", address: "WIŚNIOWA 11\n62-052 KOMORNIKI", userError: "VALID" }));
  assert.deepEqual(found, { nip: "7791906082", name: "EUROCASH SPÓŁKA AKCYJNA", address: "WIŚNIOWA 11, 62-052 KOMORNIKI" });
  assert.equal(await lookupCompanyByNip("5261158435", reply({ isValid: false, name: "---", address: "---", userError: "INVALID" })), null);
  assert.equal(await lookupCompanyByNip("123", reply({})), null); // до реєстру не ходимо
  let calls = 0;
  const busy = (async () => { calls++; return { ok: true, status: 200, json: async () => ({ isValid: false, userError: "MS_MAX_CONCURRENT_REQ" }) }; }) as unknown as typeof fetch;
  await assert.rejects(() => lookupCompanyByNip("6793108059", busy), RegistryUnavailable);
  assert.equal(calls, 3);
});

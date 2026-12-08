// Мова документів пакета (08.12.2026, зголошення офісу: «українцю умова генерується польською, мову не вибрати»):
// офіс обирає мову при генерації, вона фіксується в пакеті (contracts.data._lang) і не залежить від мови бота.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { hasTestDb, resetDb, closeDb, db, workersTable, factoriesTable, companiesTable, documentTemplatesTable } from "../test/harness.ts";
import { generateContract, contractLang, closeBrowser, DATA_LANG } from "./contracts.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } });

test("contractLang: маркер пакета сильніший за мову бота; без маркера — мова бота, порожня = польська", () => {
  assert.equal(contractLang({ [DATA_LANG]: "uk" }, "pl"), "uk");
  assert.equal(contractLang({}, "en"), "en");
  assert.equal(contractLang(null, null), "pl");
  assert.equal(contractLang({ [DATA_LANG]: "xx" }, "ru"), "ru");
});

test("генерація: обрана мова бере тіло шаблону цією мовою й фіксується в пакеті; без вибору — мова бота", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Mowa Olena", factoryId: fa!.id, companyId: co!.id, isActive: true, language: "pl" } as any).returning();
  // тіло uk вимагає поле, якого немає, — так видно, яке саме тіло взяла генерація, без розбору PDF
  const [tpl] = await db.insert(documentTemplatesTable).values({ kind: "umowa", title: "Umowa", isBase: true, scope: "all", body: { pl: "<p>Umowa PL</p>", uk: "<p>Умова {%Pole tylko w wersji uk%}</p>", en: "<p>Contract EN</p>" } }).returning();
  const gen = (lang?: "pl" | "uk" | "en" | null) => generateContract({ workerId: w!.id, factoryId: fa!.id, templateIds: [tpl!.id], allowUnverified: true, lang });

  await assert.rejects(gen("uk"), /Pole tylko w wersji uk/, "обрана українська — береться українське тіло, хоча мова бота польська");
  const en = await gen("en");
  assert.equal((en.data as Record<string, string>)[DATA_LANG], "en");
  const auto = await gen();
  assert.equal((auto.data as Record<string, string>)[DATA_LANG], "pl", "без вибору — мова бота працівника");
});

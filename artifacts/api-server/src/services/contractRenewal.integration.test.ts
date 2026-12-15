// Кампанія продовження умов (#91, рішення власника 15.12.2026): згенерована умова — аннекс із новою ставкою,
// скан — нова умова з дня після кінця, не підписана працівником — не продовжується.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, db,
  workersTable, factoriesTable, companiesTable, positionsTable, factoryPositionsTable, contractsTable, contractFilesTable, documentTemplatesTable, workerQuestionnairesTable,
} from "../test/harness.ts";
import { ensureUploadDirs } from "../lib/uploads.ts";
import { addDaysStr } from "../lib/dates.ts";
import { warsawToday } from "./tasks.ts";
import { closeBrowser, generateContract, applyWorkerSignature, finalizeContractSignature, DATA_RENEWS_CONTRACT, DATA_EXTENDS_CONTRACT } from "./contracts.ts";
import { loadRenewalCandidates, renewContract, parseRate } from "./contractRenewal.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const PNG_SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const BODY = "<p>Klient: {%Nazwa Klienta%}. Czynności: {%Czynności%}. Od {%Data rozpoczęcia pracy%} do {%Data zakończenia pracy%}. Stawka {%Wynagrodzenie%}.</p><p>{%Podpis odręczny pracownika%}</p>";
const ANEKS = "<p>Aneks do {%Data zakończenia pracy data:(d.m.Y)%}. Od {%Data nowej stawki data:(d.m.Y)%} stawka {%Nowa stawka%} brutto.</p><p>{%Podpis odręczny pracownika%}</p>";

before(() => { if (hasTestDb) ensureUploadDirs(); });
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } });

const today = warsawToday();
const END = addDaysStr(today, 10), NEW_END = addDaysStr(today, 400), RATE_FROM = addDaysStr(today, 11);
const P = { dateTo: NEW_END, rate: 32.3, rateFrom: RATE_FROM };
const row = async (id: number) => (await db.select().from(contractsTable).where(eq(contractsTable.id, id)))[0]!;

async function seed() {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "AGRAM", companyId: co!.id, legalName: "AGRAM S.A.", contractWorkplace: "ul. Polna 1, Lublin" } as any).returning();
  const [pos] = await db.insert(positionsTable).values({ name: "Pracownik" } as any).returning();
  await db.insert(factoryPositionsTable).values({ factoryId: fa!.id, positionId: pos!.id, contractName: "Pracownik produkcji", contractDuties: "pakowanie" } as any);
  const [tpl] = await db.insert(documentTemplatesTable).values({ kind: "umowa", title: "Umowa", scope: "all", body: { pl: BODY } } as any).returning();
  await db.insert(documentTemplatesTable).values({ kind: "aneks_stawka", title: "Aneks stawka", scope: "all", body: { pl: ANEKS } } as any);
  const worker = async (name: string, active = true) => {
    const [w] = await db.insert(workersTable).values({ fullName: name, factoryId: fa!.id, companyId: co!.id, positionId: pos!.id, isActive: active, language: "pl" } as any).returning();
    await db.insert(workerQuestionnairesTable).values({ workerId: w!.id, status: "verified" } as any);
    return w!;
  };
  const gen = async (workerId: number) => generateContract({ workerId, factoryId: fa!.id, companyId: co!.id, templateIds: [tpl!.id], dateFrom: addDaysStr(today, -100), dateTo: END });
  return { co: co!, fa: fa!, pos: pos!, tpl: tpl!, worker, gen };
}

test("ставка з тексту умови", () => {
  assert.equal(parseRate("31,4 zł"), 31.4); assert.equal(parseRate("32.30 zł"), 32.3); assert.equal(parseRate(""), null); assert.equal(parseRate(undefined), null);
});

test("кампанія: список, аннекс зі ставкою, підпис фірми перед аннексом, нова умова для скана, не підписана — ні", opts, async () => {
  const s = await seed();
  // підписана обома
  const w1 = await s.worker("Annex Anna");
  const c1 = await s.gen(w1.id);
  await applyWorkerSignature(c1.id, PNG_SIG); await finalizeContractSignature(c1.id, null);
  // підписана лише працівником
  const w2 = await s.worker("Firma Bogdan");
  const c2 = await s.gen(w2.id);
  await applyWorkerSignature(c2.id, PNG_SIG);
  // скан
  const w3 = await s.worker("Skan Celina");
  const [c3] = await db.insert(contractsTable).values({ workerId: w3.id, factoryId: s.fa.id, companyId: s.co.id, status: "signed", dateFrom: addDaysStr(today, -200), dateTo: END, data: { imported: true } } as any).returning();
  await db.insert(contractFilesTable).values({ contractId: c3!.id, title: "Umowa (skan)", signedPath: "contracts/skan.pdf" } as any);
  // не підписана
  const w4 = await s.worker("Czeka Dorota");
  const c4 = await s.gen(w4.id);
  // звільнений — не в списку
  const w5 = await s.worker("Zwolniony Eryk", false);
  await s.gen(w5.id);

  const list = await loadRenewalCandidates(addDaysStr(today, 30));
  const act = Object.fromEntries(list.map(r => [r.workerName.split(" ")[0], r.action]));
  assert.deepEqual(act, { Annex: "annex", Firma: "companySignThenAnnex", Skan: "newContract", Czeka: "waitSignature" });
  assert.equal(list.find(r => r.contractId === c1.id)!.currentRate != null, true);

  // аннекс: ставка з умови нижча за кампанійну — у документі нова ставка й дата
  const r1 = await renewContract(c1.id, P, null);
  assert.equal(r1.ok, true, r1.error);
  const a1 = await row(r1.docId!);
  const d1 = a1.data as Record<string, string>;
  assert.equal(d1[DATA_EXTENDS_CONTRACT], String(c1.id));
  assert.equal(d1["Nowa stawka"], "32,30 zł"); assert.equal(d1["Data nowej stawki"], RATE_FROM);
  assert.equal(String(a1.dateTo), NEW_END);
  assert.equal(a1.status, "sent", "на підпис одразу");
  const again = await renewContract(c1.id, P, null);
  assert.equal(again.ok, false); assert.equal(again.code, "exists", "другий прогін не робить другого аннексу");
  // після підпису аннексу обома кінець умови подовжено, і вона зникає з кампанії
  await applyWorkerSignature(a1.id, PNG_SIG); await finalizeContractSignature(a1.id, null);
  assert.equal(String((await row(c1.id)).dateTo), NEW_END);
  assert.ok(!(await loadRenewalCandidates(addDaysStr(today, 30))).some(r => r.contractId === c1.id));

  // підписана лише працівником: спершу фірма, потім аннекс
  const r2 = await renewContract(c2.id, P, null);
  assert.equal(r2.ok, true, r2.error);
  assert.equal((await row(c2.id)).status, "signed");

  // скан: нова умова з наступного дня, ставка не нижча за кампанійну, без задачі «зголосити» (маркер)
  const r3 = await renewContract(c3!.id, P, null);
  assert.equal(r3.ok, true, r3.error);
  const n3 = await row(r3.docId!);
  assert.equal(String(n3.dateFrom), addDaysStr(END, 1)); assert.equal(String(n3.dateTo), NEW_END);
  assert.ok((n3.contractRateBrutto ?? 0) >= 32.3);
  assert.equal((n3.data as Record<string, string>)[DATA_RENEWS_CONTRACT], String(c3!.id));
  assert.equal(n3.status, "sent");
  assert.equal((await row(c3!.id)).status, "signed", "стара умова-скан лишається чинною до свого кінця");
  assert.equal((await renewContract(c3!.id, P, null)).code, "exists");

  // не підписана працівником — відмова
  const r4 = await renewContract(c4.id, P, null);
  assert.equal(r4.ok, false); assert.equal(r4.code, "unsigned");
});

test("кампанія: скан без «Даних для умов» — відмова з кодом, нічого не створено; дата кінця раніше старої — відмова", opts, async () => {
  const s = await seed();
  await db.update(factoriesTable).set({ legalName: null } as any).where(eq(factoriesTable.id, s.fa.id));
  const w = await s.worker("Skan Bez");
  const [c] = await db.insert(contractsTable).values({ workerId: w.id, factoryId: s.fa.id, companyId: s.co.id, status: "signed", dateFrom: addDaysStr(today, -200), dateTo: END, data: { imported: true } } as any).returning();
  const r = await renewContract(c!.id, P, null);
  assert.equal(r.code, "officialDataMissing");
  assert.equal((await db.select().from(contractsTable).where(eq(contractsTable.workerId, w.id))).length, 1);
  assert.equal((await renewContract(c!.id, { ...P, dateTo: END }, null)).code, "badDate");
});

test("кампанія: скан і згенерована з тим самим кінцем на одній фабриці — продовжується лише згенерована", opts, async () => {
  const s = await seed();
  const w = await s.worker("Dwie Umowy");
  const g = await s.gen(w.id);
  await applyWorkerSignature(g.id, PNG_SIG); await finalizeContractSignature(g.id, null);
  const [scan] = await db.insert(contractsTable).values({ workerId: w.id, factoryId: s.fa.id, companyId: s.co.id, status: "signed", dateFrom: addDaysStr(today, -50), dateTo: END, data: { imported: true } } as any).returning();
  const list = await loadRenewalCandidates(addDaysStr(today, 30));
  assert.equal(list.find(r => r.contractId === g.id)!.siblingOf, null);
  assert.equal(list.find(r => r.contractId === scan!.id)!.siblingOf, g.id, "скан пізніший, але згенерована має перевагу");
  const rs = await renewContract(scan!.id, P, null);
  assert.equal(rs.ok, false); assert.equal(rs.code, "sibling");
  assert.equal((await renewContract(g.id, P, null)).ok, true);
  // аннекс уже є — скан і далі вказує на неї, нової умови не буде
  assert.equal((await renewContract(scan!.id, P, null)).code, "sibling");
  assert.equal((await db.select().from(contractsTable).where(eq(contractsTable.workerId, w.id))).length, 3, "дві умови + один аннекс");
});

test("кампанія: умова, продовжена давнім підписаним аннексом, продовжується знову; скінчена — ні", opts, async () => {
  const s = await seed();
  const w = await s.worker("Stary Aneks");
  const c = await s.gen(w.id);
  await applyWorkerSignature(c.id, PNG_SIG); await finalizeContractSignature(c.id, null);
  // торішній аннекс: кінець умови вже перенесено на END
  await db.insert(contractsTable).values({ workerId: w.id, factoryId: s.fa.id, companyId: s.co.id, status: "signed", dateFrom: addDaysStr(today, -100), dateTo: END, data: { [DATA_EXTENDS_CONTRACT]: String(c.id), _autoFinalize: "1" } } as any);
  const list = await loadRenewalCandidates(addDaysStr(today, 30));
  assert.equal(list.find(r => r.contractId === c.id)!.renewal, null, "давній аннекс — не продовження");
  assert.equal((await renewContract(c.id, P, null)).ok, true);
  // скінчена умова (кінець позавчора) — відмова
  const w2 = await s.worker("Koniec Umowy");
  const [old] = await db.insert(contractsTable).values({ workerId: w2.id, factoryId: s.fa.id, companyId: s.co.id, status: "signed", dateFrom: addDaysStr(today, -200), dateTo: addDaysStr(today, -2), data: { imported: true } } as any).returning();
  assert.equal((await renewContract(old!.id, P, null)).code, "ended");
});

// Актуалізація офіційних даних НАЯВНОЇ умови (15.12.2026, рішення власника: умови, згенеровані до вкладки
// «Дані для умов», несуть внутрішні назви — виправляємо в тій самій умові, без нової й без нового підпису).
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, db,
  workersTable, factoriesTable, companiesTable, positionsTable, factoryPositionsTable, contractsTable, contractFilesTable, documentTemplatesTable,
} from "../test/harness.ts";
import { signatureEventsTable, workerFactoryPositionsTable } from "@workspace/db";
import { ensureUploadDirs, UPLOADS_ROOT } from "../lib/uploads.ts";
import {
  closeBrowser, generateContract, applyWorkerSignature, refreshContractOfficialData, undoContractDataRefresh, updateContractDates, finalizeContractSignature, revokeCompanySignature,
  ContractRefreshError, DATA_OFFICIAL_REFRESHED,
} from "./contracts.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const PNG_SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const BODY = "<p>Klient: {%Nazwa Klienta%}. Czynności: {%Czynności%}. Miejsce: {%Miejsce lub miejsca wykonywania pracy%}. Od {%Data rozpoczęcia pracy%}. Zawarta {%Data zawarcia umowy%}.</p><p>{%Podpis odręczny pracownika%}</p>";

before(() => { if (hasTestDb) ensureUploadDirs(); });
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } });

const code = (c: string) => (e: unknown) => e instanceof ContractRefreshError && e.code === c;
const exists = (p: string | null) => !!p && fs.existsSync(path.join(UPLOADS_ROOT, p));
const fileOf = async (contractId: number) => (await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId)))[0]!;
const dataOf = async (contractId: number) => ((await db.select().from(contractsTable).where(eq(contractsTable.id, contractId)))[0]!.data ?? {}) as Record<string, string>;

/** Фабрика з внутрішньою назвою, посада зі сводної, умова, згенерована ДО заповнення «Даних для умов». */
async function seed() {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "EURO BIAŁYSTOK", companyId: co!.id }).returning();
  const [pos] = await db.insert(positionsTable).values({ name: "Skoczek" } as any).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Aktualna Oksana", factoryId: fa!.id, companyId: co!.id, positionId: pos!.id, isActive: true, language: "pl" } as any).returning();
  const [tpl] = await db.insert(documentTemplatesTable).values({ kind: "umowa", title: "Umowa", scope: "all", body: { pl: BODY } } as any).returning();
  const c = await generateContract({ workerId: w!.id, factoryId: fa!.id, templateIds: [tpl!.id], allowUnverified: true, dateFrom: "2026-01-01", dateTo: "2026-04-30" });
  return { co: co!, fa: fa!, pos: pos!, w: w!, tpl: tpl!, c };
}
async function fillOfficial(factoryId: number, positionId: number) {
  await db.update(factoriesTable).set({ legalName: "EUROCASH SPÓŁKA AKCYJNA", contractWorkplace: "ul. Magazynowa 1, 15-001 Białystok" } as any).where(eq(factoriesTable.id, factoryId));
  await db.insert(factoryPositionsTable).values({ factoryId, positionId, contractName: "Magazynier", contractDuties: "kompletacja towaru, obsługa wózka." } as any);
}

test("актуалізація: без «Даних для умов» — відмова; чернетка — лише офіційні поля, старий файл лишається; скасування повертає", opts, async () => {
  const { fa, pos, c } = await seed();
  const before = await dataOf(c.id);
  assert.equal(before["Nazwa Klienta"], "EURO BIAŁYSTOK", "стара умова несе внутрішню назву фабрики");
  assert.equal(before["Czynności"], "Skoczek");
  await assert.rejects(refreshContractOfficialData(c.id), code("officialDataMissing"), "порожні офіційні поля — не підставляємо внутрішні ще раз");

  await fillOfficial(fa.id, pos.id);
  const f0 = await fileOf(c.id);
  const dry = await refreshContractOfficialData(c.id, { dryRun: true });
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.changes.map(ch => ch.key), ["Czynności", "Miejsce lub miejsca wykonywania pracy", "Miejsce wykonywania pracy z projektu", "Nazwa Klienta", "Stanowisko"]);
  assert.equal((await fileOf(c.id)).unsignedPath, f0.unsignedPath, "перегляд змін нічого не пише");

  const res = await refreshContractOfficialData(c.id, { adminId: null });
  assert.equal(res.applied, true); assert.equal(res.files, 1);
  const d = await dataOf(c.id), f1 = await fileOf(c.id);
  assert.equal(d["Nazwa Klienta"], "EUROCASH SPÓŁKA AKCYJNA");
  assert.equal(d["Czynności"], "kompletacja towaru, obsługa wózka", "крапку в кінці ставить шаблон");
  assert.equal(d["Stanowisko"], "Magazynier");
  assert.equal(d["Data rozpoczęcia pracy"], before["Data rozpoczęcia pracy"], "дати не чіпаються");
  assert.equal(d["Data zawarcia umowy"], before["Data zawarcia umowy"], "дата укладення — та сама");
  assert.equal(d["Data dzisiejsza"], before["Data dzisiejsza"]);
  assert.ok(d[DATA_OFFICIAL_REFRESHED]);
  assert.notEqual(f1.unsignedPath, f0.unsignedPath);
  assert.ok(exists(f0.unsignedPath) && exists(f1.unsignedPath), "попередній файл лишається на диску");
  const again = await refreshContractOfficialData(c.id);
  assert.equal(again.applied, false, "повторно — змін немає, файл не перерендерюється");
  assert.equal((await fileOf(c.id)).unsignedPath, f1.unsignedPath);

  // друга актуалізація після зміни довідника; її скасування повертає першу разом з її позначкою
  const [cur] = await db.select().from(contractsTable).where(eq(contractsTable.id, c.id));
  await db.update(contractsTable).set({ data: { ...(cur!.data as Record<string, string>), [DATA_OFFICIAL_REFRESHED]: "2026-12-01" } }).where(eq(contractsTable.id, c.id));
  await db.update(factoriesTable).set({ legalName: "EUROCASH S.A." } as any).where(eq(factoriesTable.id, fa.id));
  const second = await refreshContractOfficialData(c.id);
  assert.equal(second.applied, true);
  assert.deepEqual(second.changes.map(ch => ch.key), ["Nazwa Klienta"]);
  const undo2 = await undoContractDataRefresh(c.id, null);
  assert.equal(undo2.restoredFiles, 1);
  const mid = await dataOf(c.id);
  assert.equal(mid["Nazwa Klienta"], "EUROCASH SPÓŁKA AKCYJNA");
  assert.equal(mid[DATA_OFFICIAL_REFRESHED], "2026-12-01", "позначка першої актуалізації лишається");
  assert.equal((await fileOf(c.id)).unsignedPath, f1.unsignedPath);

  const undo = await undoContractDataRefresh(c.id, null);
  assert.equal(undo.restoredFiles, 1);
  const back = await dataOf(c.id);
  assert.equal(back["Nazwa Klienta"], "EURO BIAŁYSTOK"); assert.equal(back["Czynności"], "Skoczek");
  assert.equal(back[DATA_OFFICIAL_REFRESHED], undefined);
  assert.equal((await fileOf(c.id)).unsignedPath, f0.unsignedPath);
  assert.equal((await fileOf(c.id)).unsignedSha256, f0.unsignedSha256);
  await assert.rejects(undoContractDataRefresh(c.id, null), code("nothingToUndo"));

  // після актуалізації статус змінився (надіслали, підписали) — назад автоматично не повертаємо
  assert.equal((await refreshContractOfficialData(c.id)).applied, true);
  await db.update(contractsTable).set({ status: "sent" }).where(eq(contractsTable.id, c.id));
  await assert.rejects(undoContractDataRefresh(c.id, null), code("changedSince"));
});

test("актуалізація підписаної працівником: файл з тим самим підписом, статус той самий; підписана обома і скан — відмова", opts, async () => {
  const { fa, pos, c, w } = await seed();
  await applyWorkerSignature(c.id, PNG_SIG);
  const [signed] = await db.select().from(contractsTable).where(eq(contractsTable.id, c.id));
  assert.equal(signed!.status, "worker_signed");
  await fillOfficial(fa.id, pos.id);
  const f0 = await fileOf(c.id);

  const res = await refreshContractOfficialData(c.id, { adminId: null });
  assert.equal(res.applied, true); assert.equal(res.status, "worker_signed");
  const [after] = await db.select().from(contractsTable).where(eq(contractsTable.id, c.id));
  assert.equal(after!.status, "worker_signed", "новий підпис не потрібен");
  assert.equal(after!.workerSignaturePath, signed!.workerSignaturePath);
  assert.equal(String(after!.signedAt), String(signed!.signedAt));
  const f1 = await fileOf(c.id);
  assert.ok(f1.signedPath && f1.signedPath !== f0.signedPath && f1.signedSha256 !== f0.signedSha256);
  assert.ok(exists(f0.signedPath) && exists(f1.signedPath), "старий підписаний файл не зникає");
  const [ev] = await db.select().from(signatureEventsTable).where(and(eq(signatureEventsTable.contractId, c.id), eq(signatureEventsTable.event, "data_refreshed")));
  assert.equal(ev!.docSha256, f1.signedSha256);
  assert.equal((ev!.extra as any).previous.signedPath, f0.signedPath);

  // після актуалізації дописали дати → автоматичне скасування вже не збігається з файлом
  await db.update(contractFilesTable).set({ signedSha256: "x".repeat(64) }).where(eq(contractFilesTable.id, f1.id));
  await assert.rejects(undoContractDataRefresh(c.id, null), code("changedSince"));

  await db.update(contractsTable).set({ status: "signed" }).where(eq(contractsTable.id, c.id));
  const preview = await refreshContractOfficialData(c.id, { dryRun: true });
  assert.equal(preview.applied, false, "підписана обома: перегляд змін можна, нічого не пишеться");
  await assert.rejects(refreshContractOfficialData(c.id), code("signedByBoth"), "підписана обома — лише через «Зняти підпис фірми»");
  await assert.rejects(undoContractDataRefresh(c.id, null), code("signedByBoth"));

  const [scan] = await db.insert(contractsTable).values({ workerId: w.id, factoryId: fa.id, status: "approved", data: { imported: true } } as any).returning();
  await assert.rejects(refreshContractOfficialData(scan!.id), code("scan"));
  const [dead] = await db.insert(contractsTable).values({ workerId: w.id, factoryId: fa.id, status: "cancelled", data: {} } as any).returning();
  await assert.rejects(refreshContractOfficialData(dead!.id), code("dead"));
  await assert.rejects(refreshContractOfficialData(999999), code("notFound"));
});

test("актуалізація: «чужу» посаду з іншої фабрики мовчки не бере; обрана посада йде лише в документ, профіль не міняється", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [main] = await db.insert(factoriesTable).values({ name: "SUSHI", companyId: co!.id }).returning();
  const [other] = await db.insert(factoriesTable).values({ name: "EURO BIAŁYSTOK", companyId: co!.id, legalName: "EUROCASH SPÓŁKA AKCYJNA", contractWorkplace: "ul. Magazynowa 1, Białystok" } as any).returning();
  const [skoczek] = await db.insert(positionsTable).values({ name: "Skoczek" } as any).returning();
  const [mag] = await db.insert(positionsTable).values({ name: "Magazynier" } as any).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Skoczna Iryna", factoryId: main!.id, companyId: co!.id, positionId: skoczek!.id, isActive: true, language: "pl" } as any).returning();
  const [tpl] = await db.insert(documentTemplatesTable).values({ kind: "umowa", title: "Umowa", scope: "all", body: { pl: BODY } } as any).returning();
  const c = await generateContract({ workerId: w!.id, factoryId: other!.id, templateIds: [tpl!.id], allowUnverified: true });
  assert.equal((await dataOf(c.id))["Czynności"], "Skoczek");
  // на фабриці умови зʼявився перелік посад, і профільної «Skoczek» у ньому немає
  await db.insert(factoryPositionsTable).values({ factoryId: other!.id, positionId: mag!.id, contractName: "Magazynier", contractDuties: "kompletacja towaru" } as any);

  await assert.rejects(refreshContractOfficialData(c.id, { dryRun: true }), code("positionRequired"));
  await assert.rejects(refreshContractOfficialData(c.id, { positionId: 999999 }), code("badPosition"));
  const res = await refreshContractOfficialData(c.id, { positionId: mag!.id });
  assert.equal(res.applied, true); assert.equal(res.positionId, mag!.id);
  const d = await dataOf(c.id);
  assert.equal(d["Czynności"], "kompletacja towaru"); assert.equal(d["Stanowisko"], "Magazynier");
  const again = await refreshContractOfficialData(c.id, { dryRun: true });
  assert.equal(again.positionId, mag!.id, "повторна актуалізація без посади бере обрану для документа минулого разу");
  assert.equal(again.changes.length, 0);
  const [prof] = await db.select({ positionId: workersTable.positionId }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(prof!.positionId, skoczek!.id, "посада в профілі — та сама");
  assert.equal((await db.select().from(workerFactoryPositionsTable).where(eq(workerFactoryPositionsTable.workerId, w!.id))).length, 0, "посада людини на фабриці не записується");
});

test("дата укладення: до підпису фірми правиться, не пізніше за початок праці й не в майбутньому; підпис працівника лишається", opts, async () => {
  const { c } = await seed();
  assert.ok((await dataOf(c.id))["Data zawarcia umowy"]! > "2026-01-01", "умова до #80: укладена днем генерації, пізніше за початок");
  await applyWorkerSignature(c.id, PNG_SIG);
  const f0 = await fileOf(c.id);
  await assert.rejects(updateContractDates(c.id, null, null, "2026-01-02"), /пізніша за дату початку/);
  await assert.rejects(updateContractDates(c.id, null, null, "2099-01-01"), /пізніша за дату початку|майбутньому/);
  await assert.rejects(updateContractDates(c.id, null, null, "01.01.2026"), /Невірна дата/);
  await assert.rejects(updateContractDates(c.id, null, null, "2025-02-30"), /Невірна дата/);
  const up = await updateContractDates(c.id, null, null, "2025-12-29");
  assert.equal(up.status, "worker_signed", "новий підпис не потрібен");
  const d = await dataOf(c.id);
  assert.equal(d["Data zawarcia umowy"], "2025-12-29"); assert.equal(d["_concludedAt"], "2025-12-29");
  assert.equal(d["Data rozpoczęcia pracy"], "2026-01-01", "дати праці не змінились");
  assert.ok((await fileOf(c.id)).signedSha256 !== f0.signedSha256, "підписаний працівником файл перерендерено");
  // пізніший початок праці дату укладення не зсуває; раніший — підтягує її до себе
  await updateContractDates(c.id, "2025-12-20", null);
  assert.equal((await dataOf(c.id))["Data zawarcia umowy"], "2025-12-20");
  // підписана обома — дата укладення лише після «Зняти підпис фірми»; дати праці — як і раніше, у базу
  await db.update(contractsTable).set({ status: "signed" }).where(eq(contractsTable.id, c.id));
  await assert.rejects(updateContractDates(c.id, null, null, "2025-12-10"), /Зняти підпис фірми/);
  await updateContractDates(c.id, null, "2026-05-31");
  assert.equal((await dataOf(c.id))["Data zawarcia umowy"], "2025-12-20");
});

test("зняття підпису фірми не переписує дат у тексті: після звільнення в базі дата звільнення, у документі — погоджена", opts, async () => {
  const { c } = await seed();
  await applyWorkerSignature(c.id, PNG_SIG);
  await finalizeContractSignature(c.id, null);
  // звільнення закрило умову раніше (fireWorker: _closedByFire) — колонка бази міняється, текст підписаної — ні
  await db.update(contractsTable).set({ dateTo: "2026-02-15" }).where(eq(contractsTable.id, c.id));
  await revokeCompanySignature(c.id, null);
  const [after] = await db.select().from(contractsTable).where(eq(contractsTable.id, c.id));
  assert.equal(after!.status, "worker_signed");
  assert.equal(String(after!.dateTo), "2026-02-15", "дата звільнення в базі лишається");
  assert.equal((after!.data as Record<string, string>)["Data zakończenia pracy"], "2026-04-30", "у документі — дата, з якою підписували");
  // дата укладення в тому ж режимі — межа за початком праці з документа, дати кінця теж не чіпає
  await updateContractDates(c.id, null, null, "2025-12-30", { keepDocumentDates: true });
  const d = await dataOf(c.id);
  assert.equal(d["Data zawarcia umowy"], "2025-12-30"); assert.equal(d["Data zakończenia pracy"], "2026-04-30");
  // звільнення ДО початку умови: у базі кінець раніше за початок — зняття підпису все одно проходить
  await finalizeContractSignature(c.id, null);
  await db.update(contractsTable).set({ dateTo: "2025-12-31" }).where(eq(contractsTable.id, c.id));
  await revokeCompanySignature(c.id, null);
  const d2 = await dataOf(c.id);
  assert.equal(d2["Data zakończenia pracy"], "2026-04-30");
});

test("актуалізація прибирає кінцеву крапку в перекладі обовʼязків (крапку ставить шаблон)", opts, async () => {
  const { fa, pos, c } = await seed();
  await fillOfficial(fa.id, pos.id);
  await refreshContractOfficialData(c.id);
  const [cur] = await db.select().from(contractsTable).where(eq(contractsTable.id, c.id));
  await db.update(contractsTable).set({ data: { ...(cur!.data as Record<string, string>), "Czynności język:en": "picking goods." } }).where(eq(contractsTable.id, c.id));
  const r = await refreshContractOfficialData(c.id);
  assert.deepEqual(r.changes.map(ch => [ch.key, ch.to]), [["Czynności język:en", "picking goods"]]);
});

test("чернетка: зміна лише дати укладення чи лише «від» не стирає кінця в тексті", opts, async () => {
  const { c } = await seed();
  await updateContractDates(c.id, null, null, "2025-12-15");
  let d = await dataOf(c.id);
  assert.equal(d["Data zawarcia umowy"], "2025-12-15"); assert.equal(d["Data zakończenia pracy"], "2026-04-30");
  await updateContractDates(c.id, "2026-01-05");
  d = await dataOf(c.id);
  assert.equal(d["Data rozpoczęcia pracy"], "2026-01-05"); assert.equal(d["Data zakończenia pracy"], "2026-04-30");
});

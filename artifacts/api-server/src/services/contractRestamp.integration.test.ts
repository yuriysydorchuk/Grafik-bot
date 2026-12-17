// Зміна підписанта фірми в уже згенерованих документах (17.12.2026, рішення власника: документи ESO підписує
// Yuriy Sydorchuk замість Tetiany Sydorchuk, печатка та сама): restampCompanySignature міняє імʼя представника
// й картинку печатки, а статус, підпис працівника й решта тексту лишаються.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, db,
  workersTable, factoriesTable, companiesTable, contractsTable, contractFilesTable, documentTemplatesTable,
} from "../test/harness.ts";
import { signatureEventsTable } from "@workspace/db";
import { ensureUploadDirs, UPLOADS_ROOT } from "../lib/uploads.ts";
import {
  closeBrowser, generateContract, applyWorkerSignature, finalizeContractSignature, stampDraftWithCompany, restampCompanySignature,
  ContractRestampError, DATA_LANG,
} from "./contracts.ts";
import { pdfTextAndImages } from "./pdfText.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const PNG_WORKER = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_STAMP_OLD = "iVBORw0KGgoAAAANSUhEUgAAAAYAAAADCAYAAACwAX77AAAAFUlEQVR4nGMUkav4z4AFMGETxCsBAHf7Aa/2UtPJAAAAAElFTkSuQmCC";
const PNG_STAMP_NEW = "iVBORw0KGgoAAAANSUhEUgAAAAYAAAADCAYAAACwAX77AAAAFUlEQVR4nGM8ISf3nwELYMImiFcCAJKzAgklA3J+AAAAAElFTkSuQmCC";
const OLD_REP = "Tetiana Sydorchuk – Prezes Zarządu";
const NEW_REP = "Yuriy Sydorchuk – Prezes Zarządu";
const SIG_BOXES = "<div style=\"width:200px;height:60px;border:1px dashed #999\">{%Podpis odręczny pracownika%}</div><div style=\"width:200px;height:60px;border:1px dashed #999\">{%Podpis odręczny pracodawcy%}</div>";
const BODY_PL = `<p>Zleceniodawca reprezentowany przez: {%Reprezentant firmy%}. Praca od {%Data rozpoczęcia pracy%} do {%Data zakończenia pracy%}.</p>${SIG_BOXES}`;
const BODY_UK = `<p>Замовник в особі: {%Reprezentant firmy%}. Робота з {%Data rozpoczęcia pracy%} до {%Data zakończenia pracy%}.</p>${SIG_BOXES}`;

// печатка — через COMPANY_STAMP_PNG (тимчасовий файл), щоб тест не писав у uploads/company
const stampFile = path.join(os.tmpdir(), `restamp-test-${process.pid}.png`);
const setStamp = (b64: string) => fs.writeFileSync(stampFile, Buffer.from(b64, "base64"));
let stampEnvBefore: string | undefined;
before(() => {
  if (!hasTestDb) return;
  ensureUploadDirs();
  stampEnvBefore = process.env.COMPANY_STAMP_PNG; process.env.COMPANY_STAMP_PNG = stampFile;
});
beforeEach(async () => { if (hasTestDb) { await resetDb(); setStamp(PNG_STAMP_OLD); } });
after(async () => {
  if (!hasTestDb) return;
  if (stampEnvBefore === undefined) delete process.env.COMPANY_STAMP_PNG; else process.env.COMPANY_STAMP_PNG = stampEnvBefore;
  fs.rmSync(stampFile, { force: true });
  await closeBrowser(); await closeDb();
});

const code = (c: string) => (e: unknown) => e instanceof ContractRestampError && e.code === c;
const exists = (p: string | null) => !!p && fs.existsSync(path.join(UPLOADS_ROOT, p));
const read = (p: string | null) => pdfTextAndImages(new Uint8Array(fs.readFileSync(path.join(UPLOADS_ROOT, p!))));
const fileOf = async (contractId: number) => (await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId)))[0]!;
const rowOf = async (contractId: number) => (await db.select().from(contractsTable).where(eq(contractsTable.id, contractId)))[0]!;
const strip = (s: string) => s.replace(/\s+/g, "");

async function seed(o: { kind?: string; lang?: "pl" | "uk"; workerLang?: string } = {}) {
  const [co] = await db.insert(companiesTable).values({ name: "ESO", representative: OLD_REP } as any).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "FABRYKA", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Podpisana Olena", factoryId: fa!.id, companyId: co!.id, isActive: true, language: o.workerLang ?? "pl" } as any).returning();
  const [tpl] = await db.insert(documentTemplatesTable).values({ kind: o.kind ?? "umowa", title: "Umowa", scope: "all", body: { pl: BODY_PL, uk: BODY_UK } } as any).returning();
  const c = await generateContract({ workerId: w!.id, factoryId: fa!.id, templateIds: [tpl!.id], allowUnverified: true, dateFrom: "2026-10-01", dateTo: "2026-12-31", lang: o.lang ?? null });
  return { co: co!, w: w!, tpl: tpl!, c };
}
/** Фірма змінила підписанта: нове імʼя в картці фірми й нова картинка печатки з підписом. */
async function changeSigner(companyId: number) {
  await db.update(companiesTable).set({ representative: NEW_REP } as any).where(eq(companiesTable.id, companyId));
  setStamp(PNG_STAMP_NEW);
}

test("підписана обома: новий підпис фірми й імʼя представника, статус і підпис працівника — ті самі; старий файл лишається", opts, async () => {
  const { co, c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  const r0 = await rowOf(c.id), f0 = await fileOf(c.id);
  const t0 = await read(f0.signedPath);
  assert.ok(t0.text.includes(strip(OLD_REP)));
  assert.equal(t0.images, 2, "підпис працівника + печатка");
  await changeSigner(co.id);

  const dry = await restampCompanySignature(c.id, { dryRun: true });
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.representative, { from: OLD_REP, to: NEW_REP });
  assert.deepEqual(dry.files, [{ fileId: f0.id, title: f0.title, unsigned: true, signed: true }]);
  assert.deepEqual(dry.drift, []);
  assert.equal((await fileOf(c.id)).signedPath, f0.signedPath, "перегляд нічого не пише");

  const res = await restampCompanySignature(c.id, { adminId: null });
  assert.equal(res.applied, true);
  const r1 = await rowOf(c.id), f1 = await fileOf(c.id);
  assert.equal(r1.status, "signed");
  assert.equal(String(r1.companySignedAt), String(r0.companySignedAt), "дата підпису фірми не міняється");
  assert.equal(r1.workerSignaturePath, r0.workerSignaturePath);
  assert.equal((r1.data as Record<string, string>)["Reprezentant firmy"], NEW_REP);
  assert.equal((r1.data as Record<string, string>)["Data zakończenia pracy"], "2026-12-31");
  assert.notEqual(f1.signedPath, f0.signedPath);
  assert.notEqual(f1.signedSha256, f0.signedSha256);
  assert.ok(exists(f0.signedPath) && exists(f0.unsignedPath), "попередні файли лишаються на диску");
  const t1 = await read(f1.signedPath);
  assert.ok(t1.text.includes(strip(NEW_REP)) && !t1.text.includes("Tetiana"));
  assert.equal(t1.text, t0.text.split(strip(OLD_REP)).join(strip(NEW_REP)), "решта тексту — літера в літеру");
  assert.equal(t1.images, 2);
  assert.ok(!(await read(f1.unsignedPath)).text.includes("Tetiana"), "превʼю без підписів теж з новим іменем");
  const evs = await db.select().from(signatureEventsTable).where(eq(signatureEventsTable.contractId, c.id));
  const ev = evs.find(e => e.event === "company_restamped");
  assert.ok(ev);
  assert.equal((ev!.extra as any).previous.signedPath, f0.signedPath);
  assert.equal(ev!.docSha256, f1.signedSha256);
});

test("підписана обома з уже правильним іменем: міняється лише картинка в підписаному файлі", opts, async () => {
  const { c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  const f0 = await fileOf(c.id);
  setStamp(PNG_STAMP_NEW); // імʼя в картці фірми те саме
  const res = await restampCompanySignature(c.id);
  assert.equal(res.applied, true);
  assert.equal(res.representative, null);
  assert.deepEqual(res.files.map(f => [f.unsigned, f.signed]), [[false, true]]);
  const f1 = await fileOf(c.id);
  assert.equal(f1.unsignedPath, f0.unsignedPath);
  assert.notEqual(f1.signedSha256, f0.signedSha256);
  assert.equal((await read(f1.signedPath)).text, (await read(f0.signedPath)).text);
});

test("підписав лише працівник: імʼя представника міняється, печатки у файлі ще немає", opts, async () => {
  const { co, c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await changeSigner(co.id);
  const res = await restampCompanySignature(c.id);
  assert.equal(res.applied, true);
  const r = await rowOf(c.id), f = await fileOf(c.id);
  assert.equal(r.status, "worker_signed");
  const t = await read(f.signedPath);
  assert.ok(t.text.includes(strip(NEW_REP)));
  assert.equal(t.images, 1, "лише підпис працівника");
  await finalizeContractSignature(c.id, null);
  assert.equal((await read((await fileOf(c.id)).signedPath)).images, 2);
  // ще не підписана й без згадки представника — нічого міняти
  const again = await restampCompanySignature(c.id, { dryRun: true });
  assert.equal(again.representative, null);
});

test("шаблон правили після підпису: відмова textDrift, нічого не записано; allowDrift — свідомо", opts, async () => {
  const { co, tpl, c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  const f0 = await fileOf(c.id);
  await changeSigner(co.id);
  await db.update(documentTemplatesTable).set({ body: { pl: BODY_PL.replace("Praca od", "Kara umowna 5000 zł. Praca od"), uk: BODY_UK } } as any).where(eq(documentTemplatesTable.id, tpl.id));
  const dry = await restampCompanySignature(c.id, { dryRun: true });
  assert.ok(dry.drift.length > 0);
  assert.ok(dry.drift.some(d => d.fresh.includes("Karaumowna")));
  await assert.rejects(restampCompanySignature(c.id), code("textDrift"));
  const f1 = await fileOf(c.id);
  assert.equal(f1.signedPath, f0.signedPath);
  assert.equal(((await rowOf(c.id)).data as Record<string, string>)["Reprezentant firmy"], OLD_REP);
  const forced = await restampCompanySignature(c.id, { allowDrift: true });
  assert.equal(forced.applied, true, "мова умови зафіксована маркером — свідоме рішення діє");
});

test("шаблон лишився без місця підпису працівника: текст той самий, але відмова — у файлі зникла б картинка підпису", opts, async () => {
  const { tpl, c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  setStamp(PNG_STAMP_NEW);
  const noWorkerBox = (b: string) => b.replace("{%Podpis odręczny pracownika%}", "");
  await db.update(documentTemplatesTable).set({ body: { pl: noWorkerBox(BODY_PL), uk: noWorkerBox(BODY_UK) } } as any).where(eq(documentTemplatesTable.id, tpl.id));
  const dry = await restampCompanySignature(c.id, { dryRun: true });
  assert.equal(dry.drift.length, 1);
  assert.match(dry.drift[0]!.old, /зображень у файлі: 2/);
  assert.match(dry.drift[0]!.fresh, /зображень у файлі: 1/);
  await assert.rejects(restampCompanySignature(c.id), code("textDrift"));
});

test("без картинки печатки — відмова, нічого не перезбирається", opts, async () => {
  const { co, c } = await seed();
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  await changeSigner(co.id);
  fs.rmSync(stampFile, { force: true });
  await assert.rejects(restampCompanySignature(c.id), code("noStamp"));
});

test("Karta szkolenia BHP: підпис керівника лишається там, де був, і не зʼявляється в підписаній до нього", opts, async () => {
  const supFile = path.join(os.tmpdir(), `restamp-test-sup-${process.pid}.png`);
  const envBefore = process.env.BHP_SUPERVISOR_SIGNATURE_PNG;
  process.env.BHP_SUPERVISOR_SIGNATURE_PNG = supFile;
  try {
    const mk = async () => {
      const [co] = await db.insert(companiesTable).values({ name: `ESO-${Math.random()}`, representative: OLD_REP } as any).returning();
      const [fa] = await db.insert(factoriesTable).values({ name: `F-${Math.random()}`, companyId: co!.id }).returning();
      const [w] = await db.insert(workersTable).values({ fullName: "Szkolona Iryna", factoryId: fa!.id, companyId: co!.id, isActive: true, language: "pl" } as any).returning();
      const [tpl] = await db.insert(documentTemplatesTable).values({ kind: "bhp", title: "Karta szkolenia BHP", scope: "all", body: { pl: `${BODY_PL}<div style="width:200px;height:60px">{%Podpis kierownika BHP%}</div>` } } as any).returning();
      const c = await generateContract({ workerId: w!.id, factoryId: fa!.id, templateIds: [tpl!.id], allowUnverified: true, dateFrom: "2026-10-01", dateTo: "2026-12-31" });
      await applyWorkerSignature(c.id, PNG_WORKER);
      await finalizeContractSignature(c.id, null);
      return c;
    };
    fs.rmSync(supFile, { force: true });
    const before = await mk();                                   // підписана до появи підпису керівника
    assert.equal((await read((await fileOf(before.id)).signedPath)).images, 2);
    await new Promise(r => setTimeout(r, 1100));
    fs.writeFileSync(supFile, Buffer.from(PNG_WORKER.split(",")[1]!, "base64"));
    await new Promise(r => setTimeout(r, 1100));
    const withSup = await mk();                                  // підписана вже з ним
    assert.equal((await read((await fileOf(withSup.id)).signedPath)).images, 3);
    setStamp(PNG_STAMP_NEW);
    assert.equal((await restampCompanySignature(before.id)).applied, true);
    assert.equal((await read((await fileOf(before.id)).signedPath)).images, 2, "підпис керівника не додається заднім числом");
    assert.equal((await restampCompanySignature(withSup.id)).applied, true);
    assert.equal((await read((await fileOf(withSup.id)).signedPath)).images, 3, "де був — лишається");
  } finally {
    if (envBefore === undefined) delete process.env.BHP_SUPERVISOR_SIGNATURE_PNG; else process.env.BHP_SUPERVISOR_SIGNATURE_PNG = envBefore;
    fs.rmSync(supFile, { force: true });
  }
});

test("умова без маркера мови: мова береться з тексту підписаного файла, а не з теперішньої мови бота", opts, async () => {
  const { co, w, c } = await seed({ lang: "uk", workerLang: "uk" });
  await applyWorkerSignature(c.id, PNG_WORKER);
  await finalizeContractSignature(c.id, null);
  // стара умова (до 08.12.2026): маркера мови нема, а людина тим часом змінила мову бота
  await db.update(contractsTable).set({ data: sql`${contractsTable.data} - ${DATA_LANG}` }).where(eq(contractsTable.id, c.id));
  await db.update(workersTable).set({ language: "pl" } as any).where(eq(workersTable.id, w.id));
  await changeSigner(co.id);
  const res = await restampCompanySignature(c.id);
  assert.equal(res.applied, true);
  assert.equal(res.lang, "uk");
  assert.equal(res.langFixed, true);
  assert.equal(((await rowOf(c.id)).data as Record<string, string>)[DATA_LANG], "uk");
  const t = await read((await fileOf(c.id)).signedPath);
  assert.ok(t.text.includes("Замовник") && t.text.includes(strip(NEW_REP)));
});

test("чернетка з печаткою (zaświadczenie): превʼю перерендерюється з новою печаткою; звичайна чернетка без згадки — ні", opts, async () => {
  const { c } = await seed({ kind: "zaswiadczenie" });
  await stampDraftWithCompany(c.id, null);
  const f0 = await fileOf(c.id);
  assert.equal((await read(f0.unsignedPath)).images, 1);
  setStamp(PNG_STAMP_NEW);
  const res = await restampCompanySignature(c.id);
  assert.equal(res.applied, true);
  assert.deepEqual(res.files.map(f => [f.unsigned, f.signed]), [[true, false]]);
  const f1 = await fileOf(c.id);
  assert.notEqual(f1.unsignedSha256, f0.unsignedSha256);
  assert.equal((await read(f1.unsignedPath)).images, 1);
  assert.equal((await rowOf(c.id)).status, "approved");

  const plain = await seed();
  const none = await restampCompanySignature(plain.c.id);
  assert.equal(none.applied, false, "чернетка умови без печатки й з чинним іменем — без змін");
  assert.deepEqual(none.files, []);
});

test("скан і скасована умова — відмова", opts, async () => {
  const { c } = await seed();
  await db.update(contractsTable).set({ data: sql`${contractsTable.data} || '{"imported":true}'::jsonb` }).where(eq(contractsTable.id, c.id));
  await assert.rejects(restampCompanySignature(c.id), code("scan"));
  await db.update(contractsTable).set({ status: "cancelled" }).where(eq(contractsTable.id, c.id));
  await assert.rejects(restampCompanySignature(c.id), code("dead"));
});

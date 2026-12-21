// Довідник адрес PRG (#86, 21.12.2026): читання архіву воєводства (zip + DBF), пошук місцевості/вулиці/індексу,
// urząd skarbowy за адресою з навчанням, привʼязка адреси анкети в офісному збереженні.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import request from "supertest";
import { eq } from "drizzle-orm";
import { hasTestDb, resetDb, closeDb, seedAdmin, db, app, workersTable } from "../test/harness.ts";
import { refAddrPlacesTable, refAddrStreetsTable, refTaxOfficeStreetsTable, workerQuestionnairesTable } from "@workspace/db";
import { importVoivodeshipZip, searchPlaces, placeStreets, codeForHouse, taxOfficesForAddress, learnTaxOffice, syncAddressRegistry } from "./addressRegistry.ts";
import { taxOfficesForGmina } from "../lib/taxOfficeByGmina.ts";
import { houseWithFlat } from "../lib/questionnaireRules.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" };

beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

// ── синтетичний архів PRG: DBF (dBASE III, UTF-8) у zip з deflate ─────────────────────────────────────────
const FIELDS: [string, number][] = [["ID_IIP", 12], ["NUMER_PORZ", 8], ["KOD_POCZT", 6], ["NAZWA_ULC", 40], ["ID_ULIC", 5], ["NAZWA_GMI", 30], ["TERYT_GMI", 7], ["NAZWA_MSC", 30], ["ID_SIMC", 7]];
type Rec = Partial<Record<string, string>> & { deleted?: boolean };
function dbf(recs: Rec[]): Buffer {
  const recLen = 1 + FIELDS.reduce((a, [, l]) => a + l, 0);
  const headerLen = 32 + FIELDS.length * 32 + 1;
  const head = Buffer.alloc(headerLen);
  head[0] = 0x03; head.writeUInt32LE(recs.length, 4); head.writeUInt16LE(headerLen, 8); head.writeUInt16LE(recLen, 10);
  FIELDS.forEach(([name, len], i) => { head.write(name, 32 + i * 32, "latin1"); head[32 + i * 32 + 11] = 0x43; head[32 + i * 32 + 16] = len; });
  head[headerLen - 1] = 0x0d;
  const body = Buffer.alloc(recs.length * recLen, 0x20);
  recs.forEach((r, i) => {
    let off = i * recLen;
    body[off++] = r.deleted ? 0x2a : 0x20;
    for (const [name, len] of FIELDS) { const v = Buffer.from(r[name] ?? "", "utf8"); v.copy(body, off, 0, Math.min(v.length, len)); off += len; }
  });
  return Buffer.concat([head, body, Buffer.from([0x1a])]);
}
function zip(name: string, data: Buffer): Buffer {
  const comp = deflateRawSync(data);
  const n = Buffer.from(name, "utf8");
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(0, 42);
  const cdOff = 30 + n.length + comp.length, cdSize = 46 + n.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([lh, n, comp, cd, n, eocd]);
}
const LUBLIN = "0950463", KOLONIA = "0000001";
const pt = (simc: string, msc: string, teryt: string, gmi: string, nr: string, kod: string, ulic = "", ulica = ""): Rec =>
  ({ ID_IIP: `p${nr}${kod}`, NUMER_PORZ: nr, KOD_POCZT: kod, NAZWA_ULC: ulica, ID_ULIC: ulic, NAZWA_GMI: gmi, TERYT_GMI: teryt, NAZWA_MSC: msc, ID_SIMC: simc });
const LUBLIN_PTS: Rec[] = [
  pt(LUBLIN, "Lublin", "0663011", "Lublin", "13", "20-020", "11139", "Lipowa"),
  pt(LUBLIN, "Lublin", "0663011", "Lublin", "15", "20-024", "11139", "Lipowa"),
  pt(LUBLIN, "Lublin", "0663011", "Lublin", "1", "20-002", "09925", "Krakowskie Przedmieście"),
  pt(LUBLIN, "Lublin", "0663011", "Lublin", "3", "20-002", "09925", "Krakowskie Przedmieście"),
];
async function importZip(recs: Rec[]): Promise<number> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "prg-test-"));
  const file = path.join(dir, "06.zip");
  await fsp.writeFile(file, zip("PRG_PunktyAdresowe_06.dbf", dbf(recs)));
  try { return await importVoivodeshipZip("06", file); } finally { await fsp.rm(dir, { recursive: true, force: true }); }
}

test("імпорт архіву: місцевості, вулиці, індекси; видалені й биті записи пропускаються; повторний імпорт замінює воєводство", opts, async () => {
  const n = await importZip([
    ...LUBLIN_PTS,
    pt(KOLONIA, "Kolonia Testowa", "0607022", "Kraśnik", "12", "23-200"),
    { ...pt(LUBLIN, "Lublin", "0663011", "Lublin", "7", "20-999", "22222", "Skasowana"), deleted: true },
    pt(LUBLIN, "Lublin", "0663011", "Lublin", "9", "bad", "33333", "Bez kodu"),
  ]);
  assert.equal(n, 3, "Lipowa, Krakowskie Przedmieście, «без вулиці» в Колонії");
  const streets = await db.select().from(refAddrStreetsTable);
  assert.ok(!streets.some(s => s.name === "Skasowana" || s.name === "Bez kodu"));
  const lip = streets.find(s => s.ulic === "11139")!;
  assert.deepEqual(lip.codes, ["20-020", "20-024"]);

  // пошук: назва без діакритики, індекс (і його початок)
  assert.equal((await searchPlaces("lubl"))[0]!.simc, LUBLIN);
  const byCode = await searchPlaces("20-02");
  assert.equal(byCode[0]!.simc, LUBLIN);
  assert.deepEqual(byCode[0]!.codes, ["20-020", "20-024"]);
  assert.equal(byCode[0]!.voivodeship, "lubelskie");
  assert.equal(byCode[0]!.powiat, "Lublin");
  assert.equal((await searchPlaces("kolonia t"))[0]!.simc, KOLONIA);
  assert.deepEqual((await placeStreets(LUBLIN, "krakowskie przedm")).map(s => s.name), ["Krakowskie Przedmieście"]);

  // індекс за номером будинку
  assert.equal((await codeForHouse(LUBLIN, "11139", "13")).code, "20-020");
  assert.equal((await codeForHouse(LUBLIN, "11139", "15")).code, "20-024");
  assert.equal((await codeForHouse(LUBLIN, "11139", "99")).code, null, "номера нема в реєстрі — вибір зі списку вулиці");
  assert.equal((await codeForHouse(LUBLIN, "09925", "")).code, "20-002", "один індекс на вулиці — без номера");
  assert.equal((await codeForHouse(KOLONIA, "", "12")).code, "23-200");

  // повторний імпорт воєводства — старі вулиці зникають
  await importZip(LUBLIN_PTS.slice(0, 1));
  assert.equal((await db.select().from(refAddrPlacesTable)).length, 1);
  assert.deepEqual((await db.select().from(refAddrStreetsTable)).map(s => s.ulic), ["11139"]);
});

test("urząd skarbowy: одна на гміну — точно; у місті з кількома — порядок за підтвердженнями офісу", opts, async () => {
  await importZip([...LUBLIN_PTS, pt(KOLONIA, "Kolonia Testowa", "0607011", "Kraśnik", "12", "23-200")]);
  const lublin = taxOfficesForGmina("0663011");
  assert.ok(lublin.length > 1, "у Любліні кілька urzędów");
  const kr = await taxOfficesForAddress(KOLONIA, "");
  assert.equal(kr.exact, true);
  assert.deepEqual(kr.offices, taxOfficesForGmina("0607011"));

  const before = await taxOfficesForAddress(LUBLIN, "11139");
  assert.equal(before.exact, false);
  const target = before.offices[before.offices.length - 1]!;
  await learnTaxOffice(LUBLIN, "11139", target);
  await learnTaxOffice(LUBLIN, "11139", "Urząd Skarbowy w Nigdzie"); // не з цієї гміни — ігнорується
  assert.equal((await taxOfficesForAddress(LUBLIN, "11139")).offices[0], target);
  assert.equal((await taxOfficesForAddress(LUBLIN, "09925")).offices[0], before.offices[0], "інша вулиця — без змін");
  assert.equal((await db.select().from(refTaxOfficeStreetsTable)).length, 1);
});

test("синк без доступу до джерела: нічого не стирає, стан — помилка", opts, async () => {
  await importZip(LUBLIN_PTS);
  const r = await syncAddressRegistry({ voivodeships: ["06"], fetcher: (async () => { throw new Error("offline"); }) as unknown as typeof fetch });
  assert.deepEqual(r.ok, []);
  assert.equal((await db.select().from(refAddrPlacesTable)).length, 1);
});

test("офісне збереження анкети: назви з довідника, квартира в рядку адреси, чужий індекс — 400, правка без вибору знімає привʼязку", opts, async () => {
  await importZip(LUBLIN_PTS);
  const { cookie } = await seedAdmin({ role: "owner", name: "Main", isMain: true });
  const agent = { put: (u: string) => request(app).put(u).set("Cookie", cookie), post: (u: string) => request(app).post(u).set("Cookie", cookie) };
  const [w] = await db.insert(workersTable).values({ fullName: "Jan Test", firstName: "Jan", lastName: "Test" }).returning();
  const url = `/api/workers/${w!.id}/questionnaire`;
  const addr = { zamSimc: LUBLIN, zamUlic: "11139", zamManual: false, zamWojewodztwo: "xx", zamPowiat: "xx", zamGmina: "xx", zamMiejscowosc: "Lubin", zamUlica: "Lip", zamNumerDomu: "13", zamLokal: "5", zamKodPocztowy: "20-020", _address: ["zam"] };

  const ok = await agent.put(url).set(H).send(addr);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  let [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.deepEqual([q!.zamWojewodztwo, q!.zamPowiat, q!.zamGmina, q!.zamMiejscowosc, q!.zamUlica], ["lubelskie", "Lublin", "Lublin", "Lublin", "Lipowa"]);
  assert.equal(q!.zamSimc, LUBLIN);
  assert.equal(q!.addressPl, "Lipowa 13/5, 20-020 Lublin");

  // модалка шле весь рядок анкети з null — порожні поля лишаються порожніми, а не текстом «null»
  const nul = await agent.put(url).set(H).send({ regLokal: null, nip: null, seriaINumerDowodu: null, schoolName: null });
  assert.equal(nul.status, 200, JSON.stringify(nul.body));
  [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.deepEqual([q!.regLokal, q!.nip, (q as any).seriaINumerDowodu ?? null, q!.schoolName], [null, null, null, null]);

  const bad = await agent.put(url).set(H).send({ ...addr, zamKodPocztowy: "20-002" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.fields.zamKodPocztowy, "registry");
  const noSimc = await agent.put(url).set(H).send({ ...addr, zamSimc: "9999999" });
  assert.equal(noSimc.status, 400);

  // стара панель шле лише текст — привʼязка знімається («до розбору»), текст зберігається як вписали
  await agent.put(url).set(H).send({ zamUlica: "Lipowa Boczna" });
  [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.equal(q!.zamSimc, null);
  assert.equal(q!.zamManual, false);
  assert.equal(q!.zamUlica, "Lipowa Boczna");

  // «вручну» (закордон) — як вписано
  await agent.put(url).set(H).send({ regManual: true, regSimc: null, regWojewodztwo: "Lvivska", regMiejscowosc: "Lviv", regUlica: "Shevchenka", regNumerDomu: "1", regKodPocztowy: "79000" });
  [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.equal(q!.regManual, true);
  assert.equal(q!.regWojewodztwo, "Lvivska");

  // підтвердження анкети з urzędem у місті з кількома — вчить «вулиця → urząd»
  await agent.put(url).set(H).send({ ...addr, taxOffice: taxOfficesForGmina("0663011")[1] });
  const v = await agent.post(`${url}/verify`).set(H).send({});
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const learned = await db.select().from(refTaxOfficeStreetsTable);
  assert.deepEqual(learned.map(l => [l.simc, l.ulic, l.office]), [[LUBLIN, "11139", taxOfficesForGmina("0663011")[1]]]);
});

test("номер будинку з квартирою", () => {
  assert.equal(houseWithFlat("12", "5"), "12/5");
  assert.equal(houseWithFlat("12A", ""), "12A");
  assert.equal(houseWithFlat(null, null), "");
});

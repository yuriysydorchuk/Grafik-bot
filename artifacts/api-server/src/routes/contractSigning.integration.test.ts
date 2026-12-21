import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { PDFDocument } from "pdf-lib";
import {
  app, hasTestDb, resetDb, closeDb, seedAdmin, seedRole, db,
  workersTable, factoriesTable, companiesTable, workerQuestionnairesTable,
  contractsTable, contractFilesTable, signatureTokensTable, signatureEventsTable,
} from "../test/harness.ts";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import { ensureUploadDirs, UPLOADS_ROOT } from "../lib/uploads.ts";
import { seedTestDocumentTemplates } from "../services/testTemplateFixtures.ts";
import { closeBrowser } from "../services/contracts.ts";

// Онлайн-підписання (§5/§10 плану worker-docs-signing): send створює токен,
// публічний /api/sign/:token (БЕЗ сесії) — перегляд/згода/підпис/відмова,
// одноразовість токена, supersedes при підписанні нової умови.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;
// Мінімальний валідний 1×1 PNG (загальновідома тестова константа) — потрібен
// pdf-lib.embedPng, який (на відміну від sniffDocMime) парсить реальні чанки.
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

let owner = "";
before(() => { if (hasTestDb) ensureUploadDirs(); });
beforeEach(async () => {
  if (!hasTestDb) return;
  await resetDb();
  owner = (await seedAdmin({ role: "owner" })).cookie;
  await seedTestDocumentTemplates();
});
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } });

async function mkFactory(name = "Fabryka Testowa"): Promise<{ factoryId: number; companyId: number }> {
  const [co] = await db.insert(companiesTable).values({ name: "Euro Support", legalName: "Euro Support Sp. z o.o.", nip: "9462698100" }).returning({ id: companiesTable.id });
  const [fa] = await db.insert(factoriesTable).values({ name, address: "Poznań", companyId: co!.id, legalName: "Klient Testowy S.A.", contractWorkplace: "ul. Testowa 1, 60-001 Poznań" }).returning({ id: factoriesTable.id });
  return { factoryId: fa!.id, companyId: co!.id };
}

async function mkVerifiedWorker(companyId: number, factoryId?: number): Promise<number> {
  const [w] = await db.insert(workersTable).values({
    fullName: "JAN KOWALSKI", pesel: "90010112345", birthDate: "1990-01-01", hourlyRate: 28.5, companyId, factoryId,
  }).returning({ id: workersTable.id });
  await db.insert(workerQuestionnairesTable).values({
    workerId: w!.id, status: "verified",
    passportNumber: "AB1234567", addressPl: "ul. Testowa 1, Warszawa",
    taxOffice: "US Poznań", nfzBranch: "Wielkopolski",
  });
  return w!.id;
}

// draft → approved → sent, повертає {contractId, token}
async function mkSentContract(workerId: number, factoryId: number): Promise<{ contractId: number; token: string }> {
  const gen = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H)
    .send({ factoryId, dateFrom: "2026-09-01" });
  assert.equal(gen.status, 200, JSON.stringify(gen.body));
  const id = gen.body.id;
  await request(app).post(`/api/contracts/${id}/approve`).set("Cookie", owner).set(H);
  const sent = await request(app).post(`/api/contracts/${id}/send`).set("Cookie", owner).set(H);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  return { contractId: id, token: sent.body.token };
}

test("send: працює одразу з draft (submit/approve НЕ обов'язкові — одна кнопка «Надіслати на підпис»); термінальний статус — 400", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const gen = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H).send({ factoryId, dateFrom: "2026-09-01" });

  const sent = await request(app).post(`/api/contracts/${gen.body.id}/send`).set("Cookie", owner).set(H);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.status, "sent");
  assert.ok(sent.body.token);
  assert.equal(sent.body.notified, false, "без WEB_APP_URL/telegramId у тестовому середовищі — не надіслано");

  await request(app).post(`/api/contracts/${gen.body.id}/cancel`).set("Cookie", owner).set(H);
  const tooLate = await request(app).post(`/api/contracts/${gen.body.id}/send`).set("Cookie", owner).set(H);
  assert.equal(tooLate.status, 400, "термінальний статус — надіслати вже не можна");
});

test("send: submit/approve лишились доступні окремо (draft → pending_approval → approved → send), для команд з внутрішнім рев'ю", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const gen = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H).send({ factoryId, dateFrom: "2026-09-01" });

  await request(app).post(`/api/contracts/${gen.body.id}/submit`).set("Cookie", owner).set(H);
  await request(app).post(`/api/contracts/${gen.body.id}/approve`).set("Cookie", owner).set(H);
  const sent = await request(app).post(`/api/contracts/${gen.body.id}/send`).set("Cookie", owner).set(H);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.status, "sent");
});

test("send: гейт workerDocs — 403 без capability", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const gen = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H).send({ factoryId, dateFrom: "2026-09-01" });
  await request(app).post(`/api/contracts/${gen.body.id}/approve`).set("Cookie", owner).set(H);
  await seedRole("plain4", [], ["/"]);
  const plain = (await seedAdmin({ role: "plain4" })).cookie;
  const res = await request(app).post(`/api/contracts/${gen.body.id}/send`).set("Cookie", plain).set(H);
  assert.equal(res.status, 403);
});

test("публічний /api/sign/:token: працює БЕЗ будь-якого cookie (токен — єдина авторизація)", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { token } = await mkSentContract(workerId, factoryId);

  const meta = await request(app).get(`/api/sign/${token}`); // без .set("Cookie", ...)
  assert.equal(meta.status, 200);
  assert.equal(meta.body.workerName, "JAN KOWALSKI");
  assert.equal(meta.body.files.length, 2, "факторі-пакет: umowa+regulamin");

  const [row] = await db.select().from(signatureTokensTable).where(eq(signatureTokensTable.token, token));
  assert.equal(row!.viewCount, 1);
});

test("повний цикл: перегляд файлу → consent → sign → contract=worker_signed (НЕ signed — компанія ще не підписала), файли мають signedSha256, токен одноразовий", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);

  const meta = await request(app).get(`/api/sign/${token}`);
  const fileId = meta.body.files[0].id;

  const fileRes = await request(app).get(`/api/sign/${token}/file/${fileId}`);
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers["x-content-type-options"], "nosniff");
  assert.equal(fileRes.headers["cache-control"], "no-store");
  assert.ok((fileRes.body as Buffer).toString("latin1", 0, 4) === "%PDF");

  // без consent_given — сервер відмовляє, не довіряючи лише клієнтському стану
  const tooEarly = await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  assert.equal(tooEarly.status, 400);

  const consent = await request(app).post(`/api/sign/${token}/consent`).set(H);
  assert.equal(consent.status, 200);

  const signed = await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  assert.equal(signed.body.signedFiles, 2, "обидва файли мають {%Podpis odręczny pracownika%}");

  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(contract!.status, "worker_signed", "компанія ще не підписала — умова не термінальна");
  assert.ok(contract!.signedAt, "дата підпису ПРАЦІВНИКА фіксується одразу");
  assert.equal(contract!.companySignedAt, null);

  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  for (const f of files) {
    assert.ok(f.signedPath, `${f.title}: signedPath має бути записаний`);
    assert.ok(f.signedSha256, `${f.title}: signedSha256 має бути записаний`);
  }

  // сфлетенений підписаний PDF — без живих AcroForm-полів
  const signedFile = await request(app).get(`/api/sign/${token}/file/${fileId}`);
  assert.equal(signedFile.status, 404, "токен уже використаний — повторний перегляд за ним недоступний");

  const signedBytes = await fs.promises.readFile(path.join(UPLOADS_ROOT, files[0]!.signedPath!));
  const doc = await PDFDocument.load(signedBytes);
  assert.equal(doc.getForm().getFields().length, 0, "підписаний файл мусить бути сфлетенений");

  const [tokenRow] = await db.select().from(signatureTokensTable).where(eq(signatureTokensTable.token, token));
  assert.ok(tokenRow!.usedAt, "токен має стати використаним");

  const events = await db.select({ event: signatureEventsTable.event }).from(signatureEventsTable).where(eq(signatureEventsTable.contractId, contractId));
  assert.ok(events.some(e => e.event === "signed"));
  assert.ok(events.some(e => e.event === "consent_given"));
  assert.ok(events.some(e => e.event === "doc_viewed"));
});

test("комплект (факторі-пакет + сталий пакет) підписується ОДНІЄЮ сесією — один send, один token, одне sign на обидва", opts, async () => {
  const { factoryId, companyId } = await mkFactory("AGRAM LUBLIN");
  const workerId = await mkVerifiedWorker(companyId, factoryId);

  const genFactory = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H)
    .send({ factoryId, dateFrom: "2026-09-01" });
  assert.equal(genFactory.status, 200, JSON.stringify(genFactory.body));
  const genStandard = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H)
    .send({ factoryId: null });
  assert.equal(genStandard.status, 200, JSON.stringify(genStandard.body));

  // Надсилаємо лише факторі-пакет — сталий (той самий workerId, теж sendable) мусить піти РАЗОМ, одним токеном.
  const sent = await request(app).post(`/api/contracts/${genFactory.body.id}/send`).set("Cookie", owner).set(H);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.bundledCount, 1, "сталий пакет мав приєднатися до відправки");
  const token = sent.body.token;

  const [factoryContract] = await db.select().from(contractsTable).where(eq(contractsTable.id, genFactory.body.id));
  const [standardContract] = await db.select().from(contractsTable).where(eq(contractsTable.id, genStandard.body.id));
  assert.equal(factoryContract!.status, "sent");
  assert.equal(standardContract!.status, "sent", "сталий пакет теж мав стати sent — не лишається draft окремо");

  // Один /sign/:token бачить файли ОБОХ пакетів, з групуванням по назві пакета.
  const meta = await request(app).get(`/api/sign/${token}`);
  assert.equal(meta.status, 200);
  const groups = new Set(meta.body.files.map((f: any) => f.groupLabel));
  assert.ok(groups.has("AGRAM LUBLIN"), "файли факторі-пакета позначені назвою фабрики");
  assert.ok(groups.has("Стандартний пакет"), "файли сталого пакета позначені як стандартний");
  assert.equal(meta.body.files.length, 4, "2 файли факторі-пакета (umowa+regulamin) + 2 файли сталого (zus+ppk)");

  await request(app).post(`/api/sign/${token}/consent`).set(H);
  const signed = await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  assert.equal(signed.body.signedFiles, 4, "усі 4 файли обох пакетів мають бути підписані однією дією");

  const [factoryAfter] = await db.select().from(contractsTable).where(eq(contractsTable.id, genFactory.body.id));
  const [standardAfter] = await db.select().from(contractsTable).where(eq(contractsTable.id, genStandard.body.id));
  assert.equal(factoryAfter!.status, "worker_signed");
  assert.equal(standardAfter!.status, "worker_signed", "сталий пакет теж worker_signed — не лишився sent, чекаючи окремого підпису");
});

// ── /contracts/:id/finalize (компанія підписує У ВІДПОВІДЬ, §ще один план) ──
test("finalize: дозволено лише з worker_signed; ставить companySignedAt/By, статус → signed", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);

  const tooEarly = await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H);
  assert.equal(tooEarly.status, 400, "компанія не може підписати раніше за працівника");

  await request(app).post(`/api/sign/${token}/consent`).set(H);
  await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });

  const finalized = await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H);
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  assert.equal(finalized.body.status, "signed");
  assert.ok(finalized.body.companySignedAt);
  assert.ok(finalized.body.companySignedBy);

  const again = await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H);
  assert.equal(again.status, 400, "signed — уже термінальний, повторний finalize неможливий");
});

// Рапорт підписання (21.12.2026): журнал пише повний рядок браузера, канал доставки лінка й підпис фірми;
// GET /contracts/:id/signature-report віддає PDF польською з обома частинами.
test("рапорт підписання: user_agent, link_sent, company_signed у журналі; PDF з частинами A/B; гейт workerDocs", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const prevUrl = process.env.WEB_APP_URL;
  process.env.WEB_APP_URL = "https://panel.test"; // лінк формується, Telegram у людини нема → channel=panel
  const { contractId, token } = await mkSentContract(workerId, factoryId).finally(() => {
    if (prevUrl === undefined) delete process.env.WEB_APP_URL; else process.env.WEB_APP_URL = prevUrl;
  });
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  await request(app).get(`/api/sign/${token}`).set("User-Agent", UA);
  await request(app).post(`/api/sign/${token}/consent`).set(H).set("User-Agent", UA);
  await request(app).post(`/api/sign/${token}`).set(H).set("User-Agent", UA).send({ signature: TINY_PNG });
  assert.equal((await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H)).status, 200);

  const evs = await db.select().from(signatureEventsTable).where(eq(signatureEventsTable.contractId, contractId));
  const signed = evs.find(e => e.event === "signed");
  assert.equal(signed?.userAgent, UA, "повний рядок браузера пишеться в журнал");
  assert.equal(signed?.device, "Safari на iOS");
  const linkSent = evs.find(e => e.event === "link_sent");
  assert.ok(linkSent, "відправку лінка видно в журналі");
  const lx = linkSent!.extra as Record<string, unknown>;
  assert.equal(lx.channel, "panel", "без Telegram лінк лишається в панелі офісу");
  assert.equal(lx.delivered, false);
  assert.ok(!JSON.stringify(lx).includes(token), "сам лінк (секрет) у журнал не пишеться");
  const company = evs.find(e => e.event === "company_signed");
  assert.ok(company, "підпис фірми — подія журналу");
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const cx = company!.extra as { by: number; files: Array<{ id: number; sha256: string; stamped: boolean }> };
  assert.ok(cx.by);
  assert.ok(cx.files.every(f => typeof f.stamped === "boolean"), "печатка — по кожному файлу, не загальним прапорцем");
  assert.deepEqual(cx.files.map(f => f.sha256).sort(), files.map(f => f.signedSha256).sort(), "хеші підписаних обома файлів");

  const rep = await request(app).get(`/api/contracts/${contractId}/signature-report?download=1`).set("Cookie", owner).buffer(true)
    .parse((res, cb) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); });
  assert.equal(rep.status, 200);
  assert.equal(rep.headers["content-type"], "application/pdf");
  assert.match(String(rep.headers["content-disposition"]), /attachment/);
  assert.match(String(rep.headers["content-disposition"]), /Raport_podpisania/);
  assert.ok((await PDFDocument.load(rep.body as Buffer)).getPageCount() >= 2, "частина B — з нової сторінки");

  const { buildSignatureReport } = await import("../services/signatureReport.ts");
  const { html } = await buildSignatureReport(contractId, { adminId: null, name: null });
  for (const s of ["CZĘŚĆ A", "CZĘŚĆ B", "Złożenie podpisu", UA, "link wydano w panelu biura", "zatwierdził:"]) assert.ok(html.includes(s), s);
  assert.ok(!html.includes("CZĘŚĆ C") && !html.includes("Cofnięcie podpisu"), "звичайний рапорт — без історії змін");

  // повна версія: частина C зі зміною після підпису; лише головному адміну
  assert.equal((await request(app).post(`/api/contracts/${contractId}/company-unsign`).set("Cookie", owner).set(H)).status, 200);
  const full = await buildSignatureReport(contractId, { adminId: null, name: null }, { full: true });
  assert.ok(full.html.includes("CZĘŚĆ C") && full.html.includes("Cofnięcie podpisu Zleceniodawcy"), "повна версія показує зміни");
  assert.equal((await request(app).get(`/api/contracts/${contractId}/signature-report?full=1`).set("Cookie", owner)).status, 403, "owner, але не головний");
  const main = (await seedAdmin({ role: "owner", isMain: true })).cookie;
  assert.equal((await request(app).get(`/api/contracts/${contractId}/signature-report?full=1`).set("Cookie", main)).status, 200);

  await seedRole("plain-rep", [], ["/"]);
  const plain = (await seedAdmin({ role: "plain-rep" })).cookie;
  assert.equal((await request(app).get(`/api/contracts/${contractId}/signature-report`).set("Cookie", plain)).status, 403);
  assert.equal((await request(app).get(`/api/contracts/999999/signature-report`).set("Cookie", owner)).status, 404);
});

// Зголошення #67 (рішення власника 08.12.2026): дату підписаної обома умови у файлі міняємо так — фірма знімає
// свій підпис, офіс міняє дати (вони потрапляють у документ), фірма підписує знову. Підпис працівника лишається.
test("company-unsign (#67): signed → worker_signed, дати потрапляють у файл, повторний підпис фірми; подієвий документ і чужий статус — 400", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);
  const act = (url: string, body?: object) => request(app).post(`/api/contracts/${contractId}/${url}`).set("Cookie", owner).set(H).send(body ?? {});
  const dates = (dateFrom: string) => request(app).patch(`/api/contracts/${contractId}/dates`).set("Cookie", owner).set(H).send({ dateFrom });
  const shas = async () => (await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId))).map(f => f.signedSha256).sort().join(",");
  const row = async () => (await db.select().from(contractsTable).where(eq(contractsTable.id, contractId)))[0]!;

  assert.equal((await act("company-unsign")).status, 400, "ще не підписана обома — знімати нічого");
  await request(app).post(`/api/sign/${token}/consent`).set(H);
  await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  assert.equal((await act("company-unsign")).status, 400, "підписав лише працівник — підпису фірми ще нема");
  assert.equal((await act("finalize")).status, 200);
  const stamped = await shas();
  const workerSig = (await row()).workerSignaturePath;

  // як було: у підписаній обома умові дати міняються лише в базі, файл той самий
  assert.equal((await dates("2026-09-02")).status, 200);
  assert.equal(await shas(), stamped, "підписаний обома файл не змінюється");

  const un = await act("company-unsign");
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.status, "worker_signed");
  assert.equal(un.body.companySignedAt, null);
  assert.equal(un.body.companySignedBy, null);
  assert.equal(un.body.workerSignaturePath, workerSig, "підпис працівника лишається");
  assert.ok(un.body.signedAt, "час підпису працівника лишається");
  assert.equal((un.body.data._companyUnsigned as unknown[]).length, 1, "зняття підпису — в історії умови");
  const unstamped = await shas();
  assert.notEqual(unstamped, stamped, "файли перерендерено без печатки фірми");
  assert.equal((await db.select().from(signatureEventsTable).where(eq(signatureEventsTable.contractId, contractId))).filter(e => e.event === "company_unsigned").length, 1);

  // тепер дата потрапляє і в документ
  assert.equal((await dates("2026-09-03")).status, 200);
  assert.notEqual(await shas(), unstamped, "у worker_signed зміна дат перерендерює підписаний файл");
  assert.equal(((await row()).data as Record<string, string>)["Data rozpoczęcia pracy"], "2026-09-03");

  const again = await act("finalize");
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.status, "signed");
  assert.ok(again.body.companySignedAt);

  // зняття підпису й підпис фірми водночас ідуть по черзі: стан і файли завжди з одного кроку
  const [un2, fin2] = await Promise.all([act("company-unsign"), act("finalize")]);
  assert.equal(un2.status, 200, JSON.stringify(un2.body));
  const after = await row();
  if (fin2.status === 200) { assert.equal(after.status, "signed"); assert.ok(after.companySignedAt); }
  else { assert.equal(fin2.status, 400); assert.equal(after.status, "worker_signed"); assert.equal(after.companySignedAt, null); assert.equal((await act("finalize")).status, 200); }
  assert.equal((after.data as Record<string, unknown[]>)._companyUnsigned!.length, 2);

  // подієвий документ (аннекс / zaświadczenie / wypowiedzenie) так не відкривається
  await db.update(contractsTable).set({ data: { ...((await row()).data as object), _forContractId: "1" } }).where(eq(contractsTable.id, contractId));
  assert.equal((await act("company-unsign")).status, 400);
  assert.equal((await row()).status, "signed");
});

test("resign (#43): підписану умову можна анулювати й надіслати на підпис знову — старий підпис в історії, новий токен, цикл підпису повторюється", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);
  assert.equal((await request(app).post(`/api/contracts/${contractId}/resign`).set("Cookie", owner).set(H)).status, 400, "ще не підписана — нема що анулювати");
  await request(app).post(`/api/sign/${token}/consent`).set(H);
  await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H);
  const [before] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(before!.status, "signed");
  const filesBefore = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  assert.ok(filesBefore.every(f => f.signedPath));

  const r = await request(app).post(`/api/contracts/${contractId}/resign`).set("Cookie", owner).set(H);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "sent"); assert.equal(r.body.previousStatus, "signed"); assert.ok(r.body.token);
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(c!.signedAt, null); assert.equal(c!.companySignedAt, null); assert.equal(c!.workerSignaturePath, null);
  const hist = (c!.data as any)._resigned;
  assert.equal(hist.length, 1); assert.equal(hist[0].status, "signed"); assert.equal(hist[0].files.length, filesBefore.length);
  assert.equal(hist[0].files[0].signedPath, filesBefore[0]!.signedPath, "старий підписаний файл лишається в історії");
  const filesAfter = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  assert.ok(filesAfter.every(f => !f.signedPath), "знову віддається непідписаний PDF");
  // старий токен мертвий, новий — живий і доводить умову до worker_signed знову
  assert.notEqual((await request(app).get(`/api/sign/${token}`)).status, 200);
  const t2 = r.body.token as string;
  assert.equal((await request(app).get(`/api/sign/${t2}`)).status, 200);
  await request(app).post(`/api/sign/${t2}/consent`).set(H);
  const signed = await request(app).post(`/api/sign/${t2}`).set(H).send({ signature: TINY_PNG });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const [c2] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(c2!.status, "worker_signed");
});

test("resign-undo (#102): повертає попередній підпис і файли, новий лінк гасне; після нового підпису — 400", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);
  const undo = () => request(app).post(`/api/contracts/${contractId}/resign-undo`).set("Cookie", owner).set(H);
  assert.equal((await undo()).status, 400, "повторного підпису не було");
  await request(app).post(`/api/sign/${token}/consent`).set(H);
  await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });
  await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H);
  const [before] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  const filesBefore = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const r = await request(app).post(`/api/contracts/${contractId}/resign`).set("Cookie", owner).set(H);
  assert.equal((await undo()).status, 200);
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(c!.status, "signed"); assert.deepEqual(c!.signedAt, before!.signedAt); assert.deepEqual(c!.companySignedAt, before!.companySignedAt);
  assert.equal(c!.companySignedBy, before!.companySignedBy); assert.equal(c!.workerSignaturePath, before!.workerSignaturePath);
  const filesAfter = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  assert.deepEqual(filesAfter.map(f => f.signedPath), filesBefore.map(f => f.signedPath));
  assert.notEqual((await request(app).get(`/api/sign/${r.body.token}`)).status, 200, "новий лінк більше не діє");
  assert.equal((await undo()).status, 400, "вдруге скасовувати нема чого");
  // підпис, що почався за новим лінком до скасування, чинну умову не перезаписує
  const { applyWorkerSignature } = await import("../services/contracts.ts");
  await assert.rejects(applyWorkerSignature(contractId, TINY_PNG), /відкликано/);
  assert.equal((await db.select().from(contractsTable).where(eq(contractsTable.id, contractId)))[0]!.status, "signed");
  // друге «заново» після скасування, але вже підписане людиною — не скасовується
  const r2 = await request(app).post(`/api/contracts/${contractId}/resign`).set("Cookie", owner).set(H);
  await request(app).post(`/api/sign/${r2.body.token}/consent`).set(H);
  await request(app).post(`/api/sign/${r2.body.token}`).set(H).send({ signature: TINY_PNG });
  assert.equal((await undo()).status, 400);
});

test("finalize: гейт workerDocs — 403 без capability", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);
  await request(app).post(`/api/sign/${token}/consent`).set(H);
  await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG });

  await seedRole("plain5", [], ["/"]);
  const plain = (await seedAdmin({ role: "plain5" })).cookie;
  const res = await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", plain).set(H);
  assert.equal(res.status, 403);
});

test("decline: статус → declined, токен ревокується", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);

  const res = await request(app).post(`/api/sign/${token}/decline`).set(H).send({ reason: "не згоден зі ставкою" });
  assert.equal(res.status, 200);

  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  assert.equal(contract!.status, "declined");
  assert.equal(contract!.declineReason, "не згоден зі ставкою");

  const again = await request(app).get(`/api/sign/${token}`);
  assert.equal(again.status, 404);
});

test("протермінований токен відхиляється", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { token } = await mkSentContract(workerId, factoryId);
  await db.update(signatureTokensTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureTokensTable.token, token));

  const res = await request(app).get(`/api/sign/${token}`);
  assert.equal(res.status, 404);
});

test("повторний send ревокує попередній токен цієї умови", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token: firstToken } = await mkSentContract(workerId, factoryId);

  // повертаємо статус на approved, щоб дозволити повторний send (сервер вимагає approved)
  await db.update(contractsTable).set({ status: "approved" }).where(eq(contractsTable.id, contractId));
  const second = await request(app).post(`/api/contracts/${contractId}/send`).set("Cookie", owner).set(H);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.token, firstToken);

  const oldStillWorks = await request(app).get(`/api/sign/${firstToken}`);
  assert.equal(oldStillWorks.status, 404, "старий токен має бути ревокований новим send");
});

test("supersedes: супersede-ить лише коли компанія ЗАВЕРШИЛА підпис нової умови (finalize), не при самому підписі працівника", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId: firstId, token: firstToken } = await mkSentContract(workerId, factoryId);
  await request(app).post(`/api/sign/${firstToken}/consent`).set(H);
  await request(app).post(`/api/sign/${firstToken}`).set(H).send({ signature: TINY_PNG });

  const gen2 = await request(app).post(`/api/workers/${workerId}/contracts`).set("Cookie", owner).set(H)
    .send({ factoryId, dateFrom: "2026-12-01", supersedesId: firstId });
  assert.equal(gen2.status, 200);
  await request(app).post(`/api/contracts/${gen2.body.id}/approve`).set("Cookie", owner).set(H);
  const sent2 = await request(app).post(`/api/contracts/${gen2.body.id}/send`).set("Cookie", owner).set(H);
  await request(app).post(`/api/sign/${sent2.body.token}/consent`).set(H);
  await request(app).post(`/api/sign/${sent2.body.token}`).set(H).send({ signature: TINY_PNG });

  const [stillOld] = await db.select().from(contractsTable).where(eq(contractsTable.id, firstId));
  assert.equal(stillOld!.status, "worker_signed", "стара умова НЕ супersede-иться, поки нова не пройде finalize");

  await request(app).post(`/api/contracts/${gen2.body.id}/finalize`).set("Cookie", owner).set(H);

  const [old] = await db.select().from(contractsTable).where(eq(contractsTable.id, firstId));
  assert.equal(old!.status, "superseded");
  assert.ok(old!.supersededAt);
});

test("дати після підпису працівника: PATCH /dates перерендерює signed-файл з тим самим підписом (новий sha, подія dates_filled); після підпису фірми — лише запис", opts, async () => {
  const { factoryId, companyId } = await mkFactory();
  const workerId = await mkVerifiedWorker(companyId);
  const { contractId, token } = await mkSentContract(workerId, factoryId);
  await request(app).post(`/api/sign/${token}/consent`).set(H);
  assert.equal((await request(app).post(`/api/sign/${token}`).set(H).send({ signature: TINY_PNG })).status, 200);
  const before = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const r = await request(app).patch(`/api/contracts/${contractId}/dates`).set("Cookie", owner).set(H).send({ dateFrom: "2026-09-15", dateTo: "2027-03-31" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "worker_signed"); assert.equal(String(r.body.dateTo), "2027-03-31");
  assert.equal(r.body.data["Data zakończenia pracy"], "2027-03-31");
  const after = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  // umowa має плейсхолдери дат → новий вміст; regulamin без дат може лишитись байт-у-байт тим самим
  const umowa = after.find(f => /umowa/i.test(f.title))!; const umowaBefore = before.find(x => x.id === umowa.id)!;
  assert.ok(umowa.signedSha256 && umowa.signedSha256 !== umowaBefore.signedSha256, "umowa: signed-файл перерендерено");
  assert.ok(umowa.unsignedSha256 !== umowaBefore.unsignedSha256, "umowa: unsigned-файл перерендерено");
  for (const f of after) assert.ok(f.signedPath && fs.existsSync(path.join(UPLOADS_ROOT, f.signedPath)), `${f.title}: signed-файл на диску`);
  const ev = await db.select().from(signatureEventsTable).where(eq(signatureEventsTable.contractId, contractId));
  assert.equal(ev.filter(e => e.event === "dates_filled").length, after.length);
  // лише «до» — «від» лишається
  const r2 = await request(app).patch(`/api/contracts/${contractId}/dates`).set("Cookie", owner).set(H).send({ dateTo: "2027-06-30" });
  assert.equal(r2.status, 200); assert.equal(String(r2.body.dateFrom), "2026-09-15"); assert.equal(String(r2.body.dateTo), "2027-06-30");
  // без жодної дати — 400
  assert.equal((await request(app).patch(`/api/contracts/${contractId}/dates`).set("Cookie", owner).set(H).send({})).status, 400);
  // підпис фірми → signed; дати далі — лише запис, файл не чіпається
  assert.equal((await request(app).post(`/api/contracts/${contractId}/finalize`).set("Cookie", owner).set(H)).status, 200);
  const signedFiles = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const r3 = await request(app).patch(`/api/contracts/${contractId}/dates`).set("Cookie", owner).set(H).send({ dateFrom: "2026-10-01" });
  assert.equal(r3.status, 200); assert.equal(String(r3.body.dateFrom), "2026-10-01");
  const still = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  for (const f of still) assert.equal(f.signedSha256, signedFiles.find(x => x.id === f.id)!.signedSha256, "після підпису фірми файл незмінний");
});

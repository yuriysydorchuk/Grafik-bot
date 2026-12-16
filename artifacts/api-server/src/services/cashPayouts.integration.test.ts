// Dowód wypłaty (#87, рішення власника 15.12.2026): аванс готівкою → видача з номером DW/<фірма>/<рік>/<номер>
// (наскрізний по фірмі за рік), один живий документ на аванс, скан підписаного, скоуп, автозадача без скана.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import request from "supertest";
import { cashPayoutsTable, adminsTable } from "@workspace/db";
import {
  hasTestDb, resetDb, closeDb, db, app, seedAdmin, seedRole,
  workersTable, factoriesTable, companiesTable, advanceRequestsTable,
} from "../test/harness.ts";
import { ensureUploadDirs, UPLOADS_ROOT } from "../lib/uploads.ts";
import { closeBrowser } from "./contracts.ts";
import { issueAdvanceCashPayout, cancelCashPayout, dowodHtml, companyCode } from "./cashPayouts.ts";
import { collectCandidates } from "./taskAutoRules.ts";
import { addDaysStr } from "../lib/dates.ts";
import { warsawToday } from "./tasks.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;
// найменший валідний JPEG (1×1) — скан «підписаного»
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");

before(() => { if (hasTestDb) ensureUploadDirs(); });
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } });

async function seed() {
  const [es] = await db.insert(companiesTable).values({ name: "ES", legalName: "Euro Support Sp. z o.o.", nip: "7123456789", city: "Lublin", street: "ul. Testowa", houseNumber: "1", postalCode: "20-001", kraz: "12345" } as any).returning();
  const [kx] = await db.insert(companiesTable).values({ name: "Klinex" } as any).returning();
  const [lub] = await db.insert(factoriesTable).values({ name: "AGRAM", city: "Lublin", companyId: es!.id } as any).returning();
  const [poz] = await db.insert(factoriesTable).values({ name: "POZ", city: "Познань", companyId: kx!.id } as any).returning();
  const worker = async (name: string, factoryId: number, companyId: number | null) =>
    (await db.insert(workersTable).values({ fullName: name, firstName: name.split(" ")[1], lastName: name.split(" ")[0], factoryId, companyId, isActive: true, workerCode: `W${Math.floor(Math.random() * 1e6)}` } as any).returning())[0]!;
  const advance = async (workerId: number, amount: number, extra: Record<string, unknown> = {}) =>
    (await db.insert(advanceRequestsTable).values({ workerId, amount, status: "paid", paidMethod: "cash", paidAt: new Date(), payoutMonth: "2026-12", ...extra } as any).returning())[0]!;
  return { es: es!, kx: kx!, lub: lub!, poz: poz!, worker, advance };
}

test("код фірми в номері й PDF-розмітка: дві копії, сума словами, імʼя капсом", () => {
  assert.equal(companyCode("ES"), "ES"); assert.equal(companyCode("Klinex"), "KLINEX"); assert.equal(companyCode("ES Outsourcing"), "ESOUTSOURCING");
  const html = dowodHtml({ number: "DW/ES/2026/0001", payoutDate: "2026-12-16", place: "Lublin", company: { legalName: "Euro Support", address: null, nip: null, kraz: null },
    workerName: "KOWALSKI JAN", workerCode: "123", title: "Zaliczka na poczet wynagrodzenia za 12.2026", amount: 850, issuedBy: "Anton", ref: null });
  assert.equal(html.match(/class="slip"/g)?.length, 2);
  assert.match(html, /osiemset pięćdziesiąt 00\/100/);
  assert.match(html, /Lublin, dnia 16\.12\.2026 r\./);
});

test("аванс готівкою: номер по фірмі за рік, ідемпотентно, скасування звільняє аванс, але не номер", opts, async () => {
  const s = await seed();
  const w1 = await s.worker("Kowalski Jan", s.lub.id, s.es.id);
  const w2 = await s.worker("Nowak Anna", s.poz.id, s.kx.id);
  const a1 = await s.advance(w1.id, 850), a2 = await s.advance(w1.id, 300), a3 = await s.advance(w2.id, 500);
  const transfer = await s.advance(w2.id, 100, { paidMethod: "transfer" });
  const p1 = await issueAdvanceCashPayout(a1.id, null);
  const year = new Date().getFullYear();
  assert.equal(p1.number, `DW/ES/${year}/0001`);
  assert.ok(p1.filePath && fs.existsSync(path.join(UPLOADS_ROOT, p1.filePath)), "PDF на диску");
  assert.equal((await issueAdvanceCashPayout(a1.id, null)).id, p1.id, "повтор — той самий документ");
  assert.equal((await issueAdvanceCashPayout(a2.id, null)).number, `DW/ES/${year}/0002`);
  assert.equal((await issueAdvanceCashPayout(a3.id, null)).number, `DW/KLINEX/${year}/0001`, "своя нумерація у фірми");
  await assert.rejects(issueAdvanceCashPayout(transfer.id, null), /готівкою/);
  await cancelCashPayout(p1.id, null, "помилка");
  const again = await issueAdvanceCashPayout(a1.id, null);
  assert.notEqual(again.id, p1.id);
  assert.equal(again.number, `DW/ES/${year}/0003`, "скасований номер не перевикористовується");
  // без фірми в профілі — відмова, номер не займається
  const w3 = await s.worker("Bez Firmy", s.lub.id, null);
  await assert.rejects(issueAdvanceCashPayout((await s.advance(w3.id, 50)).id, null), /фірма/);
});

test("сайт: «виплачено готівкою» видає документ; скан; скоуп-адмін — лише свої; профіль — лише фінанси", opts, async () => {
  const s = await seed();
  const main = await seedAdmin({ role: "owner", isMain: true, name: "Main" });
  await seedRole("office_manager", ["viewWorkers", "advances"], ["/workers", "/advances"]);
  const om = await seedAdmin({ role: "office_manager", name: "OM Lublin" });
  await db.update(adminsTable).set({ scopeCities: ["Lublin"] } as any).where(eq(adminsTable.id, om.adminId));
  const wL = await s.worker("Kowalski Jan", s.lub.id, s.es.id);
  const wP = await s.worker("Nowak Anna", s.poz.id, s.kx.id);
  const [aL] = await db.insert(advanceRequestsTable).values({ workerId: wL.id, amount: 850, status: "approved", payoutMonth: "2026-12" } as any).returning();
  const aP = await s.advance(wP.id, 500);

  const paid = await request(app).post(`/api/advances/${aL!.id}/paid`).set("Cookie", om.cookie).set(H).send({ method: "cash" });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const pid = paid.body.cashPayout?.id;
  assert.ok(pid, "документ видано разом з позначкою");
  const [row] = await db.select().from(cashPayoutsTable).where(eq(cashPayoutsTable.id, pid));
  assert.equal(row!.issuedBy, om.adminId);

  const list = await request(app).get("/api/advances").set("Cookie", om.cookie);
  assert.equal(list.body.find((r: any) => r.id === aL!.id)?.cashPayout?.number, row!.number);

  const file = await request(app).get(`/api/cash-payouts/${pid}/file`).set("Cookie", om.cookie);
  assert.equal(file.status, 200); assert.equal(file.headers["content-type"], "application/pdf");
  const scan = await request(app).post(`/api/cash-payouts/${pid}/signed`).set("Cookie", om.cookie).set(H).attach("files", JPEG, "skan.jpg");
  assert.equal(scan.status, 200, JSON.stringify(scan.body));
  assert.ok((await db.select().from(cashPayoutsTable).where(eq(cashPayoutsTable.id, pid)))[0]!.signedAt);

  // чужа фабрика: ні створити, ні відкрити, ні надрукувати пачкою
  assert.equal((await request(app).post(`/api/advances/${aP.id}/cash-payout`).set("Cookie", om.cookie).set(H)).status, 403);
  const pP = await request(app).post(`/api/advances/${aP.id}/cash-payout`).set("Cookie", main.cookie).set(H);
  assert.equal(pP.status, 200);
  assert.equal((await request(app).get(`/api/cash-payouts/${pP.body.id}/file`).set("Cookie", om.cookie)).status, 403);
  assert.equal((await request(app).get(`/api/cash-payouts/print.pdf?ids=${pid},${pP.body.id}`).set("Cookie", om.cookie)).status, 403);
  const print = await request(app).get(`/api/cash-payouts/print.pdf?ids=${pid},${pP.body.id}`).set("Cookie", main.cookie);
  assert.equal(print.status, 200);

  // профіль: офіс-менеджер без фінансів — ні; головний — так
  assert.equal((await request(app).get(`/api/workers/${wL.id}/cash-payouts`).set("Cookie", om.cookie)).status, 403);
  const prof = await request(app).get(`/api/workers/${wL.id}/cash-payouts`).set("Cookie", main.cookie);
  assert.equal(prof.status, 200); assert.equal(prof.body.length, 1); assert.ok(prof.body[0].signedAt);

  // «бачить готівку» ≠ править: фінансист читає, але скан не міняє й не скасовує; у скоупі — без видач чужої фабрики
  await seedRole("fin_scoped", ["viewWorkers", "viewFinance"], ["/workers"]);
  const fin = await seedAdmin({ role: "fin_scoped", name: "Fin Lublin" });
  await db.update(adminsTable).set({ scopeCities: ["Lublin"] } as any).where(eq(adminsTable.id, fin.adminId));
  const foreign = await s.advance(wL.id, 70, { factoryId: s.poz.id });
  await issueAdvanceCashPayout(foreign.id, null);
  const finList = await request(app).get(`/api/workers/${wL.id}/cash-payouts`).set("Cookie", fin.cookie);
  assert.deepEqual(finList.body.map((r: any) => r.id), [pid]);
  assert.equal((await request(app).post(`/api/cash-payouts/${pid}/cancel`).set("Cookie", fin.cookie).set(H).send({ reason: "x" })).status, 403);
  assert.equal((await request(app).post(`/api/cash-payouts/${pid}/signed`).set("Cookie", fin.cookie).set(H).attach("files", JPEG, "s.jpg")).status, 403);
  // скасована видача скан не приймає
  assert.equal((await request(app).post(`/api/cash-payouts/${pid}/cancel`).set("Cookie", om.cookie).set(H).send({ reason: "помилка" })).status, 200);
  assert.equal((await request(app).post(`/api/cash-payouts/${pid}/signed`).set("Cookie", om.cookie).set(H).attach("files", JPEG, "s.jpg")).status, 400);
});

test("автозадача: видача без скана старша за 7 днів — тому, хто видав; зі сканом чи скасована — ні", opts, async () => {
  const s = await seed();
  const issuer = await seedAdmin({ role: "owner", name: "Kasjer" });
  const w = await s.worker("Kowalski Jan", s.lub.id, s.es.id);
  const old = await issueAdvanceCashPayout((await s.advance(w.id, 850, { paidBy: issuer.adminId })).id, null);
  const fresh = await issueAdvanceCashPayout((await s.advance(w.id, 100)).id, null);
  const cancelled = await issueAdvanceCashPayout((await s.advance(w.id, 200)).id, null);
  const today = warsawToday();
  await db.update(cashPayoutsTable).set({ payoutDate: addDaysStr(today, -8) }).where(eq(cashPayoutsTable.id, old.id));
  await db.update(cashPayoutsTable).set({ payoutDate: addDaysStr(today, -9) }).where(eq(cashPayoutsTable.id, cancelled.id));
  await cancelCashPayout(cancelled.id, null, "x");
  const cands = (await collectCandidates(today)).filter(c => c.rule === "cash_payout_scan");
  assert.deepEqual(cands.map(c => c.sourceKey), [`cashpay:${old.id}`]);
  assert.equal(cands[0]!.assign.prefer, issuer.adminId);
  assert.ok(!cands.some(c => c.sourceKey === `cashpay:${fresh.id}`));
});

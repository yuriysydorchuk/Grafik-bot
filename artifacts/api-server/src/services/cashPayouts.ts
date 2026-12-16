// Видачі готівки з документом «Dowód wypłaty» (#87, рішення власника 15.12.2026; план docs/tasks/2026-12-15-plans-87-90-91.md).
// Етап 1 — аванс, позначений виплаченим ГОТІВКОЮ (сайт або бот): запис у cash_payouts з номером
// DW/<фірма>/<рік>/<номер> (наскрізний по фірмі-платнику за рік) і PDF польською — дві копії на аркуш A4 (для каси й
// для працівника). Фірма-платник авансу — фірма профілю людини (рішення 2). Скан підписаного необовʼязковий; видача
// без скана понад 7 днів — задача тому, хто видав (taskAutoRules «cash_payout_scan»). Розрахунків не змінює: документ
// лише читає суму авансу.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, cashPayoutsTable, advanceRequestsTable, workersTable, companiesTable, adminsTable, type CashPayout } from "@workspace/db";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { CASH_PAYOUTS_DIR, UPLOADS_ROOT, makeStoredName, deleteStoredFile } from "../lib/uploads";
import { plAmountWords } from "../lib/plWords";
import { nameCaps } from "./drive";
import { logger } from "../lib/logger";
import { addDaysStr } from "../lib/dates";

const warsawToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const zl = (n: number) => n.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
/** Код фірми в номері: коротка назва без пробілів, великими (ES, KLINEX, ESO). */
export const companyCode = (name: string) => name.replace(/[^\p{L}\p{N}]+/gu, "").toLocaleUpperCase("pl-PL") || "FIRMA";

// ── Шрифт: DejaVu Sans (польські літери) вшивається в документ — рендер однаковий на будь-якій машині ──
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIRS = [path.resolve(HERE, "../../assets/fonts"), path.resolve(HERE, "../assets/fonts")];
let fontCss: string | null = null;
function dejaVuCss(): string {
  if (fontCss != null) return fontCss;
  const rules: string[] = [];
  for (const [file, weight] of [["DejaVuSans.ttf", "normal"], ["DejaVuSans-Bold.ttf", "bold"]] as const) {
    const dir = FONT_DIRS.find(d => fs.existsSync(path.join(d, file)));
    if (!dir) { logger.warn({ file }, "cash payout font missing — system fallback"); continue; }
    rules.push(`@font-face{font-family:"DW Sans";font-weight:${weight};src:url(data:font/ttf;base64,${fs.readFileSync(path.join(dir, file)).toString("base64")}) format("truetype")}`);
  }
  return (fontCss = rules.join("\n"));
}

export type DowodData = {
  number: string; payoutDate: string; place: string | null;
  company: { legalName: string; address: string | null; nip: string | null; kraz: string | null };
  workerName: string; workerCode: string | null; title: string; amount: number; issuedBy: string | null; ref: string | null;
};

const CSS = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "DW Sans", Arial, sans-serif; color: #111; font-size: 9.5pt; }
.page { width: 210mm; height: 297mm; padding: 10mm 14mm; display: flex; flex-direction: column; }
.slip { height: 133mm; border: 1.2pt solid #111; padding: 6mm 7mm; display: flex; flex-direction: column; gap: 3mm; }
.cut { height: 11mm; display: flex; align-items: center; gap: 2mm; color: #888; font-size: 7pt; }
.cut::before, .cut::after { content: ""; flex: 1; border-top: 1px dashed #aaa; }
.top { display: grid; grid-template-columns: 1.15fr 1fr; gap: 6mm; }
.firm { border: .8pt solid #999; border-radius: 1.5mm; padding: 2.5mm 3mm; font-size: 8pt; line-height: 1.35; min-height: 22mm; }
.firm b { font-size: 9pt; display: block; margin-bottom: .5mm; }
.lbl { font-size: 6.3pt; color: #777; text-transform: uppercase; letter-spacing: .3pt; }
.title { text-align: right; }
.title h1 { font-size: 16pt; margin: 0; }
.kw { display: inline-block; margin-top: 1.5mm; background: #111; color: #fff; font-weight: 700; padding: .6mm 2.2mm; border-radius: 1mm; font-size: 8.5pt; }
.no { font-size: 10pt; font-weight: 700; margin-top: 1.5mm; }
.dt { font-size: 9pt; margin-top: .8mm; }
.who { display: grid; grid-template-columns: auto 1fr auto auto; gap: 1mm 3mm; align-items: baseline; border-bottom: .8pt solid #111; padding-bottom: 2mm; }
.who .v { font-size: 10.5pt; font-weight: 700; }
table { width: 100%; border-collapse: collapse; }
th { font-size: 7pt; color: #444; text-transform: uppercase; letter-spacing: .3pt; text-align: left; border-bottom: .8pt solid #111; padding: 1.2mm 2mm; background: #f2f2f2; }
td { border-bottom: .5pt solid #ccc; padding: 1.8mm 2mm; font-size: 9.5pt; }
.num { text-align: right; white-space: nowrap; }
tr.sum td { border-bottom: none; border-top: 1pt solid #111; font-weight: 700; font-size: 10.5pt; }
.words { font-size: 9pt; } .words b { font-weight: 700; }
.sig { margin-top: auto; display: grid; grid-template-columns: repeat(3, 1fr) 1.25fr 1.25fr; gap: 3mm; }
.sig div { border-top: .8pt solid #111; padding-top: 1mm; font-size: 6.8pt; color: #444; text-align: center; line-height: 1.25; min-height: 9mm; }
.sig div b { display: block; color: #111; font-size: 7.2pt; }
.foot { display: flex; justify-content: space-between; font-size: 6.5pt; color: #777; }
`;

function slipHtml(d: DowodData): string {
  const c = d.company;
  return `<div class="slip">
  <div class="top">
    <div class="firm"><span class="lbl">Wypłacający</span><b>${esc(c.legalName)}</b>${c.address ? `${esc(c.address)}<br>` : ""}${[c.nip ? `NIP ${esc(c.nip)}` : "", c.kraz ? `KRAZ ${esc(c.kraz)}` : ""].filter(Boolean).join(" · ")}</div>
    <div class="title"><h1>Dowód wypłaty</h1><span class="kw">KW</span><div class="no">Nr ${esc(d.number)}</div><div class="dt">${d.place ? `${esc(d.place)}, ` : ""}dnia ${dmy(d.payoutDate)} r.</div></div>
  </div>
  <div class="who"><span class="lbl">Komu</span><span class="v">${esc(d.workerName)}</span>${d.workerCode ? `<span class="lbl">Nr pracownika</span><span class="v">${esc(d.workerCode)}</span>` : "<span></span><span></span>"}</div>
  <table>
    <thead><tr><th style="width:8%">Lp.</th><th>Za co</th><th class="num" style="width:24%">Kwota (zł)</th><th style="width:18%">Konto</th></tr></thead>
    <tbody>
      <tr><td>1</td><td>${esc(d.title)}</td><td class="num">${zl(d.amount)}</td><td></td></tr>
      <tr class="sum"><td></td><td>Razem</td><td class="num">${zl(d.amount)} zł</td><td></td></tr>
    </tbody>
  </table>
  <div class="words">Słownie złotych: <b>${esc(plAmountWords(d.amount))}</b></div>
  <div class="sig">
    <div><b>Wystawił</b>${esc(d.issuedBy ?? "")}&nbsp;</div>
    <div><b>Sprawdził</b>&nbsp;</div>
    <div><b>Zatwierdził</b>&nbsp;</div>
    <div><b>Kwotę powyższą wypłaciłem</b>data i podpis kasjera</div>
    <div><b>Kwotę powyższą otrzymałem</b>data i podpis odbiorcy</div>
  </div>
  <div class="foot"><span>Raport kasowy nr ……… poz. ………</span><span>${d.ref ? esc(d.ref) : ""}</span></div>
</div>`;
}

/** Повний HTML документа: дві однакові копії на аркуш (для каси й для працівника). */
export function dowodHtml(d: DowodData): string {
  const slip = slipHtml(d);
  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Dowód wypłaty ${esc(d.number)}</title><style>${dejaVuCss()}\n${CSS}</style></head>
<body><div class="page">${slip}<div class="cut">egzemplarz dla kasy · egzemplarz dla pracownika</div>${slip}</div></body></html>`;
}

async function dowodData(p: CashPayout): Promise<DowodData> {
  const [w] = await db.select({ first: workersTable.firstName, last: workersTable.lastName, full: workersTable.fullName, code: workersTable.workerCode })
    .from(workersTable).where(eq(workersTable.id, p.workerId));
  const [c] = await db.select().from(companiesTable).where(eq(companiesTable.id, p.companyId));
  const [a] = p.issuedBy ? await db.select({ name: adminsTable.name }).from(adminsTable).where(eq(adminsTable.id, p.issuedBy)) : [];
  const street = [c?.street, c?.houseNumber].filter(Boolean).join(" ");
  const town = [c?.postalCode, c?.city].filter(Boolean).join(" ");
  const name = w ? (w.last || w.first ? `${w.last ?? ""} ${w.first ?? ""}` : w.full ?? "").trim() : "";
  return {
    number: p.number, payoutDate: String(p.payoutDate), place: c?.city ?? null,
    company: { legalName: c?.legalName || c?.name || "", address: [street, town].filter(Boolean).join(", ") || null, nip: c?.nip ?? null, kraz: c?.kraz ?? null },
    workerName: nameCaps(name), workerCode: w?.code ?? null, title: p.title, amount: p.amount, issuedBy: a?.name ?? null,
    ref: p.advanceId ? `Wygenerowano w systemie Euro Support · zaliczka #${p.advanceId}` : "Wygenerowano w systemie Euro Support",
  };
}

async function renderFile(p: CashPayout): Promise<string> {
  const { renderDocumentPdf } = await import("./contracts");
  const bytes = await renderDocumentPdf(dowodHtml(await dowodData(p)));
  const rel = path.join("cash-payouts", makeStoredName(`${p.number.replace(/\//g, "-")}.pdf`));
  fs.mkdirSync(CASH_PAYOUTS_DIR, { recursive: true });
  await fs.promises.writeFile(path.join(UPLOADS_ROOT, rel), bytes);
  return rel;
}

/** Фірма-платник авансу: фірма профілю людини (рішення власника 15.12.2026, п. 2). */
async function advancePayer(workerId: number): Promise<number | null> {
  const [w] = await db.select({ companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.id, workerId));
  return w?.companyId ?? null;
}

export class CashPayoutError extends Error { code: string; constructor(message: string, code: string) { super(message); this.code = code; } }

/** Dowód для виплаченого готівкою авансу. Повторний виклик повертає наявний (один живий на аванс). */
export async function issueAdvanceCashPayout(advanceId: number, adminId: number | null): Promise<CashPayout> {
  const [adv] = await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.id, advanceId));
  if (!adv) throw new CashPayoutError("Аванс не знайдено", "notFound");
  if (adv.status !== "paid" || adv.paidMethod !== "cash") throw new CashPayoutError("Dowód wypłaty — лише для авансу, виплаченого готівкою", "notCash");
  const live = await liveForAdvance(advanceId);
  if (live) return live.filePath ? live : await ensureFile(live);
  const companyId = await advancePayer(adv.workerId);
  if (!companyId) throw new CashPayoutError("У профілі людини не вказана фірма — dowód не знає платника", "noCompany");
  const [co] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId));
  const payoutDate = adv.paidAt ? new Date(adv.paidAt).toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : warsawToday();
  const year = Number(payoutDate.slice(0, 4));
  const month = adv.payoutMonth ?? payoutDate.slice(0, 7);
  const row = await db.transaction(async tx => {
    // наскрізний номер по фірмі за рік: замок на пару фірма×рік, далі max+1 (унікальний індекс — страховка)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cash_payouts:${companyId}:${year}`}))`);
    const again = await tx.select().from(cashPayoutsTable).where(and(eq(cashPayoutsTable.advanceId, advanceId), isNull(cashPayoutsTable.cancelledAt)));
    if (again[0]) return again[0];
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${cashPayoutsTable.seq}), 0) + 1` }).from(cashPayoutsTable)
      .where(and(eq(cashPayoutsTable.companyId, companyId), eq(cashPayoutsTable.year, year))) as [{ next: number }];
    const seq = Number(next);
    const [ins] = await tx.insert(cashPayoutsTable).values({
      companyId, year, seq, number: `DW/${companyCode(co?.name ?? "")}/${year}/${String(seq).padStart(4, "0")}`,
      workerId: adv.workerId, source: "advance", advanceId, amount: Math.round(adv.amount * 100) / 100,
      title: `Zaliczka na poczet wynagrodzenia za ${month.slice(5, 7)}.${month.slice(0, 4)}`,
      payoutDate, issuedBy: adv.paidBy ?? adminId,
    }).returning();
    return ins!;
  });
  return row.filePath ? row : ensureFile(row);
}

async function liveForAdvance(advanceId: number): Promise<CashPayout | undefined> {
  const [r] = await db.select().from(cashPayoutsTable).where(and(eq(cashPayoutsTable.advanceId, advanceId), isNull(cashPayoutsTable.cancelledAt)));
  return r;
}

/** PDF ще не згенерований (збій Chromium після запису номера) — генеруємо; номер не міняється. */
export async function ensureCashPayoutFile(p: CashPayout): Promise<CashPayout> { return p.filePath ? p : ensureFile(p); }
async function ensureFile(p: CashPayout): Promise<CashPayout> {
  const rel = await renderFile(p);
  const [upd] = await db.update(cashPayoutsTable).set({ filePath: rel }).where(eq(cashPayoutsTable.id, p.id)).returning();
  return upd!;
}

/** Виплачено готівкою → dowód; збій не валить позначку виплати (її вже записано), лише лог. */
export async function issueAdvanceCashPayoutSafe(advanceId: number, adminId: number | null): Promise<CashPayout | null> {
  try { return await issueAdvanceCashPayout(advanceId, adminId); }
  catch (e) { logger.warn({ err: String(e), advanceId }, "cash payout: dowód not issued"); return null; }
}

export async function loadCashPayout(id: number): Promise<CashPayout | undefined> {
  const [r] = await db.select().from(cashPayoutsTable).where(eq(cashPayoutsTable.id, id));
  return r;
}

/** Скан/фото підписаного (вже склеєний в один PDF/зображення) — замінює попередній. */
export async function attachSignedScan(id: number, file: { buffer: Buffer; fileName: string }, adminId: number | null): Promise<CashPayout> {
  const p = await loadCashPayout(id);
  if (!p) throw new CashPayoutError("Видачу не знайдено", "notFound");
  if (p.cancelledAt) throw new CashPayoutError("Видачу скасовано", "cancelled");
  const rel = path.join("cash-payouts", makeStoredName(file.fileName));
  fs.mkdirSync(CASH_PAYOUTS_DIR, { recursive: true });
  await fs.promises.writeFile(path.join(UPLOADS_ROOT, rel), file.buffer);
  const [upd] = await db.update(cashPayoutsTable).set({ signedPath: rel, signedAt: new Date(), signedBy: adminId })
    .where(and(eq(cashPayoutsTable.id, id), isNull(cashPayoutsTable.cancelledAt))).returning();
  // скасували, поки файл завантажувався — скан до скасованої видачі не чіпляємо
  if (!upd) { deleteStoredFile(rel); throw new CashPayoutError("Видачу скасовано", "cancelled"); }
  if (p.signedPath && p.signedPath !== rel) deleteStoredFile(p.signedPath);
  return upd;
}

/** Скасувати видачу (помилка): номер лишається зайнятим, аванс можна оформити заново. */
export async function cancelCashPayout(id: number, adminId: number | null, reason: string): Promise<CashPayout> {
  const p = await loadCashPayout(id);
  if (!p) throw new CashPayoutError("Видачу не знайдено", "notFound");
  if (p.cancelledAt) return p;
  const [upd] = await db.update(cashPayoutsTable).set({ cancelledAt: new Date(), cancelledBy: adminId, cancelReason: reason.trim() || null })
    .where(and(eq(cashPayoutsTable.id, id), isNull(cashPayoutsTable.cancelledAt))).returning();
  return upd ?? (await loadCashPayout(id))!; // скасували паралельно — перший запис (хто, коли, чому) не перезаписуємо
}

export async function listWorkerCashPayouts(workerId: number) {
  return db.select({
    id: cashPayoutsTable.id, number: cashPayoutsTable.number, source: cashPayoutsTable.source, advanceId: cashPayoutsTable.advanceId,
    amount: cashPayoutsTable.amount, title: cashPayoutsTable.title, payoutDate: cashPayoutsTable.payoutDate,
    issuedByName: adminsTable.name, hasFile: sql<boolean>`${cashPayoutsTable.filePath} is not null`, signedAt: cashPayoutsTable.signedAt,
    cancelledAt: cashPayoutsTable.cancelledAt, cancelReason: cashPayoutsTable.cancelReason, company: companiesTable.name,
  }).from(cashPayoutsTable)
    .leftJoin(adminsTable, eq(adminsTable.id, cashPayoutsTable.issuedBy))
    .leftJoin(companiesTable, eq(companiesTable.id, cashPayoutsTable.companyId))
    .where(eq(cashPayoutsTable.workerId, workerId)).orderBy(desc(cashPayoutsTable.id));
}

/** Живі видачі по авансах (для списку «Аванси»): advanceId → {id, number, signed}. */
export async function cashPayoutsByAdvance(advanceIds: number[]): Promise<Map<number, { id: number; number: string; signed: boolean }>> {
  if (!advanceIds.length) return new Map();
  const rows = await db.select({ id: cashPayoutsTable.id, advanceId: cashPayoutsTable.advanceId, number: cashPayoutsTable.number, signedAt: cashPayoutsTable.signedAt })
    .from(cashPayoutsTable).where(and(inArray(cashPayoutsTable.advanceId, advanceIds), isNull(cashPayoutsTable.cancelledAt)));
  return new Map(rows.map(r => [r.advanceId!, { id: r.id, number: r.number, signed: !!r.signedAt }]));
}

/** Кілька dowodów одним PDF для друку пачкою (кожен — аркуш із двома копіями). */
export async function mergeCashPayoutPdfs(ids: number[]): Promise<Buffer> {
  const rows = await db.select().from(cashPayoutsTable).where(inArray(cashPayoutsTable.id, ids)).orderBy(cashPayoutsTable.id);
  const out = await PDFDocument.create();
  for (let r of rows) {
    if (r.cancelledAt) continue;
    if (!r.filePath) r = await ensureFile(r);
    const src = await PDFDocument.load(await fs.promises.readFile(path.join(UPLOADS_ROOT, r.filePath!)));
    for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
  }
  if (!out.getPageCount()) throw new CashPayoutError("Немає чинних документів для друку", "notFound");
  return Buffer.from(await out.save());
}

/** Видачі без скана підписаного, старші за N днів (автозадача тому, хто видав). */
export async function unsignedOlderThan(days: number, today = warsawToday()) {
  const cut = addDaysStr(today, -days);
  return db.select({ id: cashPayoutsTable.id, number: cashPayoutsTable.number, workerId: cashPayoutsTable.workerId, amount: cashPayoutsTable.amount,
    payoutDate: cashPayoutsTable.payoutDate, issuedBy: cashPayoutsTable.issuedBy, advanceId: cashPayoutsTable.advanceId, companyId: cashPayoutsTable.companyId, factoryId: workersTable.factoryId, workerName: workersTable.fullName })
    .from(cashPayoutsTable).leftJoin(workersTable, eq(workersTable.id, cashPayoutsTable.workerId))
    .where(and(isNull(cashPayoutsTable.signedAt), isNull(cashPayoutsTable.cancelledAt), sql`${cashPayoutsTable.payoutDate} <= ${cut}`));
}

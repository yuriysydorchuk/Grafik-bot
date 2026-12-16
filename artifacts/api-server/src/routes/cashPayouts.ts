// Dowód wypłaty (#87, етап 1 — аванси готівкою). Сервіс — services/cashPayouts.ts.
// Документ видачі веде той, хто веде залічки (editData | advances), і ті, хто бачить готівку (viewFinance | svodniSensitive);
// список видач у профілі — лише «високі посади й ті, хто бачить готівку» (рішення власника 15.12.2026, п. 4).
// Скоуп-адмін — лише видачі своїх людей/фабрик (lib/scope.ts: lookup cashPayout; друк пачкою звіряє хендлер).
import { Router, type IRouter } from "express";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { db, workersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAnyCap, type AuthedRequest } from "../lib/auth";
import { cashPayoutAllowed } from "../lib/scope";
import { UPLOADS_ROOT, sniffDocMime } from "../lib/uploads";
import { contentDisposition } from "../lib/downloadName";
import { buildDocFile } from "../services/workerDocuments";
import {
  issueAdvanceCashPayout, loadCashPayout, attachSignedScan, cancelCashPayout, listWorkerCashPayouts,
  mergeCashPayoutPdfs, ensureCashPayoutFile, CashPayoutError,
} from "../services/cashPayouts";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const CP = requireAnyCap("editData", "advances", "viewFinance", "svodniSensitive");
// міняти видачу (скан, скасування) може лише той, хто й видає документ: «бачити готівку» — не право правити
const CP_WRITE = requireAnyCap("editData", "advances");
const CP_LIST = requireAnyCap("viewFinance", "svodniSensitive");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 10 } });
const adminId = (req: AuthedRequest) => req.admin?.adminId ?? null;

// нечисловий id — 404, а не помилка бази
router.param("id", (req, res, next, v) => /^\d{1,9}$/.test(String(v)) ? next() : void res.status(404).json({ error: "Не знайдено" }));

function sendErr(res: any, e: unknown) {
  if (e instanceof CashPayoutError) return res.status(e.code === "notFound" ? 404 : 400).json({ error: e.message, code: e.code });
  logger.error({ err: String(e) }, "cash payout route failed");
  return res.status(500).json({ error: "Не вдалося сформувати документ" });
}

function sendFile(res: any, rel: string, name: string, disposition: "inline" | "attachment") {
  const abs = path.resolve(UPLOADS_ROOT, rel);
  if (!abs.startsWith(UPLOADS_ROOT + path.sep) || !fs.existsSync(abs)) return res.status(404).json({ error: "Файл не знайдено" });
  const buf = fs.readFileSync(abs);
  res.setHeader("Content-Type", sniffDocMime(buf) ?? "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", contentDisposition(disposition, name));
  res.end(buf);
}

// Dowód для авансу, виплаченого готівкою раніше (до модуля або коли генерація не вдалась) — ідемпотентно
router.post("/advances/:id/cash-payout", CP_WRITE, async (req: AuthedRequest, res) => {
  try {
    const p = await issueAdvanceCashPayout(Number(req.params.id), adminId(req));
    return res.json({ id: p.id, number: p.number, signed: !!p.signedAt });
  } catch (e) { return sendErr(res, e); }
});

router.get("/cash-payouts/print.pdf", CP, async (req: AuthedRequest, res) => {
  const ids = [...new Set(String(req.query.ids ?? "").split(",").map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 1e9))];
  if (!ids.length || ids.length > 200) return res.status(400).json({ error: "Вкажіть від 1 до 200 документів" });
  for (const id of ids) if (!(await cashPayoutAllowed(req.admin?.scope, id))) return res.status(403).json({ error: "forbidden" });
  try {
    const buf = await mergeCashPayoutPdfs(ids);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", contentDisposition("inline", `Dowody wyplaty (${ids.length}).pdf`));
    return res.end(buf);
  } catch (e) { return sendErr(res, e); }
});

router.get("/cash-payouts/:id/file", CP, async (req, res) => {
  const p = await loadCashPayout(Number(req.params.id));
  if (!p) return res.status(404).json({ error: "Не знайдено" });
  let rel = p.filePath;
  if (!rel && !p.cancelledAt) {
    try { rel = (await ensureCashPayoutFile(p)).filePath; } catch (e) { return sendErr(res, e); }
  }
  if (!rel) return res.status(404).json({ error: "Файл не знайдено" });
  return sendFile(res, rel, `${p.number.replace(/\//g, "-")}.pdf`, "inline");
});

router.get("/cash-payouts/:id/signed", CP, async (req, res) => {
  const p = await loadCashPayout(Number(req.params.id));
  if (!p?.signedPath) return res.status(404).json({ error: "Скану ще немає" });
  return sendFile(res, p.signedPath, `${p.number.replace(/\//g, "-")} podpisany${path.extname(p.signedPath)}`, "inline");
});

// Скан/фото підписаного: кілька фото склеюються в один PDF (як документи працівника)
router.post("/cash-payouts/:id/signed", CP_WRITE, upload.array("files", 10), async (req: AuthedRequest, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) return res.status(400).json({ error: "Файл не отримано" });
  const p = await loadCashPayout(Number(req.params.id));
  if (!p) return res.status(404).json({ error: "Не знайдено" });
  let built;
  try {
    built = await buildDocFile(files.map(f => ({ buffer: f.buffer, name: Buffer.from(f.originalname, "latin1").toString("utf8") })), null, `${p.number.replace(/\//g, "-")} podpisany`);
  } catch (e) { return res.status(400).json({ error: e instanceof Error ? e.message : "Файл не прийнято" }); }
  try {
    const upd = await attachSignedScan(p.id, { buffer: built.buffer, fileName: built.fileName }, adminId(req));
    return res.json({ id: upd.id, signedAt: upd.signedAt });
  } catch (e) { return sendErr(res, e); }
});

router.post("/cash-payouts/:id/cancel", CP_WRITE, async (req: AuthedRequest, res) => {
  const reason = String(req.body?.reason ?? "").trim();
  if (!reason) return res.status(400).json({ error: "Вкажіть причину скасування" });
  try {
    const p = await cancelCashPayout(Number(req.params.id), adminId(req), reason.slice(0, 500));
    return res.json({ id: p.id, cancelledAt: p.cancelledAt });
  } catch (e) { return sendErr(res, e); }
});

// Видачі готівки в профілі: людина в скоупі (правило /workers/:id), а кожна видача — ще й за фабрикою залічки,
// інакше людина з двох міст показала б видачі чужого міста
router.get("/workers/:id/cash-payouts", CP_LIST, async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id);
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return res.status(404).json({ error: "Не знайдено" });
  const rows = await listWorkerCashPayouts(workerId);
  const allowed = await Promise.all(rows.map(r => cashPayoutAllowed(req.admin?.scope, r.id)));
  return res.json(rows.filter((_, i) => allowed[i]));
});

export default router;

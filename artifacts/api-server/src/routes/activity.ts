// Запис дій в інтерфейсі панелі (06.12.2026): веб шле пачку «крихт» (кліки, переходи, зміни
// select/checkbox, помилки JS) і активний час по сторінках — web/src/lib/activity.ts.
// Приймаємо від кожного залогіненого (readOnly — READ_ONLY_ALLOWED_PATHS, скоуп — правило «free»);
// читання цих даних — лише головному адміну, окремими ендпойнтами/вибіркою.
import express, { Router, type IRouter } from "express";
import { db, adminUiEventsTable } from "@workspace/db";
import { authRequired, requireMainAdmin, type AuthedRequest } from "../lib/auth";
import { replayEnabled, appendReplayChunk, listReplays, replayDayList, replayFilePath, streamReplay, replayDays, MAX_CHUNK } from "../services/screenReplay";
import { warsawToday } from "../services/taskUtils";
import { makeBatchWriter, clipText } from "../lib/batchWriter";

type Row = typeof adminUiEventsTable.$inferInsert;
const writer = makeBatchWriter<Row>("ui activity", rows => db.insert(adminUiEventsTable).values(rows));

const TYPES = new Set(["click", "nav", "input", "error", "rec"]);
const MAX_EVENTS = 300;
const MAX_ACTIVE_MS = 10 * 60_000; // одна пачка покриває ~30 с; більше — зламаний годинник клієнта
// Квота на людину: звичайна вкладка дає до ~20 рядків за пачку раз на 30 с; стеля з запасом, щоб
// зламаний чи зловмисний клієнт не заливав таблицю й не витісняв із буфера чужі події.
const QUOTA_ROWS = 2_000;
const QUOTA_MS = 60_000;
const quota = new Map<number, { since: number; rows: number }>();
function allow(adminId: number, n: number): number {
  const now = Date.now();
  let q = quota.get(adminId);
  if (!q || now - q.since >= QUOTA_MS) { q = { since: now, rows: 0 }; quota.set(adminId, q); }
  const left = Math.max(0, QUOTA_ROWS - q.rows);
  const take = Math.min(left, n);
  q.rows += take;
  return take;
}
const enabled = () => !["0", "false"].includes(String(process.env.ACTIVITY_LOG_ENABLED ?? "").toLowerCase());

const router: IRouter = Router();
router.use("/activity", authRequired);

router.post("/activity/ui", (req: AuthedRequest, res) => {
  if (!enabled()) return res.json({ ok: true });
  const b = (req.body ?? {}) as { tab?: unknown; events?: unknown; active?: unknown };
  const now = Date.now();
  // час події — клієнтський, якщо він правдоподібний (вкладка могла тримати пачку офлайн)
  const at = (t: unknown) => { const ms = Date.parse(String(t ?? "")); return new Date(Number.isFinite(ms) && Math.abs(ms - now) < 6 * 3600_000 ? ms : now); };
  const base = { adminId: req.admin!.adminId, sessionId: req.admin!.sessionId ?? null, tab: clipText(b.tab, 16) || null };
  const rows: Row[] = [];
  for (const e of (Array.isArray(b.events) ? b.events : []).slice(0, MAX_EVENTS)) {
    const ev = e as { t?: unknown; type?: unknown; text?: unknown; page?: unknown };
    if (!ev || typeof ev !== "object" || !TYPES.has(String(ev.type))) continue;
    rows.push({ ...base, at: at(ev.t), type: String(ev.type), text: clipText(ev.text, 300) || null, page: clipText(ev.page, 200) || null, ms: null });
  }
  for (const a of (Array.isArray(b.active) ? b.active : []).slice(0, 50)) {
    const ac = a as { page?: unknown; ms?: unknown };
    const ms = Math.round(Number(ac?.ms));
    if (!ac || typeof ac !== "object" || !Number.isFinite(ms) || ms <= 0) continue;
    rows.push({ ...base, at: new Date(now), type: "active", text: null, page: clipText(ac.page, 200) || null, ms: Math.min(ms, MAX_ACTIVE_MS) });
  }
  const take = allow(req.admin!.adminId, rows.length);
  if (take) writer.push(...rows.slice(0, take));
  return res.json({ ok: true });
});

// ── запис екрана (services/screenReplay.ts) ──────────────────────────────────
// Шматок запису вкладки: тіло — gzip (NDJSON подій rrweb), ?tab=<id вкладки>. Головного адміна не пишемо
// (дивиться записи він сам). Відмова не має ламати панель — клієнт на 4xx просто викидає шматок.
router.post("/activity/replay", express.raw({ type: "application/octet-stream", limit: MAX_CHUNK }), async (req: AuthedRequest, res) => {
  if (!replayEnabled() || req.admin!.isMain) return res.json({ ok: true, off: true });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "body: gzip" });
  const why = await appendReplayChunk(req.admin!.adminId, String(req.query.tab ?? ""), req.body);
  if (why === "bad") return res.status(400).json({ error: "bad chunk" });
  if (why === "quota") return res.status(429).json({ error: "quota" });
  if (why === "busy") return res.status(503).json({ error: "busy" });
  return res.json({ ok: true });
});

// Список записів дня — лише головному адміну (сторінка /replays).
router.get("/activity/replays", requireMainAdmin, async (req, res) => {
  const days = await replayDayList();
  const day = typeof req.query.day === "string" && days.includes(req.query.day) ? req.query.day : days[0] ?? warsawToday();
  res.json({ enabled: replayEnabled(), keepDays: replayDays(), days, day, items: await listReplays(day) });
});

// Події одного запису (розпакований NDJSON) — лише головному адміну.
router.get("/activity/replays/:day/:adminId/:file", requireMainAdmin, (req, res) => {
  const p = replayFilePath(String(req.params.day), Number(req.params.adminId), String(req.params.file));
  if (!p) return res.status(404).json({ error: "not found" });
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  return streamReplay(p, res);
});

export default router;

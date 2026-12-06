// Запис дій в інтерфейсі панелі (06.12.2026): веб шле пачку «крихт» (кліки, переходи, зміни
// select/checkbox, помилки JS) і активний час по сторінках — web/src/lib/activity.ts.
// Приймаємо від кожного залогіненого (readOnly — READ_ONLY_ALLOWED_PATHS, скоуп — правило «free»);
// читання цих даних — лише головному адміну, окремими ендпойнтами/вибіркою.
import { Router, type IRouter } from "express";
import { db, adminUiEventsTable } from "@workspace/db";
import { authRequired, type AuthedRequest } from "../lib/auth";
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

export default router;

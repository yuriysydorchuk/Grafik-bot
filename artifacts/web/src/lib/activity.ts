// Постійний запис дій у панелі (06.12.2026): ті самі «хлібні крихти», що й для зголошень (кліки,
// переходи, зміни select/checkbox, помилки JS — без значень текстових полів), плюс активний час по
// сторінках, пачкою раз на 30 с ідуть на сервер (POST /activity/ui → admin_ui_events). Запити до API
// сюди не входять — їх сервер журналює сам (admin_activity). Дані бачить лише головний адмін.
import { onCrumb } from "./breadcrumbs";

type Ev = { t: string; type: string; text: string; page: string };

const FLUSH_MS = 30_000;
const TICK_MS = 5_000;
const IDLE_MS = 60_000;      // без руху миші/клавіш довше хвилини — час уже не «активний»
const MAX_QUEUE = 600;
const BATCH_EVENTS = 300;    // стільки сервер приймає за один запит (routes/activity.ts MAX_EVENTS)
const BATCH_PAGES = 50;
const KEEPALIVE_BYTES = 60_000; // бюджет keepalive-запитів у браузері ~64 КіБ на всі разом
const TAB = Math.random().toString(36).slice(2, 10);

let running = false;
let installed = false;
let sending = false;
let queue: Ev[] = [];
let active = new Map<string, number>();
let lastInput = 0;
let timers: ReturnType<typeof setInterval>[] = [];

function requeue(events: Ev[], act: [string, number][]): void {
  queue = [...events, ...queue].slice(-MAX_QUEUE);
  for (const [page, ms] of act) active.set(page, (active.get(page) ?? 0) + ms);
}

// closing=true — вкладку ховають/закривають: запит мусить пережити сторінку (keepalive).
function flush(closing = false): void {
  if (sending || (!queue.length && !active.size)) return;
  const events = queue.splice(0, BATCH_EVENTS);
  const act = [...active].slice(0, BATCH_PAGES);
  for (const [page] of act) active.delete(page);
  const body = JSON.stringify({ tab: TAB, events, active: act.map(([page, ms]) => ({ page, ms })) });
  sending = true;
  // Не через api(): без крихт про саму себе й без редіректу на /login, якщо сесія вже скінчилась.
  // keepalive лише для малої пачки: більша за бюджет браузера впала б одразу й назавжди.
  fetch("/api/activity/ui", { method: "POST", credentials: "include", keepalive: closing && body.length * 2 < KEEPALIVE_BYTES, headers: { "Content-Type": "application/json", "X-Requested-With": "grafik" }, body })
    .then(res => { if (res.status >= 500 || res.status === 429) requeue(events, act); /* 401/403 — сесії нема: пачку відпускаємо */ })
    .catch(() => requeue(events, act)) // мережа впала — спробуємо з наступним інтервалом
    .finally(() => { sending = false; });
}

export function startActivity(): void {
  if (running || typeof window === "undefined") return;
  running = true;
  if (!installed) {
    installed = true;
    onCrumb(c => {
      if (!running || c.type === "api" || c.type === "console") return;
      queue.push({ t: c.t, type: c.type, text: c.text, page: location.pathname });
      if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
    });
    // лише факт взаємодії (час), жодного вмісту натискань
    const touch = () => { lastInput = Date.now(); };
    for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(ev, touch, { passive: true, capture: true });
    let lastMove = 0;
    window.addEventListener("pointermove", () => { const n = Date.now(); if (n - lastMove > 2_000) { lastMove = n; lastInput = n; } }, { passive: true });
    document.addEventListener("visibilitychange", () => { if (running && document.visibilityState === "hidden") flush(true); });
    window.addEventListener("pagehide", () => { if (running) flush(true); });
  }
  timers = [
    setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - lastInput < IDLE_MS) active.set(location.pathname, (active.get(location.pathname) ?? 0) + TICK_MS);
    }, TICK_MS),
    setInterval(() => flush(), FLUSH_MS),
  ];
}

// Оболонку панелі демонтовано (вихід): дописати зібране під поточною сесією і спинити збір, щоб
// хвіст черги не пішов уже під іншим користувачем, який увійде в тій самій вкладці.
export function stopActivity(): void {
  if (!running) return;
  flush(true);
  running = false;
  for (const t of timers) clearInterval(t);
  timers = [];
  queue = []; active = new Map();
}

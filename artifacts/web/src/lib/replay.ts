// Запис екрана вкладки (06.12.2026, рішення власника; сервер — api-server/src/services/screenReplay.ts).
// rrweb записує НЕ відео, а зміни сторінки (DOM, мишу, скрол, введення) — у відтворенні це виглядає як
// відео екрана й важить на порядки менше. Шматки подій (NDJSON, gzip у браузері) раз на ~20 с ідуть на
// POST /activity/replay; дивиться їх лише головний адмін (/replays). Запис вмикає /auth/me (replay: true):
// головного не пишемо. Поля паролів маскуються завжди. rrweb вантажиться окремим чанком — на старт
// панелі не впливає; збій запису ніколи не заважає роботі (усе в try/catch, без повідомлень).
const FLUSH_MS = 20_000;
const FLUSH_BYTES = 400_000;       // назбиралось стільки тексту — шлемо, не чекаючи таймера
const MAX_PENDING = 12_000_000;    // стеля черги (символів) при недоступному сервері: далі чекаємо нового повного знімка
const MAX_CHUNK = 3 * 1024 * 1024; // дзеркало серверного MAX_CHUNK (стиснений шматок)
const IDLE_MS = 5 * 60_000;        // стільки без дій людини — пауза до наступного руху
const CHECKOUT_MS = 10 * 60_000;   // повний знімок сторінки раз на 10 хв: з нього відтворення може стартувати заново
const PART_MS = 15 * 60_000;       // частина запису — окремий файл (~20 хв): цілий день однієї вкладки плеєр би не відкрив

type RecordFn = typeof import("rrweb").record;
interface Batch { tab: string; part: number; lines: string[]; size: number }

let recordFn: RecordFn | null = null; // rrweb завантажено
let loading = false;
let wanted = false;                // панель просить писати (між startReplay і stopReplay)
let enabled = false;               // слухачі й таймер стоять
let session = 0;                   // покоління запису: хвости попереднього входу не мають піти під новим
let stopRecord: (() => void) | null = null; // зараз пишемо
let timer: ReturnType<typeof setInterval> | null = null;
let tab = "";                      // id вкладки для сервера (новий на кожен запуск запису)
let part = 0;                      // номер частини: сервер бачить «вкладку» tab+part → окремий файл
let partStart = 0;
let queue: Batch[] = [];           // шматки, ще не відправлені (кожен — подій однієї частини)
let queued = 0;
let sending = false;
let dropped = false;               // частину подій викинуто: наступні зміни нема на що накласти — чекаємо повного знімка
let lastUser = 0;                  // остання дія людини (миша, клавіатура, скрол)
let tailRetries = 0;               // повтори досилання хвоста після зупинки запису (таймера вже нема)

const newTab = () => Math.random().toString(36).slice(2, 12).padEnd(10, "0");
const resync = () => { queue = []; queued = 0; dropped = true; };

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function flush(): Promise<void> {
  if (sending || !queue.length) return;
  sending = true;
  const mine = session;
  const b = queue.shift()!;
  queued -= b.size;
  let ok = false;
  try {
    const body = await gzip(b.lines.join("\n") + "\n");
    // поки стискали, запис могли перезапустити (вихід → вхід іншої людини): чужий хвіст під новою сесією не шлемо
    if (mine !== session) return;
    if (body.byteLength > MAX_CHUNK) { resync(); return; } // завеликий навіть стиснений — сервер не прийме
    // keepalive дає дрібному хвосту долетіти при закритті вкладки (браузер обмежує такі тіла ~64 КБ)
    const r = await fetch(`/api/activity/replay?tab=${b.tab}${b.part.toString(36).padStart(3, "0")}`, {
      method: "POST", credentials: "include", body, keepalive: body.byteLength < 60_000,
      headers: { "Content-Type": "application/octet-stream", "X-Requested-With": "grafik" },
    });
    if (r.status >= 500) throw new Error(String(r.status)); // тимчасово: шматок повертається в чергу
    if (mine !== session) return;
    // сесії нема / денна квота вичерпана / сервер вимкнув запис — далі не пишемо (до перезавантаження вкладки)
    if (r.status === 401 || r.status === 403 || r.status === 429) { resync(); stopReplay(); return; }
    if (!r.ok) { resync(); return; }
    const off = (await r.json().catch(() => null))?.off;
    if (mine !== session) return;
    if (off) { resync(); stopReplay(); return; }
    ok = true;
  } catch {
    if (mine !== session) return;
    if (queued + b.size <= MAX_PENDING) { queue.unshift(b); queued += b.size; } else resync();
    // запис уже зупинено — таймера нема; хвіст пробуємо дослати ще кілька разів, далі він губиться
    if (!enabled && queue.length && tailRetries++ < 3) setTimeout(() => { if (mine === session && !enabled) void flush(); }, 5000);
  } finally {
    sending = false;
    // черга довша за один шматок (великий знімок) або запис уже зупинено (хвіст) — шлемо далі, не чекаючи таймера
    if (ok && mine === session && queue.length && (queue.length > 1 || !stopRecord || queue[0].size >= FLUSH_BYTES)) void flush();
  }
}

// Пишемо лише поки людина щось робить: відкрита й забута (чи фонова) вкладка з автооновленням інакше щодня
// набирала б десятки МБ порожніх знімків. Після IDLE_MS без дій — пауза (зупинка рекордера); перша ж дія
// продовжує запис з нового повного знімка (плеєр такі «перезапуски» розуміє, як і знімки раз на 10 хв).
// На перемикання вкладок не зважаємо — кожне повернення коштувало б повного знімка.
// джерела rrweb IncrementalSource: 1 рух миші, 2 клік/фокус, 3 скрол, 5 введення, 6 дотик, 12 перетягування
const USER_SOURCES = new Set([1, 2, 3, 5, 6, 12]);

function begin(): void {
  if (!enabled || stopRecord || !recordFn) return;
  lastUser = Date.now();
  try {
    stopRecord = recordFn({
      emit(ev) {
        if (ev.type === 3 && USER_SOURCES.has((ev.data as { source?: number }).source ?? -1)) lastUser = Date.now();
        // type 4 (Meta) іде прямо перед кожним повним знімком (type 2) — лише з нього можна почати заново
        if (dropped) { if (ev.type !== 2 && ev.type !== 4) return; dropped = false; }
        // нова частина починається тільки з повного знімка — кожен файл відтворюється сам по собі
        if (ev.type === 4 && Date.now() - partStart >= PART_MS) { part++; partStart = Date.now(); }
        try {
          const s = JSON.stringify(ev);
          if (queued + s.length > MAX_PENDING) { resync(); return; }
          let b = queue[queue.length - 1];
          if (!b || b.part !== part || b.size >= FLUSH_BYTES) { b = { tab, part, lines: [], size: 0 }; queue.push(b); }
          b.lines.push(s); b.size += s.length; queued += s.length;
          if (b.size >= FLUSH_BYTES) void flush();
        } catch { /* подію, яку не вдалося серіалізувати, пропускаємо */ }
      },
      checkoutEveryNms: CHECKOUT_MS,
      sampling: { mousemove: 100, scroll: 200, input: "last" },
      maskInputOptions: { password: true },
      recordCanvas: false,
      inlineImages: false,
      collectFonts: false,
    }) ?? null;
  } catch { stopRecord = null; }
}

function pause(): void {
  try { stopRecord?.(); } catch { /* ignore */ }
  stopRecord = null;
  void flush();
}

const tick = () => { if (stopRecord && Date.now() - lastUser > IDLE_MS) pause(); else void flush(); };
const onHide = () => { if (document.visibilityState === "hidden") void flush(); };
const onPageHide = () => void flush();
// будь-яка дія людини будить запис після паузи (поки пишемо — це порожня перевірка)
const wake = () => { if (!stopRecord) begin(); };
const WAKE_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

export async function startReplay(): Promise<void> {
  wanted = true;
  if (enabled || loading || typeof CompressionStream === "undefined") return;
  if (!recordFn) {
    loading = true;
    try { recordFn = (await import("rrweb")).record; } catch { return; /* запис — необовʼязковий */ } finally { loading = false; }
  }
  // поки вантажився rrweb, панель могла передумати (вихід, інший користувач)
  if (!wanted || enabled) return;
  enabled = true;
  session++;
  tab = newTab(); part = 0; partStart = Date.now();
  queue = []; queued = 0; dropped = false; tailRetries = 0;
  timer = setInterval(tick, FLUSH_MS);
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);
  for (const e of WAKE_EVENTS) window.addEventListener(e, wake, { capture: true, passive: true });
  begin();
}

export function stopReplay(): void {
  wanted = false;
  if (!enabled) return;
  enabled = false;
  if (timer) clearInterval(timer);
  timer = null;
  document.removeEventListener("visibilitychange", onHide);
  window.removeEventListener("pagehide", onPageHide);
  for (const e of WAKE_EVENTS) window.removeEventListener(e, wake, { capture: true });
  pause(); // зупиняє рекордер і дошле хвіст черги
}

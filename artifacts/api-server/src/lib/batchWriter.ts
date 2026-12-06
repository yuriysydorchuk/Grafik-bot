// Буферизований запис журнальних рядків (дії в інтерфейсі, події бота): рядки копляться в памʼяті
// й пишуться пачкою, щоб журнал не додавав запис у БД на кожну подію. Збій запису ніколи не
// долітає до того, хто поклав рядок; після короткого збою БД пачка повертається в буфер.
import { logger } from "./logger";

export type BatchWriter<R> = { push: (...rows: R[]) => void; flush: () => Promise<void>; drain: () => Promise<void>; size: () => number };

const writers: BatchWriter<unknown>[] = [];
const FLUSH_MS = 5_000;
const FLUSH_ROWS = 200;
const INSERT_CHUNK = 500;
const RETRY_MS = 15_000;
const MAX_BUFFER = 5_000;

export function makeBatchWriter<R>(name: string, insert: (rows: R[]) => Promise<unknown>): BatchWriter<R> {
  const buf: R[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> | null = null;
  let failStreak = 0;
  let retryAfter = 0;
  // таймер обнуляється у власному колбеку: інакше flush(), що вийшов рано («вже пишемо»), лишав би
  // відпрацьований таймер «зведеним», і залишок буфера чекав би наступних 200 рядків
  const arm = (ms: number) => { if (!timer) { timer = setTimeout(() => { timer = null; void flush(); }, ms); timer.unref(); } };

  function flush(): Promise<void> {
    if (flushing) return flushing;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!buf.length) return Promise.resolve();
    const rows = buf.splice(0, buf.length);
    let wait = FLUSH_MS;
    let written = 0; // чанки, що вже записались, повторно не вставляємо
    flushing = (async () => { for (; written < rows.length; written += INSERT_CHUNK) await insert(rows.slice(written, written + INSERT_CHUNK)); })()
      .then(() => { failStreak = 0; retryAfter = 0; })
      .catch(e => {
        // Короткий збій БД не має коштувати пачки: незаписаний залишок повертається в буфер і
        // пробується знову через RETRY_MS (не на кожному наступному рядку); після трьох невдач
        // поспіль залишок відпускаємо, щоб один «отруйний» рядок не заблокував журнал назавжди.
        failStreak++;
        const drop = failStreak >= 3;
        const rest = rows.slice(written);
        if (drop) failStreak = 0;
        else { buf.unshift(...rest); if (buf.length > MAX_BUFFER) buf.splice(0, buf.length - MAX_BUFFER); }
        wait = RETRY_MS; retryAfter = Date.now() + RETRY_MS;
        logger.warn({ err: e, rows: rest.length, dropped: drop }, `${name}: flush failed`);
      })
      .finally(() => { flushing = null; if (buf.length) arm(wait); });
    return flushing;
  }

  const w: BatchWriter<R> = {
    push(...rows) {
      buf.push(...rows);
      if (buf.length > MAX_BUFFER) buf.splice(0, buf.length - MAX_BUFFER);
      if (buf.length >= FLUSH_ROWS && Date.now() >= retryAfter) void flush();
      else arm(FLUSH_MS);
    },
    flush,
    async drain() { for (let i = 0; i < 2 && (flushing || buf.length); i++) await flush(); },
    size: () => buf.length,
  };
  writers.push(w as BatchWriter<unknown>);
  return w;
}

// Зупинка процесу: дописати все, що встигло накопичитись.
export async function drainBatchWriters(): Promise<void> {
  await Promise.all(writers.map(w => w.drain().catch(() => {})));
}

// NUL-байт Postgres у text не приймає — один такий рядок валив би всю пачку.
export const clipText = (raw: unknown, n: number): string => { const s = String(raw ?? "").replace(/\u0000/g, ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

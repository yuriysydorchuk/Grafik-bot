// Офіційна назва й адреса юрособи за NIP (15.12.2026, «Дані для умов»): реєстр платників VAT ЄС — VIES
// (Європейська комісія, без ключа). Реєстр польського Мінфіну (wl-api.mf.gov.pl) на момент написання не
// резолвився, GUS/KRS за NIP вимагають ключа. Дані публічні; у відповідь іде лише NIP фірми-клієнта.
// Адреса в реєстрі — СІДЗІБА фірми, не місце роботи: підказка для офісу, в умову сама не підставляється.
import { logger } from "../lib/logger";

export type RegistryCompany = { nip: string; name: string; address: string | null };
export class RegistryUnavailable extends Error {}

/** 10 цифр з правильною контрольною сумою; інакше null. */
export function cleanNip(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  if (d.length !== 10) return null;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = w.reduce((a, k, i) => a + k * Number(d[i]), 0) % 11;
  return sum === Number(d[9]) ? d : null;
}

const oneLine = (s: string) => s.split(/\n+/).map(x => x.replace(/\s+/g, " ").trim()).filter(Boolean).join(", ");
const cache = new Map<string, { at: number; value: RegistryCompany | null }>();
const TTL_MS = 24 * 3600 * 1000;
const BUSY = new Set(["MS_MAX_CONCURRENT_REQ", "MS_UNAVAILABLE", "GLOBAL_MAX_CONCURRENT_REQ", "TIMEOUT", "SERVICE_UNAVAILABLE"]);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** null — такого NIP у реєстрі немає (або фірма не платник VAT); RegistryUnavailable — реєстр не відповів. */
export async function lookupCompanyByNip(nipRaw: unknown, fetchImpl: typeof fetch = fetch): Promise<RegistryCompany | null> {
  const nip = cleanNip(nipRaw);
  if (!nip) return null;
  const hit = cache.get(nip);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    try {
      const r = await fetchImpl(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/PL/vat/${nip}`, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
      const j = await r.json() as { isValid?: boolean; name?: string; address?: string; userError?: string };
      if (j.userError && BUSY.has(j.userError)) { lastErr = j.userError; continue; }
      if (!r.ok) { lastErr = `http ${r.status}`; continue; }
      const name = (j.name ?? "").replace(/\s+/g, " ").trim();
      const value = j.isValid && name && name !== "---" ? { nip, name, address: j.address && j.address.trim() !== "---" ? oneLine(j.address) : null } : null;
      if (cache.size > 500) cache.clear();
      cache.set(nip, { at: Date.now(), value });
      return value;
    } catch (e: any) { lastErr = String(e?.message ?? e); }
  }
  logger.warn({ err: lastErr }, "company registry lookup failed");
  throw new RegistryUnavailable("Реєстр зараз не відповідає — спробуйте за хвилину або впишіть назву вручну");
}

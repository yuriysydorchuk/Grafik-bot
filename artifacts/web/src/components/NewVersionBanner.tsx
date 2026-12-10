import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useT } from "../lib/i18n";

// «Вийшла нова версія панелі» (12.2026). Вкладка, відкрита до деплою, тижнями працює на старому коді: до людини
// не доходять виправлення, а в журнал дій і запис екрана вона не потрапляє (07–08.12.2026 так випали троє).
// Збірка бекенду приходить у /auth/me (buildVersion), збірка цієї вкладки вшита у бандл (__APP_VERSION__);
// обидві — «sha7 дата» з одного коміту, тож різний sha = сервер уже новіший за вкладку.
const sha = (v: string | null | undefined) => (v ?? "").trim().split(" ")[0] ?? "";
const MINE = typeof __APP_VERSION__ === "string" ? sha(__APP_VERSION__) : "";
const RECHECK_MS = 10 * 60_000;
// Після «Оновити зараз» для тієї самої версії сервера банер удруге не показуємо: якщо перезавантаження не дало
// новішого бандла (деплой ще триває, відкат), людина не має ходити по колу.
const TRIED_KEY = "grafik:new-version-tried";
const tried = (server: string) => { try { return sessionStorage.getItem(TRIED_KEY) === server; } catch { return false; } };
const reloadFor = (server: string) => { try { sessionStorage.setItem(TRIED_KEY, server); } catch { /* приватний режим */ } window.location.reload(); };

export function NewVersionBanner({ serverVersion }: { serverVersion?: string | null }) {
  const t = useT();
  const qc = useQueryClient();
  // /auth/me і так перечитується при поверненні у вкладку; тут — для вкладки, що годинами лишається на екрані
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") void qc.invalidateQueries({ queryKey: ["me"] }); }, RECHECK_MS);
    return () => clearInterval(id);
  }, [qc]);
  const server = sha(serverVersion);
  if (!MINE || !server || MINE === "dev" || server === "dev" || MINE === server || tried(server)) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-1.5 text-xs text-sky-800 md:px-8">
      <span><b>{t("Вийшла нова версія панелі.")}</b> {t("Оновіть сторінку, щоб отримати виправлення — незбережене у відкритих формах зникне.")}</span>
      <button type="button" onClick={() => reloadFor(server)}
        className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-white px-2 py-0.5 font-medium text-sky-800 transition hover:bg-sky-100">
        <RefreshCw className="h-3.5 w-3.5" /> {t("Оновити зараз")}
      </button>
    </div>
  );
}

// «Рапорт підписання» (21.12.2026, запит власника): PDF польською, який можна скачати й віддати на
// вимогу (PIP, суд, сам працівник) — куди і як пішов лінк, що людина відкривала, коли й з якого
// пристрою/адреси підписала, коли підписала фірма і куди пішли підписані копії. Частина A — працівник,
// частина B — фірма. Джерело — незмінний журнал signature_events (+ signature_tokens, contract_files).
//
// Звичайний рапорт — лише процес підпису, без змін після нього (рішення власника 21.12.2026: ні зняття
// підпису фірми, ні позначки «змінювався»). Повна версія (`full`, лише головному адміну — «на мій запит»)
// додає частину C: історію змін файлів після підпису з хешами до/після.
import {
  db, contractsTable, contractFilesTable, signatureEventsTable, signatureTokensTable,
  workersTable, workerQuestionnairesTable, companiesTable, factoriesTable, adminsTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { renderHtmlToPdf } from "./contracts";
import { workerFileDownloadName } from "../lib/downloadName";

type Ev = typeof signatureEventsTable.$inferSelect;
type Extra = Record<string, unknown>;

// Події процесу підпису. Решта (dates_filled, data_refreshed, …) — зміни файлів, у рапорт не йдуть.
const WORKER_EVENTS = new Set(["token_created", "link_sent", "opened", "doc_viewed", "consent_given", "signed", "declined"]);
// Зміни пакета/файлів після підпису — лише в повній версії (частина C).
const CHANGE_LABEL: Record<string, string> = {
  dates_filled: "Uzupełnienie / zmiana dat umowy w dokumencie",
  data_refreshed: "Aktualizacja danych urzędowych w dokumencie",
  data_refresh_undone: "Cofnięcie aktualizacji danych",
  company_restamped: "Ponowne naniesienie pieczęci i podpisu Zleceniodawcy",
  file_restored: "Przywrócenie poprzedniej wersji pliku",
  company_unsigned: "Cofnięcie podpisu Zleceniodawcy (do ponownego podpisania)",
  resigned: "Unieważnienie podpisu Zleceniobiorcy i ponowne wysłanie do podpisu",
  resign_undone: "Cofnięcie ponownego wysłania do podpisu (przywrócono poprzedni podpis)",
  esign_box_removed: "Usunięcie ramki informacyjnej o formie elektronicznej (treść i podpisy bez zmian)",
  esign_box_restored: "Przywrócenie ramki informacyjnej o formie elektronicznej",
};

const esc = (v: unknown): string => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const ex = (e: Ev): Extra => (e.extra && typeof e.extra === "object" ? e.extra as Extra : {});

// Час у базі — настінний Europe/Warsaw (lib/db warsawTime), Date з Drizzle вже в цьому поясі.
export function fmtWhen(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
const fmtDate = (d: unknown) => (d ? String(d).slice(0, 10).split("-").reverse().join(".") : "—");
// parseDevice (lib/clientInfo) пише «Chrome на iOS» — у польському документі через «/»
const devicePl = (d: string | null) => (d ? d.replace(/ на /g, " / ") : "—");
// назва файла = назва шаблону; службові позначки офісу кирилицею («(дефолт ES)») у польський документ не йдуть
const titlePl = (t: string | null | undefined) => (t ?? "").replace(/\s*\([^)]*[\u0400-\u04FF][^)]*\)/g, "").trim() || "—";

const STATUS_PL: Record<string, string> = {
  draft: "projekt", pending_approval: "do zatwierdzenia", approved: "zatwierdzony", sent: "wysłany do podpisu",
  worker_signed: "podpisany przez Zleceniobiorcę", signed: "podpisany przez obie strony", declined: "odmowa podpisu",
  cancelled: "anulowany", superseded: "zastąpiony", expired: "wygasły",
};

export interface SignatureReport { pdf: Buffer; fileName: string; html: string }

export async function buildSignatureReport(contractId: number, generatedBy: { adminId: number | null; name: string | null }, opts: { full?: boolean } = {}): Promise<SignatureReport> {
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Умову не знайдено");
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, contract.workerId));
  const [q] = await db.select({ passportNumber: workerQuestionnairesTable.passportNumber }).from(workerQuestionnairesTable)
    .where(eq(workerQuestionnairesTable.workerId, contract.workerId));
  const [company] = contract.companyId ? await db.select().from(companiesTable).where(eq(companiesTable.id, contract.companyId)) : [];
  // у документ — лише офіційна назва клієнта (внутрішня назва фабрики сюди не йде)
  const [factory] = contract.factoryId ? await db.select({ legalName: factoriesTable.legalName }).from(factoriesTable).where(eq(factoriesTable.id, contract.factoryId)) : [];
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId)).orderBy(contractFilesTable.sortOrder);
  const events = await db.select().from(signatureEventsTable).where(eq(signatureEventsTable.contractId, contractId))
    .orderBy(signatureEventsTable.at, signatureEventsTable.id);
  const tokenIds = [...new Set(events.map(e => e.tokenId).filter((x): x is number => x != null))];
  const tokens = tokenIds.length ? await db.select().from(signatureTokensTable).where(inArray(signatureTokensTable.id, tokenIds)).orderBy(signatureTokensTable.id) : [];

  const adminIds = new Set<number>();
  for (const t of tokens) if (t.createdBy) adminIds.add(t.createdBy);
  if (contract.companySignedBy) adminIds.add(contract.companySignedBy);
  for (const e of events) for (const k of ["by", "adminId"]) { const v = ex(e)[k]; if (typeof v === "number") adminIds.add(v); }
  const admins = adminIds.size ? await db.select({ id: adminsTable.id, name: adminsTable.name }).from(adminsTable).where(inArray(adminsTable.id, [...adminIds])) : [];
  const adminName = (id: unknown) => (typeof id === "number" ? admins.find(a => a.id === id)?.name ?? `#${id}` : null);
  const fileTitle = (id: unknown) => { const f = files.find(x => x.id === id); return f ? titlePl(f.title) : id != null ? `plik #${id}` : "—"; };

  const imported = (contract.data as Record<string, unknown> | null)?.imported === true || (contract.data as Record<string, unknown> | null)?.imported === "true";

  // ── Ідентифікація ──
  const idRows: Array<[string, string]> = [
    ["Numer pakietu w systemie", `#${contract.id}`],
    ["Dokumenty", files.map(f => titlePl(f.title)).join("; ") || "—"],
    ["Status pakietu", STATUS_PL[contract.status] ?? contract.status],
    ["Okres", `${fmtDate(contract.dateFrom)} – ${contract.dateTo ? fmtDate(contract.dateTo) : "bez terminu"}`],
    ["Zleceniodawca", company ? `${company.legalName || company.name}${company.nip ? `, NIP ${company.nip}` : ""}${company.krs ? `, KRS ${company.krs}` : ""}` : "—"],
    ...(factory?.legalName ? [["Klient (miejsce wykonywania zlecenia)", factory.legalName] as [string, string]] : []),
    ["Zleceniobiorca", worker ? worker.fullName : "—"],
    ["PESEL / paszport", [worker?.pesel, q?.passportNumber].filter(Boolean).join(" / ") || "—"],
    ["Kod w systemie", worker?.workerCode ?? "—"],
  ];

  // ── Частина A: працівник ──
  const tokenBlocks: string[] = [];
  tokens.forEach((t, i) => {
    const evs = events.filter(e => e.tokenId === t.id);
    const sent = evs.find(e => e.event === "link_sent");
    const sx = sent ? ex(sent) : null;
    let delivery: string;
    if (!sx) delivery = "Kanał doręczenia nie był rejestrowany (zapis kanału wprowadzono 21.12.2026). Link generowany przez system jest wysyłany wiadomością bota Telegram na czat Zleceniobiorcy, jeżeli konto Telegram jest powiązane.";
    else if (sx.channel === "telegram") {
      delivery = sx.delivered
        ? `Wiadomość bota Telegram na czat ID ${esc(sx.chatId)}${worker?.telegramUsername ? ` (obecny nick: @${esc(worker.telegramUsername)})` : ""}; nr wiadomości ${esc(sx.messageId)}; przyjęta przez serwer Telegram: ${esc(fmtWhen(sx.telegramAt as string))}.`
        : `Próba wysłania wiadomością bota Telegram na czat ID ${esc(sx.chatId)} — serwer Telegram NIE przyjął wiadomości.`;
    } else if (sx.channel === "none") delivery = "Link nie został wysłany — system nie miał skonfigurowanego adresu strony podpisu.";
    else delivery = "Zleceniobiorca nie ma powiązanego konta Telegram — link wydano w panelu biura do przekazania Zleceniobiorcy.";
    const state = t.usedAt ? `wykorzystany (podpis) ${esc(fmtWhen(t.usedAt))}`
      : t.revokedAt ? `unieważniony ${esc(fmtWhen(t.revokedAt))}`
      : new Date(t.expiresAt).getTime() < Date.now() ? `wygasł ${esc(fmtWhen(t.expiresAt))}` : `aktywny do ${esc(fmtWhen(t.expiresAt))}`;
    const bundle = [t.contractId, ...(t.extraContractIds ?? [])];

    const rows = evs.filter(e => WORKER_EVENTS.has(e.event) && e.event !== "link_sent" && e.event !== "token_created").map(e => {
      const x = ex(e);
      const what =
        e.event === "opened" ? "Otwarcie strony podpisu"
        : e.event === "doc_viewed" ? `Wyświetlenie dokumentu: ${esc(fileTitle(x.fileId))}`
        : e.event === "consent_given" ? "Potwierdzenie zapoznania się z dokumentami i zgoda na podpisanie"
        : e.event === "signed" ? "<b>Złożenie podpisu</b>"
        : e.event === "declined" ? `<b>Odmowa podpisu</b>${x.reason ? `: ${esc(x.reason)}` : ""}`
        : esc(e.event);
      return `<tr><td class="nw">${esc(fmtWhen(e.at))}</td><td>${what}</td><td class="nw">${esc(e.ip ?? "—")}</td><td>${esc(e.geo ?? "—")}</td><td>${esc(devicePl(e.device))}${e.userAgent ? `<div class="ua">${esc(e.userAgent)}</div>` : ""}</td></tr>`;
    });
    const signedEv = evs.find(e => e.event === "signed");
    const signedFiles = signedEv ? (ex(signedEv).files as Array<{ id: number; title: string; sha256: string | null }> | undefined) ?? [] : [];

    tokenBlocks.push(`
      <h3>Wysyłka ${i + 1} z ${tokens.length}</h3>
      <table class="kv">
        <tr><th>Link utworzony</th><td>${esc(fmtWhen(t.createdAt))}${t.createdBy ? ` — przez: ${esc(adminName(t.createdBy))}` : " — automatycznie przez system"}</td></tr>
        <tr><th>Doręczenie</th><td>${delivery}</td></tr>
        <tr><th>Ważność linku</th><td>do ${esc(fmtWhen(t.expiresAt))}; stan: ${state}</td></tr>
        ${bundle.length > 1 ? `<tr><th>Komplet</th><td>link jednorazowy obejmował pakiety: ${bundle.map(b => `#${b}`).join(", ")} (podpisywane jedną sesją)</td></tr>` : ""}
        <tr><th>Otwarcia strony</th><td>${t.viewCount}</td></tr>
      </table>
      ${rows.length ? `<table class="ev"><thead><tr><th>Data i godzina</th><th>Zdarzenie</th><th>Adres IP</th><th>Lokalizacja (wg IP)</th><th>Urządzenie / przeglądarka</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
        : `<p class="muted">Zleceniobiorca nie otworzył linku.</p>`}
      ${signedFiles.length ? `<p class="small"><b>Skróty SHA-256 dokumentów z podpisem Zleceniobiorcy (w chwili podpisu):</b></p><table class="hash">${signedFiles.map(f => `<tr><td>${esc(titlePl(f.title))}</td><td class="mono">${esc(f.sha256 ?? "—")}</td></tr>`).join("")}</table>` : ""}
    `);
  });

  const partA = imported
    ? `<p>Dokumenty zaimportowano do systemu jako skan dokumentów podpisanych poza systemem — system nie rejestrował procesu podpisu elektronicznego.</p>`
    : tokens.length
      ? tokenBlocks.join("")
      : `<p class="muted">Pakiet nie był wysyłany do podpisu elektronicznego.</p>`;

  // ── Частина B: фірма ──
  // чинний підпис фірми — лише останній (раніші скасовані «Зняти підпис фірми» / перепідписом);
  // звичайний рапорт показує тільки його, повний — усі, з позначкою скасованих (деталі — частина C)
  const allCompanyEvs = contract.companySignedAt ? events.filter(e => e.event === "company_signed") : [];
  const companyEvs = opts.full ? allCompanyEvs : allCompanyEvs.slice(-1);
  const sentFiles = events.filter(e => e.event === "file_sent");
  let partBSign: string;
  if (companyEvs.length) {
    partBSign = companyEvs.map((e, i) => {
      const x = ex(e);
      const superseded = i < companyEvs.length - 1;
      const fl = (x.files as Array<{ id: number; title: string; sha256: string | null; stamped?: boolean }> | undefined) ?? [];
      const perFile = fl.some(f => typeof f.stamped === "boolean");
      const anyStamped = fl.some(f => f.stamped);
      return `<table class="kv">
        <tr><th>Podpis Zleceniodawcy</th><td>${superseded ? "<b>(cofnięty — zob. część C)</b> " : ""}${esc(fmtWhen(e.at))} — ${x.auto ? "automatycznie przez system po podpisie Zleceniobiorcy (dokument wydawany przez Zleceniodawcę)" : `zatwierdził: ${esc(adminName(x.by))}`}</td></tr>
        <tr><th>Pieczęć i podpis</th><td>${!x.stamp ? "brak pliku pieczęci — status zmieniony bez naniesienia pieczęci"
          : perFile && !anyStamped ? "dokumenty pakietu nie mają pola podpisu Zleceniodawcy — pieczęci nie naniesiono"
          : perFile ? "pieczęć firmowa z podpisem osoby reprezentującej — na dokumentach oznaczonych w tabeli poniżej jako „pieczęć: tak”"
          : "pieczęć firmowa z podpisem osoby reprezentującej — na dokumentach z polem podpisu Zleceniodawcy"}</td></tr>
      </table>
      ${fl.length ? `<p class="small"><b>Skróty SHA-256 dokumentów po podpisie Zleceniodawcy:</b></p><table class="hash">${fl.map(f => `<tr><td>${esc(titlePl(f.title))}</td>${perFile ? `<td>${f.stamped ? "pieczęć: tak" : "pieczęć: nie"}</td>` : ""}<td class="mono">${esc(f.sha256 ?? "—")}</td></tr>`).join("")}</table>` : ""}`;
    }).join("");
  } else if (contract.companySignedAt) {
    partBSign = `<table class="kv"><tr><th>Podpis Zleceniodawcy</th><td>${esc(fmtWhen(contract.companySignedAt))} — ${contract.companySignedBy ? `zatwierdził: ${esc(adminName(contract.companySignedBy))}` : "automatycznie przez system"}</td></tr></table>
      <p class="small muted">Dane z karty pakietu (brak osobnego zapisu zdarzenia podpisu — podpis sprzed 21.12.2026 lub dokumenty wczytane jako skan; aktualne skróty — w tabeli plików poniżej).</p>`;
  } else partBSign = `<p class="muted">Zleceniodawca nie podpisał jeszcze dokumentów.</p>`;

  const sentRows = sentFiles.map(e => {
    const x = ex(e);
    const via = x.via === "email" ? "e-mail" : x.via === "telegram" ? "Telegram (bot)" : esc(x.via);
    return `<tr><td class="nw">${esc(fmtWhen(e.at))}</td><td>${esc(fileTitle(x.fileId))}${x.signed ? "" : " (wersja bez podpisu)"}</td><td>${via}</td><td>${esc(x.to ?? "—")}</td><td>${esc(adminName(x.adminId) ?? "system")}</td><td class="mono small">${esc(e.docSha256 ?? "—")}</td></tr>`;
  });

  const fileRows = files.map(f => `<tr><td>${esc(titlePl(f.title))}</td><td>${f.pageCount ?? "—"}</td><td class="mono small">${esc(f.unsignedSha256 ?? "—")}</td><td class="mono small">${esc(f.signedSha256 ?? "—")}</td></tr>`);

  // ── Частина C (лише повна версія): що змінювалось після підпису ──
  const changeRows = opts.full ? events.filter(e => CHANGE_LABEL[e.event]).map(e => {
    const x = ex(e);
    const prev = (x.previous && typeof x.previous === "object" ? x.previous : x.replaced && typeof x.replaced === "object" ? x.replaced : null) as Record<string, unknown> | null;
    const before = (x.previousSha256 as string | undefined) ?? (prev ? (prev.signedSha256 ?? prev.unsignedSha256) as string | undefined : undefined);
    const details: string[] = [];
    if (e.event === "dates_filled") details.push(`daty w dokumencie: ${fmtDate(x.dateFrom)} – ${x.dateTo ? fmtDate(x.dateTo) : "bez terminu"}`);
    for (const c of (Array.isArray(x.changes) ? x.changes : []) as Array<{ key?: string; from?: unknown; to?: unknown }>) {
      details.push(`${esc(c.key)}: „${esc(c.from ?? "—")}” → „${esc(c.to ?? "—")}”`);
    }
    const who = adminName(x.by) ?? adminName(x.adminId);
    return `<tr><td class="nw">${esc(fmtWhen(e.at))}</td><td>${CHANGE_LABEL[e.event]}${details.length ? `<div class="small">${details.map(d => e.event === "dates_filled" ? esc(d) : d).join("<br>")}</div>` : ""}</td><td>${typeof x.fileId === "number" ? esc(fileTitle(x.fileId)) : "cały pakiet"}</td><td>${esc(who ?? "nie rejestrowano")}</td><td class="mono small">${before || e.docSha256 ? `${esc(before ?? "—")}<br>→ ${esc(e.docSha256 ?? "—")}` : "—"}</td></tr>`;
  }) : [];
  const partC = !opts.full ? "" : `
  <div class="part"></div>
  <h2>CZĘŚĆ C — HISTORIA ZMIAN PO PODPISIE</h2>
  ${changeRows.length ? `<table class="ev"><thead><tr><th>Data i godzina</th><th>Zmiana</th><th>Dokument</th><th>Wykonał</th><th>SHA-256 przed → po</th></tr></thead><tbody>${changeRows.join("")}</tbody></table>`
    : `<p class="muted">Po podpisie dokumenty nie były zmieniane.</p>`}`;

  const now = new Date();
  const html = `
<style>
  .r { font-family: "Times New Roman", serif; font-size: 9.5pt; color: #000; line-height: 1.35; }
  .r h1 { font-size: 15pt; text-align: center; margin: 0 0 2px; letter-spacing: .5px; }
  .r .sub { text-align: center; font-size: 9pt; color: #444; margin-bottom: 10px; }
  .r h2 { font-size: 11.5pt; margin: 14px 0 6px; padding: 4px 6px; background: #eee; border-left: 3px solid #333; }
  .r h3 { font-size: 10pt; margin: 10px 0 4px; }
  .r table { width: 100%; border-collapse: collapse; margin: 4px 0 6px; }
  .r td, .r th { border: 1px solid #bbb; padding: 3px 5px; vertical-align: top; text-align: left; }
  .r table.kv th { width: 27%; background: #f6f6f6; font-weight: bold; }
  .r table.ev th, .r table.files th { background: #f0f0f0; font-size: 8.5pt; }
  .r table.ev td { font-size: 8.5pt; }
  .r table.hash td { font-size: 8pt; }
  .r .ua { font-size: 6.8pt; color: #555; word-break: break-all; margin-top: 2px; }
  .r .mono { font-family: "Courier New", monospace; word-break: break-all; }
  .r .small { font-size: 8pt; }
  .r .muted { color: #666; }
  .r .nw { white-space: nowrap; }
  .r .part { page-break-before: always; }
  .r .foot { margin-top: 14px; font-size: 7.8pt; color: #444; border-top: 1px solid #bbb; padding-top: 5px; }
</style>
<div class="r">
  <h1>RAPORT PODPISANIA${opts.full ? " — WERSJA PEŁNA" : ""}</h1>
  <div class="sub">przebieg doręczenia i podpisania dokumentów w systemie elektronicznym Zleceniodawcy${opts.full ? ", z historią zmian po podpisie" : ""}</div>
  <table class="kv">${idRows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>

  <h2>CZĘŚĆ A — ZLECENIOBIORCA: doręczenie i podpis</h2>
  ${partA}

  <div class="part"></div>
  <h2>CZĘŚĆ B — ZLECENIODAWCA: podpis i doręczenie podpisanych dokumentów</h2>
  ${partBSign}
  <h3>Doręczenie dokumentów Zleceniobiorcy</h3>
  ${sentRows.length ? `<table class="ev"><thead><tr><th>Data i godzina</th><th>Dokument</th><th>Kanał</th><th>Adresat</th><th>Wysłał</th><th>SHA-256 wysłanego pliku</th></tr></thead><tbody>${sentRows.join("")}</tbody></table>`
    : `<p class="muted">Brak zarejestrowanych wysyłek plików (kopie podpisanych dokumentów są dostępne dla Zleceniobiorcy na żądanie).</p>`}
  <h3>Pliki pakietu — stan na dzień raportu</h3>
  <table class="files"><thead><tr><th>Dokument</th><th>Stron</th><th>SHA-256 aktualnej wersji przed podpisem Zleceniobiorcy</th><th>SHA-256 aktualnej wersji podpisanej</th></tr></thead><tbody>${fileRows.join("")}</tbody></table>

  ${partC}

  <div class="foot">
    Raport wygenerowany ${esc(fmtWhen(now))}${generatedBy.name ? ` przez: ${esc(generatedBy.name)}` : ""} na podstawie niezmiennego dziennika zdarzeń systemu (pakiet #${contract.id}).
    Czas — strefa Europe/Warsaw. Lokalizacja ustalana na podstawie adresu IP (przybliżona). Skrót SHA-256 pozwala sprawdzić, że plik PDF jest identyczny z plikiem z chwili zdarzenia.
  </div>
</div>`;

  const pdf = await renderHtmlToPdf(html);
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }); // YYYY-MM-DD у Варшаві, не toISOString
  const fileName = workerFileDownloadName({ label: opts.full ? "Raport podpisania pelny" : "Raport podpisania", fullName: worker?.fullName, date: today, fileName: "x.pdf", suffix: `pakiet ${contract.id}`, fallback: `raport-podpisania-${contract.id}` });
  return { pdf, fileName, html };
}

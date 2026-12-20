// «Сводні» — повне дзеркало зарплатних таблиць по містах (Люблін/Познань/Лодзь).
// Вкладка = фабрика; кожна клітинка редагується (рядок стає «ручним» і синк із
// Google його більше не перезаписує — сайт є джерелом). Відкритий шар: фактичні
// години, ставки, відрахування, до виплати. Закритий (księgowość/готівка/конто)
// приходить з API лише з capability svodniSensitive — показуємо, що прийшло.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  RefreshCw, Link2, CircleAlert, CircleCheck, Users, PencilLine, Columns3,
  Coins, CreditCard, Banknote, PiggyBank, HandCoins,
  Home, Gavel, IdCard, GraduationCap, Wallet, UserPlus, Trash2,
  Search as SearchIcon, Lock, LockOpen, Download, ArrowUp, ArrowDown, Combine, Eraser, History, Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { get, post, patch, del } from "../lib/api";
import { Button, Card, Empty, Badge, Spinner, Select, Modal, Input } from "../components/ui";
import { useConfirm } from "../components/confirm";
import { PageHeader } from "../components/Layout";
import { useMe } from "../lib/hooks";
import { can } from "../lib/roles";
import { useT } from "../lib/i18n";
import { LEGAL_LABEL, LEGAL_BADGE, type LegalStatus } from "../lib/legalStatus";
import { useOrderPref, useJsonPref, usePrefWriter, orderBy, useDragOrder, mergeVisibleOrder } from "../lib/prefs";
import { FIRM_TAB } from "../lib/colors";
import { NatFlag } from "../lib/nationality";
import { CHANGE_FIELD_LABEL, DIFF_KEY_LABEL, fmtVal, type ImpactItem } from "../components/ProfileChangeModal";

type Row = {
  id: number; city: string; firm: string | null; factoryLabel: string; factoryId: number | null;
  sourceId: number | null; // рядок прийшов Google-синком (Лодзь) — вкладка тримає порядок аркуша
  section: string | null; rawName: string; workerId: number | null; workerName: string | null;
  linkStatus: string; manual: boolean; nationality?: string | null;
  hoursNotified: number | null; hours: number | null; shifts: number | null;
  rateBrutto: number | null; rateNetto: number | null; premia: number | null;
  zaliczka: number | null; zaliczkaBd: number | null; hostel: number | null; odziez: number | null;
  dojazd: number | null; kara: number | null; komornik: number | null; kaucja: number | null;
  potracenia: number | null; doWyplaty: number | null; brutto: number | null;
  isStudent: boolean | null; under26: boolean | null;
  hoursDeclared?: number | null; ksiegBrutto?: number | null; ksiegNetto?: number | null;
  gotowka?: number | null; konto?: number | null;
  ksiegMismatch?: boolean; // розрив пари: brutto ≠ год. księg × ставка (сервер, лише sensitive)
  payoutPref?: { kind: string; value: number | null } | null;
  extras: Record<string, number | string>; hr: Record<string, string>;
  mismatch: Record<string, { ours: number; sheet: number }> | null;
  rowColor: string | null;
  note: string | null; // ручна замітка «для себе» — редагується завжди, навіть при затвердженні
  legalStatus: string | null; // форма легалізації (снапшот рядка на момент формування, з Księgowość або профілю)
  legalSource?: "documents" | "manual" | "none" | null; // звідки снапшот: документи / ручне поле / без статусу
  // порізка місяця на сегменти (різні умови в різні періоди): батько — суми,
  // сегмент — повноцінний рядок (свої до виплати/konto/готівка + частки відрахувань)
  segments?: Seg[];
};
type Seg = Row & { from: string | null; to: string | null; label: string | null };
// кольори сегментів по порядку (Tailwind бачить лише буквальні класи)
const SEG_COLORS = [
  // bgName — липка клітинка імені: фон МУСИТЬ бути суцільним (без /alpha),
  // інакше при горизонтальному скролі крізь неї просвічує текст колонок
  { border: "border-violet-400", bg: "bg-violet-50/40", bgHover: "hover:bg-violet-50/70", bgName: "bg-violet-50", chip: "bg-violet-100 text-violet-700" },
  { border: "border-sky-400", bg: "bg-sky-50/40", bgHover: "hover:bg-sky-50/70", bgName: "bg-sky-50", chip: "bg-sky-100 text-sky-700" },
  { border: "border-teal-400", bg: "bg-teal-50/40", bgHover: "hover:bg-teal-50/70", bgName: "bg-teal-50", chip: "bg-teal-100 text-teal-700" },
  { border: "border-rose-400", bg: "bg-rose-50/40", bgHover: "hover:bg-rose-50/70", bgName: "bg-rose-50", chip: "bg-rose-100 text-rose-700" },
];
const segColor = (i: number) => SEG_COLORS[i % SEG_COLORS.length]!;
// на порізаному батькові ці поля рахуються З сегментів — сервер відхиляє правку
// (409), тож клітинки показуємо read-only, як при затвердженні
const SEG_PARENT_RO = new Set(["hours", "rateNetto", "rateBrutto", "doWyplaty", "brutto", "hoursDeclared", "ksiegNetto", "ksiegBrutto", "konto", "gotowka"]);
const cellIsSegLocked = (r: Row, key: string) => (r.segments?.length ?? 0) > 0 && SEG_PARENT_RO.has(key);
const cellLockTitle = (r: Row, key: string, t: (s: string) => string) =>
  cellIsSegLocked(r, key) ? t("Рядок порізаний на сегменти — це поле рахується з них (розкрий 🧩)") : undefined;
// ключі поза каталогом (приїхали з даних імпорту) сервер не редагує — read-only
const hrEditableKey = (key: string) => key === "extras.zusStatus" || HR_LABEL[key.slice(3)] !== undefined;
type Check = { city: string; factoryLabel: string; metric: string; ours: number | null; sheetSuma: number | null; summaryTab: number | null; ok: boolean };
type TabMeta = { city: string; factoryLabel: string; colOrder: string[]; info: { stawkaEurocash?: (string | number)[][] } };
type Lock = { city: string; factoryLabel: string }; // factoryLabel "" = усе місто
// знімок «Очистити вкладку» (журнал svodni_clears) — без тіла рядків, лише мета
type ClearSnap = { id: number; city: string; factoryLabel: string; rowCount: number; reason: "clear" | "restore_replace"; clearedAt: string; clearedByName: string | null; restoredAt: string | null; preview: string[]; released: number };
// ревʼю при розблокуванні: зміни профілів, зроблені поки область була затверджена
type PendingChange = {
  id: number; workerId: number; workerName: string; field: string;
  oldValue: string | null; newValue: string | null; effectiveDate: string;
  createdAt: string; adminName: string | null; propagatable: boolean; items?: ImpactItem[]; factoryName?: string | null;
};
// незняті штрафи (пропуски + реєстр /penalties), що цілять у рядки області —
// поки вона була затверджена, перенесення їх пропускало; пропуски згруповані
// по людині+цільовому рядку (один рядок ревʼю на людину, не по рядку на дату)
type PendingKara = {
  absences: { workerId: number; workerName: string | null; dates: string[]; sourceFactories: string[]; targetFactoryLabel: string; entryIds: number[]; amount: number }[];
  penalties: { id: number; workerId: number; workerName: string | null; sourceFactory: string | null; targetFactoryLabel: string; amount: number; note: string | null }[];
  unrowed: { workerName: string | null; kind: "absence" | "penalty"; factory: string | null; count: number; amount: number }[];
};
type LockPending = { lockedAt: string; changes: PendingChange[]; hidden: number; pendingKara: PendingKara };
type ApplyKaraResp = {
  updated: number; itemsMarked: number; verified: number;
  verifyMismatches: { workerName: string; expected: number | null; actual: number | null }[];
  skippedLocked: number; unmatched: { workerName: string | null; amount: number }[];
};
type CashWarning = { city: string; factoryLabel: string; name: string; gotowka: number };
type Data = { month: string; cities: string[]; rows: Row[]; checks: Check[]; tabMeta?: TabMeta[]; sensitive: boolean; locks: Lock[]; staleLocks?: Lock[]; cashWarnings?: CashWarning[]; ksiegMin?: { netto: number; brutto: number } };
type Unmatched = { rawName: string; city: string; factories: string[]; months: string[]; candidates: { id: number; name: string }[] };

// колонки відкритого шару: [поле, заголовок]
const OPEN_COLS: [keyof Row & string, string][] = [
  ["hoursNotified", "Год. повід."], ["hours", "Години"],
  ["rateBrutto", "Ставка бр."], ["rateNetto", "Ставка нет."], ["premia", "Премія"],
  ["zaliczka", "Zaliczka"], ["zaliczkaBd", "Zaliczka BD"], ["hostel", "Hostel"],
  ["odziez", "Odzież"], ["dojazd", "Dojazd"], ["kara", "Kara"], ["komornik", "Komornik"],
  ["kaucja", "Kaucja"], ["potracenia", "Potrącenia"], ["doWyplaty", "До виплати"], ["brutto", "Brutto"],
];
const SENS_COLS: [keyof Row & string, string][] = [
  ["hoursDeclared", "Год. księg."], ["ksiegBrutto", "Księg. brutto"], ["ksiegNetto", "Księg. netto (конто)"], ["gotowka", "Готівка"],
];
// кадрові текстові колонки (hr.*) + ZUS-статус (extras.zusStatus): базовий набір
// показується завжди, решта (Stanowisko, Linia, Nr osobowy…) — коли є дані в місті
const HR_COLS: [string, string][] = [
  ["extras.zusStatus", "Księgowość (статус)"],
  ["hr.zaswiadczenieDo", "Zaświadczenie до"],
  ["hr.zaswiadczenieWystawione", "Zaśw. виставлено"],
  ["hr.wniosekZaliczki", "Wniosek zaliczki"],
  ["hr.dataUrodzenia", "Дата народження"],
];
const HR_LABEL: Record<string, string> = {
  zusStatus: "Księgowość (статус)", zaswiadczenieDo: "Zaświadczenie до",
  zaswiadczenieWystawione: "Zaśw. виставлено", wniosekZaliczki: "Wniosek zaliczki",
  dataUrodzenia: "Дата народження", nrOsobowy: "Nr osobowy", stanowisko: "Stanowisko",
  linia: "Linia", szkolenie: "Szkolenie", oddzial: "Oddział", firma: "Firma",
  status: "Status", umowaOd: "Umowa od", umowaDo: "Umowa do",
  dataStart: "Початок роботи", dataLiczymy: "Дата відліку", dataWypowiedzenia: "Wypowiedzenie",
  dniOdpracowane: "Дні відпрац.", koniecStudiow: "Кінець студій", uwagi: "Uwagi",
  powOsw: "Pow./Ośw.", hoursText: "Години (текст)", kontoNr: "Nr konta",
};
const EXTRA_LABEL: Record<string, string> = {
  nocneH: "Нічні [год]", doplataNocna: "Допл. нічні", oplataKierowcy: "Оплата водія",
  doplataEs: "Dopłata ES", badania: "Badania", nakladki: "Nakładki", zwrotKosztow: "Zwrot kosztów",
  kartaPobytu: "Karta pobytu", karaKlient: "Кара клієнта", karaEs: "Кара ES",
  zadluzenie: "Заборгованість", migawka: "Migawka", dokumenty: "Dokumenty", workListHours: "Work List [год]",
  premiaBase: "Premia (кол.)", premiaAgram: "Premia Agram", premiaEs: "Premia ES",
  ksiegHours: "Godzin faktycznie", kontoH: "Конто [год]", gotowkaH: "Готівка [год]",
  godzFaktBlock: "Год. факт (księg.)", zaliczkaBlock: "Zaliczka (księg.)",
};
// не в каталозі вводу: блокові/дзеркальні (ksiegHours, kontoH…) і мертві
// (оплата водія, badania, nakładki…) — показуються ЛИШЕ коли приїхали з даними
const CATALOG_HIDDEN = new Set([
  "ksiegHours", "kontoH", "gotowkaH", "godzFaktBlock", "zaliczkaBlock", "workListHours",
  "oplataKierowcy", "badania", "nakladki", "zadluzenie", "dokumenty", "zwrotKosztow",
]);
const EXTRA_ORDER = Object.keys(EXTRA_LABEL).filter(k => !CATALOG_HIDDEN.has(k));
// «Разом» виплатних колонок: мінусовий рядок — борг людини (переноситься в
// наступний місяць), суму до виплати/готівки/конто не зменшує
const SUM_POS_ONLY = new Set(["doWyplaty", "gotowka", "konto", "ksiegNetto"]);

// кольорове кодування колонок за змістом: години — блакитні, ставки — фіолетові,
// нарахування — зелені, утримання — помаранчеві («До виплати» і księgowe мають
// власні червоний/бурштиновий). Класи буквальні — Tailwind v4 не бачить динамічних.
const TINT = {
  sky: { th: "bg-sky-100/70 text-sky-800", td: "bg-sky-50/50" },
  violet: { th: "bg-violet-100/60 text-violet-800", td: "bg-violet-50/40" },
  emerald: { th: "bg-emerald-100/60 text-emerald-800", td: "bg-emerald-50/40" },
  orange: { th: "bg-orange-100/60 text-orange-800", td: "bg-orange-50/40" },
} as const;
const COL_TINT: Record<string, keyof typeof TINT> = {
  hoursNotified: "sky", hours: "sky", "extras.nocneH": "sky", "extras.workListHours": "sky", "extras.ksiegHours": "sky",
  rateBrutto: "violet", rateNetto: "violet",
  premia: "emerald", brutto: "emerald", "extras.premiaBase": "emerald", "extras.premiaAgram": "emerald",
  "extras.premiaEs": "emerald", "extras.doplataNocna": "emerald", "extras.doplataEs": "emerald", "extras.zwrotKosztow": "emerald",
  zaliczka: "orange", zaliczkaBd: "orange", hostel: "orange", odziez: "orange", dojazd: "orange",
  kara: "orange", komornik: "orange", kaucja: "orange", potracenia: "orange",
  "extras.karaKlient": "orange", "extras.karaEs": "orange", "extras.zadluzenie": "orange",
  "extras.badania": "orange", "extras.nakladki": "orange", "extras.migawka": "orange",
  "extras.kartaPobytu": "orange", "extras.oplataKierowcy": "orange", "extras.dokumenty": "orange",
};
// «не оформлений» (без форми легалізації і не студент — дзеркало бейджа «?») і
// «не поданий» (oczekuje — чекає дозвіл): підсвічуються червоним — на них треба реагувати
const isUnlegalized = (r: { legalStatus?: string | null; isStudent?: boolean | null }) =>
  (!r.legalStatus && !r.isStudent) || r.legalStatus === "oczekuje";
const extraLabel = (k: string) => EXTRA_LABEL[k] ?? k;
const EXTRA_STUDENTS = "Додаткові студенти";
const OFFICE_CITY = "Офіс"; // віртуальна вкладка поряд із містами
const TOTAL_CITY = "Підсумок"; // віртуальна вкладка: підсумок по всьому місяцю
const OFFICE_RE = /^OFFICE|^ОФИС|^ОФІС|^OFIS/i;
const isSpecial = (label: string) => OFFICE_RE.test(label) || label === EXTRA_STUDENTS;
// Фірма з назви вкладки — для міток, що самі несуть фірму (мульти-контрактні
// «ANDROS KLINEX»/«ANDROS EURO SUPORT», офісні «OFFICE ES OUTSOURCING»);
// «OUTS» перевіряємо першим, бо в назві поруч стоїть і «ES»
const labelFirm = (label: string): string | null =>
  /OUTS/i.test(label) ? "ESO" : /KLINEX/i.test(label) ? "Klinex" : /EURO ?SUP|(^|\s)ES(\s|$)/i.test(label) ? "ES" : null;
const fmt = (v: unknown) => typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : "";
// перенесений борг (мінусова виплата минулого місяця, extras.debtIn/debtOut):
// підпис колонки-цілі та примітка в тултіпі клітинки
const debtColLabel = (k: string, t: (s: string) => string) =>
  k.startsWith("extras.") ? t(extraLabel(k.slice(7))) : t(new Map<string, string>(OPEN_COLS).get(k) ?? k);
const debtInNote = (r: Row, key: string, t: (s: string, v?: Record<string, unknown>) => string): string | null => {
  const d = (r.extras as any)?.debtIn;
  const v = d?.cols?.[key];
  return typeof v === "number" ? t("у т.ч. борг з {m}: {v} zł", { m: d.from, v: fmt(v) }) : null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const STD_RATIO = 31.4 / 25.35;

// Księgowa пара ставок (дзеркало бекенду): студентська неоподаткована — як є,
// решта — нижча зі ставок (мінімальна пара року, з налаштувань — GET /svodni)
let KSIEG_MIN = { netto: 25.35, brutto: 31.4 };
const untaxedStud = (r: Row) => (r.isStudent || r.legalStatus === "student") && r.rateBrutto != null && r.rateNetto != null && r.rateBrutto <= r.rateNetto + 0.001;
// «Усе на конто цього місяця» — позначка рядка (кнопка сводної; бекенд кладе її в
// extras.kontoAll і віддає лише закритому шару). Кнопка — тим, у кого є і конто, і готівка.
type KontoAllMark = { by?: string; at?: string };
const kontoAllOf = (r: Row): KontoAllMark | null => {
  const v = (r.extras as Record<string, unknown>).kontoAll;
  return v && typeof v === "object" ? (v as KontoAllMark) : v === true ? {} : null;
};
const kontoOf = (r: Row) => r.konto ?? r.ksiegNetto ?? 0;
const canKontoAll = (r: Row) => !kontoAllOf(r) && !r.segments?.length
  && (r.doWyplaty ?? 0) > 0 && kontoOf(r) > 0.005 && (r.gotowka ?? 0) > 0.005;
const kontoMarkTitle = (m: KontoAllMark, t: (s: string) => string) =>
  `${t("Усе на конто цього місяця — вручну")}${[m.by, m.at].filter(Boolean).length ? ` (${[m.by, m.at].filter(Boolean).join(", ")})` : ""}`;
const ksiegRate = (r: Row) => untaxedStud(r) ? r.rateNetto! : Math.min(r.rateNetto ?? KSIEG_MIN.netto, KSIEG_MIN.netto);
const ksiegRateBr = (r: Row) => untaxedStud(r) ? r.rateBrutto! : Math.min(r.rateBrutto ?? KSIEG_MIN.brutto, KSIEG_MIN.brutto);

// Формула клітинки з реальними числами («як в екселі») — показується в тултіпі.
// Дзеркалить перерахунок бекенду: computePayout / computeKsiegHours / applyLegalDefaults.
function cellFormula(r: Row, key: string, t: (s: string) => string): string | null {
  const ex = (k: string) => (typeof r.extras[k] === "number" ? (r.extras[k] as number) : 0);
  const f = (v: number | null | undefined) => fmt(r2(v ?? 0));
  const studentDo26 = !!r.isStudent && !!r.under26;
  const oczekuje = r.legalStatus === "oczekuje";
  const pref = r.payoutPref;
  const prefText = pref
    ? pref.kind === "all_konto" ? t("Побажання працівника: все на конто")
      : pref.kind === "hours" ? `${t("Побажання працівника")}: ${fmt(pref.value ?? 0)} ${t("год")} ${t("на конто")}`
      : `${t("Побажання працівника")}: ${fmt(pref.value ?? 0)} zł ${t("на конто")}`
    : null;
  // сума з компонентів: [лейбл, значення, знак]; нульові пропускаються
  const build = (parts: [string, number | null | undefined, 1 | -1][], total: number | null | undefined) => {
    const used = parts.filter(([, v]) => v != null && v !== 0);
    if (!used.length || total == null) return null;
    return used.map(([l, v, s], i) => `${i === 0 ? (s < 0 ? "−" : "") : s > 0 ? " + " : " − "}${l} ${f(Math.abs(v!))}`).join("") + ` = ${f(total)}`;
  };
  // «усе на конто» кнопкою сводної: вся виплата на конто, години — конто ÷ księg. ставка
  const mark = kontoAllOf(r);
  if (mark && (key === "hoursDeclared" || key === "ksiegNetto" || key === "konto" || key === "gotowka")) {
    const head = kontoMarkTitle(mark, t);
    if (key === "gotowka") return `${head}: ${t("готівки немає")} = ${f(r.gotowka)}`;
    if (key === "hoursDeclared") return untaxedStud(r)
      ? `${head}: ${t("книжкові години — не більше відпрацьованих")} = ${f(r.hoursDeclared)}`
      : `${head}: ${t("Конто")} ${f(r.ksiegNetto)} ÷ ${t("Ставка нет.")} ${f(ksiegRate(r))} = ${f(r.hoursDeclared)} (${t("відпрацьовано")} ${f(r.hours)})`;
    // Лодзь: Dopłata ES іде поверх «до виплати» — на конто разом із нею
    const top = r.city === "Лодзь" && ex("doplataEs") ? ` + Dopłata ES ${f(ex("doplataEs"))}` : "";
    return `${head}: ${t("уся сума «До виплати»")} ${f(r.doWyplaty)}${top} = ${f(key === "konto" ? r.konto : r.ksiegNetto)}`;
  }
  switch (key) {
    case "doWyplaty": {
      if (r.city === "Лодзь") return build([
        [`${t("Години")} ${f(r.hours)} × ${t("Ставка нет.")}`, (r.hours ?? 0) * (r.rateNetto ?? 0), 1],
        ["Migawka", ex("migawka"), 1], [t("Премія"), r.premia, 1],
        [t("Dojazd (доплата)"), r.dojazd, 1], // у Лодзі доїзд ДОПЛАЧУЮТЬ
        ["Zaliczka", r.zaliczka, -1], ["Potrącenia", r.potracenia, -1], ["Hostel", r.hostel, -1],
        ["Odzież", r.odziez, -1], ["Dokumenty", ex("dokumenty"), -1],
      ], r.doWyplaty);
      return build([
        [`${t("Години")} ${f(r.hours)} × ${t("Ставка нет.")}`, (r.hours ?? 0) * (r.rateNetto ?? 0), 1],
        [`${t("Нічні [год]")} ${f(ex("nocneH"))} × ${t("Допл. нічні")}`, ex("nocneH") * ex("doplataNocna"), 1],
        [`Premia ES ${f(ex("premiaEs"))}/${t("год")} × ${f(r.hours)}`, ex("premiaEs") * (r.hours ?? 0), 1],
        [t("Премія"), r.premia, 1], [t("Оплата водія"), ex("oplataKierowcy"), 1],
        ["Dopłata ES", ex("doplataEs"), 1], ["Zwrot kosztów", ex("zwrotKosztow"), 1],
        ["Zaliczka", r.zaliczka, -1], ["Zaliczka BD", r.zaliczkaBd, -1], ["Hostel", r.hostel, -1],
        ["Odzież", r.odziez, -1], ["Dojazd", r.dojazd, -1], ["Kara", r.kara, -1],
        ["Komornik", r.komornik, -1], ["Kaucja", r.kaucja, -1], [t("Potrącenia"), r.potracenia, -1],
        ["Badania", ex("badania"), -1], ["Karta pobytu", ex("kartaPobytu"), -1],
        [t("Кара клієнта"), ex("karaKlient"), -1], [t("Кара ES"), ex("karaEs"), -1],
        [t("Заборгованість"), ex("zadluzenie"), -1],
      ], r.doWyplaty);
    }
    case "brutto":
      if (/SUSHI/i.test(r.factoryLabel)) return `Godzin fakt ${f(ex("ksiegHours"))} × 30,5 = ${f(r.brutto)}`;
      if (r.hours != null && r.rateBrutto != null && r.brutto != null)
        return `${t("Години")} ${f(r.hours)} × ${t("Ставка бр.")} ${f(r.rateBrutto)} = ${f(r.brutto)}`;
      return null;
    case "premia": {
      const parts = ["premiaBase", "premiaAgram", "premiaEs"].filter(k => ex(k));
      if (parts.length < 2) return null;
      return parts.map(k => `${extraLabel(k)} ${f(ex(k))}`).join(" + ") + ` = ${f(r.premia)}`;
    }
    case "hoursDeclared": {
      // правило фабрики «усе на конто» (або ручна правка księgowości): години понад відпрацьовані
      if (!untaxedStud(r) && r.hoursDeclared != null && r.hours != null && r.hoursDeclared > r.hours + 0.01 && r.ksiegNetto != null)
        return `${t("Усе на конто: книжкові години більші за відпрацьовані")}: ${t("Конто")} ${f(r.ksiegNetto)} ÷ ${t("Ставка нет.")} ${f(ksiegRate(r))} = ${f(r.hoursDeclared)} (${t("відпрацьовано")} ${f(r.hours)})`;
      if (prefText) return `${prefText}; ${t("книжкові години — не більше відпрацьованих")} = ${f(r.hoursDeclared)}`;
      if (studentDo26) return `${t("Студент до 26: усі години офіційні")} = ${f(r.hoursDeclared)}`;
      if (r.hoursNotified != null && r.hoursNotified > 0 && r.hours != null && r.hoursDeclared != null)
        return `${t("Офіційно — години oświadczenia, але не більше відпрацьованих")}: min(${f(r.hoursNotified)}, ${f(r.hours)}) = ${f(r.hoursDeclared)}`;
      if (oczekuje || !r.legalStatus) return `${t("Не оформлений: офіційних годин немає")} = 0`;
      return `${t(LEGAL_LABEL[r.legalStatus as LegalStatus] ?? "Оформлений")} ${t("без год. oświadczenia: усі години офіційні")} = ${f(r.hoursDeclared)}`;
    }
    case "ksiegNetto":
      if (prefText) return `${prefText} = ${f(r.ksiegNetto)}`;
      if (studentDo26) return `${t("Студент до 26: усе «До виплати» йде на конто")} = ${f(r.ksiegNetto)}`;
      if (r.hoursDeclared != null && r.hoursNotified != null && r.hoursNotified > 0 && r.rateNetto != null && r.ksiegNetto != null)
        return `${t("Год. księg.")} ${f(r.hoursDeclared)} × ${t("Ставка нет.")} ${f(ksiegRate(r))} = ${f(r.ksiegNetto)}`;
      if (oczekuje || !r.legalStatus) return `${t("Не оформлений: все готівкою")} → 0`;
      return `${t(LEGAL_LABEL[r.legalStatus as LegalStatus] ?? "Оформлений")}: ${t("усе «До виплати» на конто")} = ${f(r.ksiegNetto)}`;
    case "ksiegBrutto": {
      if (studentDo26) return `${t("Студент: без податків (brutto = netto)")} = ${f(r.ksiegBrutto)}`;
      if (oczekuje || !r.legalStatus) return `${t("Не оформлений: все готівкою")} → 0`;
      if (r.ksiegNetto != null && r.rateNetto != null && r.rateBrutto != null && r.ksiegBrutto != null) {
        return `${t("Конто")} ${f(r.ksiegNetto)} ÷ ${t("Ставка нет.")} ${f(ksiegRate(r))} × ${t("Ставка бр.")} ${f(ksiegRateBr(r))} = ${f(r.ksiegBrutto)}`;
      }
      return null;
    }
    case "konto":
      return r.konto != null ? `= ${t("Księg. netto (конто)")} ${f(r.konto)}` : null;
    case "gotowka":
      if (prefText) return untaxedStud(r)
        ? `${prefText}; ${t("решта готівкою")} = ${f(r.gotowka)}`
        : `${prefText}; ${t("конто — не більше відпрацьованих год × księg. нетто")} ${f(r.hours)} × ${f(ksiegRate(r))}; ${t("решта готівкою")} = ${f(r.gotowka)}`;
      if (studentDo26) return `${t("Студент до 26: усе на конто, готівки немає")} = 0`;
      if (r.hoursNotified != null && r.hoursNotified > 0 && r.gotowka != null && r.doWyplaty != null && r.ksiegNetto != null)
        return `${t("До виплати")} ${f(r.doWyplaty)} − ${t("Księg. netto (конто)")} ${f(r.ksiegNetto)}${ex("doplataEs") ? ` + Dopłata ES ${f(ex("doplataEs"))}` : ""} = ${f(r.gotowka)}`;
      if (oczekuje || !r.legalStatus) return `${t("Не оформлений: усе «До виплати» готівкою")} = ${f(r.gotowka)}`;
      return `${t(LEGAL_LABEL[r.legalStatus as LegalStatus] ?? "Оформлений")}: ${t("усе на конто, готівки немає")} = 0`;
    default:
      return null;
  }
}

// остання позиція на сторінці (місяць/місто/фабрика) — переживає перехід у
// профіль працівника, оновлення сторінки і нові вкладки браузера (localStorage)
const readNav = (): { m?: string; c?: string; f?: string } => {
  try { return JSON.parse(localStorage.getItem("svodni.nav") ?? "{}"); } catch { return {}; }
};

export default function Svodni() {
  const t = useT();
  const me = useMe();
  const qc = useQueryClient();
  const [month, setMonth] = useState<string>(() => readNav().m ?? "");
  const [city, setCity] = useState<string>(() => readNav().c ?? "");
  const [factory, setFactory] = useState<string>(() => readNav().f ?? "");
  const [showLinks, setShowLinks] = useState(false);
  const [showCols, setShowCols] = useState(false);
  const [search, setSearch] = useState("");
  const [legalFilter, setLegalFilter] = useState("");
  const [excelOpen, setExcelOpen] = useState(false);
  const [clearsOpen, setClearsOpen] = useState(false);
  const [gratyfikantOpen, setGratyfikantOpen] = useState(false);
  // «Без порожніх колонок» — типово УВІМКНЕНО (показуємо лише стовпчики з даними)
  // Обидва тумблери живуть у admins.web_prefs (зголошення #34, 05.11.2026): раніше — у localStorage,
  // тож на іншому пристрої/браузері скидались. Поки на сервері значення немає — старе з localStorage.
  const writePref = usePrefWriter();
  const [legacyToggles] = useState(() => {
    try { return { empty: localStorage.getItem("svodni.hideEmptyCols") !== "0", ksieg: localStorage.getItem("svodni.hideKsieg") === "1" }; }
    catch { return { empty: true, ksieg: false }; }
  });
  const prefBool = (key: string, fallback: boolean) => { const v = me?.prefs?.[key]; return typeof v === "boolean" ? v : fallback; };
  const hideEmptyCols = prefBool("svodni.hideEmptyCols", legacyToggles.empty);
  const hideKsieg = prefBool("svodni.hideKsieg", legacyToggles.ksieg);
  const toggleEmptyCols = () => writePref("svodni.hideEmptyCols", !hideEmptyCols);
  const toggleKsieg = () => writePref("svodni.hideKsieg", !hideKsieg);
  // видимість колонок: свій набір на кожну пару (місто, фабрика), БЕЗ місяця —
  // налаштована один раз, діє з місяця в місяць; живе в admins.web_prefs
  // (їде за користувачем між браузерами), інші користувачі мають власні

  const { data: monthsData } = useQuery<{ months: string[] }>({ queryKey: ["svodni-months"], queryFn: () => get("/svodni/months") });
  const months = monthsData?.months ?? [];
  // збережений місяць, якого (вже) немає у списку, не показуємо порожнім селектом
  const effMonth = (month && months.includes(month) ? month : months[0]) || "";

  const { data, isFetching } = useQuery<Data>({
    queryKey: ["svodni", effMonth], enabled: !!effMonth,
    queryFn: () => get(`/svodni?month=${effMonth}`),
  });
  // мінімальна пара року для формул-тултіпів (з налаштувань, приходить з API)
  useEffect(() => { if (data?.ksiegMin) KSIEG_MIN = data.ksiegMin; }, [data?.ksiegMin]);
  // Персональний порядок міст (drag-and-drop, admins.web_prefs); «Офіс» і
  // «Підсумок» — приколоті в кінці, не перетягуються
  const [cityOrder, saveCityOrder] = useOrderPref("order.svodni.cities");
  const regularCities = useMemo(() => orderBy((data?.cities ?? []).filter(c => c !== OFFICE_CITY), c => c, cityOrder), [data, cityOrder]);
  const cityDrag = useDragOrder(regularCities, saveCityOrder);
  const cityTabs = useMemo(() => [
    ...regularCities,
    ...(data?.sensitive ? [OFFICE_CITY] : []),
    ...((data?.rows.length ?? 0) > 0 ? [TOTAL_CITY] : []),
  ], [regularCities, data]);
  const effCity = cityTabs.includes(city) ? city : cityTabs[0] ?? "";
  // «Офіс» збирає офісні вкладки всіх міст + додаткових студентів;
  // з міських вкладок вони відповідно прибрані
  const cityRows = useMemo(() => (data?.rows ?? []).filter(r =>
    effCity === TOTAL_CITY ? false :
    effCity === OFFICE_CITY ? isSpecial(r.factoryLabel) : (r.city === effCity && !isSpecial(r.factoryLabel))
  ), [data, effCity]);
  // фабрики міста: з рядків ∪ зі звірок імпорту — порожні вкладки (фабрика без
  // людей цього місяця) теж мають бути видимі з повним набором колонок
  const factories = useMemo(() => {
    if (effCity === TOTAL_CITY) return [];
    const set = new Set(cityRows.map(r => r.factoryLabel));
    if (effCity === OFFICE_CITY) {
      set.add(EXTRA_STUDENTS); // завжди доступна для наповнення
    } else {
      for (const c of (data?.checks ?? [])) {
        if (c.city === effCity && !c.factoryLabel.includes(" + ") && !isSpecial(c.factoryLabel)) set.add(c.factoryLabel);
      }
    }
    const rank = (f: string) => f === EXTRA_STUDENTS ? 2 : cityRows.some(r => r.factoryLabel === f) ? 0 : 1;
    return [...set].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [cityRows, data, effCity]);
  // Персональний порядок фабрик — окремий на кожне місто
  const [facOrder, saveFacOrder] = useOrderPref(`order.svodni.factories.${effCity}`);
  const orderedFactories = useMemo(() => orderBy(factories, f => f, facOrder), [factories, facOrder]);
  const facDrag = useDragOrder(orderedFactories, saveFacOrder);
  const effFactory = factories.includes(factory) ? factory : orderedFactories[0] ?? "";
  useEffect(() => { if (factory && !factories.includes(factory) && orderedFactories.length) setFactory(orderedFactories[0]!); }, [factories]); // eslint-disable-line react-hooks/exhaustive-deps
  // запам'ятати позицію (для повернення зі сторінки профілю і нових вкладок)
  useEffect(() => {
    try { localStorage.setItem("svodni.nav", JSON.stringify({ m: effMonth, c: effCity, f: effFactory })); } catch { /* ignore */ }
  }, [effMonth, effCity, effFactory]);
  // Ctrl/⌘+F на сводній — у власний пошук по імені: нативний пошук браузера
  // рахує збіг, але не прокручує вкладений скрол-контейнер таблиці (людина нижче
  // 70vh лишається невидимою) і не бачить інших вкладок фабрик/міст. Другий
  // Ctrl+F, коли поле вже у фокусі, — віддаємо браузеру. e.code — незалежно від
  // розкладки (кирилична «а» на тій самій клавіші)
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== "KeyF") return;
      if (document.activeElement === searchRef.current) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  // hiddenCols — сховані вручну; shownCols — показані ТОЧКОВО всупереч
  // тумблерам («Без порожніх колонок» / «Księgowe: сховано»): клік по чіпу
  // схованої тумблером колонки показує лише її, не вимикаючи тумблер.
  // Ключ prefs — місто+фабрика: одне значення на всі фабрики міста впиралось би
  // в ліміт 8 000 символів web-prefs (у Любліні 20+ вкладок)
  type ColSets = { hidden: string[]; shown: string[] } | null;
  const [facColSets, saveFacColSets] = useJsonPref<ColSets>(`svodni.cols.${effCity}.${effFactory}`, null);
  // легасі: до 10.2026 набори жили в localStorage з місяцем у ключі — поки
  // користувач не змінив нічого на сервері, беремо звідти (поточний місяць)
  const readLegacy = (kind: "hiddenCols" | "shownCols"): Set<string> => {
    try { return new Set(JSON.parse(localStorage.getItem(`svodni.${kind}.${effMonth}.${effCity}.${effFactory}`) ?? "[]")); }
    catch { return new Set(); }
  };
  // Вкладка без власного набору (нова фабрика, фабрика, якої користувач ще не налаштовував) бере
  // типовий (зголошення #34: директор налаштував те саме на 9 вкладках, а нові знову показували все):
  // останній збережений у цьому місті → те, що сховано в більшості вже налаштованих вкладок міста
  // (щоб запрацювало одразу, без жодного нового збереження) → останній збережений будь-де.
  const cityDefaultKey = `svodni.colsDefault.${effCity}`;
  const inheritedSets = useMemo<ColSets>(() => {
    const prefs = me?.prefs ?? {};
    const asSet = (v: unknown): ColSets => v && typeof v === "object" && Array.isArray((v as any).hidden)
      ? { hidden: (v as any).hidden as string[], shown: Array.isArray((v as any).shown) ? (v as any).shown as string[] : [] } : null;
    const own = asSet(prefs[cityDefaultKey]);
    if (own) return own;
    const prefix = `svodni.cols.${effCity}.`;
    const saved = Object.entries(prefs).filter(([k]) => k.startsWith(prefix)).map(([, v]) => asSet(v)).filter((x): x is NonNullable<ColSets> => !!x);
    if (saved.length) {
      const major = (pick: (x: NonNullable<ColSets>) => string[]) => {
        const n = new Map<string, number>();
        for (const x of saved) for (const k of new Set(pick(x))) n.set(k, (n.get(k) ?? 0) + 1);
        return [...n].filter(([, c]) => c * 2 > saved.length).map(([k]) => k);
      };
      return { hidden: major(x => x.hidden), shown: major(x => x.shown) };
    }
    return asSet(prefs["svodni.colsDefault"]);
  }, [me?.prefs, effCity, cityDefaultKey]);
  const effColSets = facColSets ?? inheritedSets;
  const colSetsInherited = !facColSets && !!inheritedSets;
  const hiddenCols = useMemo<Set<string>>(() => effColSets ? new Set(effColSets.hidden) : readLegacy("hiddenCols"), [effColSets, effMonth, effCity, effFactory]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownCols = useMemo<Set<string>>(() => effColSets ? new Set(effColSets.shown) : readLegacy("shownCols"), [effColSets, effMonth, effCity, effFactory]); // eslint-disable-line react-hooks/exhaustive-deps
  const writeSets = (hidden: Set<string>, shown: Set<string>) => {
    if (!effCity || !effFactory) return;
    const set = { hidden: [...hidden], shown: [...shown] };
    saveFacColSets(set);
    writePref(cityDefaultKey, set);
    writePref("svodni.colsDefault", set);
  };
  // «Як тут — на всі вкладки міста»: поточний набір стає набором кожної вкладки міста й типовим для нових
  const applyColsToCity = () => {
    if (!effCity || !factories.length) return;
    const set = { hidden: [...hiddenCols], shown: [...shownCols] };
    // вкладки цього місяця ∪ вкладки міста, які мають власний набір з інших місяців (набори спільні для всіх
    // місяців — інакше фабрика без рядків цього місяця лишилась би зі старим набором; ревʼю codex)
    const prefix = `svodni.cols.${effCity}.`;
    const keys = new Set([...factories.map(f => prefix + f), ...Object.keys(me?.prefs ?? {}).filter(k => k.startsWith(prefix))]);
    for (const k of keys) writePref(k, set);
    writePref(cityDefaultKey, set);
    toast.success(t("Набір колонок застосовано до вкладок міста: {n}", { n: keys.size }));
  };
  // пошук по імені + фільтр форми легалізації (застосовуються до рядків міста)
  const matchesFilters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (r: Row) => {
      // і по Nr osobowy фабрики (з файла чи ключів фабрики) — імена пишуть по-різному (зголошення #78)
      if (q && ![r.workerName, r.rawName, r.hr?.nrOsobowy].some(v => v != null && String(v).toLowerCase().includes(q))) return false;
      if (legalFilter === "none") return r.legalStatus == null;
      if (legalFilter && r.legalStatus !== legalFilter) return false;
      return true;
    };
  }, [search, legalFilter]);
  const filterActive = !!search.trim() || !!legalFilter;
  const rows = useMemo(() => cityRows.filter(r => r.factoryLabel === effFactory).filter(matchesFilters), [cityRows, effFactory, matchesFilters]);
  // локи затвердження: місто цілком або конкретна фабрика
  const locks = data?.locks ?? [];
  const isCityLocked = (c: string) => locks.some(l => l.city === c && l.factoryLabel === "");
  const isFactoryLocked = (c: string, f: string) => isCityLocked(c) || locks.some(l => l.city === c && l.factoryLabel === f);
  const lockToggle = useMutation({
    mutationFn: (v: { city: string; factoryLabel: string; applyChangeIds?: number[] }) =>
      post<{ locked: boolean; applied?: number }>("/svodni/lock", { month: effMonth, ...v }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["svodni"] });
      setUnlockReview(null);
      toast.success(r.locked ? t("Затверджено 🔒")
        : r.applied ? t("Розблоковано; застосовано змін до рядків: {n}", { n: r.applied }) : t("Розблоковано"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  // Розблокування — двоетапне: спершу питаємо, чи були зміни профілів під локом
  // (журнал worker_changes після lockedAt) і чи є незняті штрафи, що цілять у
  // рядки області. Якщо є — модалка ревʼю: зміни/штрафи можна прийняти або ні.
  const [unlockReview, setUnlockReview] = useState<{ city: string; factoryLabel: string; data: LockPending } | null>(null);
  const fetchPending = useMutation({
    mutationFn: (v: { city: string; factoryLabel: string }) =>
      post<LockPending>("/svodni/lock-pending", { month: effMonth, ...v }),
    onSuccess: (r, v) => {
      const k = r.pendingKara;
      const anyKara = k.absences.length || k.penalties.length || k.unrowed.length;
      if (!r.changes.length && !r.hidden && !anyKara) lockToggle.mutate(v); // нічого не мінялось — розблокувати одразу
      else setUnlockReview({ ...v, data: r });
    },
    onError: (e: any) => toast.error(e.message),
  });
  // Розлок із модалки ревʼю: unlock (+прийняті зміни профілів), потім прийняті
  // штрафи переносяться в Kara тими ж apply-ендпойнтами, що й кнопки на
  // /absences та /penalties. Якщо перенос упав після розлоку — штрафи лишились
  // у «до зняття», їх видно на тих сторінках (нічого не губиться).
  const unlockApply = useMutation({
    mutationFn: async (v: { city: string; factoryLabel: string; applyChangeIds: number[]; karaEntryIds: number[]; karaPenaltyIds: number[] }) => {
      const unlock = await post<{ locked: boolean; applied?: number }>("/svodni/lock",
        { month: effMonth, city: v.city, factoryLabel: v.factoryLabel, applyChangeIds: v.applyChangeIds });
      const kara: ApplyKaraResp[] = [];
      if (v.karaEntryIds.length) kara.push(await post<ApplyKaraResp>("/svodni/apply-absence-deductions", { month: effMonth, entryIds: v.karaEntryIds }));
      if (v.karaPenaltyIds.length) kara.push(await post<ApplyKaraResp>("/svodni/apply-penalty-deductions", { month: effMonth, ids: v.karaPenaltyIds }));
      return { unlock, kara };
    },
    onSuccess: ({ unlock, kara }) => {
      qc.invalidateQueries({ queryKey: ["svodni"] });
      setUnlockReview(null);
      toast.success(unlock.applied ? t("Розблоковано; застосовано змін до рядків: {n}", { n: unlock.applied }) : t("Розблоковано"));
      const sum = (f: (d: ApplyKaraResp) => number) => kara.reduce((a, d) => a + f(d), 0);
      if (kara.length) {
        const parts = [`${t("оновлено рядків")}: ${sum(d => d.updated)}`, `${t("позицій знято")}: ${sum(d => d.itemsMarked)}`,
          `${t("звірено")}: ${sum(d => d.verified - d.verifyMismatches.length)}/${sum(d => d.verified)} ✓`];
        if (sum(d => d.skippedLocked)) parts.push(`${t("пропущено затверджених")}: ${sum(d => d.skippedLocked)}`);
        toast.success(t("Перенесено до сводної"), { description: parts.join(", ") });
        const mismatches = kara.flatMap(d => d.verifyMismatches);
        if (mismatches.length) {
          toast.error(`${t("Самозвірка не зійшлася")}: ${mismatches.length}`, {
            description: mismatches.slice(0, 6).map(m => `${m.workerName}: ${m.expected ?? 0} ≠ ${m.actual ?? 0}`).join(", "), duration: 15000,
          });
        }
        const unmatched = kara.flatMap(d => d.unmatched);
        if (unmatched.length) {
          toast.warning(`${t("Без рядка сводної")}: ${unmatched.length}`, {
            description: unmatched.slice(0, 6).map(u => u.workerName ?? "—").join(", ") + (unmatched.length > 6 ? "…" : ""), duration: 12000,
          });
        }
      }
    },
    onError: (e: any) => { toast.error(e.message); qc.invalidateQueries({ queryKey: ["svodni"] }); },
  });
  const lockBusy = lockToggle.isPending || fetchPending.isPending || unlockApply.isPending;
  // журнал очищень вкладок місяця (усі міста): кнопка «Історія очищень» видна,
  // коли є хоч один знімок — очищена вкладка зникає зі списку вкладок, тож
  // відновлення живе на рівні місяця, не вкладки
  const clears = useQuery({
    queryKey: ["svodni-clears", effMonth],
    queryFn: () => get<ClearSnap[]>(`/svodni/clears?month=${effMonth}`),
    enabled: !!effMonth,
  });
  const smartToggleLock = (city: string, factoryLabel: string, locked: boolean) =>
    locked ? fetchPending.mutate({ city, factoryLabel }) : lockToggle.mutate({ city, factoryLabel });
  const checks = useMemo(() => (data?.checks ?? []).filter(c => c.factoryLabel.split(" + ").includes(effFactory)), [data, effFactory]);
  // extras-колонки міста: каталожні (для ручного вводу — нічні, migawka, кари…)
  // ЗАВЖДИ доступні, навіть порожні (тумблер «Без порожніх колонок» їх ховає);
  // плюс усі числові ключі з даних (фабричні нюанси на кшталт Sushi)
  const cityExtraKeys = useMemo(() => {
    const SENSITIVE = new Set(["kontoH", "gotowkaH", "doplataEs", "godzFaktBlock", "zaliczkaBlock"]);
    const keys = new Set<string>(EXTRA_ORDER.filter(k => data?.sensitive || !SENSITIVE.has(k)));
    // blockOnly і facBonus (вшитий бонус ставки — службове поле розкладу) — не колонки
    for (const r of cityRows) for (const [k, v] of Object.entries(r.extras)) {
      if (typeof v === "number" && k !== "blockOnly" && k !== "facBonus") keys.add(k);
    }
    const idx = (k: string) => { const i = EXTRA_ORDER.indexOf(k); return i < 0 ? EXTRA_ORDER.length : i; };
    return [...keys].sort((a, b) => idx(a) - idx(b) || a.localeCompare(b));
  }, [cityRows, data?.sensitive]);
  // кадрові колонки: базовий набір + усі hr-ключі, що є в даних міста
  const cityHrCols = useMemo(() => {
    const cols = new Map<string, string>(HR_COLS);
    const order = Object.keys(HR_LABEL);
    const found = new Set<string>();
    for (const r of cityRows) for (const k of Object.keys(r.hr)) if (r.hr[k]) found.add(k);
    const dynamic = [...found].filter(k => !cols.has(`hr.${k}`))
      .sort((a, b) => (order.indexOf(a) + 1 || order.length + 1) - (order.indexOf(b) + 1 || order.length + 1) || a.localeCompare(b));
    for (const k of dynamic) cols.set(`hr.${k}`, HR_LABEL[k] ?? k);
    return [...cols.entries()] as [string, string][];
  }, [cityRows]);
  const allColumns: [string, string][] = useMemo(() => [
    ...OPEN_COLS as [string, string][],
    ...cityExtraKeys.map(k => [`extras.${k}`, extraLabel(k)] as [string, string]),
    ...cityHrCols,
    ...(data?.sensitive ? SENS_COLS as [string, string][] : []),
  ], [cityExtraKeys, cityHrCols, data?.sensitive]);
  // порожність рахуємо по ВСІХ рядках фабрики (без пошуку/фільтрів) — інакше
  // колонки «стрибають» під час набору в пошуку
  const factoryAllRows = useMemo(() => cityRows.filter(r => r.factoryLabel === effFactory), [cityRows, effFactory]);
  const colHasVal = (k: string) => factoryAllRows.some(r =>
    k.startsWith("extras.") ? r.extras[k.slice(7)] != null :
    k.startsWith("hr.") ? !!r.hr[k.slice(3)] :
    (r as any)[k] != null);
  // «тумблер її ховає» — без урахування точкових винятків (shownCols)
  const emptyByToggle = (k: string) => hideEmptyCols && factoryAllRows.length > 0 && !colHasVal(k);
  const ksiegByToggle = (k: string) => hideKsieg && SENS_COLS.some(([s]) => s === k);
  // підсумкова видимість (єдине місце, ним же живе таблиця): не схована
  // вручну І (показана точково АБО тумблери її не ховають)
  const visible = useMemo(() => {
    const v = new Set<string>();
    for (const [k] of allColumns) {
      if (hiddenCols.has(k)) continue;
      if (!shownCols.has(k) && (emptyByToggle(k) || ksiegByToggle(k))) continue;
      v.add(k);
    }
    return v;
  }, [allColumns, hiddenCols, shownCols, hideEmptyCols, hideKsieg, factoryAllRows]); // eslint-disable-line react-hooks/exhaustive-deps
  // клік по чіпу/хрестику заголовка: видима → сховати вручну; схована →
  // показати (точково, якщо її ховає тумблер) — тумблери не чіпаємо, тож
  // решта схованих ними колонок лишається схованою
  const toggleCol = (k: string) => {
    const hidden = new Set(hiddenCols), shown = new Set(shownCols);
    if (visible.has(k)) { hidden.add(k); shown.delete(k); }
    else {
      hidden.delete(k);
      if (emptyByToggle(k) || ksiegByToggle(k)) shown.add(k);
    }
    writeSets(hidden, shown);
  };
  // стани чіпів панелі «Колонки»: жовтий = схована тумблером (без винятку)
  const emptyHiddenCol = (k: string) => emptyByToggle(k) && !shownCols.has(k);
  const ksiegHiddenCol = (k: string) => ksiegByToggle(k) && !shownCols.has(k);
  const hiddenCount = allColumns.filter(([k]) => hiddenCols.has(k)).length; // успадкований набір може містити колонки інших вкладок
  const autoHiddenCount = allColumns.filter(([k]) => !hiddenCols.has(k) && (emptyHiddenCol(k) || ksiegHiddenCol(k))).length;
  const showAllCols = () => {
    writeSets(new Set(), new Set());
    if (hideEmptyCols) toggleEmptyCols();
    if (hideKsieg) toggleKsieg();
  };

  const sync = useMutation({
    mutationFn: (onlyCity?: string) => post("/svodni/sync", { months: [effMonth], ...(onlyCity ? { city: onlyCity } : {}) }),
    onSuccess: (_r, onlyCity) => { qc.invalidateQueries({ queryKey: ["svodni"] }); qc.invalidateQueries({ queryKey: ["svodni-unmatched"] }); toast.success(onlyCity ? t("Синхронізовано з Google: {city}", { city: t(onlyCity) }) : t("Синхронізовано з Google")); },
    onError: (e: any) => toast.error(e.message),
  });
  const rematch = useMutation({
    mutationFn: () => post<{ linked: number }>("/svodni/rematch", {}),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["svodni"] }); qc.invalidateQueries({ queryKey: ["svodni-unmatched"] }); toast.success(t("Підвʼязано рядків: {n}", { n: r.linked })); },
    onError: (e: any) => toast.error(e.message),
  });
  const applyRates = useMutation({
    mutationFn: () => post<{ updated: number }>("/svodni/apply-rates", { month: effMonth }),
    onSuccess: (r) => toast.success(t("Оновлено працівників: {n}", { n: r.updated })),
    onError: (e: any) => toast.error(e.message),
  });

  // маркери на вкладки фабрик: розбіжності/ручні правки; при активному фільтрі
  // лічильник показує кількість збігів
  const factoryFlags = useMemo(() => {
    const m = new Map<string, { count: number; mismatch: boolean; manual: boolean; firm: string | null }>();
    for (const f of factories) {
      const fr = cityRows.filter(r => r.factoryLabel === f);
      const cnt = filterActive ? fr.filter(matchesFilters).length : fr.length;
      // мульти-контрактна вкладка (кілька фірм у рядках) — без фірмового бейджа
      const rowFirms = new Set(fr.map(r => r.firm).filter(Boolean));
      m.set(f, { count: cnt, mismatch: fr.some(r => r.mismatch), manual: fr.some(r => r.manual), firm: labelFirm(f) ?? (rowFirms.size === 1 ? [...rowFirms][0]! : null) });
    }
    return m;
  }, [factories, cityRows, filterActive, matchesFilters]);
  // Пошук по імені дивиться на ВЕСЬ місяць: якщо на поточній вкладці збігів нема —
  // перейти на фабрику цього міста зі збігами, а як і в місті нема — в інше місто
  // (стрибаємо лише з порожньої вкладки, щоб не смикати, поки людина друкує)
  useEffect(() => {
    const q = search.trim().toLowerCase();
    if (!q || !data) return;
    if (rows.length > 0) return;
    const other = orderedFactories.find(f => (factoryFlags.get(f)?.count ?? 0) > 0);
    if (other) { setFactory(other); return; }
    // той самий предикат, що й у таблиці (імʼя + фільтр легалізації); офісні
    // вкладки живуть у віртуальному місті «Офіс»
    const hit = data.rows.find(r => matchesFilters(r) && (isSpecial(r.factoryLabel) ? OFFICE_CITY : r.city) !== effCity);
    const hitCity = hit ? (isSpecial(hit.factoryLabel) ? OFFICE_CITY : hit.city) : "";
    if (hit && cityTabs.includes(hitCity)) { setCity(hitCity); setFactory(hit.factoryLabel); }
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <PageHeader title={t("Сводні")} subtitle={t("Зарплатні таблиці по містах — дзеркало з перевіркою формул")} />

      {/* панель керування */}
      <Card className="mb-4 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={effMonth} onChange={e => setMonth(e.target.value)} className="font-medium">
            {months.map(m => <option key={m} value={m}>{m}</option>)}
          </Select>
          <div className="flex rounded-xl bg-slate-100 p-1">
            {cityTabs.map(c => (
              <button key={c} onClick={() => { setCity(c); setFactory(""); }}
                {...(c !== OFFICE_CITY && c !== TOTAL_CITY ? { ...cityDrag(c), title: t("Перетягни, щоб змінити порядок") } : {})}
                className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${effCity === c ? "bg-white text-red-700 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
                {c === OFFICE_CITY ? "🏢 " : c === TOTAL_CITY ? "📊 " : ""}{t(c)}
              </button>
            ))}
          </div>
          <div className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" />
          <button onClick={() => setShowCols(v => !v)}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${showCols ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
            <Columns3 className="h-3.5 w-3.5" /> {t("Колонки")}
            {hiddenCount > 0 && (
              <span className="rounded-full bg-rose-100 px-1.5 text-[10px] font-semibold text-rose-700" title={t("Приховано колонок — клікни, щоб показати список")}>
                −{hiddenCount}
              </span>
            )}
          </button>
          <button onClick={toggleEmptyCols}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${hideEmptyCols ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"}`}
            title={t("Ховає колонки без жодного значення в цій фабриці")}>
            {t("Без порожніх колонок")}
          </button>
          {data?.sensitive && (
            <button onClick={toggleKsieg}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${hideKsieg ? "bg-amber-500 text-white" : "text-amber-700 hover:bg-amber-50"}`}
              title={t("Швидко сховати/показати księgowe колонки")}>
              {hideKsieg ? t("Księgowe: сховано") : t("Księgowe: видно")}
            </button>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setExcelOpen(true)} title={t("Скачати Excel")}><Download className="h-4 w-4" /> Excel</Button>
            {(clears.data?.length ?? 0) > 0 && (
              <Button variant="secondary" onClick={() => setClearsOpen(true)} title={t("Очищені вкладки місяця — можна відновити")}>
                <History className="h-4 w-4" /> {t("Історія очищень")}{(() => { const n = clears.data!.filter(c => !c.restoredAt).length; return n ? ` (${n})` : ""; })()}
              </Button>
            )}
            {data?.sensitive && !me?.scope && (
              <Button variant="secondary" onClick={() => setGratyfikantOpen(true)} title={t("Файл для імпорту naliczeń у Gratyfikant nexo")}>
                <Download className="h-4 w-4" /> Gratyfikant
              </Button>
            )}
            <Button variant="secondary" onClick={() => setShowLinks(v => !v)}><Users className="h-4 w-4" /> {t("Привʼязки")}</Button>
            {/* дії «по всіх містах» (rematch, синк усіх, ставки → профілі, Gratyfikant) — не для адміна зі скоупом міст:
                йому лишається «Підтягнути з таблиць: {місто}» і решта дій у своїх вкладках (гейт — lib/scope.ts) */}
            {!me?.scope && <Button variant="secondary" loading={rematch.isPending} onClick={() => rematch.mutate()} title={t("Пробує підвʼязати нерозпізнаних людей до працівників")}><Link2 className="h-4 w-4" /></Button>}
            {!me?.scope && <Button variant="secondary" loading={sync.isPending} onClick={() => sync.mutate(undefined)} title={t("Синк із Google (всі міста)")}><RefreshCw className="h-4 w-4" /></Button>}
            {can(me, "viewFinance") && !me?.scope && (
              <Button variant="secondary" loading={applyRates.isPending} onClick={() => applyRates.mutate()}>{t("Ставки → профілі")}</Button>
            )}
          </div>
        </div>

        {/* пошук + фільтри + дії міста */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-300" />
            <input ref={searchRef} value={search} onChange={e => setSearch(e.target.value)} placeholder={t("Пошук: імʼя або Nr osobowy…")}
              onKeyDown={e => { if (e.key === "Escape") { setSearch(""); e.currentTarget.blur(); } }}
              title={t("Пошук по всіх вкладках місяця (Ctrl+F)")}
              className="w-56 rounded-lg border border-slate-200 py-1.5 pl-8 pr-7 text-sm focus:border-red-400 focus:outline-none" />
            {search
              ? <button onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-300 hover:text-slate-500">×</button>
              : <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-slate-200 bg-slate-50 px-1 text-[10px] text-slate-400">Ctrl F</kbd>}
          </div>
          <Select value={legalFilter} onChange={e => setLegalFilter(e.target.value)} className="w-48 text-sm">
            <option value="">{t("Легалізація: всі")}</option>
            <option value="none">{t("Не оформлені")}</option>
            {Object.entries(LEGAL_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
          </Select>
          {filterActive && <Badge color="amber">{t("фільтр активний")}</Badge>}
          {effCity && effCity !== TOTAL_CITY && effCity !== OFFICE_CITY && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button onClick={() => sync.mutate(effCity)} disabled={sync.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                <RefreshCw className="h-3.5 w-3.5" /> {t("Підтягнути з таблиць")}: {t(effCity)}
              </button>
              <button onClick={() => smartToggleLock(effCity, "", isCityLocked(effCity))} disabled={lockBusy}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  isCityLocked(effCity) ? "bg-emerald-600 text-white hover:bg-emerald-700" : "border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"}`}>
                {isCityLocked(effCity) ? <><LockOpen className="h-3.5 w-3.5" /> {t("Розблокувати місто")}</> : <><Lock className="h-3.5 w-3.5" /> {t("Затвердити місто")}</>}
              </button>
            </div>
          )}
        </div>

        {/* фільтр колонок */}
        {showCols && (
          <div className="mt-3 border-t border-slate-100 pt-3">
            <div className="mb-2 flex items-center gap-3 text-[11px]">
              <span className="font-semibold uppercase tracking-wide text-slate-400">{t("Видимі колонки")}</span>
              <button className="text-red-600 hover:underline" onClick={showAllCols} title={t("Показати всі колонки — включно з порожніми та księgowe")}>{t("показати всі")}</button>
              {autoHiddenCount > 0 && <span className="text-slate-400">{t("сховано тумблерами: {n}", { n: autoHiddenCount })}</span>}
              {colSetsInherited && <span className="text-slate-400" title={t("Цю вкладку ви ще не налаштовували — показано набір з інших вкладок міста. Зміна тут збережеться для цієї вкладки й стане типовою для нових.")}>{t("набір як в інших вкладках")}</span>}
              {factories.length > 1 && (
                <button className="ml-auto text-slate-500 hover:text-red-600 hover:underline"
                  title={t("Зробити видимість колонок такою самою на всіх вкладках фабрик цього міста (і для нових вкладок)")}
                  onClick={() => { if (window.confirm(t("Застосувати цей набір колонок до всіх вкладок міста {city} ({n})? Власні набори інших вкладок буде замінено.", { city: t(effCity), n: factories.length }))) applyColsToCity(); }}>
                  {t("застосувати до всіх вкладок міста")}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allColumns.map(([k, hRaw]) => {
                const h = k === "dojazd" && effCity === "Лодзь" ? "Dojazd (доплата)" : hRaw;
                const manualOff = hiddenCols.has(k);
                const autoOff = !manualOff && (emptyHiddenCol(k) || ksiegHiddenCol(k));
                const forced = !manualOff && shownCols.has(k) && (emptyByToggle(k) || ksiegByToggle(k));
                return (
                  <button key={k}
                    title={autoOff
                      ? (emptyHiddenCol(k)
                        ? t("Порожня — схована тумблером «Без порожніх колонок»; клік покаже лише цю колонку")
                        : t("Схована тумблером «Księgowe: сховано»; клік покаже лише цю колонку"))
                      : forced ? t("Показана точково всупереч тумблеру; клік сховає") : undefined}
                    onClick={() => toggleCol(k)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                      autoOff ? "bg-amber-50 text-amber-600 ring-1 ring-amber-200"
                      : !manualOff ? "bg-red-50 text-red-700 ring-1 ring-red-200"
                      : "bg-slate-50 text-slate-400 ring-1 ring-slate-200 line-through"}`}>
                    {t(h)}{autoOff && emptyHiddenCol(k) ? ` · ${t("порожня")}` : ""}{forced ? " ✦" : ""}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </Card>

      {/* вкладки фабрик міста */}
      {factories.length > 0 && (
        <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1">
          {orderedFactories.map(f => {
            const fl = factoryFlags.get(f)!;
            const active = effFactory === f;
            const special = f === EXTRA_STUDENTS;
            const fc = fl.firm ? FIRM_TAB[fl.firm] : undefined;
            return (
              <button key={f} onClick={() => setFactory(f)}
                {...facDrag(f)} title={t("Перетягни, щоб змінити порядок")}
                className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                  active ? "border-red-600 bg-red-600 text-white shadow-sm"
                  : special ? "border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-400"
                  : fc ? fc.idle
                  : "border-slate-200 bg-white text-slate-600 hover:border-red-300"}`}>
                {fc && <span className={`h-2 w-2 shrink-0 rounded-full ${fc.dot} ${active ? "ring-1 ring-white/80" : ""}`} />}
                {isFactoryLocked(effCity, f) ? "🔒 " : ""}{f === EXTRA_STUDENTS ? "🎓 " : OFFICE_RE.test(f) ? "🏢 " : ""}{f}
                <span className={`rounded-full px-1.5 text-[10px] font-medium ${active ? "bg-red-500 text-red-50" : "bg-slate-100 text-slate-500"}`}>{fl.count}</span>
                {(data?.staleLocks ?? []).some(l => l.city === effCity && (l.factoryLabel === "" || l.factoryLabel === f)) && (
                  <span title={t("Профілі людей змінились після затвердження — переглянь лок")}>❗</span>
                )}
                {fl.mismatch && <span title={t("є розбіжності формул")}>⚠</span>}
                {fl.manual && <PencilLine className={`h-3 w-3 ${active ? "text-red-100" : "text-sky-500"}`} />}
              </button>
            );
          })}
        </div>
      )}

      {showLinks && <UnmatchedPanel />}

      {isFetching && !data ? <Spinner /> : effCity === TOTAL_CITY ? (
        // «Підсумок» — лише фабрики: офісні вкладки і «Додаткові студенти»
        // мають власний підсумок на вкладці «Офіс» і в загальний не входять
        <div className="space-y-4">
          <SummaryBlock rows={(data?.rows ?? []).filter(r => !isSpecial(r.factoryLabel))} sensitive={!!data?.sensitive} />
          <TotalBreakdown rows={(data?.rows ?? []).filter(r => !isSpecial(r.factoryLabel))} sensitive={!!data?.sensitive} />
        </div>
      ) : !factories.length ? (
        <Empty>{t("Немає даних за цей місяць — запусти «Синк із Google»")}</Empty>
      ) : (
        <div className="space-y-4">
          {(() => {
            // нал-бонус є, а готівки в розкладі < 500 зл — попередження над вкладкою
            const warns = (data?.cashWarnings ?? []).filter(w => w.city === effCity && w.factoryLabel === effFactory);
            return warns.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                ⚠️ <span className="font-semibold">{t("Нал-бонус, а готівкою менше 500 зл")}:</span>{" "}
                {warns.map(w => `${w.name} (${w.gotowka.toLocaleString("pl-PL")} zł)`).join("; ")}
                <span className="mt-0.5 block text-xs text-amber-700">{t("Частина ЗП цих людей за домовленістю — налом; перевір розклад konto/готівки перед виплатою.")}</span>
              </div>
            );
          })()}
          <FactoryTable month={effMonth} city={effCity} label={effFactory} rows={rows} checks={checks} sensitive={!!data?.sensitive}
            visible={visible} cityExtraKeys={cityExtraKeys} cityHrCols={cityHrCols} onHideCol={toggleCol} cityRows={cityRows}
            meta={data?.tabMeta?.find(m => m.factoryLabel === effFactory && (effCity === OFFICE_CITY || m.city === effCity))}
            locked={isFactoryLocked(effCity, effFactory)} cityLocked={isCityLocked(effCity)}
            onToggleLock={() => smartToggleLock(effCity, effFactory, isFactoryLocked(effCity, effFactory))} lockPending={lockBusy} />
          <SummaryBlock rows={rows} sensitive={!!data?.sensitive} />
        </div>
      )}
      {excelOpen && (
        <ExcelModal month={effMonth} city={effCity !== TOTAL_CITY && effCity !== OFFICE_CITY ? effCity : null}
          factory={effFactory && !isSpecial(effFactory) ? effFactory : null} sensitive={!!data?.sensitive} onClose={() => setExcelOpen(false)} />
      )}
      {clearsOpen && <ClearsModal month={effMonth} items={clears.data ?? []} onClose={() => setClearsOpen(false)} />}
      {gratyfikantOpen && (
        <GratyfikantModal month={effMonth} rows={data?.rows ?? []}
          city={effCity !== TOTAL_CITY && effCity !== OFFICE_CITY ? effCity : null}
          factory={effFactory && !isSpecial(effFactory) ? effFactory : null} onClose={() => setGratyfikantOpen(false)} />
      )}
      {unlockReview && (
        <LockReviewModal data={unlockReview.data}
          scopeLabel={unlockReview.factoryLabel || `${t(unlockReview.city)} (${t("усе місто")})`}
          pending={lockBusy}
          onCancel={() => setUnlockReview(null)}
          onConfirm={(ids, kara) => unlockApply.mutate({
            city: unlockReview.city, factoryLabel: unlockReview.factoryLabel,
            applyChangeIds: ids, karaEntryIds: kara.entryIds, karaPenaltyIds: kara.penaltyIds,
          })} />
      )}
    </>
  );
}

// Модалка ревʼю при розблокуванні: список змін профілів, зроблених поки область
// була затверджена (тому в рядки не потрапили), плюс незняті штрафи (пропуски
// і реєстр /penalties), що цілять у рядки області. Кожну позицію можна
// прийняти — зміни застосуються до рядків, штрафи перенесуться в Kara одразу
// після розлоку — або відхилити. «Скасувати» = лок лишається.
function LockReviewModal({ data, scopeLabel, pending, onCancel, onConfirm }: {
  data: LockPending; scopeLabel: string; pending: boolean;
  onCancel: () => void; onConfirm: (ids: number[], kara: { entryIds: number[]; penaltyIds: number[] }) => void;
}) {
  const t = useT();
  const hasEffect = (c: PendingChange) => !!c.items?.some(it => it.diffs.length || it.split || it.merge);
  const selectable = data.changes.filter(c => c.propagatable && hasEffect(c));
  // типово прийняті всі, що реально міняють цифри — відхилення свідоме
  const [selected, setSelected] = useState<Set<number>>(new Set(selectable.map(c => c.id)));
  const kara = data.pendingKara;
  // штрафи: ключі a<workerId>|<ціль> (група пропусків людини) / p<id>, типово вибрані всі
  const absKey = (a: PendingKara["absences"][number]) => `a${a.workerId}|${a.targetFactoryLabel}`;
  const [karaSel, setKaraSel] = useState<Set<string>>(new Set([
    ...kara.absences.map(absKey), ...kara.penalties.map(p => `p${p.id}`),
  ]));
  const toggleKara = (key: string) => setKaraSel(prev => {
    const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n;
  });
  const pickedAbs = kara.absences.filter(a => karaSel.has(absKey(a)));
  const pickedPen = kara.penalties.filter(p => karaSel.has(`p${p.id}`));
  const karaPicked = {
    entryIds: pickedAbs.flatMap(a => a.entryIds),
    penaltyIds: pickedPen.map(p => p.id),
  };
  const karaPickedCount = pickedAbs.length + pickedPen.length;
  const karaPickedSum = r2(pickedAbs.reduce((s, a) => s + a.amount, 0) + pickedPen.reduce((s, p) => s + p.amount, 0));
  const totalPicked = selected.size + karaPickedCount;
  const fmtD = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  return (
    <Modal open title={t("Розблокування: {what}", { what: scopeLabel })} onClose={onCancel}>
      <div className="space-y-3 text-sm">
        {data.changes.length > 0 && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t("Поки сводна була затверджена, у профілях людей були зміни, які в неї не потрапили. Прийми потрібні — рядки перерахуються, відхилені лишаться як є.")}
          </div>
        )}
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {data.changes.map(c => {
            const canPick = c.propagatable && hasEffect(c);
            return (
              <label key={c.id} className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 ${canPick ? "cursor-pointer border-slate-200 hover:bg-slate-50" : "border-slate-100 bg-slate-50 opacity-80"}`}>
                <input type="checkbox" className="mt-0.5" disabled={!canPick}
                  checked={canPick && selected.has(c.id)}
                  onChange={e => setSelected(prev => {
                    const n = new Set(prev);
                    e.target.checked ? n.add(c.id) : n.delete(c.id);
                    return n;
                  })} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 font-medium text-slate-700">
                    {c.workerName}
                    <span className="text-slate-500">· {t(CHANGE_FIELD_LABEL[c.field] ?? c.field)}{c.factoryName ? ` · ${c.factoryName}` : ""}: {fmtVal(c.oldValue, t)} → <span className="font-semibold">{fmtVal(c.newValue, t)}</span></span>
                    <span className="rounded bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700">{t("діє з")} {c.effectiveDate}</span>
                  </span>
                  <span className="mt-0.5 block text-[11px] text-slate-400">
                    {c.adminName ?? "—"} · {fmtD(String(c.createdAt).slice(0, 10))}
                  </span>
                  {c.propagatable && !hasEffect(c) && (
                    <span className="mt-0.5 block text-xs text-slate-400">{t("цифр цієї сводної не міняє (значення й так збігаються)")}</span>
                  )}
                  {!c.propagatable && (
                    <span className="mt-0.5 block text-xs text-slate-400">{t("інформаційно — у рядки сводної автоматично не переноситься")}</span>
                  )}
                  {(c.items ?? []).filter(it => it.diffs.length || it.split).map(it => (
                    <span key={it.rowId} className="mt-0.5 block text-xs text-slate-500">
                      {it.split && <span className="font-semibold text-violet-700">🧩 {t("місяць поріжеться на сегменти")} · </span>}
                      {it.diffs.map(d => `${t(DIFF_KEY_LABEL[d.key] ?? d.key)}: ${fmtVal(d.from, t)} → ${fmtVal(d.to, t)}`).join(" · ")}
                    </span>
                  ))}
                </span>
              </label>
            );
          })}
        </div>
        {data.hidden > 0 && (
          <div className="text-xs text-slate-400">{t("Ще змін приховано (немає доступу до цих полів): {n}", { n: data.hidden })}</div>
        )}
        {(kara.absences.length > 0 || kara.penalties.length > 0 || kara.unrowed.length > 0) && (
          <div className="space-y-1.5">
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {t("Є незняті штрафи, що цілять у рядки цієї області (поки затверджено — переноси їх пропускали). Прийняті перенесуться в колонку Kara одразу після розблокування.")}
            </div>
            <div className="max-h-60 space-y-1.5 overflow-y-auto">
              {kara.absences.map(a => (
                <label key={absKey(a)} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50">
                  <input type="checkbox" className="mt-0.5 accent-red-600" checked={karaSel.has(absKey(a))} onChange={() => toggleKara(absKey(a))} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 font-medium text-slate-700">
                      {a.workerName ?? "—"}
                      <span className="text-slate-500">
                        · {a.entryIds.length === 1 ? t("пропуск") : `${t("пропусків")}: ${a.entryIds.length}`}
                        {a.sourceFactories.length ? ` · ${a.sourceFactories.join(", ")}` : ""}
                      </span>
                      <span className="font-semibold tabular-nums text-rose-700">{a.amount} zł</span>
                    </span>
                    <span className="mt-0.5 block text-[11px] text-slate-400">
                      {a.dates.map(d => `${d.slice(8, 10)}.${d.slice(5, 7)}`).join(", ")} · → Kara: {a.targetFactoryLabel}
                    </span>
                  </span>
                </label>
              ))}
              {kara.penalties.map(p => (
                <label key={`p${p.id}`} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50">
                  <input type="checkbox" className="mt-0.5 accent-red-600" checked={karaSel.has(`p${p.id}`)} onChange={() => toggleKara(`p${p.id}`)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 font-medium text-slate-700">
                      {p.workerName ?? "—"}
                      <span className="text-slate-500">· {t("штраф (реєстр)")}{p.note ? ` · ${p.note}` : ""}</span>
                      <span className="font-semibold tabular-nums text-rose-700">{p.amount} zł</span>
                    </span>
                    <span className="mt-0.5 block text-[11px] text-slate-400">→ Kara: {p.targetFactoryLabel}</span>
                  </span>
                </label>
              ))}
              {kara.unrowed.map((u, i) => (
                <div key={`u${i}`} className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5 opacity-80">
                  <span className="flex flex-wrap items-center gap-1.5 text-slate-600">
                    {u.workerName ?? "—"}
                    <span className="text-slate-500">
                      · {u.kind === "absence"
                        ? (u.count === 1 ? t("пропуск") : `${t("пропусків")}: ${u.count}`)
                        : t("штраф (реєстр)")}
                      {u.factory ? ` · ${u.factory}` : ""}
                    </span>
                    <span className="tabular-nums">{u.amount} zł</span>
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-400">{t("нема рядка сводної цього місяця — нема з чого зняти")}</span>
                </div>
              ))}
            </div>
            {karaPickedCount > 0 && (
              <div className="text-xs text-slate-500">{t("До перенесення в Kara:")} <b>{karaPickedSum.toFixed(2)} zł</b> · {karaPickedCount}</div>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="secondary" onClick={onCancel}>{t("Скасувати (лишити затвердженим)")}</Button>
          <Button variant="secondary" loading={pending} onClick={() => onConfirm([], { entryIds: [], penaltyIds: [] })}>{t("Розблокувати без змін")}</Button>
          {totalPicked > 0 && (
            <Button loading={pending} onClick={() => onConfirm([...selected], karaPicked)}>
              {t("Розблокувати і застосувати ({n})", { n: totalPicked })}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// Заголовок колонки з кнопкою «сховати» (зʼявляється при наведенні);
// dragProps (з useDragOrder) робить колонку перетягуваною — порядок персональний
function Th({ label, onHide, left, amber, strong, divider, tint, onSort, sortDir, dragProps }: {
  label: string; onHide: () => void; left?: boolean; amber?: boolean; strong?: boolean; divider?: boolean; tint?: string;
  onSort?: () => void; sortDir?: "asc" | "desc" | null; dragProps?: ReturnType<ReturnType<typeof useDragOrder>>;
}) {
  const t = useT();
  return (
    <th {...dragProps} title={dragProps ? t("Перетягни, щоб змінити порядок") : undefined}
      className={`group/th px-1.5 py-2.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide ${dragProps ? "cursor-grab " : ""}${
      left ? "text-left" : "text-right"} ${divider ? (amber ? "border-l-2 border-amber-300 " : "border-l-2 border-slate-300 ") : ""}${amber ? "bg-amber-100/80 text-amber-700" : strong ? "border-x-2 border-red-200 bg-red-100/70 text-red-700" : tint ?? "text-slate-500"}`}>
      <span className="inline-flex items-center gap-0.5">
        {onSort ? (
          <button type="button" onClick={onSort} title={t("Сортувати")} className="inline-flex items-center gap-0.5 uppercase hover:text-slate-600">
            {label}
            {sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : sortDir === "desc" ? <ArrowDown className="h-3 w-3" /> : null}
          </button>
        ) : label}
        <button type="button" onClick={onHide} title={t("Сховати колонку")}
          className="invisible rounded px-0.5 text-slate-300 hover:bg-slate-200 hover:text-slate-600 group-hover/th:visible">×</button>
      </span>
    </th>
  );
}

// Глобальний тултіп формул: singleton із position:fixed — показується миттєво
// при наведенні і не ріжеться overflow-скролом таблиці (на відміну від title).
let tipEl: HTMLDivElement | null = null;
function showFormulaTip(e: React.MouseEvent, text: string) {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "pointer-events-none fixed z-50 max-w-md whitespace-pre-line rounded-lg bg-slate-800 px-3 py-2 text-[11px] leading-relaxed text-white shadow-xl";
    document.body.appendChild(tipEl);
  }
  tipEl.textContent = text;
  tipEl.style.display = "block";
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const w = Math.min(tipEl.offsetWidth, 448);
  tipEl.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  const h = tipEl.offsetHeight;
  tipEl.style.top = `${r.top - h - 6 < 4 ? r.bottom + 6 : r.top - h - 6}px`;
}
function hideFormulaTip() { if (tipEl) tipEl.style.display = "none"; }

// Редагована клітинка: клік → інпут (для кадрових — випадаючий список значень
// колонки, як data validation в екселі), Enter/blur → PATCH. Порожнє = очистити.
if (typeof window !== "undefined") window.addEventListener("scroll", () => hideFormulaTip(), true);

// Імʼя у вузькій колонці: один рядок (рядок не росте), повний текст у DOM, край
// затінюється градієнтом замість CSS-трикрапки: text-overflow:ellipsis
// вкорочує текстові фрагменти, і Chrome не малює підсвітку Ctrl+F навіть на
// видимій частині (інцидент 14.10.2026); overflow:clip лише обрізає малювання,
// тож збіг підсвічується. Обрізане імʼя — спливайка одразу при наведенні.
// Імʼя не вужче за min-w-20: коли значків у клітинці забагато (порізаний рядок —
// «?», борг, «усі оформлені», 🧩), вони переносяться на другий рядок, а не
// стискають імʼя до нуля (20.12.2026: DAWTONA — імені не видно й не натиснути)
function NameLabel({ name, className, children }: { name: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState(false);
  const onEnter = () => {
    const el = ref.current;
    if (el && [el, ...el.querySelectorAll("*")].some(n => n.scrollWidth > n.clientWidth + 1)) setTip(true);
  };
  return (
    <>
      <span ref={ref} onMouseEnter={onEnter} onMouseLeave={() => setTip(false)} onMouseDownCapture={() => setTip(false)}
        className={`min-w-20 flex-1 overflow-clip whitespace-nowrap font-medium text-slate-700 [mask-image:linear-gradient(to_right,#000_calc(100%-18px),transparent)] ${className ?? ""}`}>
        {children}
      </span>
      {/* поза clip-спаном (той обрізає малювання); позиціонується від sticky-td, накриває клітинку */}
      {tip && (
        <span className="pointer-events-none absolute left-2 top-1/2 z-40 -translate-y-1/2 whitespace-nowrap rounded-md bg-slate-100 px-2.5 py-1 text-sm font-medium text-slate-900 shadow-xl ring-1 ring-slate-300">
          {name}
        </span>
      )}
    </>
  );
}

function EditableCell({ row, field, value, month, text, strong, options, formula, locked }: {
  row: Row; field: string; value: unknown; month: string; text?: boolean; strong?: boolean; options?: string[]; formula?: string | null; locked?: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [freeText, setFreeText] = useState(false);
  const [draft, setDraft] = useState("");
  const save = useMutation({
    mutationFn: (v: string) => patch<Row>(`/svodni/rows/${row.id}`, { field, value: v === "" ? null : v }),
    onSuccess: (updated) => {
      qc.setQueryData<Data>(["svodni", month], old => old ? { ...old, rows: old.rows.map(r => r.id === updated.id ? updated : r) } : old);
      setEditing(false);
      setFreeText(false);
    },
    onError: (e: any) => { toast.error(e.message); setEditing(false); setFreeText(false); },
  });
  // хуки вище — ПЕРЕД цим return, інакше зміна лока міняє їх кількість (креш React)
  if (locked) {
    // затверджена фабрика: значення лише читаються (формула в тултіпі лишається)
    return (
      <span onMouseEnter={formula ? (e) => showFormulaTip(e, formula) : undefined} onMouseLeave={formula ? hideFormulaTip : undefined}
        className={`block w-full rounded px-1 py-1 tabular-nums ${text ? "text-left" : "text-right"} ${strong ? "font-semibold text-slate-900" : ""} ${formula ? "underline decoration-dotted decoration-slate-300 underline-offset-2" : ""}`}>
        {text ? (String(value ?? "") || <span className="text-slate-300">—</span>) : (fmt(value) || <span className="text-slate-300">—</span>)}
      </span>
    );
  }
  if (editing && options?.length && !freeText) {
    // випадаючий список значень колонки (як в екселі) + «(інше…)» для свого тексту
    return (
      <select autoFocus value={draft}
        onChange={e => { if (e.target.value === "__other__") { setFreeText(true); setDraft(""); } else save.mutate(e.target.value); }}
        onBlur={() => setEditing(false)}
        onKeyDown={e => { if (e.key === "Escape") setEditing(false); }}
        className="w-44 rounded-md border border-red-400 bg-white px-1 py-1 text-left text-xs shadow-sm focus:outline-none">
        <option value="">{"—"}</option>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
        <option value="__other__">{t("(інше…)")}</option>
      </select>
    );
  }
  if (editing) {
    return (
      <input autoFocus value={draft} onChange={e => setDraft(e.target.value)}
        onBlur={() => save.mutate(draft)}
        onKeyDown={e => { if (e.key === "Enter") save.mutate(draft); if (e.key === "Escape") { setEditing(false); setFreeText(false); } }}
        className={`rounded-md border border-red-400 bg-white px-1 py-1 text-right text-xs shadow-sm focus:outline-none ${text ? "w-40 text-left" : "w-20"}`} />
    );
  }
  return (
    <button type="button"
      onClick={() => { hideFormulaTip(); setDraft(value == null ? "" : String(value)); setEditing(true); }}
      title={formula ? undefined : t("Клікни, щоб редагувати")}
      onMouseEnter={formula ? (e) => showFormulaTip(e, formula) : undefined}
      onMouseLeave={formula ? hideFormulaTip : undefined}
      className={`block w-full cursor-text rounded px-1 py-1 tabular-nums transition hover:bg-red-50 hover:ring-1 hover:ring-red-200 ${
        text ? "text-left" : "text-right"} ${strong ? "font-semibold text-slate-900" : ""} ${formula ? "underline decoration-dotted decoration-slate-300 underline-offset-2" : ""}`}>
      {text ? (String(value ?? "") || <span className="text-slate-300">—</span>) : (fmt(value) || <span className="text-slate-300">—</span>)}
    </button>
  );
}

function FactoryTable({ month, city, label, rows, checks, sensitive, visible, cityExtraKeys, cityHrCols, onHideCol, cityRows, meta, locked, cityLocked, onToggleLock, lockPending }: {
  month: string; city: string; label: string; rows: Row[]; checks: Check[]; sensitive: boolean;
  visible: Set<string>; cityExtraKeys: string[]; cityHrCols: [string, string][];
  onHideCol: (key: string) => void; cityRows: Row[]; meta?: TabMeta;
  locked: boolean; cityLocked: boolean; onToggleLock: () => void; lockPending: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  // «усе на конто цього місяця»: кнопка в клітинці «Готівка» + вікно для кількох людей
  const [kontoModal, setKontoModal] = useState(false);
  // id рядка унікальний — оновлюємо його в кеші будь-якого місяця («Скасувати» з тосту після
  // перемикання місяця має влучити у свій місяць, а не у відкритий)
  const putRow = (updated: Row) =>
    qc.setQueriesData<Data>({ queryKey: ["svodni"] }, old => old && Array.isArray(old.rows)
      ? { ...old, rows: old.rows.map(r => r.id === updated.id ? updated : r) } : old);
  const kontoAll = useMutation({
    mutationFn: (v: { id: number; on: boolean }) => post<Row>(`/svodni/rows/${v.id}/konto-all`, { on: v.on }),
    onSuccess: (updated, v) => {
      putRow(updated);
      const name = updated.workerName ?? updated.rawName;
      if (v.on) toast.success(t("{name}: усе на конто", { name }), { action: { label: t("Скасувати"), onClick: () => kontoAll.mutate({ id: v.id, on: false }) } });
      else toast.success(t("{name}: розклад повернуто як було", { name }));
    },
    onError: (e: any) => toast.error(e.message),
  });
  const kontoCandidates = sensitive && !locked ? rows.filter(canKontoAll) : [];
  const kontoMarked = sensitive ? rows.filter(r => kontoAllOf(r) && !r.segments?.length) : [];
  // сортування кліком по заголовку: none → desc → asc; дефолт — секції+алфавіт
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  // Персональний порядок колонок (drag за заголовок) — окремий на КОЖНУ фабрику
  // (рішення 08.10.2026); поки для фабрики нічого не збережено, діє старий
  // міський порядок (ключ без фабрики), щоб уже налаштоване не зникло. Суто відображення.
  const [cityColOrder] = useOrderPref(`order.svodni.cols.${city}`);
  const [facColOrder, saveColOrder] = useOrderPref(`order.svodni.cols.${city}.${label}`);
  const colOrder = facColOrder.length ? facColOrder : cityColOrder;
  const [citySensOrder] = useOrderPref(`order.svodni.colsSens.${city}`);
  const [facSensOrder, saveSensOrder] = useOrderPref(`order.svodni.colsSens.${city}.${label}`);
  const sensOrder = facSensOrder.length ? facSensOrder : citySensOrder;
  const cycleSort = (key: string) => setSort(s => s?.key !== key ? { key, dir: "desc" } : s.dir === "desc" ? { key, dir: "asc" } : null);
  // скрол-позиція: зберігається при переході в профіль, відновлюється «назад»
  const scrollRef = useRef<HTMLDivElement>(null);
  const saveScroll = () => {
    try { sessionStorage.setItem("svodni.scroll", JSON.stringify({ f: label, win: window.scrollY, top: scrollRef.current?.scrollTop ?? 0 })); } catch { /* ignore */ }
  };
  useEffect(() => {
    if (!rows.length) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem("svodni.scroll") ?? "null");
      if (saved && saved.f === label) {
        sessionStorage.removeItem("svodni.scroll");
        requestAnimationFrame(() => {
          window.scrollTo(0, saved.win ?? 0);
          if (scrollRef.current) scrollRef.current.scrollTop = saved.top ?? 0;
        });
      }
    } catch { /* ignore */ }
  }, [rows.length, label]);
  const removeRow = useMutation({
    mutationFn: (id: number) => del(`/svodni/rows/${id}`),
    onSuccess: (_r, id) => qc.setQueryData<Data>(["svodni", month], old => old ? { ...old, rows: old.rows.filter(r => r.id !== id) } : old),
    onError: (e: any) => toast.error(e.message),
  });
  // «Очистити вкладку»: усі рядки області — у журнал svodni_clears (відновлення —
  // з «Історії очищень» на рівні місяця, бо порожня вкладка зникає зі списку)
  const scopeCity = rows[0]?.city ?? (label === EXTRA_STUDENTS ? OFFICE_CITY : city);
  const clearTab = useMutation({
    mutationFn: () => post<{ id: number; rowCount: number; released: number; ambiguous: number }>("/svodni/clear", { month, city: scopeCity, factoryLabel: label }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["svodni"] });
      qc.invalidateQueries({ queryKey: ["svodni-clears"] });
      toast.success(t("Вкладку очищено: {n} рядків у журналі — відновити можна з «Історії очищень»", { n: r.rowCount })
        + (r.released ? ` · ${t("{n} знять повернуто у «до зняття»", { n: r.released })}` : "")
        + (r.ambiguous ? ` · ${t("{n} лишились «знято» — у людини є інший рядок місяця з цією колонкою", { n: r.ambiguous })}` : ""));
    },
    onError: (e: any) => toast.error(e.message),
  });
  // порізка місяця: розкриття сегмент-рядків + обʼєднання назад
  const [openSegs, setOpenSegs] = useState<Set<number>>(new Set());
  const toggleSegs = (id: number) => setOpenSegs(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });
  const unsplit = useMutation({
    mutationFn: (id: number) => post(`/svodni/rows/${id}/unsplit`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["svodni"] }); toast.success(t("Сегменти обʼєднано")); },
    onError: (e: any) => toast.error(e.message),
  });
  // «усі години — оформлені» (#82): порізаний рядок, частини якого різняться статусом і одна оформлена
  const legalAllCandidate = (r: Row): string | null => {
    const segs = r.segments ?? [];
    if (segs.length < 2 || (r.extras as any).legalAll) return null;
    const ls = segs.map(s => s.legalStatus || null);
    if (new Set(ls).size < 2) return null;
    return [...ls].reverse().find(l => l && l !== "oczekuje") ?? null; // «не оформлений» шаблоном бути не може
  };
  const legalAll = useMutation({
    mutationFn: (v: { id: number; on: boolean }) => post(`/svodni/rows/${v.id}/legal-all`, { on: v.on }),
    onSuccess: (_r, v) => { qc.invalidateQueries({ queryKey: ["svodni"] }); toast.success(v.on ? t("Усі години перенесено на оформлений статус") : t("Порізку повернуто")); },
    onError: (e: any) => toast.error(e.message),
  });
  const segRange = (s: Seg) => (s.from && s.to ? `${s.from.slice(8, 10)}.${s.from.slice(5, 7)}–${s.to.slice(8, 10)}.${s.to.slice(5, 7)}` : "—");
  const hrVal = (r: Row, k: string) => k.startsWith("hr.") ? r.hr[k.slice(3)] : (r.extras as any)[k.slice(7)];
  // порядок рядків: явне сортування користувача > групи фірм (мульти-контрактна
  // вкладка, напр. Sushi&Food) > секції-становіска > алфавіт (pl). Виняток —
  // синкована з Google вкладка без секцій (Лодзь, рядки несуть sourceId):
  // тримає порядок аркуша (sortIdx), щоб не розходитись із таблицею-джерелом
  const collator = useMemo(() => new Intl.Collator("pl"), []);
  const firmDisplay = (f: string | null) => (f === "ES" ? "EURO SUPORT" : (f ?? "").toLocaleUpperCase("pl-PL"));
  const multiFirmTab = useMemo(() => new Set(rows.map(r => r.firm ?? "")).size > 1, [rows]);
  const cellVal = (r: Row, k: string): unknown =>
    k.startsWith("extras.") ? r.extras[k.slice(7)] : k.startsWith("hr.") ? r.hr[k.slice(3)] : (r as any)[k];
  const sortedRows = useMemo(() => {
    const list = [...rows];
    if (sort) {
      const { key: k, dir } = sort;
      list.sort((a, b) => {
        if (k === "name") return dir === "asc"
          ? collator.compare(a.workerName ?? a.rawName, b.workerName ?? b.rawName)
          : collator.compare(b.workerName ?? b.rawName, a.workerName ?? a.rawName);
        const av = cellVal(a, k), bv = cellVal(b, k);
        const an = typeof av === "number" ? av : av != null && av !== "" ? Number(av) : null;
        const bn = typeof bv === "number" ? bv : bv != null && bv !== "" ? Number(bv) : null;
        if (an != null && !Number.isNaN(an) && bn != null && !Number.isNaN(bn)) return dir === "asc" ? an - bn : bn - an;
        if (an != null && !Number.isNaN(an)) return -1;
        if (bn != null && !Number.isNaN(bn)) return 1;
        return collator.compare(String(av ?? ""), String(bv ?? "")) * (dir === "asc" ? 1 : -1);
      });
      return list;
    }
    if (multiFirmTab || list.some(r => r.section) || !list.some(r => r.sourceId != null)) {
      list.sort((a, b) =>
        (multiFirmTab ? collator.compare(a.firm ? firmDisplay(a.firm) : "￿", b.firm ? firmDisplay(b.firm) : "￿") : 0)
        || collator.compare(a.section ?? "￿", b.section ?? "￿")
        || collator.compare(a.workerName ?? a.rawName, b.workerName ?? b.rawName));
    }
    return list;
  }, [rows, sort, collator, multiFirmTab]);
  // видимість повністю порахована в батьку (ручні + тумблери + точкові
  // винятки) — тут лише читаємо готовий набір
  const show = (k: string) => visible.has(k);
  // єдиний список колонок у порядку таблиці Google (colOrder вкладки);
  // колонки поза colOrder — у каталожному порядку в кінці, закритий шар — окремо
  const cols = useMemo(() => {
    const defs: { key: string; label: string; kind: "open" | "extra" | "hr" }[] = [
      ...OPEN_COLS.map(([k, h]) => ({ key: k as string, label: h, kind: "open" as const })),
      ...cityExtraKeys.map(k => ({ key: `extras.${k}`, label: extraLabel(k), kind: "extra" as const })),
      ...cityHrCols.map(([k, h]) => ({ key: k, label: h, kind: "hr" as const })),
    ];
    const orderIdx = new Map((meta?.colOrder ?? []).map((k, i) => [k, i]));
    // поверх порядку Google-вкладки — персональний порядок користувача (drag)
    return orderBy(defs
      .map((d, i) => ({ ...d, ord: orderIdx.get(d.key) ?? 1000 + i }))
      .sort((a, b) => a.ord - b.ord), d => d.key, colOrder);
  }, [cityExtraKeys, cityHrCols, meta, colOrder]);
  const shownCols = cols.filter(d => show(d.key));
  const sensCols = orderBy(sensitive ? SENS_COLS.filter(([k]) => show(k)) : [], ([k]) => k, sensOrder);
  // зберігаємо повний порядок (зі схованими), не лише видимий у цій фабриці
  const colDrag = useDragOrder(shownCols.map(d => d.key), next => saveColOrder(mergeVisibleOrder(cols.map(d => d.key), next)));
  const sensDrag = useDragOrder(sensCols.map(([k]) => k), next => saveSensOrder(mergeVisibleOrder(orderBy(SENS_COLS.map(([k]) => k as string), k => k, sensOrder), next)));
  const colCount = 2 + shownCols.length + sensCols.length; // +імʼя +замітки
  // випадаючі списки кадрових колонок: унікальні значення колонки по місту (як в екселі)
  const hrOptions = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const [k] of cityHrCols) {
      const vals = [...new Set(cityRows.map(r => String(hrVal(r, k) ?? "")).filter(Boolean))].sort();
      m.set(k, vals);
    }
    return m;
  }, [cityRows, cityHrCols]);
  const badChecks = checks.filter(c => !c.ok);
  const sum = (f: (r: Row) => number | null | undefined) => r2(rows.reduce((a, r) => a + (f(r) ?? 0), 0));

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-slate-100 bg-gradient-to-r from-slate-50 to-white px-4 py-3">
        <span className="text-sm font-bold tracking-tight text-slate-800">{label}</span>
        <Badge color="slate">{rows.length} {t("ос.")}</Badge>
        {rows.some(r => r.manual) && <Badge color="blue">✎ {t("є ручні правки")}</Badge>}
        {badChecks.length
          ? <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700" title={badChecks.map(c => `${c.metric}: ${c.ours} ≠ ${c.sheetSuma ?? c.summaryTab}`).join("; ")}>
              <CircleAlert className="h-3.5 w-3.5" /> {t("суми не сходяться")}
            </span>
          : <span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700"><CircleCheck className="h-3.5 w-3.5" /> {t("звірено")}</span>}
        {locked && <Badge color="green">🔒 {t("затверджено")}</Badge>}
        <span className="ml-auto text-[11px] text-slate-400">{locked ? t("затверджено — редагування вимкнено") : t("клік по клітинці — редагування")}</span>
        {sensitive && !locked && (kontoCandidates.length > 0 || kontoMarked.length > 0) && (
          <button onClick={() => setKontoModal(true)}
            title={t("Перенести готівкову частину на конто — лише в сводній цього місяця, з можливістю повернути")}
            className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100">
            <CreditCard className="h-3.5 w-3.5" /> {t("Усе на конто")}
            {kontoMarked.length > 0 && <span className="rounded-full bg-emerald-600 px-1.5 text-[10px] font-bold leading-4 text-white">{kontoMarked.length}</span>}
          </button>
        )}
        {!locked && rows.length > 0 && (
          <button disabled={clearTab.isPending}
            onClick={async () => {
              if (await confirm({ title: t("Очистити вкладку?"), danger: true, confirmText: t("Очистити"),
                message: `${label} · ${month}\n${t("Усі рядки ({n}) підуть у журнал очищень — їх можна буде відновити з «Історії очищень». Перенесені в них зняття (бадання, одяг, штрафи, пропуски, залічки) повернуться у «до зняття», при відновленні — знову стануть «знято».", { n: rows.length })}` }))
                clearTab.mutate();
            }}
            className="flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50">
            <Eraser className="h-3.5 w-3.5" /> {t("Очистити вкладку")}
          </button>
        )}
        {!locked && (
          <button onClick={() => setAdding(true)}
            className="flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700">
            <UserPlus className="h-3.5 w-3.5" /> {t("Додати людину")}
          </button>
        )}
        {!cityLocked && (
          <button onClick={onToggleLock} disabled={lockPending}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
              locked ? "bg-emerald-600 text-white hover:bg-emerald-700" : "border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"}`}>
            {locked ? <><LockOpen className="h-3.5 w-3.5" /> {t("Розблокувати")}</> : <><Lock className="h-3.5 w-3.5" /> {t("Затвердити")}</>}
          </button>
        )}
      </div>
      {kontoModal && <KontoAllModal month={month} label={label} candidates={kontoCandidates} marked={kontoMarked} locked={locked}
        onRow={putRow} onClose={() => setKontoModal(false)} />}
      {adding && <AddPersonModal month={month} factoryLabel={label} onClose={() => setAdding(false)}
        city={rows[0]?.city ?? (label === EXTRA_STUDENTS ? OFFICE_CITY : city)} />}
      {meta?.info?.stawkaEurocash && (
        <div className="border-b border-slate-100 bg-slate-50/60 px-4 py-3">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t("Ставки Eurocash (за діапазонами годин)")}</div>
          <div className="overflow-x-auto">
            <table className="border-collapse text-xs">
              <tbody>
                {meta.info.stawkaEurocash.map((row, i) => (
                  <tr key={i} className={i === 0 ? "font-semibold text-slate-700" : "text-slate-600"}>
                    {row.map((c, j) => (
                      <td key={j} className={`whitespace-nowrap border border-slate-200 bg-white px-2 py-1 tabular-nums ${j === 0 ? "font-medium text-slate-500" : "text-right"}`}>
                        {typeof c === "number" ? fmt(r2(c)) : c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div ref={scrollRef} className="max-h-[70vh] overflow-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-20 border-b-2 border-slate-200 bg-slate-100 shadow-sm">
            <tr>
              <th className="sticky left-0 z-30 bg-slate-100 px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <button type="button" onClick={() => cycleSort("name")} className="inline-flex items-center gap-0.5 uppercase hover:text-slate-700" title={t("Сортувати")}>
                  {t("Працівник")}
                  {sort?.key === "name" && (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                </button>
              </th>
              <th className="whitespace-nowrap px-1.5 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">{t("Замітки")}</th>
              {shownCols.map((d, ci) => <Th key={d.key}
                label={d.key === "dojazd" && city === "Лодзь" ? t("Dojazd (доплата)") : t(d.label)}
                strong={d.key === "doWyplaty"} left={d.kind === "hr"} divider={ci > 0 && (shownCols[ci - 1].kind === "hr") !== (d.kind === "hr")}
                tint={COL_TINT[d.key] ? TINT[COL_TINT[d.key]].th : undefined}
                onHide={() => onHideCol(d.key)} onSort={() => cycleSort(d.key)} sortDir={sort?.key === d.key ? sort.dir : null}
                dragProps={colDrag(d.key)} />)}
              {sensCols.map(([k, h], ci) => <Th key={k} label={t(h)} amber divider={ci === 0} onHide={() => onHideCol(k)} onSort={() => cycleSort(k)} sortDir={sort?.key === k ? sort.dir : null}
                dragProps={sensDrag(k)} />)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sortedRows.length === 0 && (
              <tr><td colSpan={colCount} className="px-3 py-6 text-center text-sm text-slate-400">{t("У цій фабриці немає людей цього місяця")}</td></tr>
            )}
            {sortedRows.map((r, i) => {
              // мульти-контрактна вкладка: жирний розділовий рядок фірми (ES/ESO)
              const firmChanged = !sort && multiFirmTab && (i === 0 || (r.firm ?? "") !== (sortedRows[i - 1]!.firm ?? ""));
              const sectionChanged = !sort && r.section && (firmChanged || r.section !== sortedRows[i - 1]?.section);
              return [
                firmChanged ? (
                  <tr key={`firm-${r.id}`} className="border-y-2 border-slate-300 bg-slate-200/80">
                    <td colSpan={colCount} className="px-3 py-1.5 text-xs font-bold uppercase tracking-widest text-slate-600">
                      {r.firm ? firmDisplay(r.firm) : t("Без фірми")}
                    </td>
                  </tr>
                ) : null,
                sectionChanged ? (
                  <tr key={`sec-${r.id}`} className="border-y border-slate-200 bg-slate-100">
                    <td colSpan={colCount} className="px-3 py-1 text-xs font-semibold uppercase tracking-wider text-slate-500">{r.section}</td>
                  </tr>
                ) : null,
                <tr key={r.id} className={`group/row transition ${r.mismatch || isUnlegalized(r) ? "bg-rose-50/70 hover:bg-rose-100/60" : `${i % 2 ? "bg-slate-50/70" : ""} hover:bg-red-50/30`}`}>
                  <td className={`sticky left-0 z-10 px-3 py-1 ${r.mismatch || isUnlegalized(r) ? "border-l-2 border-rose-400 bg-rose-50" : `${i % 2 ? "bg-slate-50" : "bg-white"} group-hover/row:bg-red-50/60`}`}>
                    <span className={`flex w-56 flex-wrap items-center gap-x-1.5 gap-y-0.5 ${locked ? "" : "pr-5"}`}>
                      {r.manual && <PencilLine className="h-3 w-3 shrink-0 text-sky-500" aria-label={t("є ручні правки")} />}
                      {r.workerId
                        ? <NameLabel name={r.workerName ?? r.rawName}><Link href={`/workers/${r.workerId}`} onClick={saveScroll} className="hover:text-red-600 hover:underline">{r.workerName ?? r.rawName}</Link></NameLabel>
                        : <NameLabel name={r.rawName}><EditableCell row={r} field="rawName" value={r.rawName} month={month} text locked={locked} /></NameLabel>}
                      <NatFlag value={r.nationality} className="shrink-0 cursor-default text-xs" />
                      {r.linkStatus === "unmatched" && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title={t("Немає в системі")} />}
                      {(r.isStudent || r.legalStatus === "student") && <span className="rounded bg-sky-50 px-1 text-[10px] font-medium text-sky-700" title={t(LEGAL_LABEL.student)}>STUD</span>}
                      {r.under26 && <span className="rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700">&lt;26</span>}
                      {r.legalStatus && r.legalStatus !== "student" && LEGAL_BADGE[r.legalStatus as LegalStatus] && (
                        <span className={`shrink-0 rounded px-1 text-[10px] font-medium ${LEGAL_BADGE[r.legalStatus as LegalStatus]!.cls}`}
                          title={`${t("Форма легалізації")}: ${t(LEGAL_LABEL[r.legalStatus as LegalStatus])}${r.extras.zusStatus ? ` — ${r.extras.zusStatus}` : ""}${r.legalSource === "documents" ? ` · ${t("за документами")}` : ""}`}>
                          {LEGAL_BADGE[r.legalStatus as LegalStatus]!.short}
                        </span>
                      )}
                      {r.legalSource === "documents" && <span className="rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700" title={t("статус для виплат — за документами (повністю оформлений)")}>{t("док.")}</span>}
                      {!r.legalStatus && !r.isStudent && (
                        <span className="shrink-0 rounded bg-rose-100 px-1 text-[10px] font-semibold text-rose-700"
                          title={t("Немає форми легалізації — розклад конто/готівки не рахується. Впиши статус у колонку Księgowość або в профіль.")}>
                          ?
                        </span>
                      )}
                      {r.mismatch && (
                        <span className="cursor-help text-[11px] font-medium text-rose-600"
                          title={`${t("Підсвічено, бо цифри не збігаються: наш перерахунок ≠ значенню в Google-таблиці. Перевір вкладку або виправ клітинку тут.")}\n`
                            + Object.entries(r.mismatch).map(([k, v]) => `${k === "doWyplaty" ? t("До виплати") : k}: ${t("наш розрахунок")} ${v.ours} ≠ ${t("у таблиці")} ${v.sheet}`).join("\n")}>
                          ⚠
                        </span>
                      )}
                      {(r.extras as any).debtIn && (
                        <span className="shrink-0 cursor-help rounded bg-amber-100 px-1 text-[10px] font-semibold text-amber-700"
                          title={`${t("Містить борг з {m} (мінусова виплата минулого місяця)", { m: (r.extras as any).debtIn.from })}\n`
                            + Object.entries(((r.extras as any).debtIn.cols ?? {}) as Record<string, number>)
                              .map(([k, v]) => `${debtColLabel(k, t)}: ${fmt(v)} zł`).join("\n")}>
                          ⤵
                        </span>
                      )}
                      {(r.extras as any).debtOut && (
                        <span className="shrink-0 cursor-help rounded bg-slate-100 px-1 text-[10px] font-semibold text-slate-500"
                          title={t("Мінус місяця перенесено в {m}: {v} zł", { m: (r.extras as any).debtOut.to, v: fmt((r.extras as any).debtOut.amount) })}>
                          ⤴
                        </span>
                      )}
                      {sensitive && !locked && legalAllCandidate(r) && (
                        <button type="button" disabled={legalAll.isPending}
                          onClick={async () => { if (await confirm({ title: t("Усі години — оформлені?"), message: t("Усі години місяця підуть за статусом оформленої частини ({legal}); частини, що різнились лише статусом, зшиються в один рядок. Можна скасувати, поки години рядка не змінились.", { legal: t(LEGAL_LABEL[legalAllCandidate(r) as LegalStatus] ?? legalAllCandidate(r)!) }), confirmText: t("Перенести") })) legalAll.mutate({ id: r.id, on: true }); }}
                          className="shrink-0 rounded bg-emerald-50 px-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"
                          title={t("Перенести всі години місяця на оформлений статус (частину «без статусу» прибрати)")}>
                          ✓ {t("усі оформлені")}
                        </button>
                      )}
                      {sensitive && (r.extras as any).legalAll && (
                        <span className="shrink-0 rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700"
                          title={t("Усі години перенесено на оформлений статус кнопкою сводної")}>
                          ✓ {t("усі оформлені")}
                          {!locked && <button type="button" disabled={legalAll.isPending} onClick={() => legalAll.mutate({ id: r.id, on: false })} className="ml-1 text-emerald-800 underline hover:no-underline">{t("скасувати")}</button>}
                        </span>
                      )}
                      {(r.segments?.length ?? 0) > 0 && (
                        <button type="button" onClick={() => toggleSegs(r.id)}
                          className="shrink-0 rounded bg-violet-50 px-1 text-[10px] font-semibold text-violet-700 hover:bg-violet-100"
                          title={t("Місяць порізаний на сегменти (різні умови в різні періоди) — клік розкриє розбивку")}>
                          🧩{r.segments!.length}{openSegs.has(r.id) ? " ▾" : " ▸"}
                        </button>
                      )}
                      {/* поза потоком (місце тримає pr-5): невидима кнопка не переноситься сама на порожній другий рядок */}
                      {!locked && (
                        <button type="button" title={t("Видалити рядок")}
                          onClick={async () => { if (await confirm({ title: t("Видалити рядок?"), message: `${r.rawName} — ${t("рядок зникне зі сводної цього місяця")}. ${t("Перенесені в нього зняття (бадання, одяг, штрафи, пропуски, залічки) повернуться у «до зняття».")}`, confirmText: t("Видалити") })) removeRow.mutate(r.id); }}
                          className="invisible absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-300 transition hover:bg-rose-50 hover:text-rose-500 group-hover/row:visible">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  </td>
                  <td className="max-w-48 px-1 py-0.5 text-left text-slate-500">
                    <EditableCell row={r} field="note" value={r.note} month={month} text />
                  </td>
                  {shownCols.map((d, ci) => {
                    const divider = ci > 0 && (shownCols[ci - 1].kind === "hr") !== (d.kind === "hr") ? "border-l-2 border-slate-200 " : "";
                    const tint = COL_TINT[d.key] ? `${TINT[COL_TINT[d.key]].td} ` : "";
                    return d.kind === "hr" ? (
                    <td key={d.key} className={`max-w-48 px-1 py-0.5 text-left text-slate-500 ${divider}`}>
                      <EditableCell row={r} field={d.key} value={hrVal(r, d.key)} month={month} text options={hrOptions.get(d.key)}
                        locked={locked || !hrEditableKey(d.key)} />
                    </td>
                  ) : (
                    <td key={d.key} className={`px-1 py-0.5 text-right ${divider}${tint}${d.key === "doWyplaty" ? "border-x-2 border-red-100 bg-red-50/70 font-medium" : ""} text-slate-600`}
                      title={[cellLockTitle(r, d.key, t), debtInNote(r, d.key, t)].filter(Boolean).join("\n") || undefined}>
                      <EditableCell row={r} field={d.key} value={d.kind === "extra" ? r.extras[d.key.slice(7)] : r[d.key as keyof Row & string]} month={month} strong={d.key === "doWyplaty"} formula={cellFormula(r, d.key, t)}
                        locked={locked || cellIsSegLocked(r, d.key) || (d.kind === "extra" && !EXTRA_LABEL[d.key.slice(7)])} />
                    </td>
                  );
                  })}
                  {sensCols.map(([k], ci) => {
                    // розрив пари księgowości (brutto ≠ год × ставка) — червона
                    // клітинка, щоб не ловити очима (інцидент BIMIZ 07.2026)
                    const broken = k === "ksiegBrutto" && r.ksiegMismatch;
                    // «усе на конто», а частина не влізла (конто ≤ відпрацьовані × księg. нетто) — видно одразу
                    const notFit = k === "gotowka" && r.payoutPref?.kind === "all_konto" && (r.gotowka ?? 0) > 0.005
                      && r.hours != null && r.hoursDeclared != null && Math.abs(r.hoursDeclared - r.hours) < 0.01; // уперлось у відпрацьовані
                    // «усе на конто цього місяця» (кнопка): конто й готівка — зеленим; години понад
                    // відпрацьовані (кнопка або правило фабрики) — зеленою рамкою, щоб було видно одразу
                    const mark = !r.segments?.length ? kontoAllOf(r) : null;
                    const markCell = !!mark && (k === "ksiegNetto" || k === "konto" || k === "gotowka");
                    const overHours = k === "hoursDeclared" && !untaxedStud(r) && r.hoursDeclared != null && r.hours != null && r.hoursDeclared > r.hours + 0.01;
                    const kontoBtn = k === "gotowka" && !locked && !mark && canKontoAll(r);
                    return (
                      <td key={k} className={`px-1 py-0.5 text-right ${k === "gotowka" ? "group/ka relative" : ""} ${broken ? "bg-rose-100 text-rose-800 ring-1 ring-inset ring-rose-300" : markCell ? "bg-emerald-50 text-emerald-900" : overHours ? "bg-emerald-50 text-emerald-900 ring-1 ring-inset ring-emerald-300" : notFit ? "bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-400" : "bg-amber-50/50 text-slate-700"} ${ci === 0 ? "border-l-2 border-amber-300" : ""}`}
                        title={[broken ? t("Розрив пари: księg. brutto ≠ год. księg. × ставка брутто") : null,
                          notFit ? t("Усе на конто: ця сума не влізла — книжкові години не можуть перевищити відпрацьовані") : null,
                          overHours ? t("Усе на конто: книжкові години більші за відпрацьовані") : null,
                          cellLockTitle(r, k, t)].filter(Boolean).join("\n") || undefined}>
                        {k === "gotowka" && mark && (locked
                          ? <span title={kontoMarkTitle(mark, t)}
                              className="absolute left-1 top-1/2 flex h-5 -translate-y-1/2 items-center rounded-full bg-emerald-600 px-1.5 text-white">
                              <CreditCard className="h-3 w-3" />
                            </span>
                          : <button type="button" disabled={kontoAll.isPending} onClick={() => kontoAll.mutate({ id: r.id, on: false })}
                              title={`${kontoMarkTitle(mark, t)}\n${t("Клік — повернути розклад, як був")}`}
                              className="group/kb absolute left-1 top-1/2 flex h-5 -translate-y-1/2 items-center rounded-full bg-emerald-600 px-1.5 text-white shadow-sm transition hover:bg-slate-600 disabled:opacity-50">
                              <CreditCard className="h-3 w-3 group-hover/kb:hidden" />
                              <Undo2 className="hidden h-3 w-3 group-hover/kb:block" />
                            </button>)}
                        {kontoBtn && (
                          <button type="button" disabled={kontoAll.isPending} onClick={() => kontoAll.mutate({ id: r.id, on: true })}
                            title={t("Усе на конто цього місяця: перенести готівку на конто (можна повернути)")}
                            className="absolute left-1 top-1/2 flex h-5 -translate-y-1/2 items-center rounded-full border border-emerald-300 bg-white px-1.5 text-emerald-700 opacity-40 shadow-sm transition hover:bg-emerald-50 focus:opacity-100 group-hover/ka:opacity-100 disabled:opacity-30">
                            <CreditCard className="h-3 w-3" />
                          </button>
                        )}
                        <div className={k === "gotowka" && (mark || kontoBtn) ? "pl-7" : undefined}>
                          <EditableCell row={r} field={k} value={r[k]} month={month} formula={cellFormula(r, k, t)}
                            locked={locked || cellIsSegLocked(r, k)} />
                        </div>
                      </td>
                    );
                  })}
                </tr>,
                // сегменти порізаного місяця: повноцінні рядки — кожен зі своїм
                // «до виплати», konto/готівкою (за правилами свого статусу) і
                // частками місячних відрахувань; редагуються години і ставки
                ...(openSegs.has(r.id) && r.segments ? r.segments.map((s, si) => (
                  <tr key={`seg-${s.id}`} className={`${segColor(si).bg} ${segColor(si).bgHover} text-[13px]`}>
                    <td className={`sticky left-0 z-10 border-l-2 ${segColor(si).border} ${segColor(si).bgName} px-3 py-0.5`}>
                      <span className="flex w-56 items-center gap-1.5 pl-2">
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${segColor(si).chip}`}>{segRange(s)}</span>
                        {(s.label ?? s.section) && <span className="min-w-0 truncate text-xs font-medium text-slate-600">{s.label ?? s.section}</span>}
                        {(s.isStudent || s.legalStatus === "student") && <span className="shrink-0 rounded bg-sky-50 px-1 text-[10px] font-medium text-sky-700">STUD</span>}
                        {s.under26 && <span className="shrink-0 rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700">&lt;26</span>}
                        {s.legalStatus && s.legalStatus !== "student" && LEGAL_BADGE[s.legalStatus as LegalStatus] && (
                          <span className={`shrink-0 rounded px-1 text-[10px] font-medium ${LEGAL_BADGE[s.legalStatus as LegalStatus]!.cls}`}
                            title={`${t("Форма легалізації")}: ${t(LEGAL_LABEL[s.legalStatus as LegalStatus])}`}>
                            {LEGAL_BADGE[s.legalStatus as LegalStatus]!.short}
                          </span>
                        )}
                        {!locked && si === 0 && (
                          <button type="button" title={t("Обʼєднати сегменти назад в один рядок")}
                            onClick={async () => {
                              if (await confirm({ title: t("Обʼєднати сегменти?"), message: t("Рядок повернеться до одного набору умов, сумарні години збережуться"), confirmText: t("Обʼєднати") })) unsplit.mutate(r.id);
                            }}
                            className="ml-auto shrink-0 rounded p-0.5 text-violet-300 transition hover:bg-violet-100 hover:text-violet-600">
                            <Combine className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    </td>
                    <td />
                    {shownCols.map(d => {
                      const editable = ["hours", "rateBrutto", "rateNetto"].includes(d.key);
                      const v = d.kind === "hr" ? hrVal(s, d.key)
                        : d.kind === "extra" ? s.extras[d.key.slice(7)]
                        : s[d.key as keyof Row & string];
                      if (d.kind === "hr") return <td key={d.key} className="max-w-48 px-1 py-0.5 text-left text-slate-400">{String(v ?? "") || "—"}</td>;
                      const manualH = d.key === "hours" && !!(s.extras as any)?.manualHours;
                      return (
                        <td key={d.key} className={`px-1 py-0.5 text-right text-slate-600 ${d.key === "doWyplaty" ? "bg-red-50/40 font-medium" : ""}`}
                          title={manualH ? t("Години вписані вручну — перебудови сегментів їх не перетирають") : undefined}>
                          <span className="flex items-center justify-end gap-0.5">
                            {manualH && <PencilLine className="h-2.5 w-2.5 shrink-0 text-sky-500" />}
                            <span className="min-w-0 flex-1">
                              {editable
                                ? <EditableCell row={s} field={d.key} value={v} month={month} locked={locked} />
                                : <span className="block px-1 py-1 tabular-nums">{fmt(v) || <span className="text-slate-300">—</span>}</span>}
                            </span>
                          </span>
                        </td>
                      );
                    })}
                    {sensCols.map(([k]) => (
                      <td key={k} className="bg-amber-50/40 px-1 py-0.5 text-right text-slate-700">
                        <span className="block px-1 py-1 tabular-nums">{fmt(s[k]) || <span className="text-slate-300">—</span>}</span>
                      </td>
                    ))}
                  </tr>
                )) : []),
              ];
            })}
          </tbody>
          <tfoot className="sticky bottom-0 z-20">
            <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-800">
              <td className="sticky left-0 z-30 bg-slate-100 px-3 py-2.5">{t("Разом")}</td>
              <td />
              {shownCols.map(d => d.kind === "hr" || ["rateBrutto", "rateNetto"].includes(d.key) ? <td key={d.key} /> : (
                <td key={d.key} className={`px-1.5 py-2.5 text-right tabular-nums ${d.key === "doWyplaty" ? "border-x-2 border-red-200 bg-red-100/60 text-red-700" : ""}`}
                  title={SUM_POS_ONLY.has(d.key) ? t("Мінусові рядки (борг — переноситься в наступний місяць) у суму не входять") : undefined}>
                  {fmt(sum(r => {
                    const v = d.kind === "extra"
                      ? (typeof r.extras[d.key.slice(7)] === "number" ? r.extras[d.key.slice(7)] as number : 0)
                      : r[d.key as keyof Row & string] as number | null;
                    return SUM_POS_ONLY.has(d.key) ? Math.max(0, v ?? 0) : v;
                  }))}
                </td>
              ))}
              {sensCols.map(([k], ci) => (
                <td key={k} className={`bg-amber-100/70 px-1.5 py-2.5 text-right tabular-nums ${ci === 0 ? "border-l-2 border-amber-300" : ""}`}
                  title={SUM_POS_ONLY.has(k) ? t("Мінусові рядки (борг — переноситься в наступний місяць) у суму не входять") : undefined}>
                  {fmt(sum(r => SUM_POS_ONLY.has(k) ? Math.max(0, (r[k] as number | null) ?? 0) : r[k] as number | null))}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

// Підсумок фабрики: ЗП/карта/податки/готівка/економія/аванси/хостел/штрафи/karta pobytu.
// Чутливі позиції — лише коли API віддав закритий шар. Тултіп = формула з числами.
function SummaryBlock({ rows, sensitive }: { rows: Row[]; sensitive: boolean }) {
  const t = useT();
  const sum = (f: (r: Row) => number | null | undefined) => r2(rows.reduce((a, r) => a + (f(r) ?? 0), 0));
  const ex = (r: Row, k: string) => (typeof r.extras[k] === "number" ? (r.extras[k] as number) : 0);
  const z = (n: number) => `${n.toFixed(2)} zł`;

  const total = sum(r => r.doWyplaty); // сира сума — лише для рівняння «Не розписано»
  // до видачі: мінусовий рядок «До виплати» — борг людини (переноситься в
  // наступний місяць), реальну потребу виплат не зменшує — картки рахують
  // лише додатні (як футер «Разом» вкладки і Razem в Excel)
  const totalPay = sum(r => Math.max(0, r.doWyplaty ?? 0));
  const totalMinus = r2(totalPay - total); // скільки боргів не увійшло (довідково)
  // офіс у сводних ведеться брутто, фабрики — нетто «до виплати» (для тултіпа)
  const officePay = sum(r => isSpecial(r.factoryLabel) ? Math.max(0, r.doWyplaty ?? 0) : 0);
  const factoryPay = r2(totalPay - officePay);
  const konto = sum(r => r.konto ?? r.ksiegNetto); // сира — для «Не розписано»
  const kontoPay = sum(r => Math.max(0, r.konto ?? r.ksiegNetto ?? 0));
  const ksiegBrutto = sum(r => (r.ksiegBrutto != null && r.ksiegNetto != null && r.ksiegBrutto > r.ksiegNetto) ? r.ksiegBrutto : 0);
  const workerTax = r2(ksiegBrutto - sum(r => (r.ksiegBrutto != null && r.ksiegNetto != null && r.ksiegBrutto > r.ksiegNetto) ? r.ksiegNetto : 0));
  const taxableBrutto = sum(r => (r.ksiegBrutto != null && r.ksiegNetto != null && r.ksiegBrutto > r.ksiegNetto + 0.01) ? r.ksiegBrutto : 0);
  const employerZus = r2(taxableBrutto * 0.2048);
  const gotowka = sum(r => r.gotowka);
  // до видачі — лише додатна готівка: мінусова (борг людини) касу не зменшує
  const gotowkaPay = sum(r => Math.max(0, r.gotowka ?? 0));
  // не розписано: сума «до виплати» рядків без розкладу konto/готівка (офіс +
  // фабрики, де бухгалтерія ще не заповнила блок); doplataEs — легальний надлишок
  const doplataEsSum = sum(r => ex(r, "doplataEs"));
  const nierozp = r2(total - (konto + gotowka - doplataEsSum));
  // хто саме не розписаний — для тултіпа (рядки, де розклад не покриває виплату)
  const nierozpPeople = rows
    .filter(r => r.doWyplaty != null && Math.abs(((r.konto ?? r.ksiegNetto ?? 0) + (r.gotowka ?? 0) - ex(r, "doplataEs")) - r.doWyplaty) > 0.5)
    .map(r => `${r.workerName ?? r.rawName} (${fmt(r2(r.doWyplaty! - ((r.konto ?? r.ksiegNetto ?? 0) + (r.gotowka ?? 0) - ex(r, "doplataEs"))))} zł)`);
  const nierozpList = nierozpPeople.slice(0, 15).join(", ") + (nierozpPeople.length > 15 ? ` … ${t("і ще")} ${nierozpPeople.length - 15}` : "");
  // економія: якби готівкова частина йшла офіційно — брутто-еквівалент + ZUS
  // роботодавця мінус сама готівка; студенти без податків → економії немає
  const savedParts = rows.reduce((acc, r) => {
    const g = r.gotowka ?? 0;
    if (!g || r.isStudent) return acc;
    const ratio = r.rateBrutto && r.rateNetto && r.rateBrutto > r.rateNetto ? r.rateBrutto / r.rateNetto : STD_RATIO;
    if (ratio <= 1) return acc;
    const bruttoEq = g * ratio;
    return { got: acc.got + g, bruttoEq: acc.bruttoEq + bruttoEq };
  }, { got: 0, bruttoEq: 0 });
  const saved = r2((savedParts.bruttoEq - savedParts.got) + savedParts.bruttoEq * 0.2048);
  const zalA = sum(r => r.zaliczka), zalBd = sum(r => r.zaliczkaBd);
  const zaliczki = r2(zalA + zalBd);
  const hostel = sum(r => r.hostel);
  const karaSum = sum(r => r.kara), karaKl = sum(r => ex(r, "karaKlient")), karaEs = sum(r => ex(r, "karaEs"));
  const kary = r2(karaSum + karaKl + karaEs);
  const kartaPobytu = sum(r => ex(r, "kartaPobytu"));
  const stud = rows.filter(r => r.isStudent === true).length;
  const nonStud = rows.filter(r => r.isStudent === false).length;
  const unknown = rows.length - stud - nonStud;

  const Item = ({ label, value, icon: Icon, tone, formula, textValue }: {
    label: string; value?: number; icon: any; tone: string; formula: string; textValue?: string;
  }) => (
    <div className="group relative flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-3 transition hover:border-slate-300 hover:shadow-sm">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${tone}`}>
        <Icon className="h-4.5 w-4.5" />
      </span>
      <div className="min-w-0">
        <div className="truncate text-[11px] text-slate-400">{label}</div>
        <div className="text-sm font-bold tabular-nums text-slate-800">{textValue ?? z(value!)}</div>
      </div>
      <div className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 hidden w-max max-w-md whitespace-pre-line rounded-lg bg-slate-800 px-3 py-2 text-[11px] leading-relaxed text-white shadow-xl group-hover:block">
        {formula}
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <Item label={t("Загальна ЗП")} value={totalPay} icon={Coins} tone="bg-slate-800 text-white"
        formula={(officePay > 0
          ? `${t("Σ колонки «До виплати»")}: ${t("фабрики (нетто)")} ${z(factoryPay)} + ${t("офіс (брутто)")} ${z(officePay)} = ${z(totalPay)}`
          : `${t("Σ колонки «До виплати» по рядках фабрики")} = ${z(totalPay)}`)
          + (totalMinus > 0.005 ? `\n${t("Мінусові рядки (борг — переноситься в наступний місяць) у суму не входять")}: ${z(totalMinus)}` : "")} />
      {sensitive && <Item label={t("ЗП на карту")} value={kontoPay} icon={CreditCard} tone="bg-sky-50 text-sky-600"
        formula={`${t("Σ «Księg. netto (конто)» — офіційна частина, що йде на рахунок")} = ${z(kontoPay)}. ${t("Лише рядки, де розклад уже заповнений у сводній.")}`
          + (kontoPay - konto > 0.005 ? `\n${t("Мінусові рядки (борг — переноситься в наступний місяць) у суму не входять")}: ${z(r2(kontoPay - konto))}` : "")} />}
      {sensitive && <Item label={t("ЗП готівкою")} value={gotowkaPay} icon={Banknote} tone="bg-amber-50 text-amber-600"
        formula={`${t("Σ колонки «Готівка» (лише додатні; мінусова готівка — борг, до видачі не входить)")} = ${z(gotowkaPay)}. ${t("Лише рядки, де розклад уже заповнений у сводній.")}`} />}
      {sensitive && nierozp > 0.5 && <Item label={t("Не розписано (конто/готівка)")} value={nierozp} icon={CircleAlert} tone="bg-slate-100 text-slate-500"
        formula={`${t("Загальна ЗП − (На карту + Готівка − Dopłata ES) — офіс і фабрики, де бухгалтерія ще не розписала офіційну частину")}: ${z(total)} − (${z(konto)} + ${z(gotowka)} − ${z(doplataEsSum)}) = ${z(nierozp)}${nierozpPeople.length ? `\n${t("Люди")}: ${nierozpList}` : ""}`} />}
      {sensitive && <Item label={t("Зекономлено на готівці (оцінка)")} value={saved} icon={PiggyBank} tone="bg-emerald-50 text-emerald-600"
        formula={`${t("Якби готівку платили офіційно: (брутто-еквівалент − готівка) + брутто-еквівалент × 20,48% ZUS. Студенти не рахуються — у них податків немає.")} (${z(savedParts.bruttoEq)} − ${z(savedParts.got)}) + ${z(savedParts.bruttoEq)} × 0,2048 = ${z(saved)}`} />}
      {sensitive && <Item label={t("Податки разом (я плачу)")} value={r2(workerTax + employerZus)} icon={Wallet} tone="bg-rose-600 text-white"
        formula={`${t("Утримання з працівника + ZUS роботодавця — повна податкова вартість офіційної частини")}: (${z(ksiegBrutto)} − ${z(r2(ksiegBrutto - workerTax))}) + ${z(taxableBrutto)} × 0,2048 = ${z(workerTax)} + ${z(employerZus)} = ${z(r2(workerTax + employerZus))}`} />}
      <Item label={t("Аванси (zaliczki)")} value={zaliczki} icon={HandCoins} tone="bg-violet-50 text-violet-600"
        formula={`Σ Zaliczka + Σ Zaliczka BD = ${z(zalA)} + ${z(zalBd)} = ${z(zaliczki)}`} />
      <Item label={t("Хостел")} value={hostel} icon={Home} tone="bg-slate-100 text-slate-600"
        formula={`${t("Σ колонки Hostel")} = ${z(hostel)}`} />
      <Item label={t("Штрафи (разом)")} value={kary} icon={Gavel} tone="bg-orange-50 text-orange-600"
        formula={`Σ Kara + ${t("Кара клієнта")} + ${t("Кара ES")} = ${z(karaSum)} + ${z(karaKl)} + ${z(karaEs)} = ${z(kary)}`} />
      <Item label={t("Karta pobytu")} value={kartaPobytu} icon={IdCard} tone="bg-slate-100 text-slate-600"
        formula={`${t("Σ колонки Karta pobytu")} = ${z(kartaPobytu)}`} />
      <Item label={t("Студенти / не студенти")} icon={GraduationCap} tone="bg-sky-50 text-sky-600"
        textValue={`${stud} / ${nonStud}${unknown ? ` (+${unknown})` : ""}`}
        formula={t("Студент = без податків (netto = brutto). Невідомо — статус у сводній не вказаний.") + (unknown ? ` +${unknown} ${t("невідомо")}` : "")} />
    </div>
  );
}

// Вкладка «Підсумок»: розбивка місяця по містах і фабриках із проміжними
// підсумками міст і загальним рядком. Закриті колонки — лише з sensitive.
function TotalBreakdown({ rows, sensitive }: { rows: Row[]; sensitive: boolean }) {
  const t = useT();
  const ex = (r: Row, k: string) => (typeof r.extras[k] === "number" ? (r.extras[k] as number) : 0);
  // розгорнуті фабрики: клік по рядку → знизу список людей із цифрами
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpand = (k: string) => setExpanded(prev => {
    const n = new Set(prev);
    n.has(k) ? n.delete(k) : n.add(k);
    return n;
  });
  // *Pay-поля — «до видачі»: лише додатні (мінусовий рядок = борг людини,
  // переноситься в наступний місяць і суму виплат не зменшує); сирі pay/konto/
  // gotowka лишаються для рівняння «Не розп.»
  type Agg = { count: number; hours: number; pay: number; payPay: number; konto: number; kontoPay: number; gotowka: number; gotowkaPay: number; doplata: number; zaliczki: number; hostel: number; kary: number; students: number };
  const zero = (): Agg => ({ count: 0, hours: 0, pay: 0, payPay: 0, konto: 0, kontoPay: 0, gotowka: 0, gotowkaPay: 0, doplata: 0, zaliczki: 0, hostel: 0, kary: 0, students: 0 });
  const add = (a: Agg, r: Row) => {
    a.count += 1;
    a.hours += r.hours ?? 0;
    a.pay += r.doWyplaty ?? 0;
    a.payPay += Math.max(0, r.doWyplaty ?? 0);
    a.konto += r.konto ?? r.ksiegNetto ?? 0;
    a.kontoPay += Math.max(0, r.konto ?? r.ksiegNetto ?? 0);
    a.gotowka += r.gotowka ?? 0;
    a.gotowkaPay += Math.max(0, r.gotowka ?? 0);
    a.doplata += ex(r, "doplataEs");
    a.zaliczki += (r.zaliczka ?? 0) + (r.zaliczkaBd ?? 0);
    a.hostel += r.hostel ?? 0;
    a.kary += (r.kara ?? 0) + ex(r, "karaKlient") + ex(r, "karaEs");
    if (r.isStudent) a.students += 1;
  };
  // не розписано = виплата без розкладу konto/готівка (блок ще не заповнений)
  const nierozpOf = (a: Agg) => r2(a.pay - (a.konto + a.gotowka - a.doplata));
  // місто → фабрика → агрегат (офісні вкладки і додаткові студенти — під «Офіс»)
  const { cities, grand } = useMemo(() => {
    const byCity = new Map<string, Map<string, Agg>>();
    const grand = zero();
    for (const r of rows) {
      const c = isSpecial(r.factoryLabel) ? OFFICE_CITY : r.city;
      const m = byCity.get(c) ?? byCity.set(c, new Map()).get(c)!;
      const a = m.get(r.factoryLabel) ?? m.set(r.factoryLabel, zero()).get(r.factoryLabel)!;
      add(a, r);
      add(grand, r);
    }
    const cities = [...byCity.entries()]
      .sort((a, b) => (a[0] === OFFICE_CITY ? 1 : 0) - (b[0] === OFFICE_CITY ? 1 : 0) || a[0].localeCompare(b[0]))
      .map(([c, m]) => {
        const total = zero();
        const factories = [...m.entries()].sort((a, b) => b[1].pay - a[1].pay || a[0].localeCompare(b[0]));
        for (const [, a] of factories) {
          total.count += a.count; total.hours += a.hours; total.pay += a.pay; total.payPay += a.payPay;
          total.konto += a.konto; total.kontoPay += a.kontoPay;
          total.gotowka += a.gotowka; total.gotowkaPay += a.gotowkaPay; total.doplata += a.doplata; total.zaliczki += a.zaliczki;
          total.hostel += a.hostel; total.kary += a.kary; total.students += a.students;
        }
        return { city: c, factories, total };
      });
    return { cities, grand };
  }, [rows]);

  // не розписані люди групи — для тултіпа на сумі «Не розп.»
  const rowNierozp = (r: Row) => r.doWyplaty != null
    && Math.abs(((r.konto ?? r.ksiegNetto ?? 0) + (r.gotowka ?? 0) - ex(r, "doplataEs")) - r.doWyplaty) > 0.5;
  const nierozpNames = (list: Row[]) => {
    const ppl = list.filter(rowNierozp).map(r => r.workerName ?? r.rawName);
    if (!ppl.length) return undefined;
    return `${t("Не розписані")}: ${ppl.slice(0, 20).join(", ")}${ppl.length > 20 ? ` … ${t("і ще")} ${ppl.length - 20}` : ""}`;
  };
  const num = (v: number) => <td className="bg-orange-50/40 px-2 py-1.5 text-right tabular-nums">{fmt(r2(v))}</td>;
  const cells = (a: Agg, payCls = "", nierozpTitle?: string) => (
    <>
      <td className="px-2 py-1.5 text-right tabular-nums">{a.count}</td>
      <td className="bg-sky-50/40 px-2 py-1.5 text-right tabular-nums">{fmt(r2(a.hours))}</td>
      <td className={`border-x-2 border-red-100 bg-red-50/60 px-2 py-1.5 text-right font-semibold tabular-nums ${payCls}`}
        title={a.payPay - a.pay > 0.005 ? `${t("Мінусові рядки (борг — переноситься в наступний місяць) у суму не входять")}: ${fmt(r2(a.payPay - a.pay))} zł` : undefined}>{fmt(r2(a.payPay))}</td>
      {sensitive && <td className="bg-amber-50/50 px-2 py-1.5 text-right tabular-nums">{fmt(r2(a.kontoPay))}</td>}
      {sensitive && <td className="bg-amber-50/50 px-2 py-1.5 text-right tabular-nums">{fmt(r2(a.gotowkaPay))}</td>}
      {sensitive && (
        <td className={`bg-amber-50/50 px-2 py-1.5 text-right tabular-nums ${nierozpTitle ? "cursor-help text-amber-600 underline decoration-dotted underline-offset-2" : "text-slate-400"}`}
          title={nierozpTitle}>
          {nierozpOf(a) > 0.5 ? fmt(nierozpOf(a)) : ""}
        </td>
      )}
      {num(a.zaliczki)}
      {num(a.hostel)}
      {num(a.kary)}
      <td className="px-2 py-1.5 text-right tabular-nums text-sky-700">{a.students}</td>
    </>
  );

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-slate-100 bg-gradient-to-r from-slate-50 to-white px-4 py-3 text-sm font-bold tracking-tight text-slate-800">
        {t("Розбивка по містах і фабриках")}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="border-b-2 border-slate-200 bg-slate-100/80">
            <tr className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2.5 text-left">{t("Фабрика")}</th>
              <th className="px-2 py-2.5 text-right">{t("Людей")}</th>
              <th className="bg-sky-100/70 px-2 py-2.5 text-right text-sky-800">{t("Години")}</th>
              <th className="border-x-2 border-red-200 bg-red-100/70 px-2 py-2.5 text-right text-red-700">{t("До виплати")}</th>
              {sensitive && <th className="bg-amber-100/80 px-2 py-2.5 text-right text-amber-700">{t("На карту")}</th>}
              {sensitive && <th className="bg-amber-100/80 px-2 py-2.5 text-right text-amber-700">{t("Готівка")}</th>}
              {sensitive && <th className="bg-amber-100/80 px-2 py-2.5 text-right text-amber-700" title={t("Виплата, для якої бухгалтерія ще не розписала конто/готівку")}>{t("Не розп.")}</th>}
              <th className="bg-orange-100/60 px-2 py-2.5 text-right text-orange-800">{t("Аванси")}</th>
              <th className="bg-orange-100/60 px-2 py-2.5 text-right text-orange-800">{t("Хостел")}</th>
              <th className="bg-orange-100/60 px-2 py-2.5 text-right text-orange-800">{t("Штрафи")}</th>
              <th className="px-2 py-2.5 text-right">{t("Студ.")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {cities.map(({ city, factories, total }) => [
              <tr key={`c-${city}`} className="border-y border-slate-200 bg-slate-100">
                <td className="px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">
                  {city === OFFICE_CITY ? "🏢 " : ""}{t(city)}
                </td>
                {cells(total, "", nierozpNames(rows.filter(r => (isSpecial(r.factoryLabel) ? OFFICE_CITY : r.city) === city)))}
              </tr>,
              ...factories.flatMap(([f, a]) => {
                const k = `${city}|${f}`;
                const people = rows
                  .filter(r => r.factoryLabel === f && (isSpecial(r.factoryLabel) ? OFFICE_CITY : r.city) === city)
                  .sort((x, y) => (x.workerName ?? x.rawName).localeCompare(y.workerName ?? y.rawName, "pl"));
                const open = expanded.has(k);
                const out = [
                  <tr key={k} onClick={() => { if (window.getSelection()?.toString()) return; toggleExpand(k); }}
                    className={`cursor-pointer ${open ? "bg-red-50/50" : "hover:bg-red-50/30"}`}
                    title={t("Клікни, щоб розгорнути список людей")}>
                    <td className="whitespace-nowrap px-3 py-1.5 pl-6 text-slate-600">
                      <span className="mr-1 inline-block w-3 text-slate-400">{open ? "▾" : "▸"}</span>
                      {f === EXTRA_STUDENTS ? "🎓 " : ""}{f === EXTRA_STUDENTS ? t(f) : f}
                    </td>
                    {cells(a, "", nierozpNames(people))}
                  </tr>,
                ];
                if (open) out.push(
                  <tr key={`${k}-detail`}>
                    <td colSpan={sensitive ? 11 : 8} className="bg-slate-50/60 px-3 pb-2 pt-1">
                      <table className="w-full text-[13px]">
                        <tbody className="divide-y divide-slate-100">
                          {people.map(r => (
                            <tr key={r.id} className={rowNierozp(r) ? "text-amber-700" : "text-slate-600"}>
                              <td className="py-1 pl-9">
                                {r.workerId
                                  ? <Link href={`/workers/${r.workerId}`} className="hover:text-red-600 hover:underline">{r.workerName ?? r.rawName}</Link>
                                  : (r.workerName ?? r.rawName)}
                                {rowNierozp(r) && <span className="ml-1" title={t("не розписано конто/готівку")}>⚠</span>}
                              </td>
                              <td className="w-16 py-1 text-right tabular-nums" />
                              <td className="w-20 py-1 text-right tabular-nums">{fmt(r2(r.hours ?? 0))}</td>
                              <td className="w-24 py-1 text-right font-semibold tabular-nums">{fmt(r2(r.doWyplaty ?? 0))}</td>
                              {sensitive && <td className="w-24 py-1 text-right tabular-nums">{fmt(r2(r.konto ?? r.ksiegNetto ?? 0))}</td>}
                              {sensitive && <td className="w-24 py-1 text-right tabular-nums">{fmt(r2(r.gotowka ?? 0))}</td>}
                              {sensitive && <td className="w-20 py-1 text-right tabular-nums text-amber-600">
                                {rowNierozp(r) ? fmt(r2((r.doWyplaty ?? 0) - ((r.konto ?? r.ksiegNetto ?? 0) + (r.gotowka ?? 0) - ex(r, "doplataEs")))) : ""}
                              </td>}
                              <td className="w-20 py-1 text-right tabular-nums">{fmt(r2((r.zaliczka ?? 0) + (r.zaliczkaBd ?? 0)))}</td>
                              <td className="w-20 py-1 text-right tabular-nums">{fmt(r2(r.hostel ?? 0))}</td>
                              <td className="w-20 py-1 text-right tabular-nums">{fmt(r2((r.kara ?? 0) + ex(r, "karaKlient") + ex(r, "karaEs")))}</td>
                              <td className="w-14 py-1 text-right">{r.isStudent ? "🎓" : ""}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>,
                );
                return out;
              }),
            ])}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-800">
              <td className="px-3 py-2.5">{t("Разом")}</td>
              {cells(grand, "text-red-700", nierozpNames(rows))}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

// Додавання людини у сводну фабрики: пошук по базі (рядок префілиться з
// профілю) або створення нового працівника — профіль зʼявляється автоматично.
// «Усе на конто» для кількох людей вкладки: вибрати, у кого готівковий залишок
// перенести на конто цього місяця, і повернути тих, кого перенесли раніше. Іде тим
// самим порядковим запитом, що й кнопка в клітинці (окремого масового ендпойнта нема).
function KontoAllModal({ month, label, candidates, marked, locked, onRow, onClose }: {
  month: string; label: string; candidates: Row[]; marked: Row[]; locked: boolean;
  onRow: (r: Row) => void; onClose: () => void;
}) {
  const t = useT();
  const nameOf = (r: Row) => r.workerName ?? r.rawName;
  // людей із побажанням у профілі («N год» / «сума» на конто) типово не чіпаємо — там готівка свідома
  const hasOwnSplit = (r: Row) => r.payoutPref?.kind === "hours" || r.payoutPref?.kind === "amount";
  const [picked, setPicked] = useState<Set<number>>(() => new Set(candidates.filter(r => !hasOwnSplit(r)).map(r => r.id)));
  const [busy, setBusy] = useState(false);
  const toggle = (id: number) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const run = async (ids: number[], on: boolean) => {
    setBusy(true);
    let done = 0; const failed: string[] = []; const failedIds = new Set<number>();
    for (const id of ids) {
      try { onRow(await post<Row>(`/svodni/rows/${id}/konto-all`, { on })); done++; }
      catch (e: any) { failed.push(e?.message ?? String(e)); failedIds.add(id); }
    }
    setBusy(false);
    if (done) toast.success(on ? t("Перенесено на конто: {n}", { n: done }) : t("Повернуто як було: {n}", { n: done }));
    if (failed.length) toast.error(`${t("Не вдалося ({n})", { n: failed.length })}: ${failed[0]}`);
    if (on) setPicked(failedIds); // кого не вдалося — лишаються вибраними
  };
  const pickedRows = candidates.filter(r => picked.has(r.id));
  const pickedCash = r2(pickedRows.reduce((a, r) => a + (r.gotowka ?? 0), 0));
  const z = (v: number | null | undefined) => `${fmt(r2(v ?? 0))} zł`;
  return (
    <Modal open onClose={onClose} title={`${t("Усе на конто")} — ${label} · ${month}`} size="lg">
      <p className="mb-3 text-sm text-slate-500">
        {t("Готівкова частина переноситься на конто лише в сводній цього місяця — профіль не змінюється, наступного місяця людина рахується як звичайно. Księgowe години при цьому стають більшими за відпрацьовані. Будь-кого можна повернути.")}
      </p>
      {candidates.length > 0 && (
        <div className="mb-4">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("Є і конто, і готівка")} · {candidates.length}</span>
            <button type="button" className="ml-auto text-xs font-medium text-emerald-700 hover:underline"
              onClick={() => setPicked(picked.size === candidates.length ? new Set() : new Set(candidates.map(r => r.id)))}>
              {picked.size === candidates.length ? t("Зняти всі") : t("Вибрати всіх")}
            </button>
          </div>
          <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-8 px-2 py-1.5" />
                  <th className="px-2 py-1.5 text-left font-semibold">{t("Працівник")}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">{t("Конто")}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">{t("Готівка")}</th>
                  <th className="whitespace-nowrap px-2 py-1.5 text-right font-semibold">{t("Стане на конто")}</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map(r => (
                  <tr key={r.id} onClick={() => !busy && toggle(r.id)}
                    className={`cursor-pointer border-t border-slate-100 ${picked.has(r.id) ? "bg-emerald-50/60" : "hover:bg-slate-50"}`}>
                    <td className="px-2 py-1.5 text-center">
                      <input type="checkbox" checked={picked.has(r.id)} readOnly disabled={busy} />
                    </td>
                    <td className="px-2 py-1.5">
                      <span className="font-medium text-slate-800">{nameOf(r)}</span>
                      {hasOwnSplit(r) && (
                        <span className="ml-2 whitespace-nowrap rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                          {t("побажання в профілі")}: {r.payoutPref!.kind === "hours" ? `${fmt(r.payoutPref!.value ?? 0)} ${t("год")}` : z(r.payoutPref!.value)}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-slate-600">{z(kontoOf(r))}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-amber-700">{z(r.gotowka)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums text-emerald-700">{z(kontoOf(r) + (r.gotowka ?? 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {marked.length > 0 && (
        <div className="mb-4">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("Уже все на конто (вручну)")} · {marked.length}</span>
            {!locked && marked.length > 1 && (
              <button type="button" disabled={busy} className="ml-auto text-xs font-medium text-slate-600 hover:underline disabled:opacity-50"
                onClick={() => run(marked.map(r => r.id), false)}>{t("Повернути всім")}</button>
            )}
          </div>
          <div className="max-h-48 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
            {marked.map(r => {
              const m = kontoAllOf(r);
              return (
                <div key={r.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                  <CreditCard className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span className="font-medium text-slate-800">{nameOf(r)}</span>
                  <span className="tabular-nums text-emerald-700">{z(kontoOf(r))}</span>
                  <span className="truncate text-xs text-slate-400">{[m?.by, m?.at].filter(Boolean).join(", ")}</span>
                  {!locked && (
                    <button type="button" disabled={busy} onClick={() => run([r.id], false)}
                      className="ml-auto flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                      <Undo2 className="h-3 w-3" /> {t("Повернути")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {!candidates.length && !marked.length && <p className="mb-4 text-sm text-slate-400">{t("На цій вкладці більше немає людей з готівковим залишком.")}</p>}
      <div className="flex items-center justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("Закрити")}</Button>
        {candidates.length > 0 && (
          <Button disabled={!pickedRows.length} loading={busy} onClick={() => run(pickedRows.map(r => r.id), true)}>
            <CreditCard className="h-4 w-4" /> {t("На конто ({n})", { n: pickedRows.length })}{pickedRows.length ? ` · ${z(pickedCash)}` : ""}
          </Button>
        )}
      </div>
    </Modal>
  );
}

function AddPersonModal({ month, city, factoryLabel, onClose }: {
  month: string; city: string; factoryLabel: string; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const { data: workers } = useQuery<{ id: number; fullName: string; factoryName?: string | null; isActive?: boolean }[]>({
    queryKey: ["workers"], queryFn: () => get("/workers"),
  });
  const addRow = useMutation({
    mutationFn: (p: { workerId?: number; newWorkerName?: string; force?: boolean }) =>
      post<Row>("/svodni/rows", { periodMonth: month, city, factoryLabel, ...p }),
    onSuccess: (created) => {
      qc.setQueryData<Data>(["svodni", month], old => old ? { ...old, rows: [...old.rows, created] } : old);
      qc.invalidateQueries({ queryKey: ["workers"] });
      toast.success(t("Додано"));
      onClose();
    },
    onError: (e: any, vars) => {
      // 409 — схожа людина вже є: підтвердження перед свідомим створенням дубля
      if (e.status === 409 && window.confirm(`${e.message}\n\n${t("Створити нового працівника все одно?")}`)) addRow.mutate({ ...vars, force: true });
      else if (e.status !== 409) toast.error(e.message);
    },
  });
  const needle = q.trim().toLowerCase();
  const found = (workers ?? [])
    .filter(w => needle && w.fullName.toLowerCase().includes(needle))
    .slice(0, 12);
  const exact = (workers ?? []).some(w => w.fullName.toLowerCase() === needle);

  return (
    <Modal open onClose={onClose} title={`${t("Додати людину")} — ${factoryLabel} · ${month}`}>
      <div className="space-y-3">
        <Input autoFocus placeholder={t("Імʼя працівника (пошук по базі або нове)")} value={q} onChange={e => setQ(e.target.value)} />
        {needle.length >= 2 && (
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {found.map(w => (
              <button key={w.id} onClick={() => addRow.mutate({ workerId: w.id })} disabled={addRow.isPending}
                className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-sm transition hover:border-red-300 hover:bg-red-50/40">
                <span className="font-medium text-slate-700">{w.fullName}</span>
                <span className="text-xs text-slate-400">{w.factoryName ?? ""}{w.isActive === false ? ` · ${t("звільнений")}` : ""}</span>
              </button>
            ))}
            {!exact && (
              <button onClick={() => addRow.mutate({ newWorkerName: q.trim() })} disabled={addRow.isPending}
                className="flex w-full items-center gap-2 rounded-lg border border-dashed border-emerald-300 bg-emerald-50/50 px-3 py-2 text-left text-sm font-medium text-emerald-700 transition hover:bg-emerald-50">
                <UserPlus className="h-4 w-4" /> {t("Створити нового працівника")} «{q.trim()}»
              </button>
            )}
          </div>
        )}
        <p className="text-[11px] leading-relaxed text-slate-400">
          {t("Рядок префілиться з профілю (ставки, студент, до-26, дата народження). Новому працівнику профіль створюється автоматично — далі його можна заповнювати прямо з таблиці: правки ставок/статусів синхронізуються з профілем і підтягнуться в наступні місяці.")}
        </p>
      </div>
    </Modal>
  );
}

// Панель незматчених: привʼязка людини зі сводної до працівника системи
function UnmatchedPanel() {
  const t = useT();
  const qc = useQueryClient();
  const { data } = useQuery<{ people: Unmatched[] }>({ queryKey: ["svodni-unmatched"], queryFn: () => get("/svodni/unmatched") });
  const people = data?.people ?? [];
  const link = useMutation({
    mutationFn: (p: { rawName: string; city: string; workerId?: number; status: string }) => post("/svodni/link", p),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["svodni"] }); qc.invalidateQueries({ queryKey: ["svodni-unmatched"] }); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <Card className="mb-4 overflow-hidden">
      <div className="flex items-center gap-2 border-b border-slate-100 bg-gradient-to-r from-amber-50 to-white px-4 py-3">
        <Users className="h-4 w-4 text-amber-500" />
        <span className="text-sm font-bold text-slate-800">{t("Не привʼязані до працівників")}</span>
        <Badge color="amber">{people.length}</Badge>
      </div>
      {!people.length ? <div className="p-4 text-sm text-slate-400">{t("Всі рядки привʼязані")} 🎉</div> : (
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {people.map(p => (
                <tr key={`${p.city}-${p.rawName}`} className="even:bg-slate-50/60 hover:bg-red-50/30">
                  <td className="px-4 py-2 font-semibold text-slate-700">{p.rawName}</td>
                  <td className="px-2 py-2 text-slate-500">{t(p.city)} · {p.factories.join(", ")}</td>
                  <td className="px-2 py-2">
                    <span className="flex flex-wrap gap-1">
                      {p.months.map(m => <span key={m} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{m.slice(5)}.{m.slice(2, 4)}</span>)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap justify-end gap-1">
                      {p.candidates.length === 0 && <span className="text-[11px] text-slate-300">{t("кандидатів немає")}</span>}
                      {p.candidates.map(c => (
                        <button key={c.id} onClick={() => link.mutate({ rawName: p.rawName, city: p.city, workerId: c.id, status: "confirmed" })}
                          className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200 transition hover:bg-emerald-100"
                          title={t("Привʼязати до")}>
                          <Link2 className="mr-0.5 inline h-3 w-3" />{c.name}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// Модалка Excel-експорту: обсяг (все/місто/фабрика) + вибір стовпчиків.
// Вибір колонок запам'ятовується в браузері. Каталог — дзеркало бекенду
// (GET /svodni/excel), сенситивні пункти показуються лише з закритим доступом.
const XLS_COL_DEFS: { key: string; label: string; sensitive?: boolean }[] = [
  { key: "nrOsobowy", label: "Nr osobowy" },
  { key: "section", label: "Stanowisko" },
  { key: "hoursNotified", label: "Год. повід." },
  { key: "hours", label: "Години" },
  { key: "rateBrutto", label: "Ставка бр." },
  { key: "rateNetto", label: "Ставка нет." },
  { key: "premia", label: "Премія" },
  { key: "zaliczka", label: "Zaliczka" },
  { key: "zaliczkaBd", label: "Zaliczka BD" },
  { key: "hostel", label: "Hostel" },
  { key: "odziez", label: "Odzież" },
  { key: "dojazd", label: "Dojazd" },
  { key: "kara", label: "Kara" },
  { key: "komornik", label: "Komornik" },
  { key: "kaucja", label: "Kaucja" },
  { key: "potracenia", label: "Potrącenia" },
  { key: "brutto", label: "Brutto" },
  { key: "doWyplaty", label: "До виплати" },
  { key: "legalStatus", label: "Księgowość (статус)" },
  { key: "hoursDeclared", label: "Год. księg.", sensitive: true },
  { key: "ksiegBrutto", label: "Księg. brutto", sensitive: true },
  { key: "ksiegNetto", label: "Księg. netto", sensitive: true },
  { key: "konto", label: "Konto", sensitive: true },
  { key: "gotowka", label: "Готівка", sensitive: true },
  { key: "kontoNr", label: "Nr konta", sensitive: true },
];

function ExcelModal({ month, city, factory, sensitive, onClose }: {
  month: string; city: string | null; factory: string | null; sensitive: boolean; onClose: () => void;
}) {
  const t = useT();
  const defs = XLS_COL_DEFS.filter(d => sensitive || !d.sensitive);
  const [scope, setScope] = useState<"all" | "city" | "factory">(factory ? "factory" : city ? "city" : "all");
  const [cols, setCols] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("svodni.xlsCols") ?? "null");
      if (Array.isArray(saved) && saved.length) return new Set(saved.filter(k => defs.some(d => d.key === k)));
    } catch { /* ignore */ }
    return new Set(defs.map(d => d.key));
  });
  const toggle = (k: string) => setCols(prev => {
    const n = new Set(prev);
    n.has(k) ? n.delete(k) : n.add(k);
    try { localStorage.setItem("svodni.xlsCols", JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });
  const params = new URLSearchParams({ month, cols: [...cols].join(",") });
  if (scope !== "all" && city) params.set("city", city);
  if (scope === "factory" && factory) params.set("factory", factory);
  return (
    <Modal open onClose={onClose} title={t("Скачати Excel сводної")}>
      <div className="space-y-4">
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("Що скачати")}</div>
          <div className="flex flex-wrap gap-1.5">
            <button onClick={() => setScope("all")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "all" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{t("Вся сводна")} · {month}</button>
            {city && <button onClick={() => setScope("city")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "city" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{t(city)}</button>}
            {factory && <button onClick={() => setScope("factory")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "factory" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{factory}</button>}
          </div>
        </div>
        <div>
          <div className="mb-1.5 flex items-center gap-3 text-xs">
            <span className="font-semibold uppercase tracking-wide text-slate-400">{t("Стовпчики")}</span>
            <button className="text-red-600 hover:underline" onClick={() => setCols(new Set(defs.map(d => d.key)))}>{t("всі")}</button>
            <button className="text-red-600 hover:underline" onClick={() => setCols(new Set())}>{t("жодного")}</button>
          </div>
          <div className="flex max-h-64 flex-wrap gap-1.5 overflow-y-auto">
            {defs.map(d => {
              const on = cols.has(d.key);
              return (
                <button key={d.key} onClick={() => toggle(d.key)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${on
                    ? d.sensitive ? "bg-amber-50 text-amber-700 ring-1 ring-amber-300" : "bg-red-50 text-red-700 ring-1 ring-red-200"
                    : "bg-slate-50 text-slate-400 ring-1 ring-slate-200 line-through"}`}>
                  {t(d.label)}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">{t("Ім'я і фабрика включаються завжди; документ формується польською.")}</p>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          {/* порожній список сервер трактує як «усі» — без вибору не качаємо */}
          {cols.size > 0 ? (
            <a href={`/api/svodni/excel?${params.toString()}`} onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700">
              <Download className="h-4 w-4" /> {t("Скачати")}
            </a>
          ) : (
            <span className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg bg-slate-200 px-3 py-2 text-sm font-semibold text-slate-400"
              title={t("Вибери хоча б один стовпчик")}>
              <Download className="h-4 w-4" /> {t("Скачати")}
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}

// Лісти до Gratyfikant nexo: превʼю людей з сумами й попередженнями
// (без PESEL / умова скінчилась / нема / інша фірма — знімок умов вантажиться
// в Налаштуваннях → Gratyfikant), галочки прибирають непотрібних, файл —
// Імʼя | PESEL | Дата виплати | Сума (одна фірма за раз). Кнопка — лише sensitive.
type GratPreviewRow = { rowId: number; name: string; pesel: string; factoryLabel: string; kwota: number; warnings: string[] };
const GRAT_WARN: Record<string, string> = {
  no_pesel: "без PESEL",
  unlinked: "не привʼязаний до профілю",
  umowa_none: "немає умови",
  umowa_expired: "умова скінчилась",
  umowa_other_firm: "умова в іншій фірмі",
};
function GratyfikantModal({ month, city, factory, rows, onClose }: {
  month: string; city: string | null; factory: string | null; rows: Row[]; onClose: () => void;
}) {
  const t = useT();
  const eligible = useMemo(() => rows.filter(r => !isSpecial(r.factoryLabel) && ((r.konto ?? 0) > 0)), [rows]);
  const firms = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of eligible) if (r.firm) m.set(r.firm, (m.get(r.firm) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [eligible]);
  const [firm, setFirm] = useState<string>(() => firms[0]?.[0] ?? "");
  const [scope, setScope] = useState<"all" | "city" | "factories">(factory ? "factories" : "all");
  const [selFactories, setSelFactories] = useState<Set<string>>(() => new Set(factory ? [factory] : []));
  const firmFactories = useMemo(() => {
    const set = new Set<string>();
    for (const r of eligible) if (r.firm === firm) set.add(r.factoryLabel);
    return [...set].sort((a, b) => a.localeCompare(b, "pl"));
  }, [eligible, firm]);
  const params = new URLSearchParams({ month, firm });
  if (scope === "city" && city) params.set("city", city);
  if (scope === "factories" && selFactories.size) params.set("factories", [...selFactories].join(","));
  const { data: preview, isLoading } = useQuery<{
    payDate: string; umowySnapshot: boolean; rows: GratPreviewRow[]; totals: { count: number; sum: number };
  }>({
    queryKey: ["grat-preview", month, firm, scope, [...selFactories].join(","), city],
    queryFn: () => get(`/svodni/gratyfikant-preview?${params.toString()}`),
    enabled: !!firm && (scope !== "factories" || selFactories.size > 0),
  });
  const [payDate, setPayDate] = useState("");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!preview) return;
    setPayDate(d => d || preview.payDate);
    // дефолт: відзначені всі без попереджень; попереджені — зняті
    setChecked(new Set(preview.rows.filter(r => !r.warnings.length).map(r => r.rowId)));
  }, [preview]);
  const toggle = (id: number) => setChecked(prev => {
    const n = new Set(prev);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });
  const selRows = (preview?.rows ?? []).filter(r => checked.has(r.rowId));
  const selSum = Math.round(selRows.reduce((a, r) => a + r.kwota, 0) * 100) / 100;
  const dl = new URLSearchParams(params);
  dl.set("payDate", payDate);
  dl.set("rows", selRows.map(r => r.rowId).join(","));
  return (
    <Modal open onClose={onClose} title={t("Ліста до Gratyfikanta")}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("Фірма (podmiot)")}</div>
            <div className="flex flex-wrap gap-1.5">
              {firms.map(([f, n]) => (
                <button key={f} onClick={() => { setFirm(f); setSelFactories(new Set()); }}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${firm === f ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                  {f} · {n}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("Скоуп")}</div>
            <div className="flex flex-wrap gap-1.5">
              <button onClick={() => setScope("all")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "all" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{t("Вся фірма")}</button>
              {city && <button onClick={() => setScope("city")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "city" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{t(city)}</button>}
              <button onClick={() => setScope("factories")} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scope === "factories" ? "bg-red-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{t("Вибрані фабрики")}</button>
            </div>
          </div>
          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("Дата виплати")}</div>
            <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm focus:border-red-400 focus:outline-none" />
          </div>
        </div>
        {scope === "factories" && (
          <div className="flex flex-wrap gap-1.5">
            {firmFactories.map(f => {
              const on = selFactories.has(f);
              return (
                <button key={f} onClick={() => setSelFactories(prev => { const n = new Set(prev); on ? n.delete(f) : n.add(f); return n; })}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${on ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "bg-slate-50 text-slate-400 ring-1 ring-slate-200"}`}>
                  {f}
                </button>
              );
            })}
          </div>
        )}
        {preview && !preview.umowySnapshot && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
            {t("Знімок умов ще не завантажено (Налаштування → Gratyfikant) — попередження про умови недоступні.")}
          </p>
        )}
        <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200">
          {isLoading ? <div className="p-4"><Spinner /></div> : (
            <table className="w-full text-sm">
              <tbody>
                {(preview?.rows ?? []).map(r => (
                  <tr key={r.rowId} className={`border-b border-slate-100 last:border-0 ${checked.has(r.rowId) ? "" : "opacity-50"}`}>
                    <td className="w-8 px-2 py-1.5"><input type="checkbox" checked={checked.has(r.rowId)} onChange={() => toggle(r.rowId)} /></td>
                    <td className="px-2 py-1.5">{r.name}
                      {r.warnings.map(w => (
                        <span key={w} className="ml-1.5 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 ring-1 ring-rose-200">{t(GRAT_WARN[w] ?? w)}</span>
                      ))}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-xs text-slate-500">{r.pesel || "—"}</td>
                    <td className="px-2 py-1.5 text-xs text-slate-400">{r.factoryLabel}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{r.kwota.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-sm text-slate-500">
            {t("Вибрано")}: <b>{selRows.length}</b> / {preview?.rows.length ?? 0} · {t("разом")}: <b className="tabular-nums">{selSum.toFixed(2)}</b>
          </span>
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          {selRows.length > 0 && payDate ? (
            <a href={`/api/svodni/gratyfikant?${dl.toString()}`} onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700">
              <Download className="h-4 w-4" /> {t("Скачати лісту")}
            </a>
          ) : (
            <span className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg bg-slate-200 px-3 py-2 text-sm font-semibold text-slate-400">
              <Download className="h-4 w-4" /> {t("Скачати лісту")}
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}

// «Історія очищень» місяця: знімки вкладок (усі міста) з відновленням.
// Відновлення повертає рядки знімка; якщо вкладка тим часом наповнилась —
// поточні рядки самі йдуть у журнал (restore_replace), нічого не губиться.
function ClearsModal({ month, items, onClose }: { month: string; items: ClearSnap[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const restore = useMutation({
    mutationFn: (id: number) => post<{ restored: number; replaced: number; remarked: number }>(`/svodni/clears/${id}/restore`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["svodni"] });
      qc.invalidateQueries({ queryKey: ["svodni-clears"] });
      toast.success((r.replaced
        ? t("Відновлено {n} рядків; {m} поточних пішли в журнал", { n: r.restored, m: r.replaced })
        : t("Відновлено {n} рядків", { n: r.restored }))
        + (r.remarked ? ` · ${t("{n} знять знову «знято»", { n: r.remarked })}` : ""));
    },
    onError: (e: any) => toast.error(e.message),
  });
  const when = (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  return (
    <Modal open onClose={onClose} title={`${t("Історія очищень")} · ${month}`} size="lg">
      {!items.length ? <Empty>{t("Записів ще немає")}</Empty> : (
        <div className="space-y-2">
          {items.map(c => (
            <div key={c.id} className={`rounded-xl border px-3 py-2.5 ${c.restoredAt ? "border-slate-200 bg-slate-50/60" : "border-rose-200 bg-rose-50/40"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-800">{c.factoryLabel}</span>
                <span className="text-xs text-slate-500">{t(c.city)}</span>
                <Badge color={c.reason === "clear" ? "rose" : "amber"}>{c.reason === "clear" ? t("очищено") : t("витіснено відновленням")}</Badge>
                <span className="text-xs text-slate-500">{t("{n} рядків", { n: c.rowCount })}{c.released ? ` · ${t("{n} знять", { n: c.released })}` : ""} · {when(c.clearedAt)}{c.clearedByName ? ` · ${c.clearedByName}` : ""}</span>
                <span className="ml-auto">
                  {c.restoredAt
                    ? <Badge color="green">{t("відновлено")} {when(c.restoredAt)}</Badge>
                    : <Button variant="secondary" loading={restore.isPending}
                        onClick={async () => {
                          if (await confirm({ title: t("Відновити знімок?"), confirmText: t("Відновити"),
                            message: `${c.factoryLabel} · ${month}\n${t("Рядки знімка повернуться у вкладку. Якщо вкладка зараз не порожня — її поточні рядки підуть у журнал.")}` }))
                            restore.mutate(c.id);
                        }}>
                        <History className="h-4 w-4" /> {t("Відновити")}
                      </Button>}
                </span>
              </div>
              {c.preview.length > 0 && (
                <div className="mt-1 truncate text-xs text-slate-500">
                  {c.preview.join(", ")}{c.rowCount > c.preview.length ? ` … (+${c.rowCount - c.preview.length})` : ""}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AbsenceNoteButton } from "../components/AbsenceNote";
import { Zap, CheckCircle2, RefreshCw, Download, Send, X, GripVertical, Users, Check, Pencil, Link2, Car, Mail, Ban, Copy, Eraser } from "lucide-react";
import { toast } from "sonner";
import {
  get, post, patch, del, type Factory, type ScheduleEntry, type OrderRequirement, type Worker,
  DAYS, DAY_UK, DAY_FULL, SHIFT_UK, type DayCode, type ShiftCode,
} from "../lib/api";
import { upcomingWeeks, dayDate, isoDayDate } from "../lib/dates";
import { terminatedOn } from "../lib/termination";
import { useConfirm } from "../components/confirm";
import { usePersisted, useMe } from "../lib/hooks";
import { can } from "../lib/roles";
import { WeekSelect } from "../components/WeekSelect";
import { Button, Select, Card, Badge, Empty, Modal, Input, Label } from "../components/ui";
import { PageHeader } from "../components/Layout";
import { dotClass, badgeClass, genderIcon, genderClass } from "../lib/colors";
import { useT } from "../lib/i18n";

type ReserveItem = { workerId: number; name: string; code: string | null; positionId?: number | null; gender?: string | null };
type PositionLite = { id: number; name: string; color: string };
type SchedResp = {
  week: { id: number; weekStart: string; status: string } | null;
  entries: ScheduleEntry[];
  reserve: Record<string, ReserveItem[]>;
  available: Record<string, ReserveItem[]>;
  peopleIds?: number[]; // люди фабрики в цей тиждень (основна ∪ чинна в тижні додаткова)
  approved: boolean;
  factory: { shiftCount: number; usesAvailability: boolean; genMode?: string; usesPositions?: boolean; usesGender?: boolean; shiftTimes?: { start: string; end: string }[] } | null;
  assignments: Record<string, { driverId: number; driverName: string | null }[]>;
  drivers: { id: number; name: string }[];
  orders: Record<string, number>;
  orderReq: Record<string, OrderRequirement[]>;
  positions: PositionLite[];
  unplanned: Record<string, { id: number; name: string; workerId: number | null; replacesName: string | null }[]>;
  absenceByWorker: Record<string, { status: string; reason: string | null }>;
  substituteFor: Record<string, string>;
  cancelledCells: string[];
  shiftOverrides: Record<string, { start: string; end: string }>; // "day-shift" → разовий час зміни на цю дату
  workerNotes?: Record<number, string>; // примітка профілю (лише workerNote/svodniSensitive)
  aptBlocked?: Record<number, Record<number, string[]>>; // фабрика → працівник → дати, коли ліміт 18 з 36 місяців вичерпано (#90)
  noContract?: Record<number, string[]>; // дати тижня без підписаної умови на фабрику/фірму (#45, поденно)
};
type DragData =
  | { kind: "entry"; id: number; day: DayCode; shift: ShiftCode }
  | { kind: "reserve"; workerId: number; day: DayCode; shift: ShiftCode }
  | { kind: "available"; workerId: number; day: DayCode };

const SHIFT_CODES: ShiftCode[] = ["1", "2", "3", "4", "5", "6"];
const gridColsClass = (n: number) =>
  n <= 1 ? "md:grid-cols-1" : n === 2 ? "md:grid-cols-2" : n === 3 ? "md:grid-cols-3" : "md:grid-cols-3 lg:grid-cols-4";

// Мінімальна пауза між змінами (год); менше — помаранчеве попередження (= services/restGap.ts)
const MIN_REST_HOURS = 5;

const shiftDot: Record<ShiftCode, string> = { "1": "bg-sky-500", "2": "bg-amber-500", "3": "bg-violet-500", "4": "bg-emerald-500", "5": "bg-pink-500", "6": "bg-cyan-500" };


export default function Schedule() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: allFactories = [] } = useQuery<Factory[]>({ queryKey: ["factories"], queryFn: () => get("/factories") });
  // зарплатні фабрики без планування (Лодзь/Познань) у графіку не світяться
  const factories = allFactories.filter(f => f.usesScheduling !== false);

  const [factoryId, setFactoryId] = usePersisted<string>("sel.factory", "");
  const urlWeek = new URLSearchParams(location.search).get("week") ?? "";
  const [weekStart, setWeekStart] = useState(urlWeek || upcomingWeeks()[0]!.value);
  // тиждень — в URL (?week=), щоб повернення з профілю працівника (?from=) відкривало той самий тиждень
  useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get("week") === weekStart) return;
    u.searchParams.set("week", weekStart);
    window.history.replaceState(null, "", u.pathname + u.search);
  }, [weekStart]);
  const profileHref = (workerId: number) => `/workers/${workerId}?from=${encodeURIComponent(`/schedule?week=${weekStart}`)}`;
  const [over, setOver] = useState("");
  const [approveOpen, setApproveOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [dayApprove, setDayApprove] = useState<DayCode | null>(null); // day-level approve modal
  const [addTo, setAddTo] = useState<{ day: DayCode; shift: ShiftCode } | null>(null); // manual add (incl. past shifts)
  const [addQuery, setAddQuery] = useState("");
  const [linkTo, setLinkTo] = useState<{ id: number; name: string; day: DayCode; shift: ShiftCode } | null>(null); // link a free-text unplanned extra to a real worker
  const [linkQuery, setLinkQuery] = useState("");
  const [cancelTo, setCancelTo] = useState<{ day: DayCode; shift: ShiftCode } | null>(null); // cancel a whole day+shift cell
  const [extraTo, setExtraTo] = useState<{ day: DayCode; shift?: ShiftCode } | null>(null); // one-off shift for a single day
  const [genOpen, setGenOpen] = useState(false); // generate options (replace vs augment)
  const [copyFrom, setCopyFrom] = useState<DayCode | null>(null); // «заповнити тиждень як цей день»

  useEffect(() => { if (!factoryId && factories.length) setFactoryId(String(factories[0]!.id)); }, [factories]);

  const { data, isFetching } = useQuery<SchedResp>({
    queryKey: ["schedule", factoryId, weekStart], enabled: !!factoryId && !!weekStart,
    queryFn: () => get(`/schedule?weekStart=${weekStart}&factoryId=${factoryId}`),
  });
  const reload = () => qc.invalidateQueries({ queryKey: ["schedule"] });
  // All active workers of this factory — for manually adding someone (e.g. found out after the shift).
  const { data: allWorkers = [] } = useQuery<Worker[]>({ queryKey: ["workers"], queryFn: () => get("/workers"), enabled: !!factoryId });
  // люди фабрики = основна ∪ додаткова, чинна в ТИЖНІ графіку (peopleIds з GET /schedule): минулий тиждень бачить
  // фабрику, що вже закінчилась, а заплановане на потім переведення ще «чуже» (сервер попросить підтвердження);
  // extraFactoryIds з GET /workers (чинні сьогодні) — лише поки графік вантажиться
  const weekPeople = useMemo(() => new Set(data?.peopleIds ?? []), [data?.peopleIds]);
  const ofFactory = (w: Worker) => String(w.factoryId) === factoryId
    || (data?.peopleIds ? weekPeople.has(w.id) : (w.extraFactoryIds ?? []).some(id => String(id) === factoryId));
  const factoryWorkers = allWorkers.filter(w => w.isActive && ofFactory(w));

  const factory = factories.find(f => String(f.id) === factoryId);
  const facName = factory?.name ?? "";
  const me = useMe();
  const week = data?.week;
  const approved = !!data?.approved;
  const editable = can(me, "editData"); // driver = read-only
  // worked shifts are locked per-cell until you tap "edit" on that specific shift
  const [editCells, setEditCells] = useState<Set<string>>(new Set());
  const toggleEditCell = (key: string) => setEditCells(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
  // reset per-cell edit toggles when switching week/factory (keys would otherwise leak across views)
  useEffect(() => { setEditCells(new Set()); }, [weekStart, factoryId]);
  const entries = data?.entries ?? [];
  const reserve = data?.reserve ?? {};
  const available = data?.available ?? {};
  const orders = data?.orders ?? {};
  const orderReq = data?.orderReq ?? {};
  const positions = data?.positions ?? [];
  const posById = new Map(positions.map(p => [p.id, p]));
  const posName = (id: number | null | undefined) => id == null ? t("Без посади") : (posById.get(id)?.name ?? "?");
  const posColor = (id: number | null | undefined) => id == null ? "slate" : (posById.get(id)?.color ?? "slate");
  const unplanned = data?.unplanned ?? {};
  const absenceByWorker = data?.absenceByWorker ?? {};
  const substituteFor = data?.substituteFor ?? {};
  const cancelledCells = new Set(data?.cancelledCells ?? []);
  const shiftOverrides = data?.shiftOverrides ?? {};
  const workerNotes = data?.workerNotes ?? {};
  const noContract = data?.noContract ?? {};
  // «!» поденно: запис — на свою дату, резерв — якщо є хоч один день тижня без умови (#45)
  const noContractOn = (workerId: number, day: DayCode) => (noContract[workerId] ?? []).includes(isoDayDate(weekStart, DAYS.indexOf(day)));
  const aptEntry = (e: { factoryId: number; workerId: number; day: DayCode }) => (data?.aptBlocked?.[e.factoryId]?.[e.workerId] ?? []).includes(isoDayDate(weekStart, DAYS.indexOf(e.day))); // ліміт 18 з 36 місяців (#90)
  const noContractAny = (workerId: number) => (noContract[workerId]?.length ?? 0) > 0;
  // з приміткою імʼя бере свою ширину, а примітка — решту (стискається до 📝), інакше імʼя тягнеться на всю
  const nameFlex = (id: number | null | undefined) => id != null && workerNotes[id] ? "flex-initial" : "flex-1";
  // A shift "has happened" once its start time has passed → show actuals, lock editing.
  const factoryShiftsArr = data?.factory?.shiftTimes ?? factory?.shifts ?? [];
  // Compare in Warsaw wall-clock (independent of the viewer's timezone)
  const warsawNowMs = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Warsaw" })).getTime();
  const shiftStarted = (dayIndex: number, shift: ShiftCode) => {
    const t = shiftOverrides[`${DAYS[dayIndex]}-${shift}`]?.start ?? factoryShiftsArr[Number(shift) - 1]?.start;
    if (!t) return false;
    const d = new Date(weekStart + "T00:00:00");
    d.setDate(d.getDate() + dayIndex);
    const [h, m] = t.split(":").map(Number);
    d.setHours(h ?? 0, m ?? 0, 0, 0);
    return warsawNowMs() >= d.getTime();
  };
  // Замалий відпочинок між змінами одного працівника (< MIN_REST_HOURS год між кінцем
  // однієї і стартом іншої, в т.ч. нічна → ранкова): картка помаранчева. Дзеркало
  // серверної логіки services/restGap.ts (тут — лише зміни цієї фабрики за тиждень).
  const restGapByEntry = useMemo(() => {
    const toMin = (x: string) => { const [h, m] = x.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
    const interval = (di: number, tm: { start: string; end: string }) => {
      const start = di * 24 * 60 + toMin(tm.start);
      let dur = toMin(tm.end) - toMin(tm.start);
      if (dur <= 0) dur += 24 * 60;
      return { start, end: start + dur };
    };
    const byWorker = new Map<number, { id: number; start: number; end: number }[]>();
    for (const e of data?.entries ?? []) {
      if (e.status === "absent") continue;
      const tm = shiftOverrides[`${e.day}-${e.shift}`] ?? factoryShiftsArr[Number(e.shift) - 1];
      if (!tm) continue;
      (byWorker.get(e.workerId) ?? byWorker.set(e.workerId, []).get(e.workerId)!).push({ id: e.id, ...interval(DAYS.indexOf(e.day as DayCode), tm) });
    }
    const out = new Map<number, number>();
    for (const list of byWorker.values()) {
      if (list.length < 2) continue;
      for (const a of list) for (const b of list) {
        if (a.id === b.id) continue;
        const gap = Math.max(b.start - a.end, a.start - b.end) / 60;
        if (gap < MIN_REST_HOURS && (!out.has(a.id) || gap < out.get(a.id)!)) out.set(a.id, Math.round(gap * 10) / 10);
      }
    }
    return out;
  }, [data?.entries, shiftOverrides, factoryShiftsArr]);
  const usesAvailability = data?.factory?.usesAvailability ?? factory?.usesAvailability ?? true;
  const usesPositions = data?.factory?.usesPositions ?? factory?.usesPositions ?? false;
  const usesGender = data?.factory?.usesGender ?? factory?.usesGender ?? false;
  const shiftCount = data?.factory?.shiftCount ?? factory?.shiftCount ?? 3;
  // Segregate a shift's workers by position (factory order) then gender, with group labels.
  const grank = (g?: string | null) => g === "female" ? 0 : g === "male" ? 1 : 2;
  const byName = (a: ScheduleEntry, b: ScheduleEntry) => (a.workerName ?? "").localeCompare(b.workerName ?? "", "pl");
  const posOrderIds: (number | null)[] = (() => {
    const fromFac = (factory?.positions ?? []).map(p => p.positionId);
    return [...(fromFac.length ? fromFac : positions.map(p => p.id)), null];
  })();
  // Flat comparators mirroring groupEntries order: position (factory order) → gender → name.
  const nameCmp = (a?: string | null, b?: string | null) => (a ?? "").localeCompare(b ?? "", "pl");
  const prank = (pid?: number | null) => { const i = posOrderIds.indexOf(pid ?? null); return i === -1 ? posOrderIds.length : i; };
  const byGroupThenName = (a: ScheduleEntry, b: ScheduleEntry) =>
    (usesPositions ? prank(a.positionId) - prank(b.positionId) : 0) || (usesGender ? grank(a.gender) - grank(b.gender) : 0) || byName(a, b);
  const poolOrder = (a: ReserveItem, b: ReserveItem) =>
    (usesPositions ? prank(a.positionId) - prank(b.positionId) : 0) || (usesGender ? grank(a.gender) - grank(b.gender) : 0) || nameCmp(a.name, b.name);
  const groupEntries = (items: ScheduleEntry[]): { key: string; label: string | null; color: string; items: ScheduleEntry[] }[] => {
    if (!usesPositions && !usesGender) return [{ key: "all", label: null, color: "slate", items: [...items].sort(byName) }];
    if (usesPositions) {
      return posOrderIds.map(pid => ({
        key: String(pid), label: pid == null ? t("Без посади") : posName(pid), color: posColor(pid),
        items: items.filter(e => (e.positionId ?? null) === pid).sort((a, b) => (usesGender ? grank(a.gender) - grank(b.gender) : 0) || byName(a, b)),
      })).filter(g => g.items.length > 0);
    }
    return ([["female", t("Жінки")], ["male", t("Чоловіки")], [null, "—"]] as const).map(([g, label]) => ({
      key: String(g), label, color: "slate", items: items.filter(e => (e.gender ?? null) === g).sort(byName),
    })).filter(g => g.items.length > 0);
  };
  // Колонки змін дня: налаштовані фабрикою ∪ зміни, де реально є записи цього дня,
  // ∪ разові зміни (override часу на дату). Зайва колонка НІКОЛИ не ховає наявний
  // графік — зміна кількості змін фабрики не «губить» записи.
  const dayShiftCodes = (day: DayCode): ShiftCode[] => {
    const set = new Set<ShiftCode>(SHIFT_CODES.slice(0, shiftCount));
    for (const e of entries) if (e.day === day) set.add(e.shift as ShiftCode);
    for (const k of Object.keys(shiftOverrides)) {
      const i = k.lastIndexOf("-");
      if (k.slice(0, i) === day) set.add(k.slice(i + 1) as ShiftCode);
    }
    return SHIFT_CODES.filter(s => set.has(s));
  };
  // ISO-дата дня тижня (для API разових змін)
  const isoDay = (di: number) => {
    const d = new Date(weekStart + "T00:00:00");
    d.setDate(d.getDate() + di);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const hasContent = entries.length > 0 || Object.keys(reserve).length > 0 || Object.values(available).some(a => a.length > 0);

  // Очистка майбутнього графіку фабрики (зміни, що ще не почались) — минулі лишаються
  const clearWeek = useMutation({
    mutationFn: () => post("/schedule/clear", { weekStart, factoryId: Number(factoryId) }),
    onSuccess: (r: any) => { reload(); toast.success(t("Видалено записів: {n}", { n: r.cleared ?? 0 })); },
    onError: (e: any) => toast.error(e.message),
  });
  const generate = useMutation({ mutationFn: (augment: boolean) => post("/schedule/generate", { weekStart, factoryId: Number(factoryId), augment }),
    onSuccess: (r: any) => { reload(); setGenOpen(false); toast.success(t("Згенеровано: {n} призначень", { n: r.totalAssigned }), { description: (r.shortages ?? []).length ? t("Є нестачі ({n})", { n: r.shortages.length }) : t("Усі замовлення виконані") }); },
    onError: (e: any) => toast.error(e.message) });
  const saveOverride = useMutation({
    mutationFn: (v: { date: string; shift: ShiftCode; start: string; end: string }) => post("/schedule/shift-override", { factoryId: Number(factoryId), ...v }),
    onSuccess: () => { reload(); setExtraTo(null); toast.success(t("Разову зміну збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const deleteOverride = useMutation({
    mutationFn: (v: { date: string; shift: ShiftCode }) => del(`/schedule/shift-override?factoryId=${factoryId}&date=${v.date}&shift=${v.shift}`),
    onSuccess: () => { reload(); setExtraTo(null); toast.success(t("Разову зміну прибрано")); },
    onError: (e: any) => toast.error(e.message),
  });
  // затвердження тижня: Drive + за вибором email фабриці і/або розсилка працівникам у Telegram
  // (вибір «кого інформувати», як у «Затвердити день»; зголошення #3, 01.11.2026)
  const approve = useMutation({
    mutationFn: async (p: { sendEmail: boolean; tg: boolean }) => {
      const r: any = await post("/schedule/approve", { weekStart, factoryId: Number(factoryId), sendEmail: p.sendEmail });
      const messages: string[] = [...(r.messages ?? [])];
      if (p.tg) { const n: any = await post("/schedule/notify", { weekStart, factoryId: Number(factoryId) }); messages.push(`Telegram: ${n.workersNotified ?? 0}${n.workersSkipped ? ` · ${t("без TG:")} ${n.workersSkipped}` : ""}`); }
      return messages;
    },
    onSuccess: (msgs) => { reload(); setApproveOpen(false); toast.success(t("Затверджено"), { description: msgs.join(" · ") }); }, onError: (e: any) => toast.error(e.message) });
  const emailSend = useMutation({ mutationFn: (day: DayCode | null) => post("/schedule/email", { weekStart, factoryId: Number(factoryId), day }),
    onSuccess: (r: any) => { setEmailOpen(false); toast.success("Email", { description: r.message }); }, onError: (e: any) => toast.error(e.message) });
  const notify = useMutation({ mutationFn: () => post("/schedule/notify", { weekStart, factoryId: Number(factoryId) }),
    onSuccess: (r: any) => toast.success(t("Розіслано"), { description: `${t("Працівників:")} ${r.workersNotified} · ${t("водій:")} ${r.driverNotified ? t("так") : "—"}${r.workersSkipped ? ` · ${t("без TG:")} ${r.workersSkipped}` : ""}` }), onError: (e: any) => toast.error(e.message) });
  // Per-day approve: Telegram to workers and/or email to the factory client, both scoped to one day
  const approveDay = useMutation({
    mutationFn: async (p: { day: DayCode; tg: boolean; em: boolean }) => {
      const messages: string[] = [];
      if (p.tg) { const r: any = await post("/schedule/notify", { weekStart, factoryId: Number(factoryId), day: p.day }); messages.push(`Telegram: ${r.workersNotified ?? 0}`); }
      if (p.em) { const r: any = await post("/schedule/email", { weekStart, factoryId: Number(factoryId), day: p.day }); messages.push(`Email: ${r.message}`); }
      return messages;
    },
    onSuccess: (msgs) => { reload(); setDayApprove(null); toast.success(t("Затверджено"), { description: msgs.join(" · ") }); },
    onError: (e: any) => toast.error(e.message),
  });
  const addEntry = useMutation({
    mutationFn: async (v: { workerId: number; day: DayCode; shift: ShiftCode }) => {
      try {
        return await post("/schedule/entry", { weekStart, factoryId: Number(factoryId), ...v });
      } catch (e: any) {
        // чужа фабрика (нема в профілі): сервер просить підтвердити — фабрика стане додатковою, потрібна умова (01.10.2026)
        if (e?.status !== 409 || e?.data?.code !== "factory_not_in_profile") throw e;
        const wName = allWorkers.find(w => w.id === v.workerId)?.fullName ?? "";
        const okAdd = await confirm({
          title: t("Фабрики {factory} немає в профілі {name}", { factory: e.data.factoryName ?? facName, name: wName }),
          message: t("Якщо поставити в графік, фабрика додасться до профілю як додаткова{company} і потрібна буде нова умова на неї. Ставити?", { company: e.data.companyName ? ` (${t("роботодавець")}: ${e.data.companyName})` : "" }),
          confirmText: t("Поставити в графік"),
        });
        if (!okAdd) return null;
        const r = await post("/schedule/entry", { weekStart, factoryId: Number(factoryId), ...v, addFactory: true });
        toast.info(t("Фабрику {factory} додано до профілю як додаткову — потрібна умова", { factory: e.data.factoryName ?? facName }));
        return r;
      }
    },
    onSuccess: (r: any) => {
      if (r === null) return;
      reload();
      if (r?.restGapHours != null) toast.warning(t("Замало часу на відпочинок між змінами: {h} год", { h: r.restGapHours }), { description: t("Людина стоїть у двох змінах поспіль — перевірте, чи це свідомо.") });
    },
    onError: (e: any) => toast.error(e.message),
  });
  const moveEntry = useMutation({ mutationFn: (v: { id: number; shift: ShiftCode }) => patch(`/schedule/entry/${v.id}`, { shift: v.shift }), onSuccess: reload, onError: (e: any) => toast.error(e.message) });
  const removeEntry = useMutation({ mutationFn: (id: number) => del(`/schedule/entry/${id}`), onSuccess: reload });
  const setStatus = useMutation({ mutationFn: (v: { id: number; status: string }) => patch(`/schedule/entry/${v.id}/status`, { status: v.status }), onSuccess: reload, onError: (e: any) => toast.error(e.message) });
  const linkUnplanned = useMutation({ mutationFn: (v: { id: number; workerId: number }) => post(`/unplanned/${v.id}/link`, { workerId: v.workerId }),
    onSuccess: (r: any) => { reload(); toast.success(t("Прив'язано")); if (r?.factoryAdded) toast.info(t("Фабрику {factory} додано до профілю як додаткову — потрібна умова", { factory: r.factoryAdded })); }, onError: (e: any) => toast.error(e.message) });
  const cancelShift = useMutation({
    mutationFn: (v: { day: DayCode; shift: ShiftCode; notifyWorkers: boolean; notifyDrivers: boolean }) =>
      post("/schedule/shift-cancel", { weekStart, factoryId: Number(factoryId), ...v }),
    onSuccess: (r: any) => {
      reload(); setCancelTo(null);
      toast.success(t("Зміну скасовано"), { description: `${t("Сповіщено працівників:")} ${r.workersNotified ?? 0} · ${t("водіїв:")} ${r.driversNotified ?? 0}` });
    },
    onError: (e: any) => toast.error(e.message),
  });
  const restoreShift = useMutation({
    mutationFn: (v: { day: DayCode; shift: ShiftCode }) => post("/schedule/shift-restore", { weekStart, factoryId: Number(factoryId), ...v }),
    onSuccess: () => { reload(); toast.success(t("Зміну відновлено"), { description: t("Водіїв призначте заново — призначення не відновлюються.") }); },
    onError: (e: any) => toast.error(e.message),
  });

  const byDayShift = (d: DayCode, s: ShiftCode) => entries.filter(e => e.day === d && e.shift === s);

  // ── drag-and-drop (payload travels in dataTransfer) ──
  const startDrag = (e: React.DragEvent, payload: DragData) => {
    if (!editable) { e.preventDefault(); return; }
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "move";
  };
  const handleDrop = (day: DayCode, shift: ShiftCode, zone: "assigned" | "reserve") => (e: React.DragEvent) => {
    e.preventDefault(); setOver("");
    if (!editable) return;
    let p: DragData;
    try { p = JSON.parse(e.dataTransfer.getData("text/plain")); } catch { return; }
    if (!p || p.day !== day) return; // only within the same day
    if (zone === "assigned") {
      if (p.kind === "reserve" || p.kind === "available") addEntry.mutate({ workerId: p.workerId, day, shift });
      else if (p.shift !== shift) moveEntry.mutate({ id: p.id, shift });
    } else if (p.kind === "entry") {
      removeEntry.mutate(p.id);
    }
  };
  const overProps = (k: string) => ({
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); if (over !== k) setOver(k); },
    onDragLeave: () => setOver(o => (o === k ? "" : o)),
  });

  return (
    <>
      <PageHeader title={t("Графіки")} subtitle={facName ? t("Фабрика: {name}", { name: facName }) : undefined} />

      {/* Week picker + factory/actions: pinned under the top bar while the grid
          scrolls (md+ only — on phones the wrapped buttons would eat the screen).
          top-[52px] = desktop top-bar height − 1px overlap; -mx-8/px-8 undo the
          main padding so the opaque strip spans the full content column. */}
      <div className="mb-4 md:sticky md:top-[52px] md:z-20 md:-mx-8 md:bg-page md:px-8 md:pb-3 md:pt-2 md:shadow-[0_6px_10px_-8px_rgb(15_23_42/0.12)]">
      {/* Week picker (buttons) */}
      <WeekSelect value={weekStart} onChange={setWeekStart} className="mb-4" />

      {/* Factory + actions */}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={factoryId} onChange={e => setFactoryId(e.target.value)} className="w-44">
          {factories.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
        {approved ? <Badge color="green">{t("Затверджено")}</Badge> : week ? <Badge color="amber">{t("Чернетка")}</Badge> : <Badge>{t("Немає графіку")}</Badge>}
        {!editable && <Badge color="slate">{t("Лише перегляд")}</Badge>}
        <div className="flex-1" />
        {editable && <>
          <Button variant="secondary" loading={generate.isPending}
            onClick={() => { entries.length ? setGenOpen(true) : generate.mutate(false); }}>
            {entries.length ? <RefreshCw className="h-4 w-4" /> : <Zap className="h-4 w-4" />} {entries.length ? t("Перегенерувати") : t("Згенерувати")}
          </Button>
          {(() => {
            const clearable = entries.filter(e => !shiftStarted(DAYS.indexOf(e.day as DayCode), e.shift as ShiftCode)).length;
            return (
              <Button variant="secondary" loading={clearWeek.isPending} disabled={!clearable}
                onClick={async () => {
                  if (await confirm({
                    title: t("Очистити графік?"),
                    message: t("Буде видалено {n} записів майбутніх змін фабрики «{name}» на цьому тижні. Минулі зміни і призначення водіїв не чіпаються.", { n: clearable, name: facName }),
                    danger: true, confirmText: t("Очистити"),
                  })) clearWeek.mutate();
                }}>
                <Eraser className="h-4 w-4" /> {t("Очистити")}
              </Button>
            );
          })()}
          <a href={`/api/schedule/excel?weekStart=${weekStart}&factoryId=${factoryId}`}
            className={`inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 ${entries.length ? "" : "pointer-events-none opacity-50"}`}>
            <Download className="h-4 w-4" /> Excel
          </a>
          <Button variant="secondary" loading={notify.isPending} disabled={!entries.length}
            onClick={async () => { if (await confirm({ title: t("Розіслати в Telegram?"), message: t("Працівникам фабрики «{name}» прийде їхній графік, а головному водію — повний список.", { name: facName }), confirmText: t("Розіслати") })) notify.mutate(); }}>
            <Send className="h-4 w-4" /> {t("Розіслати")}
          </Button>
          <Button variant="secondary" disabled={!entries.length} onClick={() => setEmailOpen(true)}>
            <Mail className="h-4 w-4" /> Email
          </Button>
          <Button variant={approved ? "secondary" : "success"} disabled={!entries.length} onClick={() => setApproveOpen(true)}>
            <CheckCircle2 className="h-4 w-4" /> {approved ? t("Затвердити зміни") : t("Затвердити")}
          </Button>
        </>}
      </div>

      {isFetching && <div className="mt-3 h-0.5 animate-pulse rounded bg-red-400" />}
      </div>{/* /sticky header */}
      {editable && hasContent && <p className="mb-3 text-xs text-slate-400">💡 {t("Перетягуйте людей між змінами")}{usesAvailability ? t(", запасом") : ""} {t("та списком вільних.")} {approved && t("Графік затверджено — заміни теж можна вносити.")}</p>}

      {!hasContent ? (
        <Empty>{usesAvailability
          ? t("Графіку ще немає. Перевірте замовлення й доступність, тоді натисніть «Згенерувати».")
          : t("Немає активних працівників цієї фабрики. Додайте працівників і замовлення, тоді «Згенерувати» або перетягніть вручну.")}</Empty>
      ) : (
        <div className="space-y-4">
          {DAYS.map((day, di) => {
            const dayAvail = available[day] ?? [];
            const shifts = dayShiftCodes(day);
            return (
              <Card key={day} className="overflow-hidden">
                <div className="flex items-baseline gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2">
                  <span className="text-sm font-semibold text-slate-700">{DAY_FULL[day]}</span>
                  <span className="text-xs font-medium text-slate-400">{dayDate(weekStart, di)}</span>
                  <div className="ml-auto flex items-center gap-1">
                    {editable && (
                      <button
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-violet-600 hover:bg-violet-50"
                        title={t("Разова зміна на цей день: додати зміну поза стандартним набором або змінити час наявної")}
                        onClick={() => setExtraTo({ day })}>
                        ➕ {t("Зміна")}
                      </button>
                    )}
                    {entries.some(e => e.day === day) && (<>
                      {editable && (
                        <button
                          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-sky-600 hover:bg-sky-50"
                          title={t("Скопіювати людей цього дня в ті самі зміни інших днів тижня")}
                          onClick={() => setCopyFrom(day)}>
                          <Copy className="h-3 w-3" /> {t("На тиждень")}
                        </button>
                      )}
                      <a
                        href={`/api/schedule/excel?weekStart=${weekStart}&factoryId=${factoryId}&day=${day}`}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                        title={t("Скачати графік на цей день")}>
                        <Download className="h-3 w-3" /> {t("Скачати")}
                      </a>
                      {editable && (
                        <button
                          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-emerald-600 hover:bg-emerald-50 disabled:opacity-50"
                          disabled={approveDay.isPending}
                          title={t("Затвердити день: розіслати працівникам і/або надіслати на фабрику")}
                          onClick={() => setDayApprove(day)}>
                          <CheckCircle2 className="h-3 w-3" /> {t("Затвердити")}
                        </button>
                      )}
                    </>)}
                  </div>
                </div>
                <div className={`grid grid-cols-1 divide-y divide-slate-100 ${gridColsClass(shifts.length)} md:divide-x md:divide-y-0`}>
                  {shifts.map(shift => {
                    const list = byDayShift(day, shift);
                    const res = reserve[`${day}-${shift}`] ?? [];
                    const aKey = `${day}-${shift}-a`, rKey = `${day}-${shift}-r`;
                    const ordered = orders[`${day}-${shift}`] ?? 0;
                    const inShift = list.length;
                    const short = ordered > 0 && inShift < ordered;
                    const filled = ordered > 0 ? Math.min(100, Math.round((inShift / ordered) * 100)) : 0;
                    const isPast = shiftStarted(di, shift);
                    const cellEditing = editable && editCells.has(`${day}-${shift}`);
                    const extras = unplanned[`${day}-${shift}`] ?? [];
                    const cancelled = cancelledCells.has(`${day}-${shift}`);
                    return (
                      <div key={shift} className={`p-3 ${cancelled ? "bg-rose-50/40" : ""}`}>
                        {cancelled && (
                          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-medium text-rose-700">
                            <span>❌ {t("Зміну скасовано — пропуски не рахуються")}</span>
                            {editable && (
                              <button onClick={() => restoreShift.mutate({ day, shift })} disabled={restoreShift.isPending}
                                className="shrink-0 rounded border border-rose-300 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50">
                                {t("Відновити")}
                              </button>
                            )}
                          </div>
                        )}
                        <div className="mb-2">
                          <div className="flex items-center gap-2">
                            <span className={`h-2.5 w-2.5 rounded-full ${shiftDot[shift]}`} />
                            <span className="text-xs font-medium text-slate-600">{SHIFT_UK[shift]}</span>
                            {/* години зміни фабрики (#36); разовий час дня показує кнопка нижче */}
                            {(() => { const st = factoryShiftsArr[Number(shift) - 1]; return st?.start && !shiftOverrides[`${day}-${shift}`] ? <span className="text-[10px] tabular-nums text-slate-400" title={t("Години зміни за налаштуванням фабрики")}>{st.start}–{st.end}</span> : null; })()}
                            {(() => {
                              const ovr = shiftOverrides[`${day}-${shift}`];
                              const isExtra = Number(shift) > shiftCount;
                              if (!ovr && !isExtra) return null;
                              return (
                                <button disabled={!editable} onClick={() => setExtraTo({ day, shift })}
                                  title={ovr ? t("Разовий час на цей день: {a}–{b}. Натисніть, щоб змінити.", { a: ovr.start, b: ovr.end }) : t("Зміна поза налаштуванням фабрики — задайте їй час на цей день")}
                                  className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 hover:bg-violet-100 disabled:pointer-events-none">
                                  🕐 {ovr ? `${ovr.start}–${ovr.end}` : t("разова")}
                                </button>
                              );
                            })()}
                            {isPast && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{t("відбулась")}</span>}
                            {editable && !cancelled && (list.length > 0 || extras.length > 0) && (
                              <button title={t("Скасувати зміну")} onClick={() => setCancelTo({ day, shift })}
                                className="rounded-md p-0.5 text-slate-300 transition hover:bg-rose-50 hover:text-rose-600">
                                <Ban className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <span
                              title={ordered > 0 ? t("У зміні {a} із {b} замовлених", { a: inShift, b: ordered }) : t("У зміні {a} · замовлення немає", { a: inShift })}
                              className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
                                short ? "bg-amber-50 text-amber-700" : ordered > 0 ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                              }`}>
                              <Users className="h-3 w-3" />{inShift}{ordered > 0 && <span className="font-medium opacity-60">/{ordered}</span>}
                            </span>
                          </div>
                          {ordered > 0 && (
                            <div className="mt-1.5 flex items-center gap-2">
                              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                                <div className={`h-full rounded-full ${short ? "bg-amber-400" : "bg-emerald-500"}`} style={{ width: `${filled}%` }} />
                              </div>
                              {short && <span className="shrink-0 text-[10px] font-semibold text-amber-600">{t("бракує")} {ordered - inShift}</span>}
                            </div>
                          )}
                          {(usesPositions || usesGender) && (() => {
                            // Per-position actual counts (with gender split) + the order target.
                            const reqLines = orderReq[`${day}-${shift}`] ?? [];
                            const groups = new Map<number | null, { total: number; m: number; f: number }>();
                            for (const e of list) {
                              const k = usesPositions ? (e.positionId ?? null) : null;
                              const g = groups.get(k) ?? { total: 0, m: 0, f: 0 };
                              g.total++; if (e.gender === "male") g.m++; else if (e.gender === "female") g.f++;
                              groups.set(k, g);
                            }
                            if (groups.size === 0 && reqLines.length === 0) return null;
                            return (
                              <div className="mt-1.5 space-y-1">
                                {groups.size > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {[...groups.entries()].map(([pid, g]) => (
                                      <span key={pid ?? "none"} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${badgeClass(posColor(pid))}`}>
                                        {usesPositions && <span className={`h-1.5 w-1.5 rounded-full ${dotClass(posColor(pid))}`} />}{usesPositions ? posName(pid) : t("Усього")} {g.total}
                                        {usesGender && (g.f > 0 || g.m > 0) && <span className="opacity-70">({g.f > 0 && `${g.f}K`}{g.f > 0 && g.m > 0 && " "}{g.m > 0 && `${g.m}M`})</span>}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {reqLines.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                                    <span className="font-medium uppercase tracking-wide">{t("ціль")}:</span>
                                    {reqLines.map((l, i) => (
                                      <span key={i} className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-500">
                                        {l.count}{l.gender !== "any" && genderIcon(l.gender)} {l.positionId == null ? t("будь-яка") : posName(l.positionId)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                        {isPast ? (
                          /* Shift already happened — "what actually happened" (editable attendance) */
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between px-0.5">
                              <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{t("Явка")}</span>
                              {editable && (list.length > 0 || extras.length > 0) && (
                                <button onClick={() => toggleEditCell(`${day}-${shift}`)}
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${cellEditing ? "border-amber-300 bg-amber-50 text-amber-700" : "border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-600"}`}>
                                  <Pencil className="h-3 w-3" /> {cellEditing ? t("Готово") : t("Редагувати")}
                                </button>
                              )}
                            </div>
                            {[...list].sort(byGroupThenName).map(e => {
                              const present = e.status === "present", absent = e.status === "absent";
                              const tint = present ? "border-emerald-200 bg-emerald-50/60" : absent ? "border-rose-200 bg-rose-50/60" : "border-slate-200 bg-white";
                              return (
                                <div key={e.id} title={e.pickedUpByName ? t("Забрав: {name}", { name: e.pickedUpByName }) : undefined}
                                  className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${tint}`}>
                                  {usesPositions && e.positionId != null && <span title={posName(e.positionId)} className={`h-2 w-2 shrink-0 rounded-full ${dotClass(posColor(e.positionId))}`} />}
                                  <Link href={profileHref(e.workerId)} className={`min-w-0 ${nameFlex(e.workerId)} truncate font-medium text-slate-700 hover:text-red-600 hover:underline`}>{e.workerName}</Link>
                                  <NoteChip note={workerNotes[e.workerId]} />
                                  {aptEntry(e) && <AptMark />}{noContractOn(e.workerId, e.day) && <NoContractMark />}
                                  {e.selfTransport && <span title={t("Доїжджає сам")} className="shrink-0 text-sky-500"><Car className="h-3.5 w-3.5" /></span>}
                                  {usesGender && e.gender && <span className={`shrink-0 text-xs font-semibold ${genderClass(e.gender)}`}>{genderIcon(e.gender)}</span>}
                                  {cellEditing ? (
                                    <span className="flex shrink-0 overflow-hidden rounded-lg border border-slate-200">
                                      <button title={t("Вийшов")} onClick={() => setStatus.mutate({ id: e.id, status: present ? "scheduled" : "present" })}
                                        className={`flex h-6 w-7 items-center justify-center transition ${present ? "bg-emerald-500 text-white" : "bg-white text-slate-300 hover:bg-emerald-50 hover:text-emerald-600"}`}><Check className="h-3.5 w-3.5" /></button>
                                      <button title={t("Не вийшов")} onClick={() => setStatus.mutate({ id: e.id, status: absent ? "scheduled" : "absent" })}
                                        className={`flex h-6 w-7 items-center justify-center border-l border-slate-200 transition ${absent ? "bg-rose-500 text-white" : "bg-white text-slate-300 hover:bg-rose-50 hover:text-rose-600"}`}><X className="h-3.5 w-3.5" /></button>
                                    </span>
                                  ) : (
                                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${present ? "bg-emerald-100 text-emerald-700" : absent ? "bg-rose-100 text-rose-700" : "bg-slate-100 text-slate-500"}`}>
                                      {present ? t("вийшов") : absent ? t("не вийшов") : t("не відмічено")}
                                    </span>
                                  )}
                                  {absent && <AbsenceNoteButton entryId={e.id} note={e.officeNote} canEdit={editable} onSaved={reload}
                                    title={`${e.workerName ?? ""} · ${dayDate(weekStart, DAYS.indexOf(day))} · ${SHIFT_UK[shift]}`} />}
                                </div>
                              );
                            })}
                            {extras.map((u, i) => (
                              <div key={`u${i}`} className="flex items-center gap-2 rounded-lg border border-dashed border-sky-300 bg-sky-50/60 px-2 py-1.5 text-sm">
                                <span className={`min-w-0 ${nameFlex(u.workerId)} truncate font-medium text-sky-700`}>{u.name}</span>
                                {u.workerId != null && <NoteChip note={workerNotes[u.workerId]} />}
                                {u.workerId == null && editable ? (
                                  <button onClick={() => { setLinkTo({ id: u.id, name: u.name, day, shift }); setLinkQuery(""); }}
                                    title={t("Водій вписав ім'я вручну — прив'яжіть працівника з бази")}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100">
                                    <Link2 className="h-3 w-3" /> {t("прив'язати")}
                                  </button>
                                ) : u.replacesName ? (
                                  <span title={t("Замість {name}", { name: u.replacesName })} className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">🔁 {t("замість")} {u.replacesName.split(" ")[0]}</span>
                                ) : (
                                  <span className="shrink-0 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-600">{t("➕ додатковий")}</span>
                                )}
                              </div>
                            ))}
                            {!list.length && !extras.length && <div className="px-2 py-1 text-xs text-slate-300">{t("— нікого —")}</div>}
                            {(list.length > 0 || extras.length > 0) && (
                              <div className="flex flex-wrap gap-1.5 px-0.5 pt-0.5 text-[11px]">
                                <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">{list.filter(e => e.status === "present").length} {t("вийшли")}</span>
                                <span className="rounded-full bg-rose-50 px-2 py-0.5 font-medium text-rose-700">{list.filter(e => e.status === "absent").length} {t("ні")}</span>
                                {list.some(e => e.status === "scheduled") && <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-500">{list.filter(e => e.status === "scheduled").length} {t("не відмічено")}</span>}
                                {extras.length > 0 && <span className="rounded-full bg-sky-50 px-2 py-0.5 font-medium text-sky-600">+{extras.length} {t("додатк.")}</span>}
                              </div>
                            )}
                            {editable && (
                              <button onClick={() => { setAddTo({ day, shift }); setAddQuery(""); }}
                                className="mt-1 w-full rounded-lg border border-dashed border-slate-300 py-1 text-[11px] font-medium text-slate-400 hover:border-red-300 hover:text-red-600">
                                ➕ {t("Додати людину")}
                              </button>
                            )}
                          </div>
                        ) : (
                        <div {...overProps(aKey)} onDrop={handleDrop(day, shift, "assigned")}
                          className={`min-h-12 space-y-1.5 rounded-lg p-1 transition ${over === aKey ? "bg-red-50 ring-2 ring-red-200" : ""}`}>
                          {groupEntries(list).map(grp => (
                            <div key={grp.key} className="space-y-1">
                              {grp.label && (usesPositions || usesGender) && (
                                <div className="flex items-center gap-1 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                                  {usesPositions && grp.key !== "all" && grp.key !== "null" && <span className={`h-1.5 w-1.5 rounded-full ${dotClass(grp.color)}`} />}
                                  {grp.label} <span className="opacity-60">· {grp.items.length}</span>
                                </div>
                              )}
                              {grp.items.map(e => {
                                const abs = absenceByWorker[`${e.workerId}-${day}-${shift}`];
                                const subFor = substituteFor[`${e.workerId}-${day}-${shift}`];
                                const off = abs && (abs.status === "accepted" || abs.status === "substituted"); // confirmed absence
                                const restGap = restGapByEntry.get(e.id); // замалий відпочинок між змінами (год)
                                const restTip = restGap != null ? t("Замало часу на відпочинок між змінами: {h} год", { h: restGap }) : undefined;
                                const tip = off ? `${t("Відсутній")}${abs?.reason ? ` — ${abs.reason}` : ""}` : abs?.status === "pending" ? `${t("Відпрошується (не підтверджено)")}${abs.reason ? ` — ${abs.reason}` : ""}` : subFor ? t("Замість {name}", { name: subFor }) : restTip;
                                const tint = off ? "border-rose-200 bg-rose-50/40" : subFor ? "border-emerald-200 bg-emerald-50/30" : restGap != null ? "border-orange-300 bg-orange-50" : "border-slate-200 bg-white";
                                return (
                                <div key={e.id} draggable={editable} onDragStart={ev => startDrag(ev, { kind: "entry", id: e.id, day, shift })} onDragEnd={() => setOver("")}
                                  title={tip}
                                  className={`group flex items-center gap-1.5 rounded-lg border px-2 py-1 text-sm ${tint} ${editable ? "cursor-grab hover:border-red-300 active:cursor-grabbing" : ""}`}>
                                  <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                                  {usesPositions && e.positionId != null && <span title={posName(e.positionId)} className={`h-2 w-2 shrink-0 rounded-full ${dotClass(posColor(e.positionId))}`} />}
                                  <Link href={profileHref(e.workerId)} draggable={false} onClick={ev => ev.stopPropagation()}
                                    className={`min-w-0 ${nameFlex(e.workerId)} truncate hover:underline ${off ? "text-rose-600 line-through decoration-rose-400" : restGap != null ? "text-orange-700" : "text-slate-700 hover:text-red-600"}`}>{e.workerName}</Link>
                                  <NoteChip note={workerNotes[e.workerId]} />
                                  {aptEntry(e) && <AptMark />}{noContractOn(e.workerId, e.day) && <NoContractMark />}
                                  {e.selfTransport && <span title={t("Доїжджає сам")} className="shrink-0 text-sky-500"><Car className="h-3.5 w-3.5" /></span>}
                                  {usesGender && e.gender && <span className={`shrink-0 text-xs font-semibold ${genderClass(e.gender)}`}>{genderIcon(e.gender)}</span>}
                                  {restGap != null && <span className="shrink-0 text-xs" title={restTip}>⚠️</span>}
                                  {abs?.status === "pending" && <span className="shrink-0 text-xs" title={tip}>🙋</span>}
                                  {subFor && <span className="shrink-0 truncate text-[11px] text-emerald-600" style={{ maxWidth: "6.5rem" }}>↪ {subFor.split(" ")[0]}</span>}
                                  {editable && <button onClick={() => removeEntry.mutate(e.id)} className="shrink-0 rounded p-0.5 text-slate-300 opacity-0 transition group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-500"><X className="h-3.5 w-3.5" /></button>}
                                </div>
                                );
                              })}
                            </div>
                          ))}
                          {!list.length && <div className="px-2 py-1 text-xs text-slate-300">{t("— нікого —")}</div>}
                        </div>
                        )}
                        {usesAvailability && !isPast && (
                          <div className="mt-2">
                            <div className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">{t("Запас")} ({res.length})</div>
                            <div {...overProps(rKey)} onDrop={handleDrop(day, shift, "reserve")}
                              className={`min-h-10 space-y-1 rounded-lg border border-dashed p-1 transition ${over === rKey ? "border-rose-300 bg-rose-50" : "border-slate-200"}`}>
                              {[...res].sort(poolOrder).map(r => (
                                <div key={r.workerId} draggable={editable} onDragStart={ev => startDrag(ev, { kind: "reserve", workerId: r.workerId, day, shift })} onDragEnd={() => setOver("")}
                                  className={`flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm ${editable ? "cursor-grab hover:border-emerald-300 active:cursor-grabbing" : ""}`}>
                                  <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                                  {usesPositions && r.positionId != null && <span title={posName(r.positionId)} className={`h-2 w-2 shrink-0 rounded-full ${dotClass(posColor(r.positionId))}`} />}
                                  <Link href={profileHref(r.workerId)} draggable={false} className={`min-w-0 ${nameFlex(r.workerId)} truncate text-slate-600 hover:text-red-600 hover:underline`}>{r.name}</Link>
                                  <NoteChip note={workerNotes[r.workerId]} />
                                  {(data?.aptBlocked?.[Number(factoryId)]?.[r.workerId]?.length ?? 0) > 0 && <AptMark />}{noContractAny(r.workerId) && <NoContractMark />}
                                  {usesGender && r.gender && <span className={`shrink-0 text-xs font-semibold ${genderClass(r.gender)}`}>{genderIcon(r.gender)}</span>}
                                  {editable && <button onClick={() => addEntry.mutate({ workerId: r.workerId, day, shift })} className="shrink-0 rounded px-1 text-xs text-emerald-600 hover:bg-emerald-50">+</button>}
                                </div>
                              ))}
                              {!res.length && <div className="px-2 py-1 text-[11px] text-slate-300">{t("перетягни сюди, щоб прибрати")}</div>}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {dayAvail.length > 0 && (
                  <details className="border-t border-slate-100 px-3 py-2">
                    <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-wide text-slate-400">
                      {t("Вільні працівники")} ({dayAvail.length}) — {t("перетягни у зміну")}
                    </summary>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {[...dayAvail].sort((a, b) => nameCmp(a.name, b.name)).map(w => (
                        <div key={w.workerId} draggable={editable} onDragStart={ev => startDrag(ev, { kind: "available", workerId: w.workerId, day })} onDragEnd={() => setOver("")}
                          className={`flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 ${editable ? "cursor-grab hover:border-red-300 active:cursor-grabbing" : ""}`}>
                          <GripVertical className="h-3 w-3 shrink-0 text-slate-300" />
                          <Link href={profileHref(w.workerId)} draggable={false} className="truncate hover:text-red-600 hover:underline">{w.name}</Link>
                          <NoteChip note={workerNotes[w.workerId]} inline />
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {genOpen && <GenerateModal loading={generate.isPending} onClose={() => setGenOpen(false)} onGenerate={(augment) => generate.mutate(augment)} />}

      {copyFrom && (
        <CopyWeekModal
          sourceDay={copyFrom}
          sourceLabel={`${DAY_FULL[copyFrom]} · ${dayDate(weekStart, DAYS.indexOf(copyFrom))}`}
          weekStart={weekStart}
          factoryId={Number(factoryId)}
          onClose={() => setCopyFrom(null)}
          onDone={(created) => { setCopyFrom(null); reload(); toast.success(t("Скопійовано: {n}", { n: created })); }}
        />
      )}

      {extraTo && (
        <ExtraShiftModal
          dayLabel={`${DAY_FULL[extraTo.day]} · ${dayDate(weekStart, DAYS.indexOf(extraTo.day))}`}
          day={extraTo.day}
          initialShift={extraTo.shift}
          shiftCount={shiftCount}
          shiftTimes={factoryShiftsArr}
          overrides={shiftOverrides}
          saving={saveOverride.isPending}
          deleting={deleteOverride.isPending}
          onClose={() => setExtraTo(null)}
          onSave={(v) => saveOverride.mutate({ date: isoDay(DAYS.indexOf(extraTo.day)), ...v })}
          onDelete={(shift) => deleteOverride.mutate({ date: isoDay(DAYS.indexOf(extraTo.day)), shift })}
        />
      )}

      {approveOpen && <ApproveModal factoryName={facName} clientEmail={factory?.clientEmail ?? null} loading={approve.isPending} onClose={() => setApproveOpen(false)} onApprove={(sendEmail, tg) => approve.mutate({ sendEmail, tg })} />}

      {emailOpen && <EmailModal factoryName={facName} clientEmail={factory?.clientEmail ?? null} weekStart={weekStart} loading={emailSend.isPending} onClose={() => setEmailOpen(false)} onSend={(day) => emailSend.mutate(day)} />}

      {dayApprove && <DayApproveModal dayLabel={`${DAY_FULL[dayApprove]} · ${dayDate(weekStart, DAYS.indexOf(dayApprove))}`} clientEmail={factory?.clientEmail ?? null} loading={approveDay.isPending} onClose={() => setDayApprove(null)} onApprove={(tg, em) => approveDay.mutate({ day: dayApprove, tg, em })} />}

      {addTo && (() => {
        const inShiftIds = new Set(byDayShift(addTo.day, addTo.shift).map(e => e.workerId));
        const q = addQuery.trim().toLowerCase();
        // виповідзення: на дату ≥ дати звільнення людину не пропонуємо (lib/termination.ts; сервер теж відхиляє)
        const cellDate = isoDayDate(weekStart, DAYS.indexOf(addTo.day));
        const cands = factoryWorkers
          .filter(w => !inShiftIds.has(w.id))
          .filter(w => !terminatedOn(w, factoryId ? Number(factoryId) : null, cellDate))
          .filter(w => !q || w.fullName.toLowerCase().includes(q) || (w.workerCode ?? "").includes(q))
          .sort((a, b) => a.fullName.localeCompare(b.fullName, "pl"))
          .slice(0, 50);
        // чужі (інша основна фабрика) — лише при пошуку від 2 символів, з позначкою фабрики; сервер попросить
        // підтвердити додавання фабрики в профіль (409 factory_not_in_profile)
        const others = q.length >= 2 ? allWorkers
          .filter(w => w.isActive && !ofFactory(w) && !inShiftIds.has(w.id))
          .filter(w => !terminatedOn(w, factoryId ? Number(factoryId) : null, cellDate))
          .filter(w => w.fullName.toLowerCase().includes(q) || (w.workerCode ?? "").includes(q))
          .sort((a, b) => a.fullName.localeCompare(b.fullName, "pl"))
          .slice(0, 20) : [];
        // ліміт агенційної праці 18 з 36 місяців (#90): людину видно, але поставити не можна (сервер теж відхиляє)
        const aptOn = (id: number) => (data?.aptBlocked?.[Number(factoryId)]?.[id] ?? []).includes(cellDate);
        const APT_TITLE = t("Вичерпано ліміт агенційної праці в цього клієнта (18 місяців з 36)");
        const facNameOf = (id: number | null) => allFactories.find(f => f.id === id)?.name ?? "—";
        return (
          <Modal open onClose={() => setAddTo(null)} title={`${t("Додати людину")} — ${DAY_FULL[addTo.day]} · ${SHIFT_UK[addTo.shift]}`}>
            <div className="space-y-3">
              <input autoFocus value={addQuery} onChange={e => setAddQuery(e.target.value)} placeholder={t("Пошук за іменем або кодом")}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-red-300 focus:outline-none" />
              <div className="max-h-72 space-y-1 overflow-y-auto">
                {cands.length === 0 && others.length === 0 ? <Empty>{q.length < 2 ? t("Нікого не знайдено") : t("Нікого не знайдено — ні на цій фабриці, ні на інших")}</Empty> : cands.map(w => (
                  <button key={w.id} disabled={addEntry.isPending || aptOn(w.id)} title={aptOn(w.id) ? APT_TITLE : undefined}
                    onClick={() => { addEntry.mutate({ workerId: w.id, day: addTo.day, shift: addTo.shift }); setAddTo(null); }}
                    className="flex w-full items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-left text-sm hover:border-red-300 hover:bg-red-50 disabled:opacity-50">
                    <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{w.fullName}</span>
                    {aptOn(w.id) && <AptMark />}
                    {(noContract[w.id] ?? []).includes(cellDate) && <NoContractMark />}
                    {w.workerCode && <span className="shrink-0 font-mono text-xs text-slate-400">{w.workerCode}</span>}
                  </button>
                ))}
                {others.length > 0 && (
                  <>
                    <div className="px-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-amber-700">{t("З інших фабрик — фабрика додасться до профілю")}</div>
                    {others.map(w => (
                      <button key={`o${w.id}`} disabled={addEntry.isPending || aptOn(w.id)} title={aptOn(w.id) ? APT_TITLE : undefined}
                        onClick={() => { addEntry.mutate({ workerId: w.id, day: addTo.day, shift: addTo.shift }); setAddTo(null); }}
                        className="flex w-full items-center gap-2 rounded-lg border border-dashed border-amber-200 px-3 py-2 text-left text-sm hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50">
                        <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{w.fullName}</span>
                        {aptOn(w.id) && <AptMark />}
                        <span className="shrink-0 text-xs text-amber-700">{facNameOf(w.factoryId)}</span>
                        {w.workerCode && <span className="shrink-0 font-mono text-xs text-slate-400">{w.workerCode}</span>}
                      </button>
                    ))}
                  </>
                )}
              </div>
              <p className="text-xs text-slate-400">{t("Людину буде додано до зміни; статус «вийшов» позначте в явці.")}</p>
            </div>
          </Modal>
        );
      })()}

      {cancelTo && (
        <CancelShiftModal
          label={`${DAY_FULL[cancelTo.day]} · ${dayDate(weekStart, DAYS.indexOf(cancelTo.day))} · ${SHIFT_UK[cancelTo.shift]}`}
          people={byDayShift(cancelTo.day, cancelTo.shift).length}
          driverNames={(data?.assignments?.[`${cancelTo.day}-${cancelTo.shift}`] ?? []).map(d => d.driverName ?? "—")}
          loading={cancelShift.isPending}
          onClose={() => setCancelTo(null)}
          onCancelShift={(notifyWorkers, notifyDrivers) => cancelShift.mutate({ day: cancelTo.day, shift: cancelTo.shift, notifyWorkers, notifyDrivers })}
        />
      )}

      {linkTo && (() => {
        const q = linkQuery.trim().toLowerCase();
        // Not limited to this factory: the driver may have picked up someone assigned elsewhere.
        const cands = allWorkers
          .filter(w => w.isActive)
          .filter(w => !q || w.fullName.toLowerCase().includes(q) || (w.workerCode ?? "").includes(q))
          .sort((a, b) => a.fullName.localeCompare(b.fullName, "pl"))
          .slice(0, 50);
        return (
          <Modal open onClose={() => setLinkTo(null)} title={`${t("Прив'язати «{name}»", { name: linkTo.name })} — ${DAY_FULL[linkTo.day]} · ${SHIFT_UK[linkTo.shift]}`}>
            <div className="space-y-3">
              <input autoFocus value={linkQuery} onChange={e => setLinkQuery(e.target.value)} placeholder={t("Пошук за іменем або кодом")}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-red-300 focus:outline-none" />
              <div className="max-h-72 space-y-1 overflow-y-auto">
                {cands.length === 0 ? <Empty>{t("Нікого не знайдено")}</Empty> : cands.map(w => (
                  <button key={w.id} disabled={linkUnplanned.isPending}
                    onClick={() => { linkUnplanned.mutate({ id: linkTo.id, workerId: w.id }); setLinkTo(null); }}
                    className="flex w-full items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-left text-sm hover:border-red-300 hover:bg-red-50 disabled:opacity-50">
                    <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{w.fullName}</span>
                    {w.workerCode && <span className="shrink-0 font-mono text-xs text-slate-400">{w.workerCode}</span>}
                  </button>
                ))}
              </div>
              <p className="text-xs text-slate-400">{t("Запис водія буде прив'язано до працівника, і в явці з'явиться «вийшов».")}</p>
            </div>
          </Modal>
        );
      })()}
    </>
  );
}

// Вибір режиму генерації: доповнити (наявні призначення недоторкані) чи перескласти.
// Примітка профілю біля імені: коротко (обрізана), повністю — у картці при наведенні
// (на дотик — по тапу), лише якщо текст справді обрізаний (22.10.2026 — коротка примітка
// і так видна цілком). Картка в порталі: клітинки графіку обрізають overflow.
// Довга примітка — картка не вища за екран і прокручується. Мишка зійшла з плашки — картка
// зникає одразу (без паузи й без «переходу» на картку, прохання власника 22.10.2026).
// У рядку займає місце між імʼям і значками справа (при довгому імені — лише 📝);
// inline — для «пігулок» вільних працівників, де рядка на всю ширину нема.
// «!» без підписаної умови на цю фабрику/фірму на тиждень (зголошення #45): дані — GET /schedule noContract
function AptMark() {
  const t = useT();
  return <span title={t("Вичерпано ліміт агенційної праці в цього клієнта (18 місяців з 36)")} className="shrink-0 rounded-full bg-rose-100 px-1.5 text-[10px] font-bold leading-4 text-rose-700">{t("18 міс.")}</span>;
}
function NoContractMark() {
  const t = useT();
  return <span title={t("Немає підписаної умови на цю фабрику (чи її фірму) на цей тиждень — людина ще не підписала через бот")} className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-bold leading-4 text-amber-700">!</span>;
}

function NoteChip({ note, inline }: { note?: string; inline?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLSpanElement>(null); // сама плашка (truncate): обрізання, позиція, «тап поза»
  const cardRef = useRef<HTMLDivElement>(null);
  const ptr = useRef("mouse");
  const [pos, setPos] = useState<{ x: number; y: number; up: boolean; maxH: number } | null>(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    if (!pos) return;
    // тап/клік поза бейджем і карткою або прокрутка сторінки (не самої картки) — закрити
    const outside = (e: Event) => { const n = e.target as Node; if (!ref.current?.contains(n) && !cardRef.current?.contains(n)) setPos(null); };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", outside, true);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("scroll", outside, true); };
  }, [pos]);
  if (!note) return null;
  const isClipped = () => { const el = ref.current; return !!el && el.scrollWidth > el.clientWidth; };
  const show = () => {
    if (!isClipped()) return;
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 14, above = r.top - 14;
    const up = below < 160 && above > below;
    setPos({ x: Math.max(8, Math.min(r.left, window.innerWidth - 8 - 288)), y: up ? r.top - 6 : r.bottom + 6, up, maxH: Math.max(80, up ? above : below) });
  };
  const chip = "max-w-[10rem] truncate rounded bg-amber-50 px-1 py-px text-[10px] font-medium leading-4 text-amber-700 ring-1 ring-amber-200";
  const handlers = {
    onPointerEnter: (e: React.PointerEvent) => { setClipped(isClipped()); if (e.pointerType === "mouse") show(); },
    onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === "mouse") setPos(null); },
    onPointerDown: (e: React.PointerEvent) => { ptr.current = e.pointerType; },
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); if (ptr.current !== "mouse") { if (pos) setPos(null); else show(); } },
  };
  return (
    <>
      {inline
        ? <span ref={ref} {...handlers} className={`max-w-[7rem] shrink-0 ${clipped ? "cursor-help" : ""} ${chip}`}>📝 {note}</span>
        : <span className="flex min-w-[1.75rem] flex-1"><span ref={ref} {...handlers} className={`${clipped ? "cursor-help" : ""} ${chip}`}>📝 {note}</span></span>}
      {pos && createPortal(
        <div ref={cardRef} style={{ left: pos.x, top: pos.y, maxHeight: pos.maxH }}
          className={`fixed z-50 w-max max-w-[18rem] overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-white px-3 py-2 text-xs leading-snug text-slate-700 shadow-lg ring-1 ring-amber-200 ${pos.up ? "-translate-y-full" : ""}`}>
          <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-600">📝 {t("Примітка")}</div>
          {note}
        </div>,
        document.body,
      )}
    </>
  );
}

function GenerateModal({ loading, onClose, onGenerate }: {
  loading: boolean; onClose: () => void; onGenerate: (augment: boolean) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<"augment" | "replace">("augment");
  return (
    <Modal open onClose={onClose} title={t("Генерація графіку")}>
      <div className="space-y-4">
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="radio" name="gen-mode" className="mt-0.5" checked={mode === "augment"} onChange={() => setMode("augment")} />
          <span>
            <span className="font-medium text-slate-700">{t("Доповнити наявний графік")}</span>
            <span className="block text-xs text-slate-500">{t("Наявні призначення не чіпаються — заповняться лише зміни/клітинки, де ще нікого немає (напр. щойно додана зміна).")}</span>
          </span>
        </label>
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="radio" name="gen-mode" className="mt-0.5" checked={mode === "replace"} onChange={() => setMode("replace")} />
          <span>
            <span className="font-medium text-slate-700">{t("Перегенерувати все")}</span>
            <span className="block text-xs text-slate-500">{t("Майбутні зміни буде перескладено. Уже відпрацьовані (минулі) зміни залишаться без змін.")}</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button variant={mode === "replace" ? "danger" : "primary"} loading={loading} onClick={() => onGenerate(mode === "augment")}>
            {mode === "augment" ? t("Доповнити") : t("Перегенерувати")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// «Заповнити тиждень як цей день»: ТОЧНА копія списку людей джерельного дня в ті
// самі зміни вибраних днів — диспозиційність і відпрошення не фільтрують (графіковий
// потім сам додасть/прибере). Пропускаються лише жорсткі випадки: людина вже має
// зміну того дня або клітинка скасована. Обсяг — до кінця тижня або вибрані дні.
type CopyPerson = { workerId: number; name: string; shift: ShiftCode; note?: string | null };
type CopyPlanDay = {
  day: DayCode; ok: CopyPerson[]; noAvail: CopyPerson[]; absence: CopyPerson[];
  skipped: (CopyPerson & { reason: "cancelled" | "busy" | "terminated" | "aptLimit" })[];
};

function CopyWeekModal({ sourceDay, sourceLabel, weekStart, factoryId, onClose, onDone }: {
  sourceDay: DayCode; sourceLabel: string; weekStart: string; factoryId: number;
  onClose: () => void; onDone: (created: number) => void;
}) {
  const t = useT();
  const allTargets = DAYS.filter(d => d !== sourceDay);
  const restDays = DAYS.slice(DAYS.indexOf(sourceDay) + 1);
  const [scope, setScope] = useState<"rest" | "custom">("rest");
  const [selDays, setSelDays] = useState<Set<DayCode>>(new Set(restDays));
  const { data: preview, isLoading, error } = useQuery<{ usesAvailability: boolean; people: number; days: CopyPlanDay[] }>({
    queryKey: ["copy-day", factoryId, weekStart, sourceDay],
    queryFn: () => post("/schedule/copy-day", { weekStart, factoryId, sourceDay, targetDays: allTargets, mode: "preview" }),
  });
  const toggleDay = (d: DayCode) => setSelDays(prev => { const n = new Set(prev); n.has(d) ? n.delete(d) : n.add(d); return n; });

  const activeDays = scope === "rest" ? restDays : allTargets.filter(d => selDays.has(d));
  const dayPlans = (preview?.days ?? []).filter(d => activeDays.includes(d.day));
  // копіюються ВСІ, крім жорстких пропусків — попереджені (noAvail/absence) теж
  const toCopy = (d: CopyPlanDay) => d.ok.length + d.noAvail.length + d.absence.length;
  const total = dayPlans.reduce((s, d) => s + toCopy(d), 0);
  const warnNoAvail = dayPlans.reduce((s, d) => s + d.noAvail.length, 0);
  const warnAbsence = dayPlans.reduce((s, d) => s + d.absence.length, 0);

  const apply = useMutation({
    mutationFn: () => post("/schedule/copy-day", {
      weekStart, factoryId, sourceDay, targetDays: activeDays, mode: "apply",
      force: dayPlans.flatMap(d => [...d.noAvail, ...d.absence].map(p => ({ day: d.day, workerId: p.workerId }))),
    }),
    onSuccess: (r: any) => onDone(r.created ?? 0),
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <Modal open onClose={onClose} title={`${t("Заповнити тиждень")} — ${sourceLabel}`}>
      <div className="space-y-3">
        {error ? (
          <p className="text-sm text-rose-600">{(error as any).message}</p>
        ) : isLoading || !preview ? (
          <p className="py-4 text-center text-sm text-slate-400">{t("Завантаження превʼю…")}</p>
        ) : (
          <>
            <p className="text-xs text-slate-500">
              {t("Скопіюється точно цей список ({n} людей) у ті самі зміни. Зайвих потім приберіть у сітці, потрібних — додайте.", { n: preview.people })}
            </p>
            <div className="space-y-2">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 p-2.5 text-sm">
                <input type="radio" name="copy-scope" checked={scope === "rest"} onChange={() => setScope("rest")} />
                <span className="font-medium text-slate-700">{t("До кінця тижня")}</span>
                {restDays.length > 0 && (
                  <span className="text-xs text-slate-400">
                    {DAY_UK[restDays[0]!]}{restDays.length > 1 ? `–${DAY_UK[restDays[restDays.length - 1]!]}` : ""}
                  </span>
                )}
              </label>
              <label className="flex cursor-pointer flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-2.5 text-sm">
                <input type="radio" name="copy-scope" checked={scope === "custom"} onChange={() => setScope("custom")} />
                <span className="font-medium text-slate-700">{t("Вибрані дні")}</span>
                {scope === "custom" && (
                  <span className="flex flex-wrap gap-1.5">
                    {allTargets.map(d => (
                      <button key={d} type="button" onClick={() => toggleDay(d)}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition ${selDays.has(d) ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 text-slate-500 hover:bg-slate-50"}`}>
                        {DAY_UK[d]}
                      </button>
                    ))}
                  </span>
                )}
              </label>
            </div>
            <div className="max-h-[40vh] space-y-1.5 overflow-y-auto">
              {dayPlans.map(d => (
                <div key={d.day} className="rounded-lg border border-slate-200 px-3 py-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-700">
                      {DAY_FULL[d.day]} <span className="text-xs font-medium text-slate-400">{dayDate(weekStart, DAYS.indexOf(d.day))}</span>
                    </span>
                    <span className="shrink-0 text-xs text-slate-500">
                      {t("скопіюється")}: <b className="text-emerald-600">{toCopy(d)}</b>
                      {d.skipped.length > 0 && <> · {t("пропущено")}: {d.skipped.length}</>}
                    </span>
                  </div>
                  {d.skipped.length > 0 && (
                    <p className="mt-1 text-[11px] text-slate-400">
                      ⏭ {d.skipped.map(p => `${p.name} (${p.reason === "busy" ? t("вже має зміну") : p.reason === "terminated" ? t("звільняється") : p.reason === "aptLimit" ? t("ліміт 18 місяців") : t("зміну скасовано")})`).join(", ")}
                    </p>
                  )}
                </div>
              ))}
              {dayPlans.length === 0 && <Empty>{t("Виберіть хоча б один день")}</Empty>}
            </div>
            {(warnNoAvail > 0 || warnAbsence > 0) && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                ⚠️ {t("Серед них без диспозиційності: {a}, відпрошених: {b} — вони теж стануть.", { a: warnNoAvail, b: warnAbsence })}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
              <Button loading={apply.isPending} disabled={total === 0} onClick={() => apply.mutate()}>
                <Copy className="h-4 w-4" /> {t("Скопіювати")} ({total})
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// Разова зміна на один день: номер + час (start/end). Діє лише на цю дату.
function ExtraShiftModal({ dayLabel, day, initialShift, shiftCount, shiftTimes, overrides, saving, deleting, onClose, onSave, onDelete }: {
  dayLabel: string; day: DayCode; initialShift?: ShiftCode; shiftCount: number;
  shiftTimes: { start: string; end: string }[];
  overrides: Record<string, { start: string; end: string }>;
  saving: boolean; deleting: boolean;
  onClose: () => void;
  onSave: (v: { shift: ShiftCode; start: string; end: string }) => void;
  onDelete: (shift: ShiftCode) => void;
}) {
  const t = useT();
  const prefill = (s: ShiftCode) => overrides[`${day}-${s}`] ?? shiftTimes[Number(s) - 1] ?? { start: "", end: "" };
  const defShift = initialShift ?? (SHIFT_CODES[Math.min(5, shiftCount)] as ShiftCode); // перша зміна поза налаштуванням
  const [shift, setShift] = useState<ShiftCode>(defShift);
  const [start, setStart] = useState(prefill(defShift).start);
  const [end, setEnd] = useState(prefill(defShift).end);
  const pick = (s: ShiftCode) => { setShift(s); const p = prefill(s); setStart(p.start); setEnd(p.end); };
  const hasOverride = !!overrides[`${day}-${shift}`];
  const valid = /^\d{1,2}:\d{2}$/.test(start) && /^\d{1,2}:\d{2}$/.test(end);
  return (
    <Modal open onClose={onClose} title={`${t("Разова зміна")} — ${dayLabel}`}>
      <div className="space-y-4">
        <p className="text-xs text-slate-500">
          {t("Зміна лише на цей день: задайте номер і час — вона з'явиться в графіку, у водіїв, у пушах і в Excel. На інші дні тижня це не впливає.")}
        </p>
        <div>
          <Label>{t("Зміна")}</Label>
          <Select value={shift} onChange={e => pick(e.target.value as ShiftCode)}>
            {SHIFT_CODES.map(s => (
              <option key={s} value={s}>
                {SHIFT_UK[s]}{Number(s) > shiftCount ? ` — ${t("поза налаштуванням")}` : ""}{overrides[`${day}-${s}`] ? " · 🕐" : ""}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex gap-3">
          <div className="flex-1"><Label>{t("Початок")}</Label><Input type="time" value={start} onChange={e => setStart(e.target.value)} /></div>
          <div className="flex-1"><Label>{t("Кінець")}</Label><Input type="time" value={end} onChange={e => setEnd(e.target.value)} /></div>
        </div>
        {Number(shift) <= shiftCount && (
          <p className="text-xs text-amber-600">{t("Це стандартна зміна фабрики — збереження задасть їй інший час лише на цей день.")}</p>
        )}
        <div className="flex items-center justify-between gap-2">
          {hasOverride
            ? <Button variant="secondary" loading={deleting} onClick={() => onDelete(shift)}>{t("Прибрати разову зміну")}</Button>
            : <span />}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
            <Button loading={saving} disabled={!valid} onClick={() => onSave({ shift, start, end })}>{t("Зберегти")}</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function CancelShiftModal({ label, people, driverNames, loading, onClose, onCancelShift }: {
  label: string; people: number; driverNames: string[]; loading: boolean; onClose: () => void;
  onCancelShift: (notifyWorkers: boolean, notifyDrivers: boolean) => void;
}) {
  const t = useT();
  const [notifyWorkers, setNotifyWorkers] = useState(true);
  const [notifyDrivers, setNotifyDrivers] = useState(true);
  return (
    <Modal open onClose={onClose} title={`${t("Скасувати зміну")} — ${label}`}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {t("Зміну буде позначено скасованою: пропуски людям не рахуються, зміна зникне з графіку водіїв (призначення буде знято).")}
        </p>
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="checkbox" className="mt-0.5" checked={notifyWorkers} onChange={e => setNotifyWorkers(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Сповістити працівників")}</span>
            <span className="block text-xs text-slate-500">{t("У зміні: {n} осіб — кожен отримає повідомлення своєю мовою", { n: people })}</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${driverNames.length ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-60"}`}>
          <input type="checkbox" className="mt-0.5" disabled={!driverNames.length} checked={notifyDrivers} onChange={e => setNotifyDrivers(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Сповістити водіїв")}</span>
            <span className="block text-xs text-slate-500">{driverNames.length ? driverNames.join(", ") : t("водія не призначено")}</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Назад")}</Button>
          <Button variant="danger" loading={loading} onClick={() => onCancelShift(notifyWorkers, notifyDrivers && driverNames.length > 0)}>
            <Ban className="h-4 w-4" /> {t("Скасувати зміну")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ApproveModal({ factoryName, clientEmail, loading, onClose, onApprove }: {
  factoryName: string; clientEmail: string | null; loading: boolean; onClose: () => void; onApprove: (sendEmail: boolean, tg: boolean) => void;
}) {
  const t = useT();
  const [sendEmail, setSendEmail] = useState(false);
  const [tg, setTg] = useState(false);
  return (
    <Modal open onClose={onClose} title={t("Затвердити графік — {name}", { name: factoryName })}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("Графік цієї фабрики буде")} <b>{t("збережено на Google Drive")}</b> (Excel). {t("Інші фабрики не зачіпаються.")}</p>
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="checkbox" className="mt-0.5" checked={tg} onChange={e => setTg(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Розіслати працівникам у Telegram")}</span>
            <span className="block text-xs text-slate-500">{t("Усім працівникам із змінами цього тижня (ще не розісланими) прийде графік.")}</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${clientEmail ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-60"}`}>
          <input type="checkbox" className="mt-0.5" disabled={!clientEmail} checked={sendEmail} onChange={e => setSendEmail(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Надіслати на email клієнта")}</span>
            <span className="block text-xs text-slate-500">{clientEmail ? clientEmail : t("email клієнта не вказано (додайте у Фабриках)")}</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button variant="success" loading={loading} onClick={() => onApprove(sendEmail, tg)}>{t("Затвердити")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function EmailModal({ factoryName, clientEmail, weekStart, loading, onClose, onSend }: {
  factoryName: string; clientEmail: string | null; weekStart: string; loading: boolean; onClose: () => void; onSend: (day: DayCode | null) => void;
}) {
  const t = useT();
  const [scope, setScope] = useState<"week" | "day">("week");
  const [day, setDay] = useState<DayCode>("mon");
  return (
    <Modal open onClose={onClose} title={t("Надіслати графік клієнту — {name}", { name: factoryName })}>
      <div className="space-y-4">
        {clientEmail
          ? <p className="text-sm text-slate-600">{t("Лист із графіком (таблиця + Excel-файл) буде надіслано на")} <b>{clientEmail}</b>.</p>
          : <p className="text-sm text-amber-600">{t("email клієнта не вказано (додайте у Фабриках)")}</p>}
        <div className="space-y-2">
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-sm">
            <input type="radio" name="email-scope" checked={scope === "week"} onChange={() => setScope("week")} />
            <span className="font-medium text-slate-700">{t("Весь тиждень")}</span>
          </label>
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-sm">
            <input type="radio" name="email-scope" checked={scope === "day"} onChange={() => setScope("day")} />
            <span className="font-medium text-slate-700">{t("Конкретний день")}</span>
            {scope === "day" && (
              <Select value={day} onChange={e => setDay(e.target.value as DayCode)} className="ml-auto w-44">
                {DAYS.map((d, di) => <option key={d} value={d}>{DAY_FULL[d]} · {dayDate(weekStart, di)}</option>)}
              </Select>
            )}
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={loading} disabled={!clientEmail} onClick={() => onSend(scope === "day" ? day : null)}>
            <Mail className="h-4 w-4" /> {t("Надіслати")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DayApproveModal({ dayLabel, clientEmail, loading, onClose, onApprove }: {
  dayLabel: string; clientEmail: string | null; loading: boolean; onClose: () => void; onApprove: (tg: boolean, em: boolean) => void;
}) {
  const t = useT();
  const [tg, setTg] = useState(true);
  const [em, setEm] = useState(!!clientEmail);
  return (
    <Modal open onClose={onClose} title={`${t("Затвердити день")} — ${dayLabel}`}>
      <div className="space-y-4">
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="checkbox" className="mt-0.5" checked={tg} onChange={e => setTg(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Розіслати працівникам у Telegram")}</span>
            <span className="block text-xs text-slate-500">{t("Працівникам, що мають зміну цього дня, прийде повідомлення.")}</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${clientEmail ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-60"}`}>
          <input type="checkbox" className="mt-0.5" disabled={!clientEmail} checked={em} onChange={e => setEm(e.target.checked)} />
          <span>
            <span className="font-medium text-slate-700">{t("Надіслати на фабрику (email)")}</span>
            <span className="block text-xs text-slate-500">{clientEmail ? `${clientEmail} · ${t("лист з Excel-файлом на цей день")}` : t("email клієнта не вказано (додайте у Фабриках)")}</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button variant="success" loading={loading} disabled={!tg && !em} onClick={() => onApprove(tg, em)}>{t("Затвердити")}</Button>
        </div>
      </div>
    </Modal>
  );
}

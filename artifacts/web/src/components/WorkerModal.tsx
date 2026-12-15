import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { post, patch, type Worker, type Factory, type Company } from "../lib/api";
import { Button, Input, Select, Label, Modal } from "./ui";
import { useT } from "../lib/i18n";
import { CountrySelect } from "../lib/nationality";
import { countryToCatalog } from "../lib/countries";
import { useMe } from "../lib/hooks";
import { can } from "../lib/roles";
import { ProfileChangeModal, CHANGE_FIELD_LABEL } from "./ProfileChangeModal";

// Bot UI languages a worker can have (mirrors bot/i18n.ts).
const LANGUAGES: { value: string; label: string }[] = [
  { value: "uk", label: "🇺🇦 Українська" },
  { value: "en", label: "🇬🇧 English" },
  { value: "es", label: "🇪🇸 Español" },
  { value: "ru", label: "🇷🇺 Русский" },
  { value: "pl", label: "🇵🇱 Polski" },
];

// Create / edit a worker. Shared by the Workers list and the worker profile page.
export function WorkerModal({ worker, factories, companies, isOwner, onClose, onSaved }: {
  worker: Worker | null; factories: Factory[]; companies: Company[]; isOwner: boolean; onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const [fullName, setFullName] = useState(worker?.fullName ?? "");
  // точне написання в Gratyfikant nexo — використовується лише в експорті naliczeń
  const [gratyfikantName, setGratyfikantName] = useState(worker?.gratyfikantName ?? "");
  const [pesel, setPesel] = useState(worker?.pesel ?? "");
  const [middleName, setMiddleName] = useState(worker?.middleName ?? "");
  const [factoryId, setFactoryId] = useState(worker?.factoryId ? String(worker.factoryId) : "");
  const [companyId, setCompanyId] = useState(worker?.companyId ? String(worker.companyId) : "");
  const [positionId, setPositionId] = useState(worker?.positionId ? String(worker.positionId) : "");
  const [gender, setGender] = useState(worker?.gender ?? "");
  const [fixedShift, setFixedShift] = useState(worker?.fixedShift ?? "");
  const [fixedShiftAlt, setFixedShiftAlt] = useState(worker?.fixedShiftAlt ?? ""); // чергування тиждень через тиждень; якір ставить сервер
  const [telegramId, setTelegramId] = useState(worker?.telegramId ?? "");
  const [workerCode, setWorkerCode] = useState(worker?.workerCode ?? "");
  const [language, setLanguage] = useState(worker?.language ?? "");
  const [hourlyRate, setHourlyRate] = useState(worker?.hourlyRate != null ? String(worker.hourlyRate) : "");
  const [isStudent, setIsStudent] = useState(!!worker?.isStudent);
  const [under26, setUnder26] = useState(!!worker?.under26);
  const [selfTransport, setSelfTransport] = useState(!!worker?.selfTransport);
  // «діє з»: дата чинності поточного значення прапорця; при перемиканні
  // підставляється сьогодні (можна виправити) — генерація знять за довіз
  // вирішує режим людини помісячно саме за цією датою
  const [selfSince, setSelfSince] = useState(worker?.selfTransportSince ?? "");
  const selfToggled = !!worker?.selfTransport !== selfTransport;
  // країна громадянства (#85); профіль, де стоїть лише регіон, лишає його, поки країну не обрали
  const [country, setCountry] = useState(worker?.nationalityCountry ?? "");
  const [regionKept, setRegionKept] = useState(worker?.nationality ?? "");
  // порожня ставка = NULL («авто» за правилами фабрики: пара посади → базова
  // пара фабрики); явне очищення поля знімає профільний override
  const finance = isOwner
    ? { hourlyRate: hourlyRate.trim() === "" ? null : Number(hourlyRate.replace(",", ".")), isStudent, under26 }
    : {};
  const selFactory = factories.find(f => String(f.id) === factoryId);
  const shiftCount = selFactory?.shiftCount ?? 3;
  // position / gender fields only for factories that use them
  const facPositions = selFactory?.usesPositions ? (selFactory.positions ?? []) : [];
  const showPositions = !!selFactory?.usesPositions && facPositions.length > 0;
  const showGender = !!selFactory?.usesGender;
  const base = {
    fullName, factoryId: factoryId ? Number(factoryId) : null, companyId: companyId ? Number(companyId) : null,
    positionId: positionId ? Number(positionId) : null, gender: gender || null, fixedShift: fixedShift || null, fixedShiftAlt: fixedShift && fixedShiftAlt !== fixedShift ? fixedShiftAlt || null : null,
    telegramId, workerCode: workerCode.trim() || null, language: language || null, selfTransport,
    selfTransportSince: selfSince || null,
    ...(country ? { nationality: countryToCatalog(country), nationalityCountry: country } : { nationality: regionKept || null, ...(regionKept ? {} : { nationalityCountry: null }) }),
    gratyfikantName: gratyfikantName.trim() || null, pesel: pesel.trim() || null,
    middleName: middleName.trim() || null, ...finance,
  };
  // 409 зі ЗВІЛЬНЕНИМ дублем — не плодимо профіль: «Відновити його» активує
  // старий (історія/№/документи) з фабрикою й посадою з форми і відкриває профіль.
  const [, navigate] = useLocation();
  const [firedDup, setFiredDup] = useState<{ id: number; fullName: string; workerCode: string | null; message: string } | null>(null);
  const restoreDup = useMutation({
    mutationFn: (dupId: number) => post(`/workers/${dupId}/restore`, { factoryId: base.factoryId, positionId: base.positionId }),
    onSuccess: (_r, dupId) => { toast.success(t("Відновлено")); onSaved(); navigate(`/workers/${dupId}`); },
    onError: (e: any) => toast.error(e.message),
  });
  const save = useMutation({
    mutationFn: (force?: boolean) => worker ? patch(`/workers/${worker.id}`, base) : post(`/workers`, force ? { ...base, force: true } : base),
    onSuccess: () => { toast.success(worker ? t("Збережено") : t("Додано")); onSaved(); },
    onError: (e: any) => {
      // 409 — схожа людина вже є: звільнений → плашка «Відновити його»;
      // активний → свідомо створити дубль або відмовитись
      if (e.status === 409 && e.data?.duplicate && e.data.duplicate.isActive === false) { setFiredDup({ ...e.data.duplicate, message: e.message }); return; }
      if (e.status === 409 && window.confirm(`${e.message}\n\n${t("Створити нового працівника все одно?")}`)) save.mutate(true);
      else if (e.status !== 409) toast.error(e.message);
    },
  });
  // ── Свод-релевантні поля (посада/ставка/студент) — через модалку «Діє з» ──
  // При редагуванні користувачем з cap svodni ці зміни не пишуться голим PATCH:
  // решта полів зберігається одразу, а для них відкривається превʼю впливу на
  // сводні (profile-impact → profile-apply з датою набуття). Без капи — як досі.
  const me = useMe();
  const canSvodni = can(me, "svodni");
  const [pendingTracked, setPendingTracked] = useState<Record<string, unknown> | null>(null);
  const trackedDiff = (): Record<string, unknown> => {
    if (!worker) return {};
    const d: Record<string, unknown> = {};
    const posNew = positionId ? Number(positionId) : null;
    if (posNew !== (worker.positionId ?? null)) d.positionId = posNew;
    if (isOwner) {
      const rateNew = hourlyRate.trim() === "" ? null : Number(hourlyRate.replace(",", "."));
      // очищення ставки (→ «авто») двигун пропагації не приймає — лишається в PATCH
      if (rateNew != null && rateNew !== (worker.hourlyRate ?? null)) d.hourlyRate = rateNew;
      if (isStudent !== !!worker.isStudent) d.isStudent = isStudent;
    }
    return d;
  };
  const saveRest = useMutation({
    mutationFn: (v: { rest: Record<string, unknown>; tracked: Record<string, unknown> }) =>
      patch(`/workers/${worker!.id}`, v.rest),
    onSuccess: (_r, v) => setPendingTracked(v.tracked),
    onError: (e: any) => toast.error(e.message),
  });
  const submit = () => {
    if (worker && canSvodni) {
      const tracked = trackedDiff();
      if (Object.keys(tracked).length) {
        const rest: Record<string, unknown> = { ...base };
        for (const k of Object.keys(tracked)) delete rest[k];
        saveRest.mutate({ rest, tracked });
        return;
      }
    }
    save.mutate(false);
  };
  if (pendingTracked) {
    return (
      <ProfileChangeModal workerId={worker!.id} changes={pendingTracked}
        title={Object.keys(pendingTracked).map(k => t(CHANGE_FIELD_LABEL[k] ?? k)).join(" + ")}
        onClose={() => { setPendingTracked(null); onSaved(); }} />
    );
  }
  return (
    <Modal open onClose={onClose} title={worker ? t("Редагувати працівника") : t("Новий працівник")}>
      <div className="space-y-3">
        <div><Label>{t("Ім'я та прізвище")}</Label><Input value={fullName} onChange={e => setFullName(e.target.value)} autoFocus /></div>
        <div>
          <Label>{t("Імʼя в Gratyfikancie")}</Label>
          <Input value={gratyfikantName} onChange={e => setGratyfikantName(e.target.value)} placeholder={t("порожньо = як імʼя профілю")} />
          <p className="mt-1 text-[11px] text-slate-400">{t("Точне написання з Gratyfikant nexo — тільки для файлів імпорту naliczeń.")}</p>
        </div>
        <div><Label>PESEL</Label><Input value={pesel} onChange={e => setPesel(e.target.value)} placeholder="11 цифр" maxLength={11} /></div>
        <div>
          <Label>{t("Друге ім'я (необов'язково)")}</Label>
          <Input value={middleName} onChange={e => setMiddleName(e.target.value)} placeholder={t("напр. Paweł")} />
          <p className="mt-1 text-[11px] text-slate-400">{t("Для Umowa (Drugie imię). Порожньо — не йде в документ.")}</p>
        </div>
        <div><Label>{t("Фірма")}</Label>
          <Select value={companyId} onChange={e => setCompanyId(e.target.value)}>
            <option value="">{t("— без фірми —")}</option>
            {companies.map(co => <option key={co.id} value={co.id}>{co.name}</option>)}
          </Select>
        </div>
        <div><Label>{t("Фабрика")}</Label>
          {/* фабрика з однією фірмою тягне за собою фірму (зголошення #28); на multi-firm фірму вибирають самі */}
          <Select value={factoryId} onChange={e => {
            setFactoryId(e.target.value);
            const nf = factories.find(f => String(f.id) === e.target.value);
            if (nf && !nf.multiFirm && nf.companyId != null) setCompanyId(String(nf.companyId));
          }}>
            <option value="">{t("— без фабрики —")}</option>
            {factories.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        </div>
        {(showPositions || showGender) && (
          <div className="grid grid-cols-2 gap-3">
            {showPositions && <div><Label>{t("Посада")}</Label>
              <Select value={positionId} onChange={e => setPositionId(e.target.value)}>
                <option value="">{t("— без посади —")}</option>
                {facPositions.map(p => <option key={p.positionId} value={p.positionId}>{p.name}</option>)}
              </Select>
            </div>}
            {showGender && <div><Label>{t("Стать")}</Label>
              <Select value={gender} onChange={e => setGender(e.target.value)}>
                <option value="">{t("— не вказано —")}</option>
                <option value="male">{t("Чоловік")}</option>
                <option value="female">{t("Жінка")}</option>
              </Select>
            </div>}
          </div>
        )}
        <div><Label>{t("Закріплена зміна")}</Label>
          <Select value={fixedShift} onChange={e => setFixedShift(e.target.value)}>
            <option value="">{t("— гнучко (будь-яка зміна) —")}</option>
            {Array.from({ length: shiftCount }, (_, i) => <option key={i + 1} value={i + 1}>{t("{n} зміна", { n: i + 1 })}</option>)}
          </Select>
          <p className="mt-1 text-xs text-slate-400">{t("Для фабрик «всіх у зміни» — закріплює працівника за конкретною зміною на весь тиждень.")}</p>
        </div>
        {fixedShift && (
          <div><Label>{t("Чергувати зі зміною")}</Label>
            <Select value={fixedShiftAlt} onChange={e => setFixedShiftAlt(e.target.value)}>
              <option value="">{t("— без чергування —")}</option>
              {Array.from({ length: shiftCount }, (_, i) => String(i + 1)).filter(s => s !== fixedShift).map(s => <option key={s} value={s}>{t("{n} зміна", { n: s })}</option>)}
            </Select>
            {/* чергування вже йде — якір не зсувається: показуємо фактичний порядок, а не «цього тижня — закріплена» */}
            <p className="mt-1 text-xs text-slate-400">{worker?.fixedShiftAlt && worker.fixedShiftThisWeek && fixedShift === worker.fixedShift
              ? t("Чергування триває: цього тижня — {n} зміна, далі по черзі.", { n: worker.fixedShiftThisWeek })
              : t("Тиждень через тиждень: цього тижня — закріплена, наступного — ця, далі по черзі.")}</p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div><Label>{t("Код (лише цифри)")}</Label><Input value={workerCode} onChange={e => setWorkerCode(e.target.value)} placeholder={worker ? "" : t("авто-генерація")} inputMode="numeric" /></div>
          <div><Label>{t("Мова бота")}</Label>
            <Select value={language} onChange={e => setLanguage(e.target.value)}>
              <option value="">{t("— не обрано —")}</option>
              {LANGUAGES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
            </Select>
          </div>
        </div>
        <div><Label>{t("Національність")}</Label>
          <CountrySelect value={country} region={regionKept || null} onChange={c => { setCountry(c); if (!c) setRegionKept(""); }}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition-colors hover:border-slate-400 focus:border-red-500 focus:ring-2 focus:ring-red-100" />
        </div>
        <div><Label>{t("Telegram ID (необов'язково)")}</Label><Input value={telegramId} onChange={e => setTelegramId(e.target.value)} /></div>
        <div className="rounded-xl border border-slate-200 p-3">
          <label className="flex items-center gap-1.5 text-sm text-slate-600">
            <input type="checkbox" checked={selfTransport}
              onChange={e => { setSelfTransport(e.target.checked); setSelfSince(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })); }} />
            {t("Доїжджає сам")}{(() => { const f = worker?.factoryId ? factories.find(x => x.id === worker.factoryId) : selFactory; return f ? <span className="text-xs text-slate-400">({f.name})</span> : null; })()}
          </label>
          {(selfToggled || selfSince) && (
            <div className="mt-2">
              <Label>{t("Діє з")}</Label>
              <Input type="date" value={selfSince} onChange={e => setSelfSince(e.target.value)} className="w-44" />
            </div>
          )}
          <p className="mt-1.5 text-xs text-slate-400">{t("Не показується водіям і не рахується до забрання. Явку/відсутність відмічає графікова вручну у графіку.")} {t("Стосується лише обраної фабрики; по інших фабриках — у профілі.")}</p>
        </div>
        {isOwner && (
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("Фінанси (umowa zlecenie)")}</div>
            <div><Label>{t("Ставка брутто (zł/год)")}</Label><Input value={hourlyRate} onChange={e => setHourlyRate(e.target.value)} inputMode="decimal" placeholder={t("авто")} /></div>
            <div className="mt-2 flex gap-4">
              <label className="flex items-center gap-1.5 text-sm text-slate-600"><input type="checkbox" checked={isStudent} onChange={e => setIsStudent(e.target.checked)} /> {t("Студент")}</label>
              <label className="flex items-center gap-1.5 text-sm text-slate-600"><input type="checkbox" checked={under26} onChange={e => setUnder26(e.target.checked)} /> {t("До 26 років")}</label>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">{t("Студент + до 26 → без ZUS і податків (нетто = брутто). Решта: ZUS 11.26% + здоровотне 9%, ПІТ 0.")}</p>
          </div>
        )}
        {firedDup && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <div className="font-medium">{firedDup.message}</div>
            <div className="mt-1 text-xs text-amber-700">{t("Відновити старий профіль (історія, номер, документи збережуться) — з фабрикою і посадою з цієї форми?")}</div>
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setFiredDup(null)}>{t("Скасувати")}</Button>
              <Button variant="secondary" loading={save.isPending} onClick={() => { setFiredDup(null); save.mutate(true); }}>{t("Створити все одно")}</Button>
              <Button loading={restoreDup.isPending} onClick={() => restoreDup.mutate(firedDup.id)}>🔄 {t("Відновити його")}</Button>
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={save.isPending || saveRest.isPending} onClick={() => fullName.trim() && submit()}>{t("Зберегти")}</Button>
        </div>
      </div>
    </Modal>
  );
}

import {
  pgTable, serial, text, integer, timestamp, boolean, date, pgEnum, jsonb, real, uniqueIndex, index, type AnyPgColumn
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const shiftEnum = pgEnum("shift", ["1", "2", "3", "4", "5", "6"]);
export const dayEnum = pgEnum("day_of_week", ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
export const scheduleStatusEnum = pgEnum("schedule_status", ["draft", "approved"]);
export const entryStatusEnum = pgEnum("entry_status", ["scheduled", "present", "absent"]);

// Our agencies/companies that workers are employed through to staff client factories
// (e.g. ES, ESO, Klinex). Factories and workers each belong to one company.
// Also the legal entities of the economics module: each has its own NIP and (later)
// KSeF credentials; finance documents/payments are booked per company.
export const companiesTable = pgTable("companies", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  legalName: text("legal_name"),  // full registered name (e.g. "Eurosupport Group Sp. z o.o.")
  nip: text("nip"),               // Polish tax id (10 digits) — used for KSeF auth & invoice matching
  // Реквізити KRS для документів (Umowa §worker-docs-signing) — окремі поля,
  // бо шаблони підставляють їх нарізно (KRS/REGON/адреса частинами/представник),
  // не одним рядком. Джерело — офіційний реєстр KRS (rejestr.io/aleo.com), не вигадані.
  krs: text("krs"),
  regon: text("regon"),
  street: text("street"),
  houseNumber: text("house_number"),
  postalCode: text("postal_code"),
  city: text("city"),
  representative: text("representative"), // ПІБ + посада (напр. "Alona Kovalchuk – Prezes Zarządu")
  pkd: text("pkd"),                       // код PKD переважної діяльності — поле форми PSZ-PPWPU (powiadomienie UA)
  // Форма PSZ-PPWPU (робот praca.gov.pl, 12.10.2026): секція 4 — скільки осіб працює у фірмі
  // за umową o pracę / за umowami cywilnoprawnymi («на день подачі», 0 якщо нема); секція 1 —
  // numer KRAZ (реєстр агенцій праці тимчасової). Вписує офіс у Налаштуваннях → Фірми.
  headcountEmployment: integer("headcount_employment"),
  headcountCivil: integer("headcount_civil"),
  kraz: text("kraz"),
  contactEmail: text("contact_email"),    // секція 1.2 форми (adres do doręczeń e-mail) — обовʼязкове в контексті організації
  contactPhone: text("contact_phone"),    // секція 1.3 (nr telefonu)
  // Укладає умови з працівниками. false — приватні підприємці власників (RS/TS):
  // фінблок/фактури так, але не роботодавець → не в списках «фабрика · фірма» (05.09.2026)
  employsWorkers: boolean("employs_workers").notNull().default(true),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Admin-managed catalogue of work positions/roles a worker can hold
// (e.g. Pracownik produkcji, Wózkowy, Brygadista, Lider, Kontrola jakości).
// Editable because new roles can appear over time.
export const positionsTable = pgTable("positions", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  color: text("color").notNull().default("slate"), // tailwind color key for badges/grouping
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  // Код zawodu за KZiS (6 цифр, напр. 932101 «Pakowacz ręczny») — поле 3.3 форми PSZ-PPWPU;
  // робот praca.gov.pl шукає його у довіднику порталу за кодом (12.10.2026).
  kzisCode: text("kzis_code"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Додаткові фабрики працівника (крім основної workers.factory_id): людина
// працює на кількох фабриках одночасно — умова потрібна на кожну активну
// (рішення власника 04.09.2026). Веде офіс у профілі; зміни в графіку на
// фабриці поза списком — попередження движка (schedule_outside_factories).
// company_id — наша фірма-роботодавець на ЦІЙ фабриці (05.09.2026: «роботодавці»);
// NULL = фірма фабрики; для мультифірмової (Sushi) обирається при додаванні.
export const workerFactoriesTable = pgTable("worker_factories", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  companyId: integer("company_id").references(() => companiesTable.id),
  validFrom: date("valid_from"),
  validTo: date("valid_to"),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("worker_factories_worker_factory_uniq").on(t.workerId, t.factoryId)]);

// Which positions a factory uses + the pay rate (gross PLN/hour) for that position there.
export const factoryPositionsTable = pgTable("factory_positions", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  positionId: integer("position_id").notNull().references(() => positionsTable.id),
  rate: real("rate"), // gross PLN/hour we pay a worker in this position here (null = use worker's own rate)
  rateNetto: real("rate_netto"), // net PLN/hour pair (netto/brutto пари нестандартні — тримаємо обидві)
  invoiceRate: real("invoice_rate"), // net PLN/hour we bill the client for this position (null = factory default invoiceRate)
  sortOrder: integer("sort_order").notNull().default(0),
  // Обов'язки для {%Czynności%} в Umowa саме на цій посаді цієї фабрики (05.09.2026);
  // фолбек — factories.contract_duties, далі назва посади
  contractDuties: text("contract_duties"),
  // Powiadomienie PSZ-PPWPU (13.10.2026): як назвати посаду у 3.2 «Stanowisko» і який код KZiS у 3.3
  // саме на цій фабриці; фолбек — factories.ua_stanowisko/ua_kzis_code, далі positions.kzis_code/назва
  uaStanowisko: text("ua_stanowisko"),
  kzisCode: text("kzis_code"),
  // Офіційна частина посади для умови (15.12.2026, зголошення #88): назва в {%Stanowisko%} (порожньо — внутрішня
  // назва з каталогу) і ставка в {%Wynagrodzenie%} саме на цій посаді (порожньо — ставка фабрики «в умові»).
  // Внутрішня назва (каталог) і ставки сводної (rate/rateNetto) в умову не йдуть.
  contractName: text("contract_name"),
  contractRateBrutto: real("contract_rate_brutto"),
  // Переклад обовʼязків для двомовної умови ({%Czynności język:uk%}): офіс бачить і править його в
  // «Дані для умов»; порожня мова — автопереклад при генерації. Скидається, коли міняється польський текст.
  contractDutiesI18n: jsonb("contract_duties_i18n").$type<Partial<Record<"uk" | "ru" | "en" | "es", string>>>(),
});

export const workersTable = pgTable("workers", {
  id: serial("id").primaryKey(),
  fullName: text("full_name").notNull(),
  // точне написання «Nazwisko Imię» з Gratyfikant nexo (кадрова система księgowej);
  // використовується ЛИШЕ в експорті naliczeń для Gratyfikanta (пріоритет над full_name);
  // NULL = імʼя профілю збігається з nexo або людини там ще нема
  gratyfikantName: text("gratyfikant_name"),
  // PESEL (11 цифр, текстом — провідні нулі!): найнадійніший ідентифікатор для
  // матчингу з Gratyfikant nexo (WartoscZArkusza P8="P"); джерело — картотеки nexo
  pesel: text("pesel"),
  // Друге імʼя (напр. "Jan Paweł Kowalski" → middleName="Paweł") — необов'язкове,
  // {%Drugie imię%} в Umowa (worker-docs-signing); NULL/порожньо → в документ не йде
  middleName: text("middle_name"),
  // Структуровані ім'я/прізвище зі сканування паспорта (MRZ givenNames/surname,
  // worker-docs-signing) — {%Imię%}/{%Nazwisko%} в Umowa напряму, без крихкого
  // split(fullName). NULL у старих профілів (заповнених до цієї фічі) —
  // buildContractData() у services/contracts.ts фолбекає на split fullName.
  // full_name лишається канонічним джерелом для сортування/матчингу/бота.
  firstName: text("first_name"),
  lastName: text("last_name"),
  telegramId: text("telegram_id").unique(),
  // @нік у Telegram (без «@»; #48, 04.12.2026): пише бот при кожній дії людини, профіль дає лінк t.me/<нік>.
  // NULL — ніка немає або людина ще не писала боту після появи колонки. Показувати лише разом з telegram_id.
  telegramUsername: text("telegram_username"),
  workerCode: text("worker_code").unique(), // public sequential id (shown in lists/reports) — NOT a binding secret
  inviteCode: text("invite_code").unique(), // unguessable token for ?start=emp<code> Telegram binding
  // Реферальний код «приведи друга» (17.09.2026): короткий диктабельний «ES-XXXXX» — deep-link
  // ?start=ref<код>, називається по телефону/в офісі. НЕ порядковий (чужий код не вгадати → бонус
  // не піде не тому) і НЕ секрет привʼязки. Бекфіл міграцією + лінива видача (lib/referral.ts).
  referralCode: text("referral_code").unique(),
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  companyId: integer("company_id").references(() => companiesTable.id), // our agency the worker is under
  positionId: integer("position_id").references(() => positionsTable.id), // work role (nullable = generic production)
  gender: text("gender"), // male | female | null (needed where factory orders split by gender)
  fixedShift: text("fixed_shift"), // "1".."6" — worker bound to this shift (for manual "give everyone" factories); null = flexible
  // Чергування тиждень через тиждень (23.10.2026): fixed_shift_alt — друга зміна, fixed_shift_anchor —
  // понеділок тижня, у який діє fixed_shift (наступний — alt, далі по черзі; lib/fixedShift.ts). NULL = без чергування.
  fixedShiftAlt: text("fixed_shift_alt"),
  fixedShiftAnchor: date("fixed_shift_anchor"),
  status: text("status").notNull().default("active"), // active | fired
  isActive: boolean("is_active").notNull().default(true),
  selfTransport: boolean("self_transport").notNull().default(false), // gets to work on their own → hidden from drivers, presence marked manually by the scheduler
  selfTransportSince: date("self_transport_since"), // «діє з»: від якої дати чинне ПОТОЧНЕ значення selfTransport (генерація знять за довіз вирішує режим помісячно)
  createdSource: text("created_source"), // походження профілю: null = звичайне створення, "hours_import" = створений з імпорту годин фабрики (/hours) — таких можна швидко видалити зі списку обліку
  // Хто привів (11.10.2026): персональний лінк рекрутера/офіс-менеджера (?start=rec<токен>, signup_links),
  // за яким людина зареєструвалась. Ставиться раз при створенні профілю, не переноситься при зміні фабрики.
  signupLinkId: integer("signup_link_id").references((): AnyPgColumn => signupLinksTable.id, { onDelete: "set null" }),
  language: text("language"), // bot UI language: uk | en | es | ru | pl (null = not chosen yet)
  // Payroll (umowa zlecenie) — used by the finance module
  birthDate: date("birth_date"), // з дати народження виводиться «до 26» (податкова пільга)
  // Ставки — профільний override; NULL = «авто» за правилами фабрики
  // (пара посади factory_positions → найдешевша посада → базова пара фабрики)
  hourlyRate: real("hourly_rate"), // gross PLN/hour (null = авто з фабрики)
  hourlyRateNetto: real("hourly_rate_netto"), // net PLN/hour — пари brutto/netto нестандартні, з одного поля не виводяться; студенту до 26 нетто = брутто (виводиться)
  isStudent: boolean("is_student").notNull().default(false),
  under26: boolean("under_26").notNull().default(false),
  // Форма легалізації — КАНОН services/svodni.ts LEGAL_STATUSES:
  // student | dyplom | powiadomienie | zus | oczekuje | karta_pobytu | staly_pobyt | polak
  // (легасі do26/oswiadczenie/zezwolenie/nieoformiony мапляться при читанні normalizeProfileLegal).
  // ЦЕ ЖИВИЙ ВХІД listy płac (applyLegalDefaults/computeSegmented/ksiegRatesOf, /hours.unlegalized):
  // oczekuje → все готівкою; student → податковий клас; решта — «оформлений». Ручне поле.
  // Юридичний стан за документами живе окремо у worker_legality і сюди НЕ пишеться
  // (інваріант модуля легалізації, 02.09.2026).
  legalStatus: text("legal_status"),
  notifyHours: real("notify_hours"), // години в powiadomieniu (дозвіл на працю)
  note: text("note"), // примітка (видима лише з доступом svodniSensitive)
  payoutPrefKind: text("payout_pref_kind"), // побажання по виплаті: all_konto | hours | amount (найвищий пріоритет у розкладі konto/готівка)
  payoutPrefValue: real("payout_pref_value"), // N годин або сума — для kind hours|amount
  employmentStartDate: date("employment_start_date"), // дата працевлаштування (усі працівники; в Agram від неї рахується стаж-бонус)
  // Перший робочий день (08.09.2026): система ставить сама з першої явки «present» у
  // затвердженому тижні (services/firstWorkDate.ts), графікова може вписати/виправити
  // руками (гейт editData, не svodniSensitive). Від нього рахуються обовʼязки роботодавця
  // (powiadomienie UA ≤ 7 днів) — фолбек employment_start_date. Стаж-бонус Agram НЕ читає.
  firstWorkDate: date("first_work_date"),
  // Запланована дата звільнення (виповідзення): працівник подав, з якої дати звільняється;
  // крон у цю дату звільняє сам (services/workerFire.ts). NULL після звільнення/скасування.
  terminationDate: date("termination_date"),
  // Фабрика, з якої йде (11.09.2026): NULL = звільнення з усіх (профіль неактивний);
  // задано → у дату закриваються лише умови/графік/worker_factories цієї фабрики,
  // людина лишається активною на решті (services/workerFire.ts endWorkerAtFactory).
  terminationFactoryId: integer("termination_factory_id"),
  // Бонуси Аграму (лише працівники фабрик Agram; сводна додає до ставки нетто)
  agramStazBonus: boolean("agram_staz_bonus").notNull().default(false), // стаж: +1 зл/год після 30 днів, +1.5 після 60 (без дати +1); лише при 160+ год/міс
  agramCashBonus: boolean("agram_cash_bonus").notNull().default(false), // готівковий бонус: +1 зл/год (частина ЗП налом; на przelew — не належить; від годин не залежить)
  // національність: ukraine | belarus | poland | moldova | romania | georgia |
  // azerbaijan | turkey | eu_other | africa | latin_america | central_asia | south_asia | other
  // (показ прапорцем біля імені: профіль, довози, сводна; каталог — lib/nationality.tsx;
  // eu_other/other додано 02.09.2026 для правил легальності: EU = poland|romania|eu_other)
  nationality: text("nationality"),
  // Країна громадянства (#85, 15.12.2026): польська назва з lib/countries.ts («Zimbabwe», не «Африка»). Регіон
  // nationality виводиться з неї (countryToCatalog) — правила легальності й далі працюють по регіонах.
  nationalityCountry: text("nationality_country"),
  // Ручне підтвердження громадянства (29.09.2026): «поляк/ЄС» з документами іноземця (TRC/віза) —
  // движок не застосовує правило громадянства, поки офіс не підтвердить; скидається при зміні nationality
  nationalityVerifiedAt: timestamp("nationality_verified_at"),
  nationalityVerifiedBy: integer("nationality_verified_by"),
  firedAt: timestamp("fired_at"),
  // Чорний список (21.09.2026): «не наймати» — окрема вкладка списку працівників;
  // повернення (restoreWorker) і кандидат з тим самим імʼям/телефоном — лише з підтвердженням
  // (services/blacklist.ts). Прапорець НЕ звільняє і не ховає історію.
  doNotHire: boolean("do_not_hire").notNull().default(false),
  doNotHireReason: text("do_not_hire_reason"),
  doNotHireAt: timestamp("do_not_hire_at"),
  doNotHireBy: integer("do_not_hire_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Залічки за бадання (медогляд): список записів на працівника — своя сума,
// дата «вписано» і статус/дата «знято з ЗП». Ведеться вручну в профілі.
export const workerBadaniaTable = pgTable("worker_badania", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  amount: real("amount").notNull(),
  enteredAt: date("entered_at").notNull(),
  deducted: boolean("deducted").notNull().default(false),
  deductedAt: date("deducted_at"),
  deductedMonth: text("deducted_month"), // YYYY-MM сводної, з якої знято (перенесення в Zaliczka BD)
  note: text("note"),
  // Частинами (13.10.2026): кожна частина — свій рядок; due_month — з якого місяця
  // сводної її брати (NULL = зразу, як було); part_group = id першої частини
  dueMonth: text("due_month"),
  partNo: integer("part_no"),
  partsTotal: integer("parts_total"),
  partGroup: integer("part_group"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("worker_badania_worker_idx").on(t.workerId)]);

// Особисті номери працівників у системах фабрик (Nr Osobowy: Agram, Poznań…).
// Імпорт годин матчить рядок спершу по цьому ключу, потім fuzzy по імені.
// Код — digits-only рядок; порівнюється без провідних нулів ("0123" == "123").
export const workerFactoryCodesTable = pgTable("worker_factory_codes", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("worker_factory_codes_worker_factory_uniq").on(t.workerId, t.factoryId),
  uniqueIndex("worker_factory_codes_factory_code_uniq").on(t.factoryId, t.code),
]);

// Виключення працівника з місяця Обліку годин («прибрати зі списку», відпустка,
// ще не приступив): ховає лише авто-доданий нульовий рядок; реальні дані місяця
// (явки/рапорт/години фабрики) повертають рядок незалежно від виключення.
export const hoursMonthExclusionsTable = pgTable("hours_month_exclusions", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  reason: text("reason").notNull().default("manual"), // manual | vacation | not_started
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("hours_month_exclusions_uniq").on(t.workerId, t.month)]);

export const driversTable = pgTable("drivers", {
  id: serial("id").primaryKey(),
  telegramId: text("telegram_id").unique(),
  username: text("username"), // @username captured from Telegram, for t.me/<username> links
  name: text("name").notNull(),
  phone: text("phone"),
  vehicle: text("vehicle"),
  seats: integer("seats"), // passenger capacity — used by the pickup-gap detector (null = unknown)
  inviteCode: text("invite_code").unique(), // for ?start=drv<code> invite links
  isHeadDriver: boolean("is_head_driver").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  language: text("language"), // uk | en | ru (null = not chosen, defaults to uk)
  tripRate: real("trip_rate"), // зл/виїзд — базова ставка оплати водієві (NULL = не платиться); оверрайди — driver_trip_rates
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Оверрайд ставки «за виїзд» для пари водій × фабрика (рішення власника: базова
// ставка водія + фабричні винятки). Розрахунок виплат бере оверрайд ?? tripRate.
export const driverTripRatesTable = pgTable("driver_trip_rates", {
  id: serial("id").primaryKey(),
  driverId: integer("driver_id").notNull().references(() => driversTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  rate: real("rate").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("driver_trip_rates_uniq").on(t.driverId, t.factoryId)]);

// Архів логістичних таблиць головного водія («Контроль поездок по фабрикам»,
// 2022–2026): один рядок = один виїзд (дата × зміна × фабрика). Операційні
// driver_workdays не зачіпає; звʼязки до наших водіїв/авто/фабрик — де заматчилось.
export const driverTripLogTable = pgTable("driver_trip_log", {
  id: serial("id").primaryKey(),
  tripDate: date("trip_date").notNull(),
  factoryLabel: text("factory_label").notNull(),
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  shiftTime: text("shift_time"),
  driverName: text("driver_name"),
  driverId: integer("driver_id").references(() => driversTable.id),
  vehiclePlate: text("vehicle_plate"),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id),
  odoFrom: integer("odo_from"),
  odoTo: integer("odo_to"),
  km: integer("km"),
  people: integer("people"),
  payAmount: real("pay_amount"), // оплата водієві за цей виїзд (з колонок імен у таблиці)
  note: text("note"),
  sourceRef: text("source_ref").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("driver_trip_log_date_idx").on(t.tripDate),
  index("driver_trip_log_factory_idx").on(t.factoryLabel),
  index("driver_trip_log_driver_idx").on(t.driverId),
]);

// Зняття з ЗП працівників за довіз (дзеркало hostel_deductions): місяць ×
// працівник × фабрика. Джерело — «Контроль поездок работника» + ручний CRUD.
export const transportDeductionsTable = pgTable("transport_deductions", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM
  workerId: integer("worker_id").references(() => workersTable.id),
  workerName: text("worker_name"), // сирий підпис, коли не заматчилось
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  factoryLabel: text("factory_label"),
  tripsCount: integer("trips_count"),
  amount: real("amount").notNull().default(0),
  note: text("note"),
  sourceRef: text("source_ref"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("transport_deductions_month_idx").on(t.periodMonth),
  index("transport_deductions_worker_idx").on(t.workerId),
]);

// Вибірковий платний довіз: список «хто платить» на фабриці з paid_transport.
// Порожній список = платить уся фабрика (як досі); є рядки — генерація знять
// (/transport/deductions/generate) тарифікує ЛИШЕ вибраних. Ціна/ліміт — завжди
// фабричні (transport_fee_per_shift / transport_fee_month_cap).
export const transportFeeMembersTable = pgTable("transport_fee_members", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("transport_fee_members_uq").on(t.factoryId, t.workerId)]);

// «Доїжджає сам» — ПО ФАБРИЦІ й ПОДЕННО (рішення 11.09.2026): інтервал
// [since, until) для пари працівник+фабрика. Зміна основної фабрики нічого не
// переносить — на новій людину возять, доки не додано окремий запис. Усі
// водійські поверхні (список посадки, лічильники забору, пуші) і генерація
// знять за довіз резолвлять режим для КОНКРЕТНОГО дня через
// services/selfTransport.ts. Легасі-колонки workers.self_transport(_since)
// більше не читаються (перенесені міграцією 2026-09-11-worker-self-transport).
export const workerSelfTransportTable = pgTable("worker_self_transport", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  since: date("since").notNull(),   // перший день, коли доїжджає сам
  until: date("until"),             // перший день, коли знову возить фірма (NULL = досі)
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("worker_self_transport_pair_idx").on(t.workerId, t.factoryId)]);
export type WorkerSelfTransport = typeof workerSelfTransportTable.$inferSelect;

// Години в powiadomieniu ПО ФАБРИЦІ (15.10.2026): ліміт konto-годин рядка сводної цієї фабрики.
// source: manual — вписано вручну (профіль/сводна), не перезаписується повідомленням;
// powiadomienie — з документа Powiadomienie UA (робот praca.gov або ручна форма документа).
// Немає рядка → фолбек workers.notify_hours (старе «для всіх фабрик», вважається ручним).
// Резолвер і мутації — лише services/notifyHours.ts.
export const workerNotifyHoursTable = pgTable("worker_notify_hours", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  hours: real("hours").notNull(), // очищення = видалення рядка (назад до спільного workers.notify_hours)
  source: text("source").notNull().default("manual"), // manual | powiadomienie
  documentId: integer("document_id").references(() => workerDocumentsTable.id, { onDelete: "set null" }),
  updatedBy: integer("updated_by").references(() => adminsTable.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("worker_notify_hours_worker_factory_uniq").on(t.workerId, t.factoryId)]);
export type WorkerNotifyHours = typeof workerNotifyHoursTable.$inferSelect;

// Посада людини ПО ФАБРИЦІ (зголошення #12, 03.11.2026): Wózkowy на одній фабриці, Pracownik на іншій.
// Немає рядка пари → workers.position_id (профільна посада, як раніше). Резолвер — services/workerPositions.ts;
// історія змін — worker_changes (field positionId + factory_id), як години повідомлення.
export const workerFactoryPositionsTable = pgTable("worker_factory_positions", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  positionId: integer("position_id").notNull().references(() => positionsTable.id),
  updatedBy: integer("updated_by").references(() => adminsTable.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("worker_factory_positions_worker_factory_uniq").on(t.workerId, t.factoryId)]);
export type WorkerFactoryPosition = typeof workerFactoryPositionsTable.$inferSelect;

// «Працює в цього клієнта з» (#90): стаж до першої умови в системі (вона є лише з 07.2026) — вписує офіс,
// додається до підрахунку ліміту агенційної праці 18 з 36 місяців (services/aptLimit.ts).
export const workerClientSinceTable = pgTable("worker_client_since", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  since: date("since").notNull(),
  updatedBy: integer("updated_by").references(() => adminsTable.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("worker_client_since_worker_factory_uniq").on(t.workerId, t.factoryId)]);

// Fleet vehicles (managed by the head driver in the bot). Drivers pick one when
// starting a workday; the plate shows up in the mileage report.
export const vehiclesTable = pgTable("vehicles", {
  id: serial("id").primaryKey(),
  plate: text("plate").notNull(),        // registration number, e.g. "WX 12345"
  brandModel: text("brand_model"),       // e.g. "Opel Vivaro"
  seats: integer("seats"),               // passenger capacity (null = unknown)
  isActive: boolean("is_active").notNull().default(true),
  // Fleet 2.0 (дані з таблиці головного водія «АВТОПАРК 2»):
  city: text("city"),                    // LUBLIN | POZNAN | LODZ | BIALYSTOK | …
  companyId: integer("company_id").references(() => companiesTable.id), // наша фірма-власник/лізингоотримувач
  ownerName: text("owner_name"),         // у кого орендуємо (приватна особа); NULL = власне/лізинг фірми
  fuel: text("fuel"),                    // B | D | B/G
  year: integer("year"),
  vin: text("vin"),
  ownership: text("ownership"),          // umowa | leasing | faktura | private
  insuranceUntil: date("insurance_until"),   // UBEZP (OC/AC) — крон-алерт при наближенні
  inspectionUntil: date("inspection_until"), // TO (przegląd techniczny) — крон-алерт при наближенні
  rentMonthly: real("rent_monthly"),         // оренда/міс — фінансове, owner-only
  purchasePrice: real("purchase_price"),     // фінансове, owner-only
  marketPrice: real("market_price"),         // фінансове, owner-only
  leaseTotal: real("lease_total"),           // повна вартість лізингового договору, зл (owner-only)
  leaseInitialPaid: real("lease_initial_paid"), // wstępna брутто, якщо її фактури нема в реєстрі (додається до сплаченого)
  leaseLessor: text("lease_lessor"),         // лізингодавець — нормалізований матч контрагента фактур
  leaseContractNo: text("lease_contract_no"), // № договору (розрізняє авто одного лізингодавця)
  purchasedAt: date("purchased_at"),
  soldAt: date("sold_at"),
  status: text("status").notNull().default("active"), // active | sold | scrapped
  kind: text("kind"),                    // car | bus (секції таблиці водія)
  personal: boolean("personal").notNull().default(false), // особисте авто власників — поза робочим флоу і підсумком парку
  equipment: jsonb("equipment").$type<Record<string, string>>().notNull().default({}), // інвентар: домкрат/насос/вогнегасник/аптечка/жилетка…
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Витрати на авто (ремонти/шини) по місяцях — міграція аркушів «Ремонт 2023–2026»
// + подальше ручне ведення. source_ref = провенанс міграції (файл|аркуш|рядок).
export const vehicleExpensesTable = pgTable("vehicle_expenses", {
  id: serial("id").primaryKey(),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id),
  vehicleLabel: text("vehicle_label"), // сирий підпис авто, коли не заматчилось (напр. «audi i bmw И ПАНДА»)
  month: text("month").notNull(),      // YYYY-MM
  amount: real("amount").notNull(),
  kind: text("kind").notNull().default("repair"), // repair | tire | other
  service: text("service"),
  invoiceNo: text("invoice_no"),
  note: text("note"),                  // напр. «замена двигателя»
  sourceRef: text("source_ref"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("vehicle_expenses_month_idx").on(t.month), index("vehicle_expenses_vehicle_idx").on(t.vehicleId)]);

// Реєстр фактур автосервісів (FV… з аркушів «Ремонт NNNN»). Довідковий шар для звірки
// з банком/фактурами витрат; аналітика витрат іде по vehicle_expenses (не сумувати обидва!).
export const vehicleServiceInvoicesTable = pgTable("vehicle_service_invoices", {
  id: serial("id").primaryKey(),
  invoiceNo: text("invoice_no").notNull(),
  service: text("service"),
  month: text("month").notNull(),      // YYYY-MM
  amount: real("amount").notNull(),
  sourceRef: text("source_ref"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("vehicle_service_invoices_uniq").on(t.invoiceNo, t.month, t.amount)]);

export const factoriesTable = pgTable("factories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  companyId: integer("company_id").references(() => companiesTable.id), // which of our agencies staffs this factory
  address: text("address"),
  // Структурована адреса (TERYT) для секції 3.4 «Miejsce wykonywania pracy» форми PSZ-PPWPU
  // (робот praca.gov.pl, 12.10.2026): поля-автодоповнення порталу приймають лише значення зі
  // своїх довідників, тож вільний `address` для них непридатний. Порожні = робот зупиниться
  // з помилкою «нема адреси фабрики».
  addrPostalCode: text("addr_postal_code"),
  addrWojewodztwo: text("addr_wojewodztwo"),
  addrPowiat: text("addr_powiat"),
  addrGmina: text("addr_gmina"),
  addrMiejscowosc: text("addr_miejscowosc"),
  addrStreet: text("addr_street"),
  addrHouseNo: text("addr_house_no"),
  addrAptNo: text("addr_apt_no"),
  uaStanowisko: text("ua_stanowisko"), // powiadomienie 3.2 для всіх посад фабрики (якщо не задано по посаді)
  uaKzisCode: text("ua_kzis_code"),    // powiadomienie 3.3 для всіх посад фабрики
  uaPkd: text("ua_pkd"),               // powiadomienie 3.1 — PKD роботи, яку виконує людина на фабриці (напр. 1039Z), не PKD фірми-агенції
  // powiadomienie 3.6 «Liczba godzin pracy w miesiącu» (umowa zlecenie) для людей фабрики — єдине джерело
  // годин у формі (рішення власника 15.10.2026; перед подачею правиться вручну); стандарт 40, NULL = не задано
  uaNotifyHours: integer("ua_notify_hours").default(40),
  shift1Start: text("shift1_start"), // legacy (start only) — superseded by `shifts`
  shift2Start: text("shift2_start"),
  shift3Start: text("shift3_start"),
  // Per-shift start+end times, index 0 = shift 1. Supports 1–6 shifts.
  shifts: jsonb("shifts").$type<{ start: string; end: string }[]>().notNull().default([]),
  // Pickup stops where drivers collect workers: name + time they must be there.
  stops: jsonb("stops").$type<{ name: string; time: string }[]>().notNull().default([]),
  shiftCount: integer("shift_count").notNull().default(3), // how many shifts are active (1–6)
  clientNip: text("client_nip"),   // NIP юрособи-клієнта: ключ матчингу фактур KSeF → P&L (кілька фабрик одного клієнта ділять один NIP)
  pnlLabel: text("pnl_label"),     // канонічний підпис клієнта в P&L (дохід і собівартість зливаються по ньому)
  usesAvailability: boolean("uses_availability").notNull().default(true), // kept in sync = (genMode === 'availability'); legacy reads
  // Schedule generation mode:
  //  • availability — workers self-report availability; generate by orders + availability
  //  • orders       — admin/manual; generate all active workers by orders
  //  • all          — release EVERYONE (no orders); bound→fixed shift, rest balanced across shifts
  genMode: text("gen_mode").notNull().default("availability"),
  usesPositions: boolean("uses_positions").notNull().default(false), // does this factory differentiate work positions?
  usesGender: boolean("uses_gender").notNull().default(false),        // does this factory split orders by gender?
  usesTransport: boolean("uses_transport").notNull().default(true),   // agency provides pickup → show stops/pickup to workers
  // Платний довіз: зняття з ЗП працівників за довіз (вкладка Транспорт → Зняття
  // за довіз, авторозрахунок по змінах місяця; сума = min(зміни × ціна, ліміт))
  paidTransport: boolean("paid_transport").notNull().default(false),
  transportFeePerShift: real("transport_fee_per_shift"), // ціна за зміну, zł
  transportFeeMonthCap: real("transport_fee_month_cap"), // максимум за місяць, zł (NULL = без ліміту)
  usesScheduling: boolean("uses_scheduling").notNull().default(true),  // false = фабрика лише зарплатна (Лодзь/Познань): без замовлень/графіків/доступності
  showWorkerHours: boolean("show_worker_hours").notNull().default(true), // show the "My hours" button to workers
  showCode: boolean("show_code").notNull().default(true),             // show the worker-code column in the Excel schedule
  clientEmail: text("client_email"), // legacy single recipient — superseded by factory_email_recipients (kept as fallback)
  // Мінімум днів доступності на тиждень (правило фабрики): бот не приймає доступність,
  // у якій менше днів із хоча б однією зміною. NULL = без правила.
  minDaysPerWeek: integer("min_days_per_week"),
  invoiceRate: real("invoice_rate"), // net PLN/hour billed to this factory (finance module)
  city: text("city"),               // місто фабрики (групування сводної 2.0): Люблін | Познань | Лодзь | …
  fuelCommute: boolean("fuel_commute").notNull().default(false), // фабрика з доїздом: паливо ділиться по містах ∝ людей на таких фабриках
  multiFirm: boolean("multi_firm").notNull().default(false), // контракт клієнта з КІЛЬКОМА нашими фірмами (Sushi&Food: ES + ESO) — сводна пише фірму працівника в svodni_rows.firm (групи в одній вкладці)
  // Форма співпраці з клієнтом (#90): apt — праця тимчасова, діє ліміт 18 з 36 місяців; outsourcing — ні.
  // NULL = за нашою фірмою (є номер KRAZ → apt). Явне значення сильніше: SERWIS PLUS — фірма ES, але аутсорсинг.
  cooperationForm: text("cooperation_form"),
  isOffice: boolean("is_office").notNull().default(false), // «Biuro»: офісні працівники (рішення 05.09.2026: без фабрики посади не буває) — умова на неї як на будь-яку фабрику
  // Модуль «Задачі» (06.09.2026): відповідальний за фабрику отримує автозадачі по
  // документах/умовах/обов'язках її працівників (D7: фабрика → категорія → головний);
  // графікова фабрики — задачі про пропуски без пояснення. Обидва — admins.id.
  responsibleAdminId: integer("responsible_admin_id").references(() => adminsTable.id, { onDelete: "set null" }),
  schedulerAdminId: integer("scheduler_admin_id").references(() => adminsTable.id, { onDelete: "set null" }),
  requiresSanepid: boolean("requires_sanepid").notNull().default(false), // фабрика вимагає książeczkę sanepidowską → плитка «Sanepid» у документах працівника (легалізація, 03.09.2026)
  // Тижневий облік годин (26.10.2026, рішення власника): фабрика без довозу — працівник відмічає
  // старт/кінець кожної зміни кнопками в боті (worker_shift_logs), у понеділок подає години за
  // минулий тиждень Пн–Нд зі змінами по днях і фото рапорту (weekly_reports), фабрика шле години
  // по тижнях (factory_week_hours). Місячні monthly_reports/factory_hours для таких фабрик
  // виводяться з тижнів по датах (services/weeklyHours.ts) — тиждень цілий, місяць цілий.
  weeklyHours: boolean("weekly_hours").notNull().default(false),
  // Квоти доступності (14.11.2026, зголошення #39): off — як раніше; hint — працівник бачить «вільно N з M» по замовленню,
  // усе можна вибрати; quota — дні без замовлення сховані, повна зміна — лише «у запас» (availability.waitlist).
  availabilityMode: text("availability_mode").notNull().default("off"),      // off | hint | quota
  availabilityExtra: integer("availability_extra").notNull().default(0),      // +N місць понад замовлення (спільний пул) — запас на пропуски
  rateBrutto: real("rate_brutto"),  // базова ставка брутто PLN/год (для фабрик без посад)
  rateNetto: real("rate_netto"),    // базова ставка нетто PLN/год
  nightAddon: real("night_addon"),  // доплата за нічну годину, нетто PLN (null = нічних нема)
  contractDuties: text("contract_duties"), // опис обов'язків для {%Czynności%} в Umowa (worker-docs-signing) — фолбек: назва посади працівника
  // Дані клієнта для умови (15.12.2026, #88): `name` — внутрішня назва (сводна, графік), в умову НЕ йде.
  // legal_name → {%Nazwa Klienta%}; contract_workplace → {%Miejsce … wykonywania pracy%} (місто/адреса, як має стояти в умові)
  legalName: text("legal_name"),
  contractWorkplace: text("contract_workplace"),
  contractDutiesI18n: jsonb("contract_duties_i18n").$type<Partial<Record<"uk" | "ru" | "en" | "es", string>>>(), // переклад обовʼязків за замовчуванням (як у посади)
  contractRateBrutto: real("contract_rate_brutto"), // ставка для {%Wynagrodzenie%} в Umowa (worker-docs-signing) — окремо від rateBrutto (payroll); NULL → мінімальна крайова (KSIEG_STD_BRUTTO), override на рівні конкретної людини — при генерації документа
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// One requirement line within an order: how many workers of a given position+gender.
// positionId null = any/generic; gender "any" = no gender split.
export type OrderRequirement = { positionId: number | null; gender: "any" | "male" | "female"; count: number };
export const factoryOrdersTable = pgTable("factory_orders", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  weekStart: date("week_start").notNull(),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  workersNeeded: integer("workers_needed").notNull().default(0), // total = sum of requirement counts (kept in sync)
  // Optional breakdown by position/gender. Empty = plain "workersNeeded of anyone".
  requirements: jsonb("requirements").$type<OrderRequirement[]>().notNull().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const availabilityTable = pgTable("availability", {
  id: serial("id").primaryKey(),
  fullNameRaw: text("full_name_raw").notNull(),
  workerId: integer("worker_id").references(() => workersTable.id), // resolved worker (nullable for unmatched sheet rows)
  source: text("source").notNull().default("sheets"), // "sheets" | "telegram"
  weekStart: date("week_start").notNull(),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  submittedAt: timestamp("submitted_at").notNull(),
  waitlist: boolean("waitlist").notNull().default(false), // «у запас» на повну зміну (квоти доступності, #39): генератор бере після звичайних
});

// Persisted conversation state (survives bot restarts)
export const userStatesTable = pgTable("user_states", {
  telegramId: text("telegram_id").primaryKey(),
  action: text("action").notNull(),
  data: jsonb("data").notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const scheduleWeeksTable = pgTable("schedule_weeks", {
  id: serial("id").primaryKey(),
  weekStart: date("week_start").notNull(),
  status: scheduleStatusEnum("status").notNull().default("draft"),
  driveFileId: text("drive_file_id"), // Google Drive Excel file ID
  createdAt: timestamp("created_at").notNull().defaultNow(),
  approvedAt: timestamp("approved_at"),
});

export const scheduleEntriesTable = pgTable("schedule_entries", {
  id: serial("id").primaryKey(),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  status: entryStatusEnum("status").notNull().default("scheduled"),
  absenceReason: text("absence_reason"),
  // «Виправдана» відсутність: адмін визнав пропуск поважним — не рахується
  // у кількість пропусків працівника і не тягне штраф.
  absenceExcused: boolean("absence_excused").notNull().default(false),
  // Коли працівник вніс пояснення в боті (може бути значно пізніше за дату пропуску).
  absenceExplainedAt: timestamp("absence_explained_at"),
  // Штраф за пропуск, zł: NULL = стандартний (200), число = override (0 = анульовано).
  absencePenalty: real("absence_penalty"),
  // Перенесення штрафу в Kara сводної: місяць/дата + сума на момент переносу
  // (undo віднімає саме зафіксоване, навіть якби штраф потім змінили).
  absenceDeductedMonth: text("absence_deducted_month"), // YYYY-MM, NULL = не перенесено
  absenceDeductedAt: date("absence_deducted_at"),
  absenceDeductedAmount: real("absence_deducted_amount"),
  // Внутрішня нотатка офісу до дня пропуску (зголошення #29, 05.11.2026): «не приймати запізніле
  // виправдання» тощо. Працівник її не бачить; видно в графіку, на /absences і при спробі виправдати.
  absenceOfficeNote: text("absence_office_note"),
  pickedUpBy: integer("picked_up_by").references(() => driversTable.id), // driver who boarded this worker
  hoursOverride: real("hours_override"), // manual hours for this shift (overrides computed shift duration)
  sentAt: timestamp("sent_at"), // when this entry was sent to the worker — they only see sent entries
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Per-factory approval of a week's schedule (approval is factory-scoped, not week-wide)
export const scheduleApprovalsTable = pgTable("schedule_approvals", {
  id: serial("id").primaryKey(),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  approvedAt: timestamp("approved_at").notNull().defaultNow(),
});

export const driverShiftAssignmentsTable = pgTable("driver_shift_assignments", {
  id: serial("id").primaryKey(),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  driverId: integer("driver_id").notNull().references(() => driversTable.id),
  // delivery = завозить людей НА зміну (default, historical rows are deliveries);
  // pickup = «Забрати зі зміни» — waits at the factory at the END of this shift.
  kind: text("kind").notNull().default("delivery"), // delivery | pickup
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// A whole factory shift (day+shift cell) cancelled by the scheduler. Entries stay
// "scheduled" (so reliability ignores them); driver assignments for the cell are
// deleted on cancel; bot boarding & pre-shift pushes skip cancelled cells.
export const shiftCancellationsTable = pgTable("shift_cancellations", {
  id: serial("id").primaryKey(),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  cancelledBy: text("cancelled_by"), // admin name (informational)
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// A one-off shift for a specific factory DATE (e.g. an extra 3rd shift for a single
// action day). Carries its own start/end so time resolution works for a shift index
// outside the factory's regular `shifts` config; all shift surfaces (pushes, driver
// board, Excel, live) must consult these before falling back to factory shift times.
export const factoryShiftOverridesTable = pgTable("factory_shift_overrides", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  date: date("date").notNull(),      // the calendar day the shift starts (YYYY-MM-DD)
  shift: shiftEnum("shift").notNull(),
  start: text("start").notNull(),    // "HH:MM"
  end: text("end").notNull(),        // "HH:MM" (may cross midnight)
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("factory_shift_overrides_uniq").on(t.factoryId, t.date, t.shift)]);

export const adminsTable = pgTable("admins", {
  id: serial("id").primaryKey(),
  telegramId: text("telegram_id").unique(),  // nullable: set when an invited user joins the bot
  name: text("name").notNull(),
  username: text("username").unique(),       // web login
  passwordHash: text("password_hash"),       // scrypt hash for web login
  role: text("role").notNull().default("owner"), // owner | scheduler | driver
  isMain: boolean("is_main").notNull().default(false), // the one immutable head admin (only this account manages roles)
  tokenVersion: integer("token_version").notNull().default(0), // bumped on logout / password change → invalidates all older session tokens
  inviteCode: text("invite_code").unique(),  // for ?start=adm<code> invite links
  language: text("language"), // uk | en (null = not chosen, defaults to uk)
  // Web-panel language (uk | en | ru), persisted server-side: the Telegram Mini App webview
  // loses localStorage between openings, so a client-side choice alone keeps resetting.
  webLang: text("web_lang"),
  // Per-account UI preferences of the web panel (tab order for cities/factories, …),
  // key→value; server-side so they follow the user across browsers/devices.
  webPrefs: jsonb("web_prefs").$type<Record<string, unknown>>().notNull().default({}),
  // Доступ по містах/фабриках (01.10.2026): обидва порожні = усе. Місто — factories.city.
  // Адмін зі скоупом проходить лише скоуп-свідомі ендпойнти (api-server lib/scope.ts).
  scopeCities: jsonb("scope_cities").$type<string[]>().notNull().default([]),
  scopeFactoryIds: jsonb("scope_factory_ids").$type<number[]>().notNull().default([]),
  // Ролі, на які цей адмін може запрошувати людей (видає лише is_main).
  canInviteRoles: jsonb("can_invite_roles").$type<string[]>().notNull().default([]),
  // 11.10.2026: деактивований адмін (замість hard-delete, бо на нього посилається історія: worker_changes, задачі, документи):
  // вхід/бот заблоковані, зі списків і пікерів прибраний, імʼя в журналах лишається. Повернення — POST /admins/:id/reactivate.
  deactivatedAt: timestamp("deactivated_at"),
  invitedBy: integer("invited_by").references((): AnyPgColumn => adminsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Web-panel access roles. `key` is what admins.role stores. `owner` is the immutable
// superuser (always full access in code). `pages`/`caps` are the configurable access
// sets, chosen from code-defined catalogues (lib/roles.ts). Managed only by is_main.
export const rolesTable = pgTable("roles", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),               // slug stored in admins.role
  label: text("label").notNull(),
  isSystem: boolean("is_system").notNull().default(false), // owner/scheduler/driver — not deletable
  pages: jsonb("pages").$type<string[]>().notNull().default([]),  // allowed page paths
  caps: jsonb("caps").$type<string[]>().notNull().default([]),    // allowed capability keys
  notify: jsonb("notify").$type<string[]>().notNull().default([]), // bot notification types this role receives (NotifyType keys)
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// On-site notification center (no-show / shift cancellation), shown via the header bell
export const notificationsTable = pgTable("notifications", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(),              // no_show | cancellation
  title: text("title").notNull(),
  body: text("body"),
  audience: text("audience").notNull(),      // scheduler | driver | both
  readBy: jsonb("read_by").$type<number[]>().notNull().default([]), // admin ids who read it
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Worker self-reports absence: for a concrete assigned shift (shift set) or a whole
// day off (shift NULL — requested before the schedule was made, e.g. from filled
// availability or just a calendar day). Scheduler approves/rejects both kinds.
export const absenceRequestsTable = pgTable("absence_requests", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  weekStart: date("week_start").notNull(),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift"),                            // NULL = whole day off
  reason: text("reason"),
  status: text("status").notNull().default("pending"), // pending | substituted | rejected | accepted
  rejectReason: text("reject_reason"),                  // чому відхилено (опційно; йде у сповіщення працівнику)
  substituteWorkerId: integer("substitute_worker_id").references(() => workersTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Підтвердження пропуску (довідка від лікаря, скріншот), які працівник прикріпив
// у боті разом із поясненням. Файл на диску в UPLOADS_DIR/absence-attachments;
// tg_file_id — щоб переслати адмінам у бот без повторного аплоаду.
export const absenceAttachmentsTable = pgTable("absence_attachments", {
  id: serial("id").primaryKey(),
  entryId: integer("entry_id").notNull().references(() => scheduleEntriesTable.id, { onDelete: "cascade" }),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  filePath: text("file_path").notNull(),   // відносний шлях у UPLOADS_ROOT
  fileName: text("file_name"),
  fileMime: text("file_mime"),
  tgFileId: text("tg_file_id"),
  tgKind: text("tg_kind"),                 // photo | document — яким методом пересилати file_id
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Листування щодо пропуску (20.09.2026): офіс пише працівнику у відповідь на пояснення
// («Написати» на /absences, масове «Нагадати про невиправдані»), працівник відповідає з бота.
// Повідомлення офісу відкриває працівнику «вікно»: знову можна написати пояснення і додати
// файл (одноразовість з bot/handlers/absences.ts діє лише до першого повідомлення офісу).
// Перше пояснення лишається в schedule_entries.absence_reason — тут лише продовження діалогу.
export const absenceMessagesTable = pgTable("absence_messages", {
  id: serial("id").primaryKey(),
  entryId: integer("entry_id").notNull().references(() => scheduleEntriesTable.id, { onDelete: "cascade" }),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  direction: text("direction").notNull(),  // office | worker
  kind: text("kind").notNull().default("message"), // message | reminder (масове нагадування)
  text: text("text").notNull(),
  adminId: integer("admin_id").references(() => adminsTable.id), // хто написав з офісу (direction=office)
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Driver trip tracking (pickup start / factory arrival)
export const driverTripsTable = pgTable("driver_trips", {
  id: serial("id").primaryKey(),
  driverId: integer("driver_id").notNull().references(() => driversTable.id),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  tripDate: date("trip_date").notNull(),
  pickupStartedAt: timestamp("pickup_started_at"),
  arrivedFactoryAt: timestamp("arrived_factory_at"),
  lateToPickup: boolean("late_to_pickup").default(false),
  lateToFactory: boolean("late_to_factory").default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Driver working day with odometer readings: opened when the driver leaves the
// base/home ("Почати зміну", start odometer) and closed on return ("Закінчити
// зміну", end odometer). Feeds the web "Звіт по пробігу" (mileage report);
// per-shift km = odometer_end − odometer_start (computed, not stored).
export const driverWorkdaysTable = pgTable("driver_workdays", {
  id: serial("id").primaryKey(),
  driverId: integer("driver_id").notNull().references(() => driversTable.id),
  workDate: date("work_date").notNull(),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  odometerStart: integer("odometer_start").notNull(), // km
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id), // null = skipped (no fleet yet)
  // Destination picked by the driver in the bot for an OFF-PLAN run (no driver
  // assignment covers it) or set by the office in the mileage report. Planned
  // runs get their factories from driver_shift_assignments / driver_trips instead.
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  endedAt: timestamp("ended_at"),
  odometerEnd: integer("odometer_end"),               // km
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Workers driver added who weren't in the original schedule
export const unplannedWorkersTable = pgTable("unplanned_workers", {
  id: serial("id").primaryKey(),
  weekId: integer("week_id").notNull().references(() => scheduleWeeksTable.id),
  driverId: integer("driver_id").notNull().references(() => driversTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  dayOfWeek: dayEnum("day_of_week").notNull(),
  shift: shiftEnum("shift").notNull(),
  workerName: text("worker_name").notNull(),
  workerId: integer("worker_id").references(() => workersTable.id),
  // Substitution: this person came instead of a scheduled worker (the replaced
  // worker's entry goes absent with reason "заміна", which reliability counts
  // as cancelled, not a no-show).
  replacesWorkerId: integer("replaces_worker_id").references(() => workersTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Recruitment funnels (pipelines). The built-in "referral" funnel keeps bonus/referral
// mechanics; admins can also create custom funnels with their own stages.
export type FunnelStage = { key: string; label: string; color: string };
export const funnelsTable = pgTable("funnels", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("custom"), // referral (built-in) | custom
  stages: jsonb("stages").$type<FunnelStage[]>().notNull().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Referral program: candidates invited by a worker. Move through recruitment stages,
// then convert to an active worker; the referrer earns a bonus once paid.
export const candidatesTable = pgTable("candidates", {
  id: serial("id").primaryKey(),
  funnelId: integer("funnel_id").references(() => funnelsTable.id), // which recruitment funnel
  referrerWorkerId: integer("referrer_worker_id").references(() => workersTable.id), // who invited (null = added by admin)
  fullName: text("full_name").notNull(),
  telegramId: text("telegram_id"),   // the invited person's Telegram (captured at signup)
  phone: text("phone"),
  factoryId: integer("factory_id").references(() => factoriesTable.id), // intended factory
  stage: text("stage").notNull().default("new"), // stage key within the funnel
  workerId: integer("worker_id").references(() => workersTable.id), // set once converted to an active worker
  bonusAmount: real("bonus_amount"),
  bonusPaid: boolean("bonus_paid").notNull().default(false),
  notes: text("notes"),
  assignedAdminId: integer("assigned_admin_id").references(() => adminsTable.id), // recruiter handling this candidate
  nextActionAt: timestamp("next_action_at"), // scheduled follow-up
  email: text("email"),
  // SMS-кампанії (21.09.2026): звідки прийшов кандидат і якою мовою з ним говорити.
  // source: null (адмін/реферал) | "sms"; campaignId → sms_campaigns; language: uk|ru|en.
  source: text("source"),
  campaignId: integer("campaign_id"),
  language: text("language"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// CRM activity log for a candidate: who did what and when.
export const candidateActivityTable = pgTable("candidate_activity", {
  id: serial("id").primaryKey(),
  candidateId: integer("candidate_id").notNull().references(() => candidatesTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").references(() => adminsTable.id), // who performed it (null = system)
  kind: text("kind").notNull(), // created | stage | assigned | note | call | message | meeting | converted | bonus | updated | funnel
  detail: text("detail"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Admin-managed catalogue of document types every worker should have
// (editable so it can track legislation changes).
export const documentTypesTable = pgTable("document_types", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  required: boolean("required").notNull().default(true),
  hasExpiry: boolean("has_expiry").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  icon: text("icon"), // ключ з фіксованого набору web/src/lib/docTypeIcons.tsx — null = загальна іконка-фолбек
  // ── Легалізація (02.09.2026): тип = каталог EVIDENCE; що документ «дає» — прапорці нижче,
  // вимоги/винятки/глобальні дати — legal_rules (services/legality.ts). ──
  code: text("code").unique(),          // стабільний ключ для правил (passport, trc, oswiadczenie…); NULL у кастомних типів
  category: text("category").notNull().default("other"), // identity | stay | work | payroll | medical | other
  grantsStay: boolean("grants_stay").notNull().default(false),   // документ сам є підставою перебування
  grantsWork: boolean("grants_work").notNull().default(false),   // документ сам є підставою праці
  requiresEmployerMatch: boolean("requires_employer_match").notNull().default(false), // видано на конкретного роботодавця (oświadczenie/zezwolenie/powiadomienie)
  defaultValidityDays: integer("default_validity_days"), // підказка строку при внесенні (oświadczenie 24 міс → 730)
  renewalLeadDays: integer("renewal_lead_days"),         // за скільки днів статус стає expiring; NULL → глобальний дефолт з legal_rules
  selfService: boolean("self_service").notNull().default(false), // працівник може надіслати сам (автозапит у бот перед кінцем строку); false = оформляє офіс
  // 11.10.2026: які дані працівник ВПИСУЄ САМ при завантаженні на /docs/:token (ключі WORKER_FIELD_KEYS у services/workerDocuments.ts:
  // number | validFrom | issuedAt | expiresAt | issuer; усі — обовʼязкові). NULL/[] = лише файл. Офіс далі перевіряє й може виправити.
  workerFields: jsonb("worker_fields").$type<string[]>(),
  appliesToNationalities: jsonb("applies_to_nationalities").$type<string[]>(), // null = усі; групи "ua" | "eu" | "non_eu" або коди каталогу
  isActive: boolean("is_active").notNull().default(true),
  isSystem: boolean("is_system").notNull().default(false), // сід-рядок: не видаляти, лише деактивувати
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// A document record attached to a worker (optionally linked to a catalogue type).
export const workerDocumentsTable = pgTable("worker_documents", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  docTypeId: integer("doc_type_id").references(() => documentTypesTable.id),
  title: text("title").notNull(),
  status: text("status").notNull().default("present"), // present | missing | expired | pending
  number: text("number"),
  expiresAt: date("expires_at"),
  fileUrl: text("file_url"),               // external link (e.g. Google Drive)
  filePath: text("file_path"),             // uploaded file: relative path on disk
  fileName: text("file_name"),             // uploaded file: original name (download)
  fileMime: text("file_mime"),             // uploaded file: MIME type
  note: text("note"),
  expiryWarnedAt: timestamp("expiry_warned_at"), // cron reminder dedup (bankApiConsentsTable.expiryWarnedAt pattern)
  // ── Легалізація (02.09.2026). `status` лишається як був (present|missing|expired|pending —
  // pending = аплоуд працівника на перевірці офісом); стан СПРАВИ — окремо в caseStatus. ──
  validFrom: date("valid_from"),
  issuedAt: date("issued_at"),
  issuer: text("issuer"),
  employerCompanyId: integer("employer_company_id").references(() => companiesTable.id), // на яку нашу фірму видано (requires_employer_match); зміна фірми працівника цей рядок НЕ редагує
  caseStatus: text("case_status"),     // NULL | to_submit | submitted | in_progress | decision_positive | decision_negative | withdrawn
  submittedAt: date("submitted_at"),
  caseNumber: text("case_number"),
  decisionAt: date("decision_at"),
  verifiedBy: integer("verified_by").references(() => adminsTable.id), // офіс перевірив скан/дані
  verifiedAt: timestamp("verified_at"),
  reviewNote: text("review_note"),     // причина відхилення аплоуду
  source: text("source").notNull().default("office"), // office | worker_bot | ocr | import
  replacesDocumentId: integer("replaces_document_id").references((): AnyPgColumn => workerDocumentsTable.id), // ланцюг поновлень (у межах одного роботодавця)
  requestedAt: timestamp("requested_at"), // офіс попросив працівника подати цей документ (гейт кнопки в боті)
  requestedBy: integer("requested_by").references(() => adminsTable.id), // NULL при requested_at = автозапит системи (services/docRequests)
  requestRemindCount: integer("request_remind_count").notNull().default(0), // скільки нагадувань працівнику пішло після запиту
  requestRemindedAt: timestamp("request_reminded_at"),
  // Типоспецифічні атрибути (web/src/lib/documentFields.ts): напр. TRC {laborMarketAccess:true} =
  // карта «z dostępem do rynku pracy» → дає і працю (движок: grantsWork override у legalityRecompute)
  attrs: jsonb("attrs").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Worker-reported corrections to the bot's (approximate) hours/shifts calc.
// `items` holds the structured proposed changes the worker flagged in the bot.
export type HoursDisputeItem = {
  kind: "wrong" | "remove" | "add";
  entryId?: number;          // for wrong/remove (existing present shift)
  date?: string;             // YYYY-MM-DD
  shift?: string;            // "1".."6"
  factoryId?: number | null;
  factoryName?: string | null;
  applied?: boolean;
};
export const hoursDisputesTable = pgTable("hours_disputes", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  month: text("month"),                                   // "YYYY-MM" the report concerns
  message: text("message"),                               // optional free comment
  items: jsonb("items").$type<HoursDisputeItem[]>().notNull().default([]),
  photoFileId: text("photo_file_id"),
  status: text("status").notNull().default("new"),        // new | resolved
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at"),
});

// Salary-advance requests: a worker asks via the bot, or office staff submit on the
// worker's behalf (then the row is approved immediately, decided_by = submitter).
// Approval assigns a payout group (lib/advancePayout.ts): decided 1–14 → the 15th,
// 15–29 → the 30th, 30–31 → the 15th of the next month. The worker sees the status.
export const advanceRequestsTable = pgTable("advance_requests", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  factoryId: integer("factory_id").references(() => factoriesTable.id), // з якої фабрики просили залічку; перенесення в сводну (apply-zaliczki) кладе суму в рядок саме цієї пари (NULL = історія → «основна» фабрика місяця)
  amount: real("amount").notNull(),                       // requested amount (PLN)
  comment: text("comment"),                               // worker's optional note
  status: text("status").notNull().default("pending"),   // pending | approved (= передано до виплати) | rejected | paid
  adminNote: text("admin_note"),                          // optional note on the decision
  decidedBy: integer("decided_by").references(() => adminsTable.id),
  decidedAt: timestamp("decided_at"),
  payoutMonth: text("payout_month"),                      // "YYYY-MM" of the payout group; manually movable
  payoutGroup: text("payout_group"),                      // "15" | "30" — payout on the 15th / 30th
  paidMethod: text("paid_method"),                        // transfer | cash (NULL = не вказано / стара історія)
  paidAt: timestamp("paid_at"),
  paidBy: integer("paid_by").references(() => adminsTable.id), // хто ВРУЧНУ позначив «виплачено» (сайт/бот); авто-помітка по переказу лишає NULL (її ознака — paid_txn_id)
  // авто-помітка «виплачено» по банківському переказу (services/advances.ts);
  // set null — MT940-імпорт заміщає api-рядки, статус авансу при цьому лишається
  paidTxnId: integer("paid_txn_id").references(() => bankTransactionsTable.id, { onDelete: "set null" }),
  // Перенесення в сводну — масова дія ПІСЛЯ звірки виплат (дзеркало worker_badania.deducted):
  // POST /svodni/apply-zaliczki пише суму в Zaliczka і ставить місяць+дату; from-hours
  // залічки НЕ чіпає. NULL = виплачений аванс ще не перенесено.
  svodniMonth: text("svodni_month"),                      // YYYY-MM сводної, куди перенесено
  svodniAppliedAt: date("svodni_applied_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Видачі готівки людині з документом «Dowód wypłaty» (#87, рішення власника 15.12.2026; services/cashPayouts.ts).
// Етап 1 — аванс, позначений виплаченим готівкою (source=advance). Номер DW/<фірма>/<рік>/<номер> — наскрізний
// по фірмі-платнику за рік (seq під замком у транзакції + унікальність). Файл — наш PDF (дві копії на аркуш), скан
// підписаного необовʼязковий: видача без скана понад 7 днів — задача тому, хто видав (правило cash_payout_scan).
// Скасована видача (cancelled_at) номер не звільняє — у книзі каси номери без дірок не переписуються.
export const cashPayoutsTable = pgTable("cash_payouts", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  year: integer("year").notNull(),
  seq: integer("seq").notNull(),
  number: text("number").notNull(),                 // DW/ES/2026/0001
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  source: text("source").notNull(),                 // advance (етап 1) | svodni | cash (наступні етапи)
  advanceId: integer("advance_id").references(() => advanceRequestsTable.id),
  amount: real("amount").notNull(),
  title: text("title").notNull(),                   // «Za co» польською
  payoutDate: date("payout_date").notNull(),
  issuedBy: integer("issued_by").references(() => adminsTable.id),   // хто видав (позначив виплату)
  filePath: text("file_path"),                      // uploads/cash-payouts/… — наш PDF
  signedPath: text("signed_path"),                  // скан/фото підписаного (склеєно в один PDF)
  signedAt: timestamp("signed_at"),
  signedBy: integer("signed_by").references(() => adminsTable.id),
  cancelledAt: timestamp("cancelled_at"),
  cancelledBy: integer("cancelled_by").references(() => adminsTable.id),
  cancelReason: text("cancel_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("cash_payouts_company_year_seq_uniq").on(t.companyId, t.year, t.seq),
  uniqueIndex("cash_payouts_advance_live_uniq").on(t.advanceId).where(sql`advance_id is not null and cancelled_at is null`),
  index("cash_payouts_worker_idx").on(t.workerId),
]);
export type CashPayout = typeof cashPayoutsTable.$inferSelect;

// Monthly worker report: the worker submits a photo of their report AND types their
// total hours for the month (1–400). One record per worker+month+factory (a worker
// transferred mid-month files one report per factory; re-submit for the same factory upserts).
// Surfaced in the Hours module ("години з рапорту"); missing record = not submitted yet.
export const monthlyReportsTable = pgTable("monthly_reports", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  month: text("month").notNull(),                          // "YYYY-MM"
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  hoursReported: real("hours_reported").notNull(),         // worker-entered monthly total
  photoLink: text("photo_link"),                           // Google Drive link to the report photo
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("monthly_reports_worker_month_factory_uniq").on(t.workerId, t.month, t.factoryId),
  // Legacy/manual rows without a factory: still at most one per worker+month.
  uniqueIndex("monthly_reports_worker_month_nofactory_uniq").on(t.workerId, t.month).where(sql`${t.factoryId} IS NULL`),
]);

// Client-side hours for the month (factory's own attendance export) — the reconciliation
// counterpart of monthly_reports: report vs factory hours are compared on the Hours page.
// Filled by Excel import, pasted list, or manual cell edit. One record per worker+month+factory.
export const factoryHoursTable = pgTable("factory_hours", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  month: text("month").notNull(),                          // "YYYY-MM"
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  hours: real("hours").notNull(),                          // factory-reported monthly total
  source: text("source").notNull().default("manual"),      // excel | paste | manual
  days: jsonb("days").$type<Record<string, number | Record<string, number>>>(), // "YYYY-MM-DD" → год АБО { "№зміни": год } (позмінна розбивка ewidencja I/II/III)
  // Розрахунковий файл Eurocash несе більше за години: нічні, продуктивність,
  // ставку агенції за порогом, потроненя (переносяться у сводну), korekta/końcowe
  // (агентський рівень, довідково) + NR OSOBOWY фабрики
  extras: jsonb("extras").$type<{
    nocneH?: number; produktywnosc?: number; stawkaAgencji?: number;
    potracenia?: number; innePotracenia?: number; korekta?: number; koncowe?: number; nrOsobowy?: string;
  } | null>(),
  confirmed: boolean("confirmed").notNull().default(false), // розбіжність рапорт↔фабрика перевірена вручну («все ок») — рядок зелений; скидається при зміні годин
  // запит підтвердження годин працівнику в бот і його відповідь
  askSentAt: timestamp("ask_sent_at"),        // коли надіслано запит у бот
  askHours: real("ask_hours"),                // які саме години надсилались (для звірки, якщо потім змінились)
  workerResponse: text("worker_response"),    // confirmed | dispute | null (ще не відповів)
  workerResponseAt: timestamp("worker_response_at"),
  workerNote: text("worker_note"),            // пояснення помилки від працівника
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("factory_hours_worker_month_factory_uniq").on(t.workerId, t.month, t.factoryId),
]);

// Ручні замітки Обліку годин: вільний текст графіка/офісу до пари
// (працівник, місяць, фабрика) — робоча нотатка, не фінансове поле.
// Дзеркало патерну monthly_reports: unique по парі + окремий unique для
// legacy-рядків без фабрики.
export const hoursNotesTable = pgTable("hours_notes", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  month: text("month").notNull(),                          // "YYYY-MM"
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  note: text("note").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("hours_notes_worker_month_factory_uniq").on(t.workerId, t.month, t.factoryId),
  uniqueIndex("hours_notes_worker_month_nofactory_uniq").on(t.workerId, t.month).where(sql`${t.factoryId} IS NULL`),
]);

// ── Тижневий облік годин (26.10.2026, factories.weekly_hours) ──────────────────
// Відмітка зміни працівником: пуш на старті зміни з кнопками «Приступив»/«Відсутній»,
// після старту — «Закінчив». Рядок = один запис графіку (entry). Дата зміни = дата
// запису графіку, тож нічна зміна, закрита після опівночі, лягає на свій день.
// status: pending (пуш надіслано, не клікнуто) | open (приступив) | closed | absent |
// expired (24 год без кліку / прийшла наступна зміна) | auto (не закрив за 24 год → 1 год).
export const workerShiftLogsTable = pgTable("worker_shift_logs", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  entryId: integer("entry_id").references(() => scheduleEntriesTable.id, { onDelete: "set null" }),
  workDate: date("work_date").notNull(),             // дата зміни за графіком
  shift: text("shift").notNull(),                     // "1".."6"
  status: text("status").notNull().default("pending"),
  promptSentAt: timestamp("prompt_sent_at"),          // пуш «приступив?» (кнопки діють 24 год)
  promptChatId: text("prompt_chat_id"),
  promptMessageId: integer("prompt_message_id"),      // щоб зняти кнопки, коли пуш застарів
  endChatId: text("end_chat_id"),
  endMessageId: integer("end_message_id"),            // повідомлення з кнопкою «Закінчив»
  startedAt: timestamp("started_at"),
  startSource: text("start_source"),                  // now | manual | office
  endedAt: timestamp("ended_at"),
  endSource: text("end_source"),                      // now | manual | auto | office
  hours: real("hours"),                               // (ended − started), округлення 0.25; auto = 1
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("worker_shift_logs_entry_uniq").on(t.entryId),
  index("worker_shift_logs_worker_date_idx").on(t.workerId, t.workDate),
]);

// Тижневий рапорт працівника (бот, понеділок за минулий тиждень Пн–Нд): зміна по
// кожному дню (№ зміни фабрики або 0 = не працював) з годинами зміни, тотал, який
// людина вписала сама, і фото рапорту. Місячний monthly_reports виводиться по датах.
export const weeklyReportsTable = pgTable("weekly_reports", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  weekStart: date("week_start").notNull(),            // понеділок
  days: jsonb("days").$type<Record<string, { shift: string | null; hours: number }>>(), // "YYYY-MM-DD" → зміна+год
  hoursReported: real("hours_reported"),              // тотал за тиждень, вписаний працівником
  photoLink: text("photo_link"),
  requestSentAt: timestamp("request_sent_at"),        // понеділковий запит
  remindSentAt: timestamp("remind_sent_at"),          // вівторкове нагадування
  submittedAt: timestamp("submitted_at"),             // NULL = ще не подав
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("weekly_reports_worker_factory_week_uniq").on(t.workerId, t.factoryId, t.weekStart),
]);

// Години з фабрики за тиждень (імпорт/ручна клітинка на вкладці тижня). days — по датах
// тижня; без днів тотал іде в місяць четверга тижня (ISO). Місячний factory_hours
// для тижневої фабрики перераховується з цих рядків.
export const factoryWeekHoursTable = pgTable("factory_week_hours", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  weekStart: date("week_start").notNull(),
  hours: real("hours").notNull(),
  days: jsonb("days").$type<Record<string, number | Record<string, number>>>(),
  source: text("source").notNull().default("manual"), // excel | paste | manual
  confirmed: boolean("confirmed").notNull().default(false), // «все ок» по тижню; скидається при зміні годин
  // запит підтвердження годин тижня працівнику в бот і його відповідь (28.10.2026, дзеркало factory_hours)
  askSentAt: timestamp("ask_sent_at"),
  askHours: real("ask_hours"),
  workerResponse: text("worker_response"),    // confirmed | dispute | null
  workerResponseAt: timestamp("worker_response_at"),
  workerNote: text("worker_note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("factory_week_hours_worker_factory_week_uniq").on(t.workerId, t.factoryId, t.weekStart),
]);

// Tracks messages the bot exchanges in private chats so it can bulk-delete recent
// ones (Telegram only allows deleting messages < 48h old). Pruned on clear.
export const botMessagesTable = pgTable("bot_messages", {
  id: serial("id").primaryKey(),
  chatId: text("chat_id").notNull(),   // = worker/user Telegram id
  messageId: integer("message_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── Email-шаблони графіку та отримувачі фабрик ───────────────────────────────
// Глобальний список шаблонів листа з графіком (плейсхолдери {data}, {fabryka}).
// Один шаблон позначений isDefault — ним ідуть отримувачі без явного template_id.
export const emailTemplatesTable = pgTable("email_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  // хто створив (07.12.2026): адмін з доступом по містах править і видаляє лише СВОЇ шаблони; NULL — спільний
  createdByAdminId: integer("created_by_admin_id").references(() => adminsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Адреси, на які фабриці розсилається затверджений графік; кожен отримувач може мати
// власний шаблон (NULL = стандартний). Замінює одиночне factories.client_email.
export const factoryEmailRecipientsTable = pgTable("factory_email_recipients", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name"), // кому (для підпису/підказки в UI), необовʼязково
  templateId: integer("template_id").references(() => emailTemplatesTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("factory_email_recipients_uq").on(t.factoryId, t.email)]);

// Key-value settings store (Drive folder IDs, etc.)
export const settingsTable = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─── Bank statements (raw MT940 lines) ────────────────────────────────────────
// Faithful, one row per statement transaction, parsed from the monthly Drive uploads
// (one folder per legal entity). This is the clean foundation of the finance rework;
// economics (income/costs/P&L) is layered on top of it separately.
export const bankTransactionsTable = pgTable("bank_transactions", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").references(() => companiesTable.id), // matched from the entity subfolder (null = unmatched)
  entityFolder: text("entity_folder"),   // raw subfolder name, for traceability
  account: text("account"),              // :25: account id / IBAN
  statementNo: text("statement_no"),     // :28C:
  fileName: text("file_name"),           // source Drive file
  valueDate: date("value_date").notNull(),
  bookingDate: date("booking_date"),
  direction: text("direction").notNull(),// "in" (credit) | "out" (debit)
  amount: real("amount").notNull(),      // positive magnitude
  currency: text("currency").notNull().default("PLN"),
  counterparty: text("counterparty"),    // ^32/^33 name
  counterpartyAccount: text("counterparty_account"), // ^38 IBAN
  title: text("title"),                  // ^20–^29 remittance / merchant
  txType: text("tx_type"),               // ^00 description + transaction code
  bankRef: text("bank_ref"),             // reference after //
  manualCategory: text("manual_category"), // owner's override: expense-category key or owner_roman/tetiana/yuriy (null = auto)
  source: text("source").notNull().default("mt940"), // mt940 (звітне, джерело правди) | api (оперативне, Enable Banking; заміщається витягом)
  counterpartyId: integer("counterparty_id").references(() => counterpartiesTable.id), // резолюція в довідник контрагентів (IBAN → NIP → аліас)
  dedupHash: text("dedup_hash").notNull(),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("bank_transactions_dedup_uniq").on(t.dedupHash),
]);

// One row per parsed statement, holding the opening/closing balances (:60F:/:62F:).
// Used to show the account balance at any point in time (sum of each account's latest
// closing on or before a date).
export const bankStatementsTable = pgTable("bank_statements", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").references(() => companiesTable.id),
  account: text("account"),
  statementNo: text("statement_no"),
  fileName: text("file_name"),
  openingDate: date("opening_date"),
  openingBalance: real("opening_balance"),
  closingDate: date("closing_date"),
  closingBalance: real("closing_balance"),
  closingDerived: boolean("closing_derived").notNull().default(false), // :62F: had no amount → computed (chain-corrected after import)
  dedupHash: text("dedup_hash").notNull(),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("bank_statements_dedup_uniq").on(t.dedupHash),
]);

// ─── Open banking (Enable Banking PSD2 API) ────────────────────────────────────
// Consents: one row per authorized bank session (банк × логін юрособи). The consent
// lives ~180 days (PSD2 SCA); renewal creates a NEW session row and revokes the old
// one. Transactions synced through a consent land in bank_transactions with
// source='api' and are superseded by the MT940 import for the covered period.
export const bankApiConsentsTable = pgTable("bank_api_consents", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull().unique(), // Enable Banking session id
  aspspName: text("aspsp_name").notNull(),          // connector name, e.g. "BNP Paribas"
  aspspCountry: text("aspsp_country").notNull().default("PL"),
  companyId: integer("company_id").references(() => companiesTable.id), // юрособа логіна (null = не змапилась)
  validUntil: timestamp("valid_until").notNull(),
  revokedAt: timestamp("revoked_at"),
  expiryWarnedAt: timestamp("expiry_warned_at"),    // останнє бот-попередження «згода добігає кінця»
  psuType: text("psu_type").notNull().default("business"), // business | personal — який банкінг відкриває авторизація (mBank фірм — personal); «Поновити» реюзає
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Accounts visible through a consent. uid is session-scoped (changes on renewal);
// iban is the stable identity used to join with bank_transactions.account.
export const bankApiAccountsTable = pgTable("bank_api_accounts", {
  id: serial("id").primaryKey(),
  consentId: integer("consent_id").notNull().references(() => bankApiConsentsTable.id, { onDelete: "cascade" }),
  uid: text("uid").notNull(),
  iban: text("iban"),
  holderName: text("holder_name"),                  // назва власника з банку (KLINEX SP. Z O.O. …)
  product: text("product"),
  currency: text("currency"),
  companyId: integer("company_id").references(() => companiesTable.id),
  lastBookedBalance: real("last_booked_balance"),   // останній знятий booked-баланс (живий стан на /bank)
  lastAvailableBalance: real("last_available_balance"),
  balanceAt: timestamp("balance_at"),
  lastSyncAt: timestamp("last_sync_at"),
  lastTxDate: date("last_tx_date"),                 // найсвіжіша value_date серед синкнутих транзакцій
});

// ─── CFO-модуль ────────────────────────────────────────────────────────────────
// Збережені АІ-висновки фінансового директора (місячний аналіз через Claude API).
export const cfoReportsTable = pgTable("cfo_reports", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(),  // "YYYY-MM" — проаналізований місяць
  content: text("content").notNull(),           // текст висновку (markdown)
  model: text("model"),                         // якою моделлю згенеровано
  auto: boolean("auto").notNull().default(false), // true = крон 1-го числа, false = кнопка
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Office cash box (сейф) ledger, synced from the "STAN KASY" Google Sheet the office
// maintains (one tab per month+entity). kind: opening (stan na początek) | in (знято
// з карти в касу) | out (витрачено готівкою). Re-synced per tab (wipe & insert).
export const cashEntriesTable = pgTable("cash_entries", {
  id: serial("id").primaryKey(),
  box: text("box").notNull().default("office"), // office | yuriy | tetiana — which physical safe
  companyId: integer("company_id").references(() => companiesTable.id), // NULL for owner safes (company cash, not firm-specific)
  periodMonth: text("period_month").notNull(), // "YYYY-MM" from the tab name
  entryDate: date("entry_date"),               // may be missing in the sheet
  kind: text("kind").notNull(),                // opening | in | out
  amount: real("amount").notNull(),
  description: text("description"),
  note: text("note"),
  tabName: text("tab_name").notNull(),         // source sheet tab, for traceability
  sortIdx: integer("sort_idx").notNull().default(0), // original row order within the tab
  transferGroup: text("transfer_group"),       // links the two legs of a box↔box transfer (internal move, cancels out in totals)
  manualCategory: text("manual_category"),     // override for the auto text-based category (outflow: expense cat; inflow: income cat, 'card' = знято з карти)
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});

// Категорії каси — окремий від банківського довідник (веде кадрова на /cash):
// flow=out — видатки, flow=in — приходи («знято з карти» / додаткові). Зарплатні
// категорії несуть payroll (factory | office | cleaning | legacy) і city — по них
// іде звірка готівкових ЗП зі сводною міста. requires_desc — запис із цією
// категорією мусить мати опис (напр. «Повернення коштів працівникам»).
export const cashCategoriesTable = pgTable("cash_categories", {
  id: serial("id").primaryKey(),
  flow: text("flow").notNull().default("out"), // out | in
  key: text("key").notNull().unique(),         // стабільний ключ, живе в cash_entries.manual_category
  label: text("label").notNull(),
  city: text("city"),                          // Люблін | Лодзь | Познань (для payroll-категорій)
  payroll: text("payroll"),                    // factory | office | cleaning | legacy → зарплатна категорія
  cleaning: boolean("cleaning").notNull().default(false), // видаткова категорія бізнесу прибирання (розділ /cleaning)
  requiresDesc: boolean("requires_desc").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Зафіксовані розбіжності звірок каси («передивилися, причина відома»):
// side=bank (зняття з банку без пари в касі) | cash (прихід каси без пари в банку)
// | month (відкриття місяця ≠ закриття попереднього) | payroll (готівка ЗП ≠ сводна).
// ref — id запису (bank/cash) або складений ключ області (month: box|companyId|month,
// payroll: kasaMonth|catKey). Зняття фіксації = видалення рядка.
export const cashReconAcksTable = pgTable("cash_recon_acks", {
  id: serial("id").primaryKey(),
  side: text("side").notNull(),
  ref: text("ref").notNull(),
  note: text("note"),
  createdBy: integer("created_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("cash_recon_acks_uniq").on(t.side, t.ref)]);

// ─── Довідник контрагентів ─────────────────────────────────────────────────────
// Єдина ідентичність клієнтів/постачальників поверх трьох джерел: KSeF (NIP+назви),
// прив'язка клієнтів фабрик (factories.client_nip) і витяги (IBAN-и). Банки пишуть
// назви по-різному — резолюція йде IBAN → NIP у призначенні → аліас назви.
export const counterpartiesTable = pgTable("counterparties", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),                 // канонічна назва
  kind: text("kind").notNull().default("other"), // client | supplier | both | other
  nip: text("nip").unique(),                    // 10 цифр, без префікса країни
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Варіації написання назви (нормалізовані: upper + сквошнуті пробіли). Unique по
// аліасу — резолюція має бути детермінованою.
export const counterpartyAliasesTable = pgTable("counterparty_aliases", {
  id: serial("id").primaryKey(),
  counterpartyId: integer("counterparty_id").notNull().references(() => counterpartiesTable.id, { onDelete: "cascade" }),
  alias: text("alias").notNull().unique(),
});

// Відомі IBAN-и контрагента (з переказів, зматчених із фактурами, або вручну).
export const counterpartyAccountsTable = pgTable("counterparty_accounts", {
  id: serial("id").primaryKey(),
  counterpartyId: integer("counterparty_id").notNull().references(() => counterpartiesTable.id, { onDelete: "cascade" }),
  iban: text("iban").notNull().unique(),        // нормалізований (без пробілів, upper)
});

// IBAN-и працівників: перекази на ці рахунки — це ЗП/аванси незалежно від тексту
// призначення (щоб виплати без слова WYNAGRODZENIE не падали в «Інше»).
// is_primary — «номер рахунку» профілю: показується в авансах, іде у файл виплат.
export const workerBankAccountsTable = pgTable("worker_bank_accounts", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  iban: text("iban").notNull().unique(),
  source: text("source").notNull().default("manual"), // manual | auto (сідинг із ЗП-переказів)
  isPrimary: boolean("is_primary").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("worker_bank_accounts_primary_uniq").on(t.workerId).where(sql`${t.isPrimary}`),
]);

// Запамʼятаний спосіб оплати постачальника (сторінка фактур): NIP → przelew|gotowka.
// Дає «авто»-спосіб новим фактурам цього постачальника (після банківського матчу, перед XML).
export const invoiceSellerPrefsTable = pgTable("invoice_seller_prefs", {
  sellerNip: text("seller_nip").primaryKey(),   // нормалізований: лише цифри/латиниця, верхній регістр
  paymentMethod: text("payment_method").notNull(),
  updatedBy: integer("updated_by").references(() => adminsTable.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Counterparty → category rules: re-categorize all (past and future) transactions
// of a counterparty at once. Never applied to owner-payout transactions.
export const counterpartyRulesTable = pgTable("counterparty_rules", {
  id: serial("id").primaryKey(),
  pattern: text("pattern").notNull(),          // uppercase substring matched against counterparty
  category: text("category").notNull(),        // expense category key
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Expense categories for bank/cash classification, editable by the owner in the web
// panel. Seeded from the historical hardcoded list (migration 2026-07-15). `pattern`
// is the auto-classification rule in a mini-DSL evaluated against the transaction
// text (see bankClassify.ts patternCondition): each line is an OR-alternative, terms
// joined by " + " within a line must ALL match, each term is a Postgres regex.
// NULL pattern = manual-only category (reachable via re-categorization or rules).
// "other" and owner_* are virtual keys and never live in this table.
export const expenseCategoriesTable = pgTable("expense_categories", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),         // stable slug referenced by manual_category & rules
  label: text("label").notNull(),
  pattern: text("pattern"),
  sortOrder: integer("sort_order").notNull().default(0), // classification priority: first match wins
  icon: text("icon"),                          // емодзі-значок для UI (напр. ⛽)
  color: text("color"),                        // ключ палітри web/src/lib/colors.ts (slate|red|…)
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Receivables / payables («Належності»): who owes us and what we owe, per firm.
// Manual for now; invoice sync and KSeF will feed this later.
export const obligationsTable = pgTable("obligations", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").references(() => companiesTable.id),
  direction: text("direction").notNull(),      // receivable (нам винні) | payable (ми винні)
  counterparty: text("counterparty").notNull(),
  description: text("description"),
  amount: real("amount").notNull(),
  dueDate: date("due_date"),
  arisenDate: date("arisen_date").notNull().defaultNow(), // when the debt economically arose (for month-end positions)
  status: text("status").notNull().default("open"), // open | settled
  settledAt: date("settled_at"),
  note: text("note"),
  source: text("source").notNull().default("manual"), // manual | invoices | ksef
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Cost invoices («Фактури») — mirror of the three Faktury Kosztowe sheets
// (ES / ESO / Klinex), one row per invoice. Unpaid ones feed the net position.
export const invoicesTable = pgTable("invoices", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").references(() => companiesTable.id),
  periodMonth: text("period_month").notNull(), // "YYYY-MM" from the tab name
  docType: text("doc_type"),                   // PROFORMA | FAKTURA | null (sheet col A; manual/scan — чекбокс «Проформа» на /cost-invoices)
  issueDate: date("issue_date"),
  number: text("number"),
  amount: real("amount").notNull(),
  statusRaw: text("status_raw"),               // sheet text: Przelew / Nie oplacona / …
  unpaid: boolean("unpaid").notNull().default(false), // derived: status ~ nie opłacona
  dueDate: date("due_date"),
  counterparty: text("counterparty"),
  category: text("category"),                  // their own category text (Hostele, Inne, …)
  paidDate: date("paid_date"),
  // panel-side overrides — OUR metadata, carried over across sheet re-syncs
  manualStatus: text("manual_status"),         // paid | unpaid | NULL (= as in the sheet)
  manualPaidDate: date("manual_paid_date"),
  manualCategory: text("manual_category"),
  tabName: text("tab_name").notNull(),         // "{company}:{MM.YYYY}" for sheet rows, "manual" for panel rows
  sortIdx: integer("sort_idx").notNull().default(0),
  // модуль «Фактури коштові» (/cost-invoices): ручне внесення і скан з бота
  source: text("source").notNull().default("sheet"), // sheet (синк з таблиці) | manual (сайт) | scan (бот-сканер)
  sellerNip: text("seller_nip"),               // NIP постачальника (для матчингу зі словником/KSeF)
  hostelId: integer("hostel_id").references(() => hostelsTable.id), // рахунок за оренду/медіа конкретного хостелу
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id), // лізингова/сервісна фактура конкретного авто (картка авто рахує виплачено/залишок)
  city: text("city"),                          // cost-center місто для P&L по містах (хостельні беруть місто хостелу)
  serviceMonth: text("service_month"),         // «за який місяць» послуга (YYYY-MM); NULL = period_month. Авто з номера фактури + ручне
  cleaning: boolean("cleaning").notNull().default(false), // видаток бізнесу прибирання (розділ /cleaning)
  cleaningProjectId: integer("cleaning_project_id").references(() => cleaningProjectsTable.id), // вспульнота (NULL = загальний видаток прибирання)
  note: text("note"),
  color: text("color"),                         // кольорова позначка кшєнгової на рядку /cost-invoices (ключ палітри lib/invoiceColors; NULL = без кольору)
  filePath: text("file_path"),                 // скан/фото фактури на диску (uploads/invoices/)
  createdBy: integer("created_by").references(() => adminsTable.id), // хто вніс (site/бот)
  paymentMethod: text("payment_method"),       // przelew | gotowka | NULL = авто (реєстр/банк)
  cashReport: boolean("cash_report").notNull().default(false), // «рапорт готівковий» — нотатка кшєнгової
  driveFileId: text("drive_file_id"),          // файл фактури на Google Drive (Faktury kosztowe)
  driveError: text("drive_error"),             // чому файла нема на Drive
  driveSyncedAt: timestamp("drive_synced_at"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});

// Журнал змін фактур (/cost-invoices, /ksef): хто додав/змінив/затвердив оплату.
// admin_name — снапшот на момент дії (переживає перейменування/видалення адміна).
export const invoiceAuditTable = pgTable("invoice_audit", {
  id: serial("id").primaryKey(),
  origin: text("origin").notNull(),            // ksef | local (invoices)
  invoiceId: integer("invoice_id").notNull(),
  action: text("action").notNull(),            // created | updated | file | deleted
  changes: jsonb("changes").$type<{ field: string; from?: unknown; to?: unknown }[] | null>(),
  adminId: integer("admin_id"),
  adminName: text("admin_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Умови (агрименти/договори) — періодичні або одноразові зобов'язання по фірмі
// (оренда, абонплата, обслуговування), окремі від разових фактур /cost-invoices.
// one_time: endMonth = startMonth, разова витрата за той місяць. fixed_term:
// endMonth задано наперед. indefinite: endMonth NULL, поки не завершать (PATCH
// endMonth на минуле — «достроково»). active=false — soft-delete (історія у
// agreement_audit, ніколи хард-деліт). amount — ЗАВЖДИ сума брутто (як вводить
// кшєнгова); vatRate — лише інформаційний тег ставки, без розрахунків.
export const agreementConditionsTable = pgTable("agreement_conditions", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  title: text("title").notNull(),
  counterparty: text("counterparty"),
  category: text("category").notNull(),        // ключ expense_categories (як invoices.manual_category)
  kind: text("kind").notNull(),                 // one_time | fixed_term | indefinite
  amount: real("amount").notNull(),             // сума брутто — те, що щомісяця йде в agreement_charges
  vatRate: text("vat_rate").notNull().default("23"), // '23' | '8' | 'zw' (zwolnione) — інформаційний тег
  city: text("city"),                           // cost-center місто (як invoices.city)
  startMonth: text("start_month").notNull(),    // YYYY-MM, «діє з»
  endMonth: text("end_month"),                  // YYYY-MM; one_time = startMonth; fixed_term задано; indefinite NULL
  paymentMethod: text("payment_method"),        // przelew | gotowka | NULL — дефолт для записів місяців (charge.paymentMethod NULL = наслідує)
  filePath: text("file_path"),                  // скан умови (uploads/agreements/)
  driveFileId: text("drive_file_id"),           // архів Umowy/<фірма> на Google Drive
  driveError: text("drive_error"),
  note: text("note"),
  active: boolean("active").notNull().default(true), // soft-delete
  createdBy: integer("created_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Щомісячний запис-витрата умови — те, що фактично «йде в кошти» і показується
// на /cost-invoices поруч із фактурами. Генерується services/agreementConditions.ts
// (materializeAgreementMonth), можна скоригувати суму чи видалити окремий місяць
// без зміни самої умови; status='deleted' — soft, щоб повторна генерація не
// воскрешала видалене (source='manual-edit' лишає ручну суму при регенерації).
export const agreementChargesTable = pgTable("agreement_charges", {
  id: serial("id").primaryKey(),
  agreementId: integer("agreement_id").notNull().references(() => agreementConditionsTable.id, { onDelete: "cascade" }),
  month: text("month").notNull(),               // YYYY-MM
  amount: real("amount").notNull(),
  note: text("note"),
  color: text("color"),                         // кольорова позначка кшєнгової на рядку /cost-invoices (ключ палітри lib/invoiceColors; NULL = без кольору)
  source: text("source").notNull().default("auto"),   // auto | manual-edit
  status: text("status").notNull().default("active"), // active | deleted
  // оплата місяця — ручна позначка кшєнгової (як manual_status у фактур; банк-матчингу нема)
  paid: boolean("paid").notNull().default(false),
  paidDate: date("paid_date"),
  paymentMethod: text("payment_method"),        // przelew | gotowka | NULL = наслідує agreement_conditions.payment_method
  cashReport: boolean("cash_report").notNull().default(false), // «рапорт готівковий» — нотатка кшєнгової
  createdBy: integer("created_by").references(() => adminsTable.id), // хто скоригував (NULL для авто)
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("agreement_charges_uq").on(t.agreementId, t.month)]);

// Журнал дій над умовами й місячними записами — дзеркало invoice_audit.
export const agreementAuditTable = pgTable("agreement_audit", {
  id: serial("id").primaryKey(),
  entity: text("entity").notNull(),             // condition | charge
  entityId: integer("entity_id").notNull(),
  action: text("action").notNull(),             // created | updated | file | deleted
  changes: jsonb("changes").$type<{ field: string; from?: unknown; to?: unknown }[] | null>(),
  adminId: integer("admin_id"),
  adminName: text("admin_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// P&L accrual lines («P&L», /pnl): revenue/cogs per client + fixed costs per month.
// History imported from the owner's financial-report workbook; new months arrive
// from KSeF (revenue), payroll summaries (cogs) and manual entry (VAT/ZUS).
export const pnlEntriesTable = pgTable("pnl_entries", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // "YYYY-MM"
  section: text("section").notNull(),          // revenue | cogs | fixed
  label: text("label").notNull(),              // client name or fixed-cost line
  amount: real("amount").notNull(),            // revenue: netto (без VAT); cogs: повна вартість ЗП (брутто + податки)
  amountGross: real("amount_gross"),           // revenue only: brutto фактур (з VAT)
  segment: text("segment").notNull().default("main"), // main | cleaning (wspólnoty — окремий під-бізнес)
  source: text("source").notNull().default("manual"), // manual | import | ksef | payroll
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Payroll summaries («Зведені ЗП») — one workbook per month per region
// (e.g. «05.2026 Люблін Сводна»). Registry of source spreadsheets + parsed
// per-factory aggregates, the ZUS/cash split rows and office payroll rows.
export const payrollSourcesTable = pgTable("payroll_sources", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // "YYYY-MM" from the workbook title
  region: text("region").notNull(),            // місто: Люблін / Познань / Лодзь
  firm: text("firm"),                          // ES | ESO | Klinex — коли весь файл однієї фірми (Лодзь)
  spreadsheetId: text("spreadsheet_id").notNull().unique(),
  kind: text("kind").notNull().default("gsheet"), // gsheet | xlsx (Office file → read via temp conversion)
  title: text("title"),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Drive folders with payroll workbooks: scanned on every sync, new monthly
// workbooks («07.2026 Люблін Сводна» …) are registered automatically.
export const payrollFoldersTable = pgTable("payroll_folders", {
  id: serial("id").primaryKey(),
  folderId: text("folder_id").notNull().unique(),
  title: text("title"),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// One row per factory per month: GODZIN MIESIĘCZNIE aggregates + what the
// factory tab itself reveals (declared brutto/netto vs cash on the side).
export const payrollFactoryMonthsTable = pgTable("payroll_factory_months", {
  id: serial("id").primaryKey(),
  sourceId: integer("source_id").notNull().references(() => payrollSourcesTable.id),
  periodMonth: text("period_month").notNull(),
  region: text("region").notNull(),
  factory: text("factory").notNull(),          // row label in GODZIN MIESIĘCZNIE
  firm: text("firm"),                          // ES | ESO | Klinex (attribution per factory)
  tabName: text("tab_name"),                   // matched per-factory tab, if found
  // GODZIN MIESIĘCZNIE columns
  hours: real("hours"),
  doZaplaty: real("do_zaplaty"),               // netto to pay out, full month
  zaliczki: real("zaliczki"),
  zaliczkaBd: real("zaliczka_bd"),
  premia: real("premia"),
  odziez: real("odziez"),
  hostel: real("hostel"),
  dojazd: real("dojazd"),
  kary: real("kary"),
  workers: integer("workers"),
  students: integer("students"),
  over26: integer("over26"),
  // main payroll table of the factory tab (what księgowość/ZUS sees)
  mainBrutto: real("main_brutto"),
  mainNetto: real("main_netto"),
  mainTaxedBrutto: real("main_taxed_brutto"),  // Σ brutto of rows where netto < brutto (non-students)
  // bottom «godz fakt / godz księgowość / gotówka» block, when present
  blockBrutto: real("block_brutto"),
  blockNetto: real("block_netto"),
  blockTaxedBrutto: real("block_taxed_brutto"),
  gotowka: real("gotowka"),                    // Σ cash payouts on the side
  blockHoursActual: real("block_hours_actual"),
  blockHoursDeclared: real("block_hours_declared"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});

// Per-worker payroll rows (main table merged with the ZUS/cash block):
// drill-downs, kasa reconciliation and per-person bank matching.
export const payrollCashRowsTable = pgTable("payroll_cash_rows", {
  id: serial("id").primaryKey(),
  sourceId: integer("source_id").notNull().references(() => payrollSourcesTable.id),
  periodMonth: text("period_month").notNull(),
  region: text("region").notNull(),
  tabName: text("tab_name").notNull(),
  name: text("name").notNull(),
  hoursActual: real("hours_actual"),
  hoursDeclared: real("hours_declared"),
  brutto: real("brutto"),                    // declared brutto (ZUS base)
  netto: real("netto"),                      // declared netto (goes to the bank account)
  gotowka: real("gotowka"),
  fullNetto: real("full_netto"),             // total pay (Do wypłaty / RAZEM)
  konto: real("konto"),                      // expected bank transfer = declared netto, or full netto if no cash part
  sortIdx: integer("sort_idx").notNull().default(0),
});

// Manually confirmed «bank counterparty = payroll person» pairs for the salary
// reconciliation (typos in names that the fuzzy matcher can't safely confirm).
export const payrollNameMatchesTable = pgTable("payroll_name_matches", {
  id: serial("id").primaryKey(),
  bankKey: text("bank_key").notNull().unique(), // normalized bank counterparty
  counterparty: text("counterparty"),           // raw, for display
  personKey: text("person_key").notNull(),      // normalized person name from сводна
  personName: text("person_name"),
  kind: text("kind").notNull().default("worker"), // worker | office
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Office payroll rows (OFFICE ES / OFFICE KLINEX / …) — kept as a raw mirror,
// deliberately NOT linked to P&L or anything else yet.
export const payrollOfficeRowsTable = pgTable("payroll_office_rows", {
  id: serial("id").primaryKey(),
  sourceId: integer("source_id").notNull().references(() => payrollSourcesTable.id),
  periodMonth: text("period_month").notNull(),
  region: text("region").notNull(),
  firm: text("firm").notNull(),                // from the tab name: ES / KLINEX / ES OUTSOURCING
  section: text("section"),                    // sheet grouping, e.g. STUDENTY
  name: text("name").notNull(),
  status: text("status"),                      // ZUS | STUD | …
  hours: text("hours"),                        // may be «ETAT», kept as text
  stawka: text("stawka"),
  brutto: real("brutto"),
  umowaOd: text("umowa_od"),
  umowaDo: text("umowa_do"),
  koniecStudiow: text("koniec_studiow"),
  zaswiadczenie: text("zaswiadczenie"),
  sortIdx: integer("sort_idx").notNull().default(0),
});

// Сводні — повне дзеркало зарплатних таблиць по містах (крок до ведення на
// сайті). Рядок = людина × фабрика × місяць з усіма колонками таблиці;
// чутливий шар (фактичні vs księgowość години, готівка) віддається лише з
// capability svodniSensitive. extras — фабричні нюанси (нічні, водійські,
// migawka, Ew.-години…), hr — кадрове, sheet_values/mismatch — звірка формул.
export const svodniRowsTable = pgTable("svodni_rows", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(),   // YYYY-MM
  city: text("city").notNull(),                  // Люблін | Познань | Лодзь
  firm: text("firm"),                            // ES | ESO | Klinex
  factoryLabel: text("factory_label").notNull(), // назва вкладки-фабрики
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  sourceId: integer("source_id").references(() => payrollSourcesTable.id),
  sortIdx: integer("sort_idx").notNull().default(0),
  section: text("section"),                      // секція вкладки (KOBIETY / NIE OPODATKOWANE / …)
  rawName: text("raw_name").notNull(),
  workerId: integer("worker_id").references(() => workersTable.id),
  linkStatus: text("link_status").notNull().default("unmatched"), // auto | confirmed | unmatched | external
  hoursNotified: real("hours_notified"),
  hours: real("hours"),                          // фактичні години (відкритий шар)
  shifts: real("shifts"),
  rateBrutto: real("rate_brutto"),
  rateNetto: real("rate_netto"),
  premia: real("premia"),
  zaliczka: real("zaliczka"),
  zaliczkaBd: real("zaliczka_bd"),
  hostel: real("hostel"),
  odziez: real("odziez"),
  dojazd: real("dojazd"),
  kara: real("kara"),
  komornik: real("komornik"),
  kaucja: real("kaucja"),
  potracenia: real("potracenia"),
  doWyplaty: real("do_wyplaty"),                 // повне netto до виплати
  brutto: real("brutto"),
  // закритий шар (лише svodniSensitive)
  hoursDeclared: real("hours_declared"),
  ksiegBrutto: real("ksieg_brutto"),
  ksiegNetto: real("ksieg_netto"),
  gotowka: real("gotowka"),
  konto: real("konto"),
  isStudent: boolean("is_student"),
  under26: boolean("under_26"),
  // Снапшот форми легалізації на момент формування рядка (06.09.2026): група виплат
  // береться тоді, а не з живого профілю; джерело — documents | manual | none.
  // Старі рядки без снапшоту читають профіль, як і раніше.
  legalStatus: text("legal_status"),
  legalSource: text("legal_source"),
  extras: jsonb("extras").notNull().default({}),
  hr: jsonb("hr").notNull().default({}),
  sheetValues: jsonb("sheet_values").notNull().default({}),
  mismatch: jsonb("mismatch"),                   // null = наш перерахунок збігся з таблицею
  manual: boolean("manual").notNull().default(false), // рядок правлений на сайті → синк його не перезаписує
  rowColor: text("row_color"),                   // фон рядка з таблиці Google (ручні позначки)
  note: text("note"),                            // ручна замітка «для себе»; не фінансове поле, переживає синк (carry-over), не робить рядок manual
  // Сегменти всередині місяця (зміна умов з дати: посада/ставка/статус).
  // segment_of = id батьківського рядка (NULL = звичайний/батьківський);
  // сегмент несе свої години/ставки/base, місячний розклад konto/готівки — на батькові
  segmentOf: integer("segment_of"),
  segmentFrom: date("segment_from"),
  segmentTo: date("segment_to"),
  segmentLabel: text("segment_label"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Контроль сум по вкладці: сума наших рядків vs рядок SUMA у вкладці vs
// зведення (GODZIN MIESIĘCZNIE / Total Miesiąc) — розбіжність видно одразу.
export const svodniTabChecksTable = pgTable("svodni_tab_checks", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(),
  city: text("city").notNull(),
  firm: text("firm"),
  factoryLabel: text("factory_label").notNull(),
  metric: text("metric").notNull(),              // hours | do_wyplaty | gotowka | …
  ours: real("ours"),
  sheetSuma: real("sheet_suma"),
  summaryTab: real("summary_tab"),
  ok: boolean("ok").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Мапінг обслуговуючого персоналу (рядки OFFICE-вкладок зведених ЗП) на міста
// для P&L по містах. person_key = нормалізоване імʼя (cleanName). allocations =
// [{city, pct}] із сумою 100; людина без рядка тут → місто своєї сводної на 100%.
export const staffAllocationsTable = pgTable("staff_allocations", {
  id: serial("id").primaryKey(),
  personKey: text("person_key").notNull().unique(),
  personName: text("person_name"),
  allocations: jsonb("allocations").$type<{ city: string; pct: number }[]>().notNull().default([]),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Довідник хостелів: місто → хостел з умовами оренди. Фінансовий шар
// (monthly_cost, kaucja) віддається лише з viewFinance; список/мешканці — svodni.
export const hostelsTable = pgTable("hostels", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  address: text("address"),
  rentModel: text("rent_model").notNull().default("whole"), // whole (цілий будинок) | per_place (платимо за місце)
  monthlyCost: real("monthly_cost"),           // zł/міс, що платимо МИ (per_place — за одне місце)
  places: integer("places"),                   // місткість (місць)
  kaucja: real("kaucja"),                      // внесена кауція, zł
  kaucjaNote: text("kaucja_note"),
  workerRate: real("worker_rate"),             // типове зняття з мешканця, zł/міс (fallback для stays)
  landlord: text("landlord"),                  // орендодавець
  companyId: integer("company_id").references(() => companiesTable.id), // фірма-платник
  monthlyTarget: real("monthly_target"),       // ціль доходу zł/міс («Цель» з таблиць водія)
  active: boolean("active").notNull().default(true),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Кімнати хостела: місткість, тип («сімейний»), ціна кімнати. Основа шахматки
// занятості; проживання привʼязуються через hostel_stays.room_id.
export const hostelRoomsTable = pgTable("hostel_rooms", {
  id: serial("id").primaryKey(),
  hostelId: integer("hostel_id").notNull().references(() => hostelsTable.id, { onDelete: "cascade" }),
  label: text("label").notNull(),      // «Номер 1», «Чердак», «2 этаж Номер 3»
  capacity: integer("capacity"),
  roomType: text("room_type"),         // family | regular
  basePrice: real("base_price"),       // ціна кімнати zł/міс
  sort: integer("sort").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("hostel_rooms_hostel_idx").on(t.hostelId)]);


// Проживання: хто в якому хостелі живе і скільки платить (NULL = worker_rate
// хостелу). to_date NULL = живе зараз. Джерело генерації hostel_deductions.
export const hostelStaysTable = pgTable("hostel_stays", {
  id: serial("id").primaryKey(),
  hostelId: integer("hostel_id").notNull().references(() => hostelsTable.id, { onDelete: "cascade" }),
  // NULL = історичний мешканець без профілю в базі (сире імʼя в residentName)
  workerId: integer("worker_id").references(() => workersTable.id, { onDelete: "cascade" }),
  residentName: text("resident_name"),
  roomId: integer("room_id").references(() => hostelRoomsTable.id),
  fromDate: date("from_date").notNull(),
  toDate: date("to_date"),
  monthlyRate: real("monthly_rate"),           // індивідуальна плата мешканця, zł/міс
  payer: text("payer"),                        // self (готівка) | payroll (зняття з ЗП)
  deposit: real("deposit"),                    // кауція при заселенні (200 зл)
  keyDeposit: real("key_deposit"),             // застава за ключ (50 зл)
  sourceRef: text("source_ref"),               // провенанс міграції
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("hostel_stays_hostel_idx").on(t.hostelId),
  index("hostel_stays_worker_idx").on(t.workerId),
]);

// Облік спецодягу: видача працівникам (наш/свій/на продаж), ціна зняття з ЗП.
// Джерело — таблиці водія «Учёт рабочей одежды» / «Forma» (мігровано 07.2026).
// Довідник типів одягу: key живе в item_type складу/видач (сумісно з міграцією
// таблиць водія), label редагується; нові типи додаються з веб-панелі.
export const clothingTypesTable = pgTable("clothing_types", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  label: text("label").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Склад магазину одягу: позиція = тип+назва+розмір+стан; видача мінусує qty,
// повернення плюсує (новий після повернення стає БУ — окремий рядок used).
export const clothingStockTable = pgTable("clothing_stock", {
  id: serial("id").primaryKey(),
  itemType: text("item_type").notNull(),           // boots | coverall | jacket | hat | tshirt | set | other
  name: text("name"),                              // уточнення назви (опційно)
  size: text("size"),
  condition: text("condition").notNull().default("new"), // new | used
  price: real("price"),                            // ціна зняття з ЗП при видачі
  qty: integer("qty").notNull().default(0),
  note: text("note"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const clothingItemsTable = pgTable("clothing_items", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").references(() => workersTable.id),
  workerName: text("worker_name"), // сире імʼя, коли не заматчилось (історія)
  itemType: text("item_type").notNull(), // boots | coverall | jacket | hat | tshirt | set | other
  ownership: text("ownership"),          // ours (видано наш) | own (своє) | sold (продано — зняти з ЗП)
  price: real("price"),                  // ціна зняття з ЗП («маємо зняти»)
  deducted: boolean("deducted").notNull().default(false), // «вже знято»
  writtenOff: boolean("written_off").notNull().default(false), // списано (не входить у «до зняття»)
  periodMonth: text("period_month"),     // YYYY-MM, де відомий
  note: text("note"),
  sourceRef: text("source_ref"),
  // Магазин одягу (08.2026): видача зі складу і життєвий цикл
  stockId: integer("stock_id").references(() => clothingStockTable.id), // з якої позиції складу видано
  size: text("size"),
  condition: text("condition"),          // new | used на момент видачі
  issuedAt: date("issued_at"),           // коли видано
  returnedAt: date("returned_at"),       // коли повернуто (повернене до зняття не входить; новий → на склад як БУ)
  deductedAmount: real("deducted_amount"), // скільки ФАКТИЧНО зняли (може відрізнятись від price)
  deductedMonth: text("deducted_month"), // YYYY-MM сводної, з якої зняли
  // Частинами (13.10.2026): ціна речі розбита на N рядків — part 1 = сам запис
  // видачі (зі складом), частини 2..N — рядки з part_of = його id (без stock_id);
  // due_month — з якого місяця сводної брати частину (NULL = зразу)
  dueMonth: text("due_month"),
  partNo: integer("part_no"),
  partsTotal: integer("parts_total"),
  partOf: integer("part_of").references((): AnyPgColumn => clothingItemsTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("clothing_items_worker_idx").on(t.workerId), index("clothing_items_part_of_idx").on(t.partOf)]);

// Платежі мешканців по місяцях: готівка/картка «платит сам» + payroll-історія
// з таблиць водія. Готівкові рухи дублюються записами каси (box hostel).
export const hostelPaymentsTable = pgTable("hostel_payments", {
  id: serial("id").primaryKey(),
  hostelId: integer("hostel_id").notNull().references(() => hostelsTable.id, { onDelete: "cascade" }),
  stayId: integer("stay_id").references(() => hostelStaysTable.id, { onDelete: "set null" }),
  workerId: integer("worker_id").references(() => workersTable.id),
  residentName: text("resident_name"), // сире імʼя, коли не заматчилось
  periodMonth: text("period_month").notNull(), // YYYY-MM
  amount: real("amount").notNull(),
  method: text("method").notNull().default("cash"), // cash | card | payroll
  note: text("note"),
  sourceRef: text("source_ref"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("hostel_payments_month_idx").on(t.periodMonth), index("hostel_payments_hostel_idx").on(t.hostelId)]);

// Хостели: зняття з ЗП за місяць. Джерело колонки Hostel у сводній —
// «Години підтверджені → до сводної» тягне суму по (місяць, працівник).
export const hostelDeductionsTable = pgTable("hostel_deductions", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  city: text("city"),
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  factoryLabel: text("factory_label"),
  amount: real("amount").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Затвердження сводної: лок на фабрику (factoryLabel) або на ціле місто
// (factoryLabel = ""). Залочені рядки не редагуються і не перезаписуються
// імпортом/синком, доки лок не знімуть.
export const svodniLocksTable = pgTable("svodni_locks", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM
  city: text("city").notNull(),
  factoryLabel: text("factory_label").notNull().default(""), // "" = усе місто
  lockedBy: integer("locked_by").references(() => adminsTable.id),
  lockedAt: timestamp("locked_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("svodni_locks_scope_uq").on(t.periodMonth, t.city, t.factoryLabel)]);

// Журнал очищень вкладки сводної («Очистити вкладку»): усі рядки області
// (з сегментами) переносяться у снапшот, з якого їх можна відновити — рядки
// svodni_rows як є (ключі camelCase drizzle), старі id; при відновленні
// вставляються заново з перемапленим segment_of. reason: clear — кнопка;
// restore_replace — рядки, витіснені відновленням іншого знімка.
export const svodniClearsTable = pgTable("svodni_clears", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM
  city: text("city").notNull(),
  factoryLabel: text("factory_label").notNull(),
  rows: jsonb("rows").notNull().default([]),
  rowCount: integer("row_count").notNull().default(0),
  reason: text("reason").notNull().default("clear"),
  sources: jsonb("sources").notNull().default({}), // ReleasedSources: позначки знять, скинуті при очищенні (повертаються при відновленні)
  clearedBy: integer("cleared_by").references(() => adminsTable.id),
  clearedAt: timestamp("cleared_at").notNull().defaultNow(),
  restoredAt: timestamp("restored_at"),
  restoredBy: integer("restored_by").references(() => adminsTable.id),
}, (t) => [index("svodni_clears_scope_idx").on(t.periodMonth, t.city, t.factoryLabel)]);

// Журнал змін профілю працівника з датою набуття (effective_date): форма
// легалізації, ставки, посада, бонуси Agram, дата народження/працевлаштування,
// звільнення/поновлення. Історія станів людини — фундамент для пропагації змін
// у сводні заднім числом і майбутніх сегментів усередині місяця.
export const workerChangesTable = pgTable("worker_changes", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  field: text("field").notNull(),          // ключ поля профілю (legalStatus | hourlyRateNetto | positionId | fired | …)
  oldValue: text("old_value"),
  newValue: text("new_value"),
  effectiveDate: date("effective_date").notNull(), // від якої дати діє зміна
  appliedRows: jsonb("applied_rows"),      // куди пропагували: [{month, city, factoryLabel}]
  skippedLocked: jsonb("skipped_locked"),  // залочені місця, які зміна зачіпає, але не оновила
  // явне відхилення в ревʼю розблокування: показана, але не прийнята зміна.
  // Раніше відхилення детектилось «createdAt < нового lockedAt» — це ховало
  // незастосовані зміни, зроблені під старішим (заміненим) локом, назавжди.
  reviewDismissedAt: timestamp("review_dismissed_at"),
  adminId: integer("admin_id").references(() => adminsTable.id),
  // фабрика, якої стосується зміна (15.10.2026: notifyHours по фабриці); NULL = уся людина.
  // Без FK свідомо: після видалення фабрики запис мусить лишитись «по фабриці», а не стати спільним
  factoryId: integer("factory_id"),
  // вкладка «Dane» (#86, 16.12.2026): звідки значення (office | worker | passport; NULL — старий рядок,
  // виводиться з adminId) і підстава, яку вписав офіс («новий паспорт»)
  source: text("source"),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("worker_changes_worker_idx").on(t.workerId, t.effectiveDate)]);

// Метадані вкладки сводної: порядок колонок як у таблиці Google + інформаційні
// блоки (напр. «STAWKA EUROCASH» — ставки за діапазонами годин).
export const svodniTabMetaTable = pgTable("svodni_tab_meta", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(),
  city: text("city").notNull(),
  firm: text("firm"),
  factoryLabel: text("factory_label").notNull(),
  colOrder: jsonb("col_order").notNull().default([]), // ключі колонок у порядку таблиці
  info: jsonb("info").notNull().default({}),          // { stawkaEurocash: [[...]] }
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Фабричні правила розкладу konto/готівка сводної — версійні, «діє з» (місяць
// цілком: правило чинне для сводної місяця, в який потрапляє effectiveFrom;
// вибирається найсвіжіша версія з effective_from ≤ кінець місяця). Фабрика без
// записів працює за legacy-правилами в services/svodni.ts (legacyPayoutRule).
export const factoryPayoutRulesTable = pgTable("factory_payout_rules", {
  id: serial("id").primaryKey(),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id, { onDelete: "cascade" }),
  effectiveFrom: date("effective_from").notNull(),
  capH: real("cap_h"),                       // стеля konto-годин (NULL = без стелі)
  capHighH: real("cap_high_h"),              // підвищена стеля (від capThresholdH відпрацьованих)
  capThresholdH: real("cap_threshold_h"),    // поріг відпрацьованих годин для підвищеної стелі
  capFirm: text("cap_firm"),                 // стеля лише для цієї фірми (ES на Sushi); NULL = усі
  cashBonus: real("cash_bonus").notNull().default(0),           // готівковий бонус до ставки, зл/год (гейт — галочка профілю)
  stazBonus: boolean("staz_bonus").notNull().default(false),    // стажевий бонус увімкнено
  stazMinHours: real("staz_min_hours"),      // мін. годин/міс для стажевого (NULL = без порога)
  stazSteps: jsonb("staz_steps"),            // сходинки [{days, add}] за днями стажу на кінець місяця
  premiaCash: boolean("premia_cash").notNull().default(false),  // колонка Premia — завжди готівкою (крім студентів до 26)
  kontoAll: boolean("konto_all").notNull().default(false),      // хто отримує на конто — отримує всю виплату (księg. години можуть перевищити відпрацьовані)
  note: text("note"),
  createdBy: integer("created_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("factory_payout_rules_uq").on(t.factoryId, t.effectiveFrom)]);

// ── Штрафи (kary) ───────────────────────────────────────────────────────────
// Рахується наживо: години з обліку (рапорт → підтверджені явки), ставки з
// налаштувань фабрик, аванси/штрафи/хостели зі своїх вкладок. У БД живе лише
// ручний шар (правки безформульних колонок, додані вручну люди) і локи-заморозки.

// Штрафи: зняття з ЗП за місяць (аналог hostel_deductions)
export const penaltiesTable = pgTable("penalties", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  city: text("city"),
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  factoryLabel: text("factory_label"),
  amount: real("amount").notNull(),
  note: text("note"),
  // Перенесення в Kara сводної (дзеркало worker_badania.deducted)
  deducted: boolean("deducted").notNull().default(false),
  deductedAt: date("deducted_at"),
  deductedMonth: text("deducted_month"), // YYYY-MM сводної, з якої знято
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Sales invoices mirrored from KSeF (Krajowy System e-Faktur), per firm.
// Revenue accrual: an invoice issued in June for May's work belongs to May's
// P&L (revenue_month = issue month − 1). Payment status: matched strictly by
// invoice number in incoming bank transfers + manual override.
export const ksefInvoicesTable = pgTable("ksef_invoices", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  // sale = ми виставили (Subject1), purchase = виставили нам (Subject2). Inter-firm
  // invoices legally appear twice (seller's sale + buyer's purchase) → unique is
  // (ksef_number, kind), not ksef_number alone.
  kind: text("kind").notNull().default("sale"),
  ksefNumber: text("ksef_number").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  issueDate: date("issue_date").notNull(),
  invoicingDate: date("invoicing_date"),        // accepted by KSeF
  buyerNip: text("buyer_nip"),
  buyerName: text("buyer_name"),
  sellerNip: text("seller_nip"),                // purchases: who invoiced us
  sellerName: text("seller_name"),
  net: real("net").notNull(),
  vat: real("vat").notNull().default(0),
  gross: real("gross").notNull(),
  currency: text("currency").notNull().default("PLN"),
  invoiceType: text("invoice_type"),            // Vat | Korekta | Zal | …
  revenueMonth: text("revenue_month").notNull(),// "YYYY-MM" — P&L month (issue − 1)
  clientLabel: text("client_label"),            // mapped P&L client name
  segment: text("segment").notNull().default("main"), // main | cleaning (wspólnoty)
  cleaningProjectId: integer("cleaning_project_id").references(() => cleaningProjectsTable.id), // вспульнота: sale — override NIP-матчу, purchase (segment=cleaning) — атрибуція видатку
  invoiceHash: text("invoice_hash"),            // KSeF metadata hash
  correctedHash: text("corrected_hash"),        // korekta → hash of the corrected invoice
  paidDate: date("paid_date"),                  // from bank matching (by invoice number in title)
  paidTxnId: integer("paid_txn_id"),            // bank_transactions.id
  paidVia: text("paid_via"),                    // bank | register | korekta (how auto-paid was decided)
  manualStatus: text("manual_status"),          // paid | unpaid | NULL (auto)
  manualPaidDate: date("manual_paid_date"),
  dueDate: date("due_date"),                    // термін оплати (з XML фактури; можна правити вручну)
  paymentMethod: text("payment_method"),        // przelew | gotowka | NULL = авто (банк/XML)
  paymentMethodXml: text("payment_method_xml"), // метод з XML (FormaPlatnosci) — авто-фолбек
  cashReport: boolean("cash_report").notNull().default(false), // «рапорт готівковий»
  manualCategory: text("manual_category"),      // ручна категорія витрат (expense_categories.key; NULL = авто по правилах/патернах)
  note: text("note"),                           // ручна нотатка кшєнгової (як у invoices.note) — бейдж+тултип на /cost-invoices
  color: text("color"),                         // кольорова позначка кшєнгової на рядку /cost-invoices (ключ палітри lib/invoiceColors; NULL = без кольору)
  xmlPath: text("xml_path"),                    // локальна копія XML (uploads/ksef-xml/)
  driveFileId: text("drive_file_id"),           // XML на Google Drive (Faktury kosztowe/sprzedażowe)
  drivePdfId: text("drive_pdf_id"),             // PDF-візуалізація поряд з XML (лінк веб-панелі веде сюди)
  driveError: text("drive_error"),              // чому файла нема на Drive
  driveSyncedAt: timestamp("drive_synced_at"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
}, t => [
  uniqueIndex("ksef_invoices_number_kind_uniq").on(t.ksefNumber, t.kind),
]);

// P&L, блок «Фактичні платежі»: ручні суми VAT/ZUS по фірмах за місяць
// (платяться в M+1 за M; вносить власник руками).
export const pnlManualItemsTable = pgTable("pnl_manual_items", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(), // YYYY-MM — місяць, ЗА який податок
  kind: text("kind").notNull(),                // vat | zus
  firm: text("firm").notNull(),
  amount: real("amount").notNull().default(0),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, t => [
  uniqueIndex("pnl_manual_items_uniq").on(t.periodMonth, t.kind, t.firm),
]);

// ── Пальне: фактури Orlen (флотові картки) ─────────────────────────────────
// Zbiorcze «Rozliczenie» від ORLEN S.A.: шапка фактури + детальний wykaz
// транзакцій по картках — паливо в літрах і непаливні позиції (автострада,
// AdBlue, товари). Аналітика місто/водій/авто йде через довідник fuel_cards.
// Повторний імпорт фактури з тим самим номером замінює її транзакції.
export const fuelInvoicesTable = pgTable("fuel_invoices", {
  id: serial("id").primaryKey(),
  number: text("number").notNull().unique(),      // «Rozliczenie Nr 0491322177»
  invoiceDate: date("invoice_date").notNull(),    // Płock, dnia
  saleDate: date("sale_date"),                    // Data sprzedaży (кінець періоду)
  ksefNumber: text("ksef_number"),
  net: real("net").notNull().default(0),          // рядок «Ogółem»
  vat: real("vat").notNull().default(0),
  gross: real("gross").notNull().default(0),
  fileName: text("file_name"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});

export const fuelTransactionsTable = pgTable("fuel_transactions", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").notNull().references(() => fuelInvoicesTable.id, { onDelete: "cascade" }),
  lp: integer("lp").notNull(),                    // порядковий № рядка у wykaz-і фактури
  cardNumber: text("card_number").notNull(),
  regNumber: text("reg_number"),                  // номер авто з фактури (буває порожній)
  product: text("product").notNull(),             // EFECTA DIESEL, VERVA ON, PRZEJAZD AUTOSTRADĄ A2…
  isFuel: boolean("is_fuel").notNull(),           // секція wykaz-у: паливо (літри) чи товар/послуга (шт)
  stationCity: text("station_city"),              // місто станції з фактури (де фізично заправились)
  stationNo: text("station_no"),
  txDate: date("tx_date").notNull(),              // дата транзакції — місяць аналітики рахується з неї
  txTime: text("tx_time"),                        // HH:MM:SS
  qty: real("qty").notNull(),                     // літри (паливо) або штуки
  unitPrice: real("unit_price"),
  priceAfterRebate: real("price_after_rebate"),   // ціна/л після рабату (лише паливо)
  vatRate: real("vat_rate"),                      // null = ND
  net: real("net").notNull(),
  vatAmount: real("vat_amount").notNull(),
  gross: real("gross").notNull(),
}, t => [
  uniqueIndex("fuel_tx_invoice_lp_uniq").on(t.invoiceId, t.lp),
]);

// Довідник флотових карток: мапінг картка → місто команди / водій / авто.
// Місто тут — основний розріз «кошти на місто» (не місто станції).
export const fuelCardsTable = pgTable("fuel_cards", {
  id: serial("id").primaryKey(),
  cardNumber: text("card_number").notNull().unique(),
  label: text("label"),                           // хто користується / призначення
  city: text("city"),
  driverId: integer("driver_id").references(() => driversTable.id),
  vehicleId: integer("vehicle_id").references(() => vehiclesTable.id),
  note: text("note"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Web-panel login sessions — one row per successful web login. The session id is embedded
// in the HMAC token (sid); authRequired looks it up so a single device can be revoked
// (revoked_at) without touching the others. Kept for audit even after revocation/expiry.
export const adminSessionsTable = pgTable("admin_sessions", {
  id: text("id").primaryKey(),                 // random session id, also the `sid` inside the token
  adminId: integer("admin_id").notNull().references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  device: text("device"),                      // parsed short label, e.g. "Chrome на Windows"
  geo: text("geo"),                            // best-effort "City, Country" from IP (null if unknown/disabled)
  revokedAt: timestamp("revoked_at"),          // set → token stops working immediately
  revokedBy: integer("revoked_by"),            // admin id who revoked (null = self/logout/password change)
});

// Immutable audit trail of web sign-in attempts (success + failures) for breach forensics.
export const loginEventsTable = pgTable("login_events", {
  id: serial("id").primaryKey(),
  adminId: integer("admin_id"),                // null when the username was unknown
  usernameTried: text("username_tried"),
  at: timestamp("at").notNull().defaultNow(),
  ip: text("ip"),
  device: text("device"),
  geo: text("geo"),
  event: text("event").notNull(),              // success | bad_password | bad_2fa | no_telegram | logout
  sessionId: text("session_id"),               // links to admin_sessions.id on success/logout
});

// Журнал дій веб-панелі (06.12.2026): рядок на кожен запит до /api від залогіненого адміна —
// хто, що (метод + шаблон маршруту), звідки (сторінка панелі), з яким результатом і як довго.
// Тіл запитів НЕ пишемо — лише назви полів верхнього рівня. Пише services/adminActivity.ts
// (буфер у памʼяті, пачками); читає лише головний адмін; старі рядки чистить нічний крон.
export const adminActivityTable = pgTable("admin_activity", {
  id: serial("id").primaryKey(),
  at: timestamp("at").notNull().defaultNow(),
  adminId: integer("admin_id").notNull(),
  sessionId: text("session_id"),               // admin_sessions.id
  method: text("method").notNull(),
  route: text("route").notNull(),              // шаблон: /workers/:id/fire
  path: text("path").notNull(),                // фактичний шлях без query: /workers/844/fire
  query: jsonb("query"),                       // параметри запиту (значення обрізані)
  bodyKeys: jsonb("body_keys"),                // назви полів тіла, без значень
  page: text("page"),                          // сторінка панелі, з якої пішов запит (X-Grafik-Page)
  status: integer("status").notNull(),
  ms: integer("ms").notNull(),
  reqId: text("req_id"),                       // X-Request-Id → рядок pino-логу
}, (t) => [
  index("admin_activity_at_idx").on(t.at),
  index("admin_activity_admin_at_idx").on(t.adminId, t.at),
]);

// Дії в інтерфейсі панелі (06.12.2026): кліки, переходи, зміни select/checkbox, помилки JS і
// «активний час» по сторінках — те, чого не видно із запитів до API. Шле web/src/lib/activity.ts
// пачками; значень текстових полів тут немає (їх не збирають «хлібні крихти»).
export const adminUiEventsTable = pgTable("admin_ui_events", {
  id: serial("id").primaryKey(),
  at: timestamp("at").notNull().defaultNow(),
  adminId: integer("admin_id").notNull(),
  sessionId: text("session_id"),
  tab: text("tab"),                            // випадковий id вкладки браузера
  type: text("type").notNull(),                // click | nav | input | error | rec | active
  text: text("text"),                          // підпис елемента / шлях / текст помилки
  page: text("page"),
  ms: integer("ms"),                           // для type=active: активний час на сторінці за інтервал
}, (t) => [
  index("admin_ui_events_at_idx").on(t.at),
  index("admin_ui_events_admin_at_idx").on(t.adminId, t.at),
]);

// Події бота (06.12.2026): рядок на кожен апдейт у приватному чаті — хто (працівник/водій/офіс),
// що натиснув (кнопка меню, команда, шаблон callback) і скільки тривала обробка. Вільний текст
// людини НЕ зберігається — лише позначка «[текст:N]». Пише services/botActivity.ts.
export const botEventsTable = pgTable("bot_events", {
  id: serial("id").primaryKey(),
  at: timestamp("at").notNull().defaultNow(),
  telegramId: text("telegram_id").notNull(),
  actor: text("actor").notNull(),              // admin | driver | worker | unknown
  actorId: integer("actor_id"),                // id у відповідній таблиці
  kind: text("kind").notNull(),                // text | command | callback | photo | document | contact | location | other
  label: text("label"),
  ms: integer("ms").notNull(),
  ok: boolean("ok").notNull().default(true),   // false — обробник кинув помилку
}, (t) => [
  index("bot_events_at_idx").on(t.at),
  index("bot_events_actor_at_idx").on(t.actor, t.actorId, t.at),
]);

// Types
export type Worker = typeof workersTable.$inferSelect;
export type Position = typeof positionsTable.$inferSelect;
export type FactoryPosition = typeof factoryPositionsTable.$inferSelect;
export type Driver = typeof driversTable.$inferSelect;
export type Factory = typeof factoriesTable.$inferSelect;
export type FactoryOrder = typeof factoryOrdersTable.$inferSelect;
export type Availability = typeof availabilityTable.$inferSelect;
export type ScheduleWeek = typeof scheduleWeeksTable.$inferSelect;
export type ScheduleEntry = typeof scheduleEntriesTable.$inferSelect;
export type Admin = typeof adminsTable.$inferSelect;
export type DriverWorkday = typeof driverWorkdaysTable.$inferSelect;
export type Vehicle = typeof vehiclesTable.$inferSelect;
export type VehicleExpense = typeof vehicleExpensesTable.$inferSelect;
export type VehicleServiceInvoice = typeof vehicleServiceInvoicesTable.$inferSelect;
export type DriverTripLog = typeof driverTripLogTable.$inferSelect;
export type DriverTripRate = typeof driverTripRatesTable.$inferSelect;
export type TransportDeduction = typeof transportDeductionsTable.$inferSelect;
export type HostelRoom = typeof hostelRoomsTable.$inferSelect;
export type HostelPayment = typeof hostelPaymentsTable.$inferSelect;
export type ClothingItem = typeof clothingItemsTable.$inferSelect;
export type ShiftCancellation = typeof shiftCancellationsTable.$inferSelect;
export type FactoryShiftOverride = typeof factoryShiftOverridesTable.$inferSelect;
export type Candidate = typeof candidatesTable.$inferSelect;
export type AbsenceRequest = typeof absenceRequestsTable.$inferSelect;
export type AbsenceAttachment = typeof absenceAttachmentsTable.$inferSelect;
export type AbsenceMessage = typeof absenceMessagesTable.$inferSelect;
export type Company = typeof companiesTable.$inferSelect;
export type BankTransaction = typeof bankTransactionsTable.$inferSelect;
export type BankStatementRow = typeof bankStatementsTable.$inferSelect;
export type BankApiConsent = typeof bankApiConsentsTable.$inferSelect;
export type BankApiAccount = typeof bankApiAccountsTable.$inferSelect;
export type Counterparty = typeof counterpartiesTable.$inferSelect;
export type WorkerBankAccount = typeof workerBankAccountsTable.$inferSelect;
export type CashEntry = typeof cashEntriesTable.$inferSelect;
export type CashCategory = typeof cashCategoriesTable.$inferSelect;
export type CashReconAck = typeof cashReconAcksTable.$inferSelect;
export type AdminSession = typeof adminSessionsTable.$inferSelect;
export type LoginEvent = typeof loginEventsTable.$inferSelect;
export type Penalty = typeof penaltiesTable.$inferSelect;
export type FuelInvoice = typeof fuelInvoicesTable.$inferSelect;
export type FuelTransaction = typeof fuelTransactionsTable.$inferSelect;
export type FuelCard = typeof fuelCardsTable.$inferSelect;
export type AgreementCondition = typeof agreementConditionsTable.$inferSelect;
export type AgreementCharge = typeof agreementChargesTable.$inferSelect;

// Умови (umowy cywilnoprawne) з Gratyfikant nexo — знімок вивантаження по
// підмiоту (файл зі списком умов у Налаштуваннях → Gratyfikant). Кожен імпорт
// ЗАМІНЮЄ всі рядки своєї фірми. Живить попередження експорту ліст на /svodni:
// «умови немає», «умова скінчилась до місяця праці», «умова в іншій фірмі».
export const gratyfikantUmowyTable = pgTable("gratyfikant_umowy", {
  id: serial("id").primaryKey(),
  firm: text("firm").notNull(),                  // підмiot nexo: ES | ESO | Klinex
  nexoName: text("nexo_name").notNull(),         // Pracownik як записаний у nexo
  workerId: integer("worker_id").references(() => workersTable.id), // NULL = не зматчено з профілем
  umowaNr: text("umowa_nr").notNull(),
  odDnia: text("od_dnia"),                       // YYYY-MM-DD
  doDnia: text("do_dnia"),
  dzial: text("dzial"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});
export type GratyfikantUmowa = typeof gratyfikantUmowyTable.$inferSelect;

// ── Прибирання (окремий бізнес, розділ /cleaning, cap `cleaning`) ─────────────
// Вспульноти мешканьові (проєкти прибирання). Дохід = KSeF-продажі сегмента
// cleaning; матч фактури до проєкту — по NIP покупця (?? ручна привʼязка
// ksef_invoices.cleaning_project_id). Реєстр сідиться кнопкою з KSeF + ручний CRUD.
export const cleaningProjectsTable = pgTable("cleaning_projects", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  nip: text("nip").unique(),                    // NIP вспульноти (10 цифр) — ключ авто-матчу доходу
  active: boolean("active").notNull().default(true),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Винагродження прибирання: вільний список людей (без привʼязки до workers) по
// місяцях. Разом = podstawa (base) + додаткові години×ставка + Σ складових
// (доплати/відрахування з підписами, як у власника: plewienie, krew, zastępstwo,
// komornik −300 …). konto — частина на рахунок; готівка = разом − konto (типово
// все готівкою).
export const cleaningPayrollsTable = pgTable("cleaning_payrolls", {
  id: serial("id").primaryKey(),
  periodMonth: text("period_month").notNull(),  // YYYY-MM
  name: text("name").notNull(),
  base: real("base").notNull().default(0),      // podstawa — базова місячна сума (окремо від додаткових годин)
  hours: real("hours"),                         // додаткові години
  rate: real("rate"),
  components: jsonb("components").notNull().default([]), // [{label, amount}] — amount може бути відʼємним (komornik)
  total: real("total").notNull().default(0),    // підсумок; сервер перераховує при кожному записі
  konto: real("konto").notNull().default(0),    // частина на конто; готівка = total − konto
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ЗП людини ділиться між привʼязаними вспульнотами (P&L по проєктах): share —
// вага поділу (з позицій оплат працівника; NULL у всіх = порівну, як раніше);
// без привʼязок — «нерозподілене» у P&L.
export const cleaningPayrollProjectsTable = pgTable("cleaning_payroll_projects", {
  id: serial("id").primaryKey(),
  payrollId: integer("payroll_id").notNull().references(() => cleaningPayrollsTable.id, { onDelete: "cascade" }),
  projectId: integer("project_id").notNull().references(() => cleaningProjectsTable.id),
  share: real("share"), // вага поділу ЗП (zł фіксованої позиції або % — відносні числа)
}, t => [uniqueIndex("cleaning_payroll_projects_uniq").on(t.payrollId, t.projectId)]);

// Працівники прибирання — власний легкий довідник (НЕ workers: без бота/графіків/
// документів; фірма Klinex і посада sprzątanie — статичні атрибути всіх, у БД не
// зберігаються). Оплата — позиціями в cleaning_worker_rates.
export const cleaningWorkersTable = pgTable("cleaning_workers", {
  id: serial("id").primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull().default(""),
  active: boolean("active").notNull().default(true),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Позиція оплати працівника прибирання: одна або кілька вспульнот (project_ids
// jsonb: number[]) з фіксованою сумою за позицію ЦІЛКОМ (amount zł/міс — «3
// вспульноти за 2500») АБО відсотком від місячної ЗП (pct). Режими в межах
// людини не змішуються; Σpct ≤ 100.
export const cleaningWorkerRatesTable = pgTable("cleaning_worker_rates", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => cleaningWorkersTable.id, { onDelete: "cascade" }),
  projectIds: jsonb("project_ids").notNull().default([]),
  amount: real("amount"),
  pct: real("pct"),
  note: text("note"),
});

export type CleaningProject = typeof cleaningProjectsTable.$inferSelect;
export type CleaningPayroll = typeof cleaningPayrollsTable.$inferSelect;
export type CleaningWorker = typeof cleaningWorkersTable.$inferSelect;
export type CleaningWorkerRate = typeof cleaningWorkerRatesTable.$inferSelect;

export type DayOfWeek = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type Shift = "1" | "2" | "3" | "4" | "5" | "6";

export const insertWorkerSchema = createInsertSchema(workersTable).omit({ id: true, createdAt: true });
export const insertDriverSchema = createInsertSchema(driversTable).omit({ id: true, createdAt: true });
export const insertFactorySchema = createInsertSchema(factoriesTable).omit({ id: true, createdAt: true });
export type InsertWorker = z.infer<typeof insertWorkerSchema>;

// ── Документи працівників і онлайн-підписання умов (модуль в розробці, /contracts, cap `workerDocs`) ──

// Анкета працівника: паспортні й адміністративні дані для генерації umowa zlecenie.
// OCR (Document AI) лише пропонує значення в status=draft — верифікація людиною
// (verifiedBy/verifiedAt) обов'язкова перед генерацією умови.
// Члени родини для ZUS ZCNA (рішення власника 10.09.2026): лише на окреме прохання працівника —
// офіс шле анкету (/zcna/:token), працівник вписує членів, система формує документ ZCNA на підпис
// (services/zcna.ts). Поля — з бланка ZUS ZCNA (розділи IV/V: A дані, B адреса, якщо інша).
export const workerFamilyMembersTable = pgTable("worker_family_members", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  action: text("action").notNull().default("zgloszenie"), // zgloszenie (01=1) | wyrejestrowanie (01=2)
  rightsDate: date("rights_date"),                          // 02. data uzyskania/utraty uprawnień
  pesel: text("pesel"),                                     // 03 (якщо надано)
  docKind: text("doc_kind"),                                // 05: "1" dowód osobisty | "2" paszport (коли нема PESEL)
  docNumber: text("doc_number"),                            // 06 seria i numer
  lastName: text("last_name").notNull(),                    // 07
  firstName: text("first_name").notNull(),                  // 08
  birthDate: date("birth_date"),                            // 09
  relationCode: text("relation_code").notNull(),            // 10 kod stopnia pokrewieństwa (ZUS)
  sharedHousehold: boolean("shared_household").notNull().default(true), // 11 wspólne gospodarstwo
  disabilityCode: text("disability_code"),                  // 12 kod stopnia niepełnosprawności (порожньо = нема)
  addressDiffers: boolean("address_differs").notNull().default(false), // B: адреса інша, ніж у застрахованого
  postalCode: text("postal_code"), city: text("city"), gmina: text("gmina"), street: text("street"),
  houseNo: text("house_no"), flatNo: text("flat_no"), phone: text("phone"), countryCode: text("country_code"), foreignPostal: text("foreign_postal"),
  source: text("source").notNull().default("worker"),      // worker (анкета) | office
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [index("worker_family_members_worker_idx").on(t.workerId)]);
export type WorkerFamilyMember = typeof workerFamilyMembersTable.$inferSelect;

export const workerQuestionnairesTable = pgTable("worker_questionnaires", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("draft"), // draft | submitted | verified
  passportNumber: text("passport_number"),
  passportCountry: text("passport_country"),
  passportIssuedAt: date("passport_issued_at"),
  passportExpiresAt: date("passport_expires_at"),
  birthPlace: text("birth_place"),
  sex: text("sex"),
  citizenship: text("citizenship"),
  addressRegistered: text("address_registered"), // адреса замельдування (за замовч. за кордоном, може співпадати з addressPl)
  addressPl: text("address_pl"),                 // адреса проживання в Польщі (вулиця, будинок)
  postalCode: text("postal_code"),               // поштовий індекс адреси в Польщі (XX-XXX) — структуровано, під майбутній автопошук urzędu skarbowego
  city: text("city"),                            // місто/gmina адреси в Польщі — структуровано, той самий привід
  motherName: text("mother_name"),
  fatherName: text("father_name"),
  bankName: text("bank_name"),
  bankIban: text("bank_iban"),
  phone: text("phone"),
  email: text("email"),
  // urząd skarbowy визначається МІСЦЕМ ПРОПИСКИ ПРАЦІВНИКА (не фабрикою) —
  // жодної автопідказки немає (ні офіційного, ні безкоштовного API для цього
  // не існує, звірено 31.08.2026), просте текстове поле, вводить сам працівник/офіс.
  taxOffice: text("tax_office"),
  nfzBranch: text("nfz_branch"),
  isStudent: boolean("is_student").notNull().default(false),
  schoolName: text("school_name"),               // лише якщо isStudent — довідка додається окремим worker_documents (тип "student")
  schoolUuid: text("school_uuid"),               // #86: заклад з довідника RAD-on (ref_schools.uuid); schoolName — його назва на момент вибору
  hasOtherEmployment: boolean("has_other_employment").notNull().default(false),
  otherEmploymentNote: text("other_employment_note"),
  isRegisteredUnemployed: boolean("is_registered_unemployed").notNull().default(false), // зареєстрований як безробітний в PL (urząd pracy)
  seriaINumerDowodu: text("seria_i_numer_dowodu"), // серія й номер ID-картки (не паспорта) — окреме поле в кількох шаблонах HrAppka
  payoutMethod: text("payout_method").notNull().default("konto"), // konto | reka — обирає, який Wniosek (na konto/do rąk) іде в сталий пакет
  waivesTaxAdvance: boolean("waives_tax_advance").notNull().default(false), // «niepobieranie zaliczek» — опційно, дохід <30000 zł/рік, не для всіх
  emergencyContact: text("emergency_contact"),
  // NIP працівника — опційний (не всі його мають/потребують), для {%NIP pracownika%}
  nip: text("nip"),
  // Ulga dla młodych («zerowy PIT», до 26 років) — опційна декларація, вибирає сам
  // працівник (не автопідставляється з віку); за замовч. НЕ вибрано.
  pit0: boolean("pit0").notNull().default(false),
  // Декларації {%Ankieta ...%} для Oświadczenie do celów ZUS — за замовч. НЕ
  // відмічені (в т.ч. składka chorobowa — власник 02.09.2026: лише якщо
  // працівник сам хоче), відмічає сам працівник/офіс.
  ankietaInnyPracodawca: boolean("ankieta_inny_pracodawca").notNull().default(false),
  ankietaEmeryt: boolean("ankieta_emeryt").notNull().default(false),
  ankietaRencista: boolean("ankieta_rencista").notNull().default(false),
  ankietaNiepelnosprawnosc: boolean("ankieta_niepelnosprawnosc").notNull().default(false),
  ankietaSkladkaChorobowa: boolean("ankieta_skladka_chorobowa").notNull().default(false),
  // Адреса податкової (для {%Urząd Skarbowy pracownika adres%}) — вводиться
  // вручну (офіційного безкоштовного джерела для автопошуку немає, як і з taxOffice).
  taxOfficeAddress: text("tax_office_address"),
  // Структурована адреса ЗАМЕЛЬДУВАННЯ (окремо від addressRegistered — той
  // лишається вільним текстом для {%Pełny adres pracownika%}, ці поля — під
  // погранульні {%Województwo/Powiat/Gmina/... pracownika%} у Oświadczenie podatkowe)
  regWojewodztwo: text("reg_wojewodztwo"),
  regPowiat: text("reg_powiat"),
  regGmina: text("reg_gmina"),
  regMiejscowosc: text("reg_miejscowosc"),
  regUlica: text("reg_ulica"),
  regNumerDomu: text("reg_numer_domu"),
  regKodPocztowy: text("reg_kod_pocztowy"),
  // Те саме для адреси ПРОЖИВАННЯ (zamieszkania) — {%Zamieszkania ... pracownika%}
  zamWojewodztwo: text("zam_wojewodztwo"),
  zamPowiat: text("zam_powiat"),
  zamGmina: text("zam_gmina"),
  zamMiejscowosc: text("zam_miejscowosc"),
  zamUlica: text("zam_ulica"),
  zamNumerDomu: text("zam_numer_domu"),
  zamKodPocztowy: text("zam_kod_pocztowy"),
  // #86 (21.12.2026): номер квартири окремо від номера будинку (документи показують «будинок/квартира» разом —
  // lib/address.ts houseWithFlat), привʼязка до реєстру адрес PRG (simc місцевості + ulic вулиці; '' — без вулиці)
  // і позначка «вписано вручну» (адреси нема в реєстрі / закордонна — у список «до розбору» не йде лише закордонна)
  regLokal: text("reg_lokal"),
  regSimc: text("reg_simc"),
  regUlic: text("reg_ulic"),
  regManual: boolean("reg_manual").notNull().default(false),
  zamLokal: text("zam_lokal"),
  zamSimc: text("zam_simc"),
  zamUlic: text("zam_ulic"),
  zamManual: boolean("zam_manual").notNull().default(false),
  ocrRaw: jsonb("ocr_raw"),                       // сирі сутності OCR (доказ походження, дебаг)
  ocrDocId: integer("ocr_doc_id").references(() => workerDocumentsTable.id),
  // Згоди RODO, відмічені працівником в кінці веб-анкети (рішення 08.09.2026: короткі рядки
  // з обов'язковими галочками, без окремих документів). consents = {rodo_info, processing,
  // storage, sharing, e_comm}: true; версія тексту + час/IP/UA — доказова база.
  consents: jsonb("consents"),
  consentsAt: timestamp("consents_at"),
  consentsIp: text("consents_ip"),
  consentsUserAgent: text("consents_user_agent"),
  consentsVersion: text("consents_version"),
  // Походження анкети (21.09.2026): NULL = заповнена працівником/офісом у системі,
  // "hrappka" = залита разовим імпортом з експорту HRappka (без підпису й згод —
  // status лишається draft, verified не ставиться, поля лише доповнюються).
  source: text("source"),
  importedAt: timestamp("imported_at"),
  submittedAt: timestamp("submitted_at"),
  verifiedBy: integer("verified_by").references(() => adminsTable.id),
  verifiedAt: timestamp("verified_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, t => [uniqueIndex("worker_questionnaires_worker_uniq").on(t.workerId)]);

// Бібліотека шаблонів документів — HTML з {%Плейсхолдер%} (формат джерела —
// експорт з HrAppka.pl, проаналізовано 31.08–01.09.2026, див. план
// worker-docs-signing §2.2/Додаток A). Один рядок = один тип документа
// (Umowa/Regulamin/ZUS/…), тіло — окремо на кожну мову. Плейсхолдери НЕ
// зберігаються окремим списком (як було в contract_templates.fields) —
// добуваються з body регексом {%...%}, тіло саме собі документація.
//
// Прив'язка до фабрик — не M2M-таблиця, а сам рядок описує scope: де
// застосовується. Резолюція при генерації (services/contracts.ts
// resolveDocumentSet): серед активних шаблонів цього kind, що підходять
// працівнику, береться НАЙСПЕЦИФІЧНІШИЙ — factory-scope > company-scope >
// all-scope (не «зібрати всі підходящі», а один переможець на kind).
export const documentTemplatesTable = pgTable("document_templates", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),
  // umowa | regulamin | zus | tax | ppk | bhp | wniosek_konto | wniosek_reka |
  // wniosek_zaliczki | andros_extra | sprzatanie_umowa | custom
  title: text("title").notNull(), // людська назва в бібліотеці ("Umowa — AGRAM")
  isBase: boolean("is_base").notNull().default(false), // «стандартний» шаблон типу — джерело для «створити на основі»
  scope: text("scope").notNull().default("all"), // all | company | factory
  scopeCompanyIds: jsonb("scope_company_ids").$type<number[]>().notNull().default([]),
  scopeFactoryIds: jsonb("scope_factory_ids").$type<number[]>().notNull().default([]),
  positionId: integer("position_id").references(() => positionsTable.id), // звужує andros_extra до конкретної посади
  body: jsonb("body").$type<Record<string, string>>().notNull().default({}), // {pl,en,es,ru,uk} — HTML з {%Плейсхолдер%}, pl — канонічна мова
  langIsManual: jsonb("lang_is_manual").$type<Record<string, boolean>>().notNull().default({}), // мова редагована вручну → автопереклад її не чіпає
  langSourceHash: jsonb("lang_source_hash").$type<Record<string, string>>().notNull().default({}), // sha256(pl) на момент останнього перекладу цієї мови — чи PL відтоді змінився
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => adminsTable.id),
  updatedBy: integer("updated_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Пакет документів — версіонована сутність. factoryId NULL = «сталий» пакет
// працівника (ZUS/tax/PPK/BHP/wniosek*, один активний на працівника, спільний
// для всіх фабрик); factoryId задано = пакет під конкретну фабуку (Umowa/
// Regulamin/andros_extra) — працівник може мати кілька одночасно активних
// факторі-ланцюгів (по одному на фабрику), кожен версіонується незалежно.
// supersedesId звʼязує ланцюг історії В МЕЖАХ того самого (workerId, factoryId)
// (FK-обмеження — у SQL-міграції, self-FK у Drizzle схемі не заводимо). data —
// снапшот підставлених значень на момент генерації: старий пакет рендериться
// історично точно, навіть якщо анкета зміниться.
export const contractsTable = pgTable("contracts", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id),
  factoryId: integer("factory_id").references(() => factoriesTable.id), // NULL = сталий пакет (не факторі-специфічний)
  companyId: integer("company_id").references(() => companiesTable.id), // наша фірма в умові (реквізити/шаблони); мультифірмова фабрика — вибір при генерації (05.09.2026)
  payoutMethod: text("payout_method"), // konto | reka — знімок з анкети на момент генерації, релевантно лише для сталого пакету
  status: text("status").notNull().default("draft"),
  // draft | pending_approval | approved | sent | viewed | worker_signed | signed
  // термінальні: declined | cancelled | superseded | expired | signed
  // worker_signed — працівник підписав, компанія ще ні: печатка/підпис фірми
  // накладається ЛИШЕ після worker_signed (finalizeContractSignature), не при
  // approve — компанія не може підписати раніше за працівника.
  dateFrom: date("date_from"),
  dateTo: date("date_to"),
  supersedesId: integer("supersedes_id"), // self-FK (contracts.id) — обмеження додається SQL-міграцією
  data: jsonb("data").notNull().default({}),
  generatedAt: timestamp("generated_at"),
  approvedBy: integer("approved_by").references(() => adminsTable.id),
  approvedAt: timestamp("approved_at"),
  sentAt: timestamp("sent_at"),
  firstViewedAt: timestamp("first_viewed_at"),
  signedAt: timestamp("signed_at"), // коли підписав ПРАЦІВНИК (worker_signed)
  workerSignaturePath: text("worker_signature_path"), // PNG підпису (доказова база) — потрібен повторно при companySign-рендері
  companySignedBy: integer("company_signed_by").references(() => adminsTable.id),
  companySignedAt: timestamp("company_signed_at"), // коли компанія завершила підпис (фінальний signed)
  // Виповідзення НА УМОВІ (29.10.2026, рішення власника): останній робочий день за цією умовою,
  // ініціатор (worker | company — типово працівник), згенерований пакет wypowiedzenia.
  // У дату: умова закривається (date_to), і якщо на фабриці не лишилось інших живих умов —
  // endWorkerAtFactory/fireWorker (services/contractTermination.ts). Профільне workers.termination_*
  // виставляється звідси ж, коли умова остання на фабриці.
  terminationDate: date("termination_date"),
  terminationBy: text("termination_by"),               // worker | company
  terminationDocId: integer("termination_doc_id"),     // contracts.id пакета wypowiedzenia (без FK — self-reference)
  terminationSetAt: timestamp("termination_set_at"),
  terminationSetBy: integer("termination_set_by").references(() => adminsTable.id),
  supersededAt: timestamp("superseded_at"),
  declineReason: text("decline_reason"),
  expiryWarnedAt: timestamp("expiry_warned_at"),
  // Ставка "в умові" ЦІЄЇ конкретної людини (перекриває factories.contract_rate_brutto
  // на момент генерації) — знімок, щоб дата-only перегенерація draft (updateContractDates)
  // не губила ручний override, повертаючись до дефолту фабрики.
  contractRateBrutto: real("contract_rate_brutto"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// PDF-файли пакета умови (умова + кожен додаток окремо, до і після підпису).
export const contractFilesTable = pgTable("contract_files", {
  id: serial("id").primaryKey(),
  contractId: integer("contract_id").notNull().references(() => contractsTable.id, { onDelete: "cascade" }),
  templateId: integer("template_id").references(() => documentTemplatesTable.id),
  sortOrder: integer("sort_order").notNull().default(0),
  title: text("title").notNull(),
  unsignedPath: text("unsigned_path"),
  unsignedSha256: text("unsigned_sha256"),
  signedPath: text("signed_path"),
  signedSha256: text("signed_sha256"),
  pageCount: integer("page_count"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Одноразові токен-лінки на підписання (аналог lib/invite.ts randomInviteCode).
export const signatureTokensTable = pgTable("signature_tokens", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  contractId: integer("contract_id").notNull().references(() => contractsTable.id, { onDelete: "cascade" }),
  // Інші пакети ЦІЄЇ Ж людини, що були sendable (draft/pending_approval/approved)
  // в момент відправки — надсилаються й підписуються ОДНІЄЮ сесією разом з
  // contractId (власник 03.09.2026: комплект = одне підписання, не декілька
  // окремих лінків, коли, напр., факторі-пакет генерується разом зі сталим).
  extraContractIds: jsonb("extra_contract_ids").$type<number[]>(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  revokedAt: timestamp("revoked_at"),
  viewCount: integer("view_count").notNull().default(0),
  createdBy: integer("created_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Immutable аудит-журнал підписання (шаблон: loginEventsTable) — доказова база
// валідності простого е-підпису: хто, коли, звідки, що саме бачив/підписав.
export const signatureEventsTable = pgTable("signature_events", {
  id: serial("id").primaryKey(),
  contractId: integer("contract_id").notNull().references(() => contractsTable.id, { onDelete: "cascade" }),
  tokenId: integer("token_id").references(() => signatureTokensTable.id),
  event: text("event").notNull(),
  // token_created | opened | doc_viewed | consent_given | signed | declined | token_expired | token_revoked
  at: timestamp("at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  device: text("device"),
  geo: text("geo"),
  docSha256: text("doc_sha256"),
  extra: jsonb("extra"),
});

// Публічний токен-лінк на веб-сторінку сканування паспорта (/passport-scan/:token,
// заміна фото-в-Telegram — камера прямо в браузері). Два джерела: офіс створює
// для нового кандидата в боті («🪪 Паспорт → Новий кандидат», purpose=office,
// factoryId/telegramId ще невідомі), або сам кандидат за лінком фабрики
// (?start=fac<factoryId>, purpose=self, telegramId/language вже відомі — це
// його чат). analyze() кладе файл у tempFilePath і чернетку в draftJson —
// confirm() (після можливої корекції на сторінці) створює працівника.
// Персональні лінки реєстрації (11.10.2026): рекрутер/офіс-менеджер × фабрика → один
// сталий криптотокен (?start=rec<токен>). Той самий скан-флоу, що й лінк фабрики
// (facs), але профіль отримує workers.signup_link_id — «хто привів» для бонусів
// рекрутерам. Токен можна перевипустити («Оновити лінк»): рядок лишається, атрибуція
// старих реєстрацій не губиться; старий токен перестає працювати.
export const signupLinksTable = pgTable("signup_links", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(), // randomInviteCode (base32), не послідовний
  adminId: integer("admin_id").notNull().references(() => adminsTable.id),
  factoryId: integer("factory_id").notNull().references(() => factoriesTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  rotatedAt: timestamp("rotated_at"), // останнє перевипускання токена
}, (t) => [uniqueIndex("signup_links_admin_factory_uq").on(t.adminId, t.factoryId)]);

export const passportScanTokensTable = pgTable("passport_scan_tokens", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  purpose: text("purpose").notNull(), // office | self | anketa
  factoryId: integer("factory_id").references(() => factoriesTable.id),
  telegramId: text("telegram_id"),
  language: text("language"),
  createdBy: integer("created_by").references(() => adminsTable.id), // офісний адмін для purpose=office
  candidateId: integer("candidate_id").references(() => candidatesTable.id), // рекрутинг: конвертація кандидата — worker/stage прив'язується лише в confirm()
  signupLinkId: integer("signup_link_id").references(() => signupLinksTable.id, { onDelete: "set null" }), // персональний лінк рекрутера (?start=rec…) → workers.signup_link_id у confirm()
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  tempFilePath: text("temp_file_path"),
  tempFileName: text("temp_file_name"),
  tempFileMime: text("temp_file_mime"),
  draftJson: jsonb("draft_json"), // чернетка OCR (PassportDraft) після analyze(), до confirm()
  workerId: integer("worker_id").references(() => workersTable.id), // заповнюється після confirm()
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── Легалізація працівників (02.09.2026) ─────────────────────────────────────
// П'ять шарів: facts (workers/worker_documents) → evidence (файли, verified_*) →
// rules (legal_rules + прапорці document_types) → derived (worker_legality, лише
// движок services/legality.ts) → legacy (workers.legal_status — ручне payroll-поле,
// движок його НЕ пише; див. коментар біля legalStatus).

// Версійовані правила легальності. Чинне правило не редагується на місці:
// закривається effective_to і вставляється нова версія. Правило без verified_at
// дає reviewRequired у результаті движка (модель не вирішує legal/illegal за
// неперевіреним правилом).
export const legalRulesTable = pgTable("legal_rules", {
  id: serial("id").primaryKey(),
  code: text("code").notNull(),        // stay.pl_citizen | obligation.ua_notification | global.ukr_status_end | defaults.lead_days …
  kind: text("kind").notNull(),        // basis_by_nationality | requirement | obligation | precedence | global
  axis: text("axis"),                  // stay | work | both | NULL
  conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull(), // DSL, інтерпретує services/legality.ts
  effectiveFrom: date("effective_from").notNull(),
  effectiveTo: date("effective_to"),   // NULL = чинне
  source: text("source"),              // URL / назва акта
  verifiedAt: timestamp("verified_at"),
  verifiedBy: integer("verified_by").references(() => adminsTable.id),
  note: text("note"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("legal_rules_code_from_uniq").on(t.code, t.effectiveFrom)]);

// «Powiadomienie не потрібне» (зголошення #74, 10.12.2026): офіс знімає обовʼязок powiadomienia з людини
// (по фірмі; company_id NULL — по всіх) з обовʼязковою причиною. Движок легальності вважає обовʼязок
// виконаним, людина зникає зі списків задач UA і не повертається, поки рядок є. Зняти = видалити рядок.
export const uaNotificationSkipsTable = pgTable("ua_notification_skips", {
  id: serial("id").primaryKey(),
  workerId: integer("worker_id").notNull().references(() => workersTable.id, { onDelete: "cascade" }),
  companyId: integer("company_id").references(() => companiesTable.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  adminId: integer("admin_id").references(() => adminsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("ua_notification_skips_worker_idx").on(t.workerId)]);
export type UaNotificationSkip = typeof uaNotificationSkipsTable.$inferSelect;

// Кеш результату движка (перерахунок від подій + нічний). Можна TRUNCATE без втрат.
export const workerLegalityTable = pgTable("worker_legality", {
  workerId: integer("worker_id").primaryKey().references(() => workersTable.id, { onDelete: "cascade" }),
  stay: text("stay").notNull(),        // legal | pending | expiring | illegal | unknown
  work: text("work").notNull(),
  contract: text("contract").notNull().default("unknown"), // третя вісь: чинна умова на кожну фабрику працівника (04.09.2026)
  overall: text("overall").notNull(),
  reviewRequired: boolean("review_required").notNull().default(false),
  reasons: jsonb("reasons").$type<{ code: string; axis: string; severity: string; params?: Record<string, unknown> }[]>().notNull().default([]),
  nextExpiryAt: date("next_expiry_at"),
  nextExpiryDocId: integer("next_expiry_doc_id"),
  requiredMissing: jsonb("required_missing").$type<string[]>().notNull().default([]), // коди типів документів
  // підстава по осях: {stay:{basisDocId,basisRuleCode,expiresAt}, work:{…}} — для дашборду/Excel
  axes: jsonb("axes").$type<Record<string, { basisDocId: number | null; basisRuleCode: string | null; expiresAt: string | null }>>(),
  obligations: jsonb("obligations").$type<{ code: string; dueAt: string; overdue: boolean; params?: Record<string, unknown> }[]>().notNull().default([]),
  // Пропозиція для легасі-поля (§4.2 плану): NULL = нема доведеної мапи. НІКОЛИ не пишеться у workers.legal_status автоматично.
  derivedLegalStatus: text("derived_legal_status"),
  derivedPayrollClass: text("derived_payroll_class"),       // A_cash | B_student | C_registered | N_none
  legacyMappingRequiresReview: boolean("legacy_mapping_requires_review").notNull().default(false),
  legacyMismatchKind: text("legacy_mismatch_kind").notNull().default("none"), // none | within_class | cross_class | no_proposal
  payrollHints: jsonb("payroll_hints").$type<Record<string, unknown>>(), // контрольні підказки для UI, НЕ вхід payroll
  // Ефективний статус для виплат (рішення власника 06.09.2026, services/effectiveStatus.ts):
  // повністю оформлений за документами → derivedLegalStatus (source=documents), інакше
  // ручне workers.legal_status (manual) або без статусу (none). ЦЕ вхід payroll —
  // сводна знімає його в svodni_rows.legal_status на момент формування рядка.
  effectiveLegalStatus: text("effective_legal_status"),
  effectiveSource: text("effective_source"), // documents | manual | none
  effectiveSince: date("effective_since"),   // від якої дати діє (дати документів/умови)
  inputHash: text("input_hash"),
  rulesHash: text("rules_hash"),
  computedAt: timestamp("computed_at").notNull(),
}, (t) => [index("worker_legality_overall_idx").on(t.overall), index("worker_legality_next_expiry_idx").on(t.nextExpiryAt)]);

// Журнал дій над документами працівника (дзеркало invoice_audit): хто, коли, що.
export const documentAuditTable = pgTable("document_audit", {
  id: serial("id").primaryKey(),
  documentId: integer("document_id").notNull(), // без FK — історія переживає видалення документа
  workerId: integer("worker_id").notNull(),
  action: text("action").notNull(),   // created | updated | file | verified | rejected | case | requested | deleted
  changes: jsonb("changes").$type<{ field: string; from?: unknown; to?: unknown }[]>(),
  adminId: integer("admin_id"),
  adminName: text("admin_name"),      // снапшот імені
  source: text("source"),             // office | worker_bot | ocr | system
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("document_audit_doc_idx").on(t.documentId, t.id), index("document_audit_worker_idx").on(t.workerId)]);

export type LegalRule = typeof legalRulesTable.$inferSelect;
export type WorkerLegality = typeof workerLegalityTable.$inferSelect;
export type DocumentAudit = typeof documentAuditTable.$inferSelect;

export type WorkerQuestionnaire = typeof workerQuestionnairesTable.$inferSelect;
export type DocumentTemplate = typeof documentTemplatesTable.$inferSelect;
export type Contract = typeof contractsTable.$inferSelect;
export type ContractFile = typeof contractFilesTable.$inferSelect;
export type SignatureToken = typeof signatureTokensTable.$inferSelect;
export type SignatureEvent = typeof signatureEventsTable.$inferSelect;
export type PassportScanToken = typeof passportScanTokensTable.$inferSelect;
export type SignupLink = typeof signupLinksTable.$inferSelect;

// ─── Задачі офісу + автозадачі + зустрічі (модуль «Задачі», 06.09.2026) ─────────
// Лише для офісу (адміни). Три види: task (один виконавець), group (кілька, кожен
// відмічає свою частину в task_assignees), meeting (дата/час/тривалість/місце,
// учасники відповідають «буду / не зможу»). Автозадачі створює нічний генератор
// (services/taskAutoRules.ts) з кешу легальності та інших джерел; source_key —
// стабільний ключ випадку (один рядок на випадок, повторний прогін оновлює, зникла
// причина → status=auto_resolved).
export const tasksTable = pgTable("tasks", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull().default("task"),          // task | group | meeting
  title: text("title").notNull(),
  description: text("description"),                       // опис / порядок денний зустрічі
  status: text("status").notNull().default("open"),      // open | in_progress | review | done | cancelled | auto_resolved
  priority: text("priority").notNull().default("normal"),// low | normal | high | urgent
  dueAt: date("due_at"),                                  // строк (дата); для зустрічі = день зустрічі
  dueTime: text("due_time"),                              // HH:MM (зустріч — час початку; задача — опційно)
  durationMin: integer("duration_min"),                   // зустріч: тривалість; задача: оцінка часу для «Мого дня»
  place: text("place"),                                   // зустріч: місце або лінк
  plannedFor: date("planned_for"),                        // «Мій день»: день, у який задачу взято в план
  plannedTime: text("planned_time"),                      // HH:MM блок у розкладі дня
  snoozedUntil: date("snoozed_until"),                    // «нагадати через N днів»
  rolloverCount: integer("rollover_count").notNull().default(0), // скільки разів переносилась на наступний день
  creatorAdminId: integer("creator_admin_id").references(() => adminsTable.id), // null = система
  assigneeAdminId: integer("assignee_admin_id").references(() => adminsTable.id), // kind=task; group/meeting → task_assignees
  reviewRequired: boolean("review_required").notNull().default(false), // «перевірити перед закриттям» автором
  workerId: integer("worker_id").references(() => workersTable.id, { onDelete: "set null" }),
  factoryId: integer("factory_id").references(() => factoriesTable.id, { onDelete: "set null" }),
  documentId: integer("document_id").references(() => workerDocumentsTable.id, { onDelete: "set null" }),
  contractId: integer("contract_id").references(() => contractsTable.id, { onDelete: "set null" }),
  candidateId: integer("candidate_id").references(() => candidatesTable.id, { onDelete: "set null" }),
  source: text("source").notNull().default("manual"),    // manual | auto:<rule code>
  sourceKey: text("source_key"),                          // дедуп автозадач (unique)
  autoParams: jsonb("auto_params").$type<Record<string, unknown>>(), // {docTypeCode, expiresAt, daysLeft, …}
  checklist: jsonb("checklist").$type<{ id: string; text: string; done: boolean; doneBy?: number | null; doneAt?: string | null; auto?: string }[]>().notNull().default([]), // auto — ключ авто-відмітки (services/taskResolve)
  recurrence: jsonb("recurrence").$type<{ freq: "daily" | "weekly" | "monthly"; interval?: number; weekday?: number; monthday?: number; until?: string | null }>(),
  recurrenceParentId: integer("recurrence_parent_id"),
  remindersSent: jsonb("reminders_sent").$type<number[]>().notNull().default([]), // кроки драбини (днів до строку), що вже надіслані
  templateId: integer("template_id"),
  completedAt: timestamp("completed_at"),
  completedById: integer("completed_by_id").references(() => adminsTable.id),
  resolutionNote: text("resolution_note"),
  escalatedAt: timestamp("escalated_at"),                 // коли головного повідомили про прострочення
  agenda: jsonb("agenda").$type<string[]>().notNull().default([]), // зустріч: порядок денний (пункти)
  summary: text("summary"),                                // зустріч: підсумок після «Провели»
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("tasks_source_key_uq").on(t.sourceKey),
  index("tasks_assignee_status_idx").on(t.assigneeAdminId, t.status),
  index("tasks_due_idx").on(t.dueAt),
  index("tasks_worker_idx").on(t.workerId),
]);

// Учасники групових задач і зустрічей: у кожного власний стан.
export const taskAssigneesTable = pgTable("task_assignees", {
  id: serial("id").primaryKey(),
  taskId: integer("task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").notNull().references(() => adminsTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"),   // pending | accepted | declined | done | watcher (спостерігач: бачить хід, отримує сповіщення, не виконавець)
  respondedAt: timestamp("responded_at"),
  note: text("note"),
}, (t) => [uniqueIndex("task_assignees_uq").on(t.taskId, t.adminId)]);

export const taskCommentsTable = pgTable("task_comments", {
  id: serial("id").primaryKey(),
  taskId: integer("task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").references(() => adminsTable.id),
  body: text("body").notNull(),
  mentions: jsonb("mentions").$type<number[]>().notNull().default([]),
  attachments: jsonb("attachments").$type<{ path: string; name: string; mime: string; size: number }[]>().notNull().default([]), // файли коментаря (uploads/task-attachments)
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Журнал дій по задачі (створено, призначено, статус, строк, нагадування, ескалація…)
export const taskEventsTable = pgTable("task_events", {
  id: serial("id").primaryKey(),
  taskId: integer("task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").references(() => adminsTable.id), // null = система
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("task_events_task_idx").on(t.taskId)]);

// Шаблони задач (чеклісти, повторення, тригери: вручну / новий працівник / звільнення / щомісяця)
export const taskTemplatesTable = pgTable("task_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("task"),
  titleTemplate: text("title_template").notNull(),        // «Онбординг: {worker}»
  description: text("description"),
  checklist: jsonb("checklist").$type<string[]>().notNull().default([]),
  defaultAssigneeAdminId: integer("default_assignee_admin_id").references(() => adminsTable.id),
  reviewRequired: boolean("review_required").notNull().default(false),
  dueInDays: integer("due_in_days"),
  recurrence: jsonb("recurrence").$type<{ freq: "daily" | "weekly" | "monthly"; interval?: number; weekday?: number; monthday?: number }>(),
  trigger: text("trigger").notNull().default("manual"),   // manual | worker_created | worker_fired
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Правила автозадач: по одному рядку на джерело (code), увімкнено/лід-дні/фолбек-виконавець;
// рядок code='settings' тримає загальні параметри (драбина, ескалація, час дайджесту).
export const taskAutoRulesTable = pgTable("task_auto_rules", {
  code: text("code").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  leadDays: integer("lead_days"),
  fallbackAdminId: integer("fallback_admin_id").references(() => adminsTable.id),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Task = typeof tasksTable.$inferSelect;
export type TaskAssignee = typeof taskAssigneesTable.$inferSelect;
export type TaskTemplate = typeof taskTemplatesTable.$inferSelect;
export type TaskAutoRule = typeof taskAutoRulesTable.$inferSelect;

// ── SMS-кампанії (пропозиція узгоджена 21.09.2026, spec docs/tasks/2026-09-21-sms-campaigns.md) ──
// Кампанія = список отримувачів з Drive-бази + тексти uk/ru/en + розклад відправки.
// Кожен отримувач має персональний токен: лінк /r/<токен> відкриває продажну
// сторінку (подія view), кнопка «Записатись» веде в бот ?start=sms<токен>, і бот
// створює кандидата (candidates.source='sms', campaign_id). Активним працівникам
// SMS не йде — вони відокремлюються при імпорті (status=skipped, worker_id) і
// отримують «приведи друга» через реферальну розсилку в Telegram.
export type SmsTexts = { uk?: string; ru?: string; en?: string };
export type SmsOffer = {
  factoryId?: number | null; city?: string; rate?: string; monthly?: string; housing?: string; transport?: string;
  startDate?: string; bonus?: string; phone?: string; whatsapp?: string;
};
// Вакансія на сторінці SMS-лінка (рішення власника 21.09.2026: плитки вакансій → опис і переваги →
// «мене цікавить» / «порекомендувати друга»). Живе в sms_campaigns.landing.vacancies (jsonb).
export type SmsVacancy = {
  id: string; title: SmsTexts; city?: string; rate?: string; monthly?: string; housing?: string; transport?: string; shifts?: string;
  desc?: SmsTexts; perks?: string[]; photo?: string; experience?: boolean; // true = потрібен досвід (чіп «з досвідом»)
};
export type SmsContacts = { phone?: string; phoneEn?: string; // окремий номер для англомовних (рішення власника 23.09.2026)
  address?: string; maps?: string; site?: string; instagram?: string; facebook?: string; vacanciesUrl?: string };
export type SmsLanding = {
  title?: SmsTexts; chips?: string[]; about?: SmsTexts; give?: SmsTexts; faq?: { q: SmsTexts; a: SmsTexts }[];
  photos?: string[]; buttons?: { call?: boolean; whatsapp?: boolean; telegram?: boolean };
  cities?: string[];        // список міст на сторінці (порожньо → міста активних фабрик)
  recruiterName?: string;   // хто передзвонить
  hours?: string;           // години дзвінків, напр. "10–17"
  vacancies?: SmsVacancy[]; // порожньо → одна вакансія з пропозиції кампанії
  contacts?: SmsContacts;   // низ сторінки: телефон, адреса + Google Maps, сайт, Instagram
  // довіра (сторінка v3, 22.09.2026): порожні поля не показуються — нічого не вигадуємо
  proof?: { since?: string; placed?: string; factories?: string; rating?: string; reviewsCount?: string; reviewsUrl?: string; kraz?: string };
  reviews?: { name: string; city?: string; text: SmsTexts }[];
  recruiterPhoto?: string;  // фото консультанта (URL); без нього — ініціали
  messengers?: { whatsapp?: string; whatsappEn?: string; viber?: string; telegram?: string }; // whatsappEn — окремий номер для англомовних // «написати» — номер/юзернейм
};
export type SmsSchedule = { days: number[]; from: string; to: string; dailyLimit: number; batchSize: number; testLimit?: number }; // days: 1=пн … 7=нд, Europe/Warsaw; testLimit — стеля тест-режиму (дефолт 300), далі пауза

export const smsCampaignsTable = pgTable("sms_campaigns", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("job"), // job («є робота») | referral («приведи друга»)
  status: text("status").notNull().default("draft"), // draft | test | sending | paused | sent | closed
  provider: text("provider").notNull().default("smsapi"), // smsapi | smsfly
  sender: text("sender").notNull().default("EuroSupport"),
  texts: jsonb("texts").$type<SmsTexts>().notNull().default({}),
  landing: jsonb("landing").$type<SmsLanding>().notNull().default({}),
  offer: jsonb("offer").$type<SmsOffer>().notNull().default({}),
  schedule: jsonb("schedule").$type<SmsSchedule>().notNull().default({ days: [2, 3, 4], from: "10:00", to: "14:00", dailyLimit: 1500, batchSize: 200 }),
  recruiterAdminId: integer("recruiter_admin_id").references(() => adminsTable.id), // кому призначаються кандидати
  funnelId: integer("funnel_id").references(() => funnelsTable.id),
  createdBy: integer("created_by").references(() => adminsTable.id),
  startedAt: timestamp("started_at"),
  finishedAt: timestamp("finished_at"), // черга спорожніла
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const smsRecipientsTable = pgTable("sms_recipients", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull().references(() => smsCampaignsTable.id, { onDelete: "cascade" }),
  phone: text("phone").notNull(), // E.164, напр. +48573000214
  name: text("name"),
  firstName: text("first_name"),
  lang: text("lang").notNull().default("uk"), // uk | ru | en
  segment: text("segment"), // працівник ES | кандидат ES | Uber … (як у таблиці Drive-контактів)
  year: integer("year"), // рік запису в джерелі
  sourceFile: text("source_file"),
  token: text("token").notNull().unique(), // 24 симв. Crockford base32 (randomInviteCode)
  status: text("status").notNull().default("queued"),
  // queued | sent | delivered | failed | viewed | cta | bot | form | hired | skipped
  skippedReason: text("skipped_reason"), // active_worker | duplicate | invalid | already_sent | ua_excluded
  workerId: integer("worker_id").references(() => workersTable.id), // активний працівник → «приведи друга» через бот
  candidateId: integer("candidate_id").references(() => candidatesTable.id),
  providerMsgId: text("provider_msg_id"),
  parts: integer("parts"), // скільки частин SMS пішло (ціна)
  sentAt: timestamp("sent_at"),
  deliveredAt: timestamp("delivered_at"),
  failReason: text("fail_reason"),
  viewedAt: timestamp("viewed_at"),
  botAt: timestamp("bot_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("sms_recipients_campaign_status_idx").on(t.campaignId, t.status),
  uniqueIndex("sms_recipients_campaign_phone_uq").on(t.campaignId, t.phone),
]);

// Незмінний журнал подій отримувача (шаблон: signature_events) — доказ і воронка.
export const smsEventsTable = pgTable("sms_events", {
  id: serial("id").primaryKey(),
  recipientId: integer("recipient_id").notNull().references(() => smsRecipientsTable.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // queued | sent | delivered | failed | view | cta_bot | cta_call | cta_wa | bot_start | form | hired | skipped
  at: timestamp("at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  device: text("device"),
  meta: jsonb("meta"),
}, (t) => [index("sms_events_recipient_idx").on(t.recipientId)]);

export type SmsCampaign = typeof smsCampaignsTable.$inferSelect;
export type SmsRecipient = typeof smsRecipientsTable.$inferSelect;
export type SmsEvent = typeof smsEventsTable.$inferSelect;

// ─── Робот подачі на praca.gov.pl (powiadomienie PSZ-PPWPU, 12.10.2026) ───────────
// Акаунт profilu zaufanego адміна, від імені якого робот подає. Пароль — лише шифротекст
// (lib/secretBox.ts, ключ з env PZ_SECRET), API його ніколи не повертає; додає сам власник
// акаунта (cap legalization), головний бачить список усіх без секретів.
export const pzAccountsTable = pgTable("pz_accounts", {
  id: serial("id").primaryKey(),
  adminId: integer("admin_id").notNull().references(() => adminsTable.id, { onDelete: "cascade" }),
  label: text("label"),                     // підпис для списку («Влада — ES»)
  login: text("login").notNull(),           // логін login.gov.pl / pz.gov.pl
  passwordEnc: text("password_enc").notNull(),
  companyIds: jsonb("company_ids").$type<number[]>().notNull().default([]), // фірми, за які цей акаунт подає (порожньо = будь-яка)
  contextName: text("context_name"),        // назва організації в «Kontekst» порталу (порожньо = osoba fizyczna)
  signerFunction: text("signer_function"),  // «Pełniona funkcja» підписанта (напр. Pełnomocnik)
  poaFilePath: text("poa_file_path"),       // PDF pełnomocnictwa (відносно UPLOADS_ROOT): галочка «składa pełnomocnik» вимагає załącznik
  isActive: boolean("is_active").notNull().default(true),
  lastLoginAt: timestamp("last_login_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type PzAccount = typeof pzAccountsTable.$inferSelect;

// Одна подача (або тест входу) робота: стан-машина з кроками й скріншотами для розбору.
// status: queued | running | awaiting_code (чекає SMS-код від адміна) | review (форма заповнена,
// чекає «Підписати й надіслати») | signing | submitted | done | failed | cancelled.
// Залучники фірми до КОЖНОГО powiadomienia (19.10.2026): oświadczenie «88Z» (некараність за art. 13 ustawy
// o warunkach dopuszczalności…), по два PDF на фірму, оновлюються щомісяця; файли під UPLOADS_ROOT/pz-company-attachments/<companyId>/.
// Робот додає їх разом зі сканом паспорта з профілю; офіс вантажить у Налаштуваннях → praca.gov.pl → Фірми.
export const pzCompanyAttachmentsTable = pgTable("pz_company_attachments", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companiesTable.id, { onDelete: "cascade" }),
  label: text("label").notNull(),            // назва załącznika на порталі (напр. «88Z»)
  fileName: text("file_name").notNull(),     // оригінальна назва файлу (видно в Wydruku)
  filePath: text("file_path").notNull(),     // відносно UPLOADS_ROOT
  period: text("period"),                    // «10.26» — за який місяць oświadczenie
  uploadedBy: integer("uploaded_by").references(() => adminsTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type PzCompanyAttachment = typeof pzCompanyAttachmentsTable.$inferSelect;

export const uaSubmissionsTable = pgTable("ua_submissions", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull().default("submission"), // login_test | submission
  accountId: integer("account_id").references(() => pzAccountsTable.id, { onDelete: "set null" }),
  adminId: integer("admin_id").references(() => adminsTable.id),   // хто запустив / кому слати коди
  workerId: integer("worker_id").references(() => workersTable.id, { onDelete: "set null" }),
  companyId: integer("company_id").references(() => companiesTable.id),
  taskId: integer("task_id"),
  status: text("status").notNull().default("queued"),
  step: text("step"),                       // поточний крок людською мовою («вхід: чекаю код SMS»)
  payload: jsonb("payload"),                // знімок картки uaCard на момент старту
  error: text("error"),
  screenshots: jsonb("screenshots").$type<string[]>().notNull().default([]), // відносні шляхи під UPLOADS_ROOT (технічні, для розбору)
  previewFile: text("preview_file"),        // «Wydruk» порталу (PDF/PNG заповненої форми) — що саме піде на підпис
  confirmationNo: text("confirmation_no"),  // номер sprawy/UPP з порталу
  documentId: integer("document_id"),       // worker_documents.id потвердження
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
}, (t) => [index("ua_submissions_account_status_idx").on(t.accountId, t.status)]);
export type UaSubmission = typeof uaSubmissionsTable.$inferSelect;

// ── Зголошення проблем і побажань з веб-панелі (docs/tasks/2026-10-29-feedback-module.md) ──
// Користувач панелі зголошує проблему/побажання віджетом; контекст (сторінка, фільтри,
// «хлібні крихти» дій/запитів/помилок, версія збірки) збирається автоматично. Сесія
// Claude (/feedback-triage) читає відкриті read-only й повертає статуси імпортом результату.
export type FeedbackBreadcrumb = {
  t: string;                 // ISO-час події (клієнт)
  type: "click" | "nav" | "api" | "error" | "console" | "rec" | "input";
  text: string;              // «button «Доповнити»», «/schedule?factoryId=3», «POST /schedule/generate»
  status?: number;           // для api
  ms?: number;               // для api
  reqId?: string;            // X-Request-Id відповіді (для grep логів pino)
};
export type FeedbackContext = {
  role?: string; roleLabel?: string; scope?: { cities: string[]; factoryIds: number[] } | null;
  ua?: string; platform?: string; screen?: string; theme?: string; lang?: string;
  pageTitle?: string;
  failedRequests?: { method: string; path: string; status: number; reqId?: string; t: string }[];
  consoleErrors?: { message: string; source?: string; t: string }[];
};
export const feedbackReportsTable = pgTable("feedback_reports", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),                       // bug | wish | question
  severity: text("severity"),                         // bug: blocks | hinders | minor
  status: text("status").notNull().default("new"),    // new | review | clarify | planned | in_progress | fixed | confirmed | rejected | duplicate | exists
  title: text("title").notNull(),                     // авто з опису (≤120), головний може правити
  description: text("description").notNull(),         // що сталось / побажання / питання
  steps: text("steps"),                               // що робили (bug)
  expected: text("expected"),                         // що очікували (bug)
  aboutPage: boolean("about_page").notNull().default(true),
  pagePath: text("page_path"),                        // «/schedule»; null = загальне
  pageLabel: text("page_label"),                      // «Графіки»
  pageUrl: text("page_url"),                          // повний URL з query
  pageFilters: jsonb("page_filters").$type<Record<string, unknown>>(),
  origin: text("origin").notNull().default("widget"), // widget | error | api5xx
  clientError: jsonb("client_error").$type<{ message: string; stack?: string; source?: string }>(),
  context: jsonb("context").$type<FeedbackContext>().notNull().default({}),
  breadcrumbs: jsonb("breadcrumbs").$type<FeedbackBreadcrumb[]>().notNull().default([]),
  recorded: boolean("recorded").notNull().default(false),
  buildVersion: text("build_version"),
  authorAdminId: integer("author_admin_id").notNull().references(() => adminsTable.id),
  authorSeenAt: timestamp("author_seen_at"),          // непрочитане для автора = lastAdminActivityAt > coalesce(authorSeenAt, createdAt)
  lastAdminActivityAt: timestamp("last_admin_activity_at"),
  reply: text("reply"),                               // остання офіційна відповідь автору
  duplicateOfId: integer("duplicate_of_id").references((): AnyPgColumn => feedbackReportsTable.id, { onDelete: "set null" }),
  taskId: integer("task_id").references(() => tasksTable.id, { onDelete: "set null" }),
  triage: jsonb("triage").$type<{ verdict?: string; effort?: string; risk?: string; note?: string; batch?: string }>(),
  deployedCommit: text("deployed_commit"),
  statusByAdminId: integer("status_by_admin_id"),
  statusChangedAt: timestamp("status_changed_at"),
  confirmRequestedAt: timestamp("confirm_requested_at"),
  confirmRemindedAt: timestamp("confirm_reminded_at"),
  confirmedAt: timestamp("confirmed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("feedback_reports_status_idx").on(t.status),
  index("feedback_reports_author_idx").on(t.authorAdminId),
  index("feedback_reports_page_idx").on(t.pagePath),
]);
export type FeedbackReport = typeof feedbackReportsTable.$inferSelect;

export const feedbackAttachmentsTable = pgTable("feedback_attachments", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id").notNull().references(() => feedbackReportsTable.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),                       // screenshot | pin | upload
  path: text("path").notNull(),                       // ім'я файла в uploads/feedback/
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  meta: jsonb("meta").$type<Record<string, unknown>>(), // pin: {selector, text, tag, rect}; screenshot: {annotations, blurred, viewport}
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type FeedbackAttachment = typeof feedbackAttachmentsTable.$inferSelect;

export const feedbackCommentsTable = pgTable("feedback_comments", {
  id: serial("id").primaryKey(),
  reportId: integer("report_id").notNull().references(() => feedbackReportsTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").references(() => adminsTable.id),   // null = система/імпорт тріажу
  kind: text("kind").notNull().default("comment"),    // comment | answer | question | system
  body: text("body").notNull(),
  via: text("via").notNull().default("web"),          // web | bot | triage
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type FeedbackComment = typeof feedbackCommentsTable.$inferSelect;

export const feedbackVotesTable = pgTable("feedback_votes", {
  reportId: integer("report_id").notNull().references(() => feedbackReportsTable.id, { onDelete: "cascade" }),
  adminId: integer("admin_id").notNull().references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("feedback_votes_pk").on(t.reportId, t.adminId)]);

// Довідник навчальних закладів з RAD-on (#86, 21.12.2026, services/radon.ts): лише uczelnie, оновлюється щоночі
// о 04:00. Заклад рахується (дає право студенту на працю без zezwolenia), якщо статус «Działająca» (відповідь Антона
// у зголошенні #86). Зниклий з RAD-on рядок не видаляється — missing_since, щоб старі довідки не втрачали назву.
export const refSchoolsTable = pgTable("ref_schools", {
  uuid: text("uuid").primaryKey(),
  name: text("name").notNull(),
  names: jsonb("names").notNull().default([]),   // [{name, dateFrom}] — усі назви, теперішня й попередні
  kind: text("kind"),                            // iKindName: Uczelnia publiczna / niepubliczna / kościelna …
  status: text("status"),                        // Działająca / W likwidacji / Zlikwidowana …
  city: text("city"),
  voivodeship: text("voivodeship"),
  search: text("search").notNull().default(""),  // усі назви без діакритики, нижній регістр — для пошуку
  missingSince: date("missing_since"),
  refreshedAt: timestamp("refreshed_at").notNull().defaultNow(),
});

// Реєстр адрес (#86, 21.12.2026, services/addressRegistry.ts) — з PRG GUGiK (punkty adresowe), оновлюється раз на
// місяць на сервері (джерело відкривається лише звідти). Зведено до місцевостей, вулиць і поштових кодів; номерів
// будинків не тримаємо, крім вулиць з кількома кодами (код залежить від номера).
export const refAddrPlacesTable = pgTable("ref_addr_places", {
  simc: text("simc").primaryKey(),              // ідентифікатор місцевості SIMC
  name: text("name").notNull(),
  terytGmi: text("teryt_gmi").notNull(),         // 7 цифр: woj+pow+gmi+rodzaj (1/2/3) — за ним urząd skarbowy
  gmina: text("gmina").notNull(),
  search: text("search").notNull(),              // назва без діакритики
  points: integer("points").notNull().default(0),
}, (t) => [index("ref_addr_places_search_idx").on(t.search), index("ref_addr_places_gmi_idx").on(t.terytGmi)]);

export const refAddrStreetsTable = pgTable("ref_addr_streets", {
  simc: text("simc").notNull(),
  ulic: text("ulic").notNull(),                  // '' — адреси місцевості без вулиці
  name: text("name").notNull(),                  // '' для «без вулиці»
  codes: text("codes").array().notNull(),        // поштові коди на цій вулиці
  search: text("search").notNull(),
  points: integer("points").notNull().default(0),
}, (t) => [uniqueIndex("ref_addr_streets_uniq").on(t.simc, t.ulic)]);

export const refAddrCodesTable = pgTable("ref_addr_codes", {
  kod: text("kod").notNull(),
  simc: text("simc").notNull(),
  ulic: text("ulic").notNull(),
  numbers: text("numbers").array(),              // лише коли на вулиці кілька кодів: номери будинків з цим кодом
}, (t) => [uniqueIndex("ref_addr_codes_uniq").on(t.kod, t.simc, t.ulic), index("ref_addr_codes_simc_idx").on(t.simc, t.ulic), index("ref_addr_codes_kod_prefix").on(t.kod.op("text_pattern_ops"))]);

// Стан довідників (вкладка «Довідники»): коли й скільки оновлено кожне джерело
export const refRegistryStateTable = pgTable("ref_registry_state", {
  key: text("key").primaryKey(),                 // radon | prg:06 | …
  refreshedAt: timestamp("refreshed_at"),
  rows: integer("rows"),
  error: text("error"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Urząd skarbowy у місті з кількома urzędami: офіс підтвердив анкету з вулицею → лічильник «вулиця → urząd»,
// підказка для наступних людей з цієї вулиці (#86)
export const refTaxOfficeStreetsTable = pgTable("ref_tax_office_streets", {
  simc: text("simc").notNull(),
  ulic: text("ulic").notNull(),
  office: text("office").notNull(),
  confirmations: integer("confirmations").notNull().default(1),
  lastAt: timestamp("last_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ref_tax_office_streets_uniq").on(t.simc, t.ulic, t.office)]);

// «До розбору» довідників (#86): журнал привʼязок написання до запису довідника. kind school|address;
// spelling — нормалізоване написання (ключ групи); target — uuid вузу / «simc|ulic», NULL = «лишити як є»
// (закордонний вуз, адреса поза реєстром — з розбору зникає); admin_id NULL — автопривʼязка точного збігу.
export const refReviewLogTable = pgTable("ref_review_log", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),
  spelling: text("spelling").notNull(),
  sample: text("sample"),
  target: text("target"),
  targetLabel: text("target_label"),
  rows: integer("rows").notNull().default(0),
  adminId: integer("admin_id").references(() => adminsTable.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("ref_review_log_kind_spelling").on(t.kind, t.spelling)]);

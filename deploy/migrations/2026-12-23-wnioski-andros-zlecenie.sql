-- Шаблони без лексики трудового договору (рішення власника 21.12.2026):
--  1) Andros 8.1–8.3 (Zakres obowiązków): «Imię i nazwisko / podpis Pracownika» → Zleceniobiorcy,
--     «Pracownik Produkcji» → «Sortowacz» (назва посади й заміщення), у перекладах так само;
--  2) Wniosek — wypłata na konto / do rąk własnych: без цитати art. 86 § 3 KP (вступний абзац і підстава
--     в тексті), «wynagrodzenie za pracę» → «wynagrodzenie z tytułu umowy zlecenia», підписи й «pracodawca» →
--     zleceniobiorca / zleceniodawca, у перекладах «роботодавець / заробітна плата» → замовник / винагорода;
--  3) Oświadczenie do celów podatkowych: «Podpis pracownika» → «Podpis zleceniobiorcy».
-- Кожна заміна звіряє точну кількість входжень (за станом проду 21.12.2026) — інакше RAISE і нічого не
-- змінюється. Повторний запуск — no-op (маркер у settings). Уже згенеровані PDF не чіпаються.
DO $do$
DECLARE
  e record; tid int; body_ text; cnt int; n_upd int := 0;
BEGIN
  -- замок до перевірки маркера: паралельний запуск чекає й бачить маркер, правка шаблону в панелі не затирається
  LOCK TABLE document_templates IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'andros_wnioski_zlecenie_2026_12_21') THEN
    RAISE NOTICE 'вже застосовано — пропуск'; RETURN;
  END IF;

  CREATE TEMP TABLE _ed (title text, lang text, kind text, old text, new text, expected int, ord serial) ON COMMIT DROP;
  INSERT INTO _ed (title, lang, kind, old, new, expected) VALUES
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Employee’s full name$q$, $q$Contractor’s full name$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Production Worker$q$, $q$Sorter$q$, 3),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$Employee’s signature$q$, $q$Contractor’s signature$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$en$q$, $q$lit$q$, $q$The employee in this position$q$, $q$The person in this position$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$Nombre y apellido del trabajador$q$, $q$Nombre y apellido del mandatario$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$Trabajador de producción$q$, $q$Clasificador$q$, 3),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$es$q$, $q$lit$q$, $q$firma del trabajador$q$, $q$firma del mandatario$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$pl$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$pl$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$pl$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$pl$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Имя и фамилия работника$q$, $q$Имя и фамилия исполнителя$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Работник производства$q$, $q$Сортировщик$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Работника производства$q$, $q$Сортировщика$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$Работником производства$q$, $q$Сортировщиком$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$ru$q$, $q$lit$q$, $q$подпись Работника$q$, $q$подпись Исполнителя$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Ім’я та прізвище працівника$q$, $q$Ім’я та прізвище виконавця$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Працівник виробництва$q$, $q$Сортувальник$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Працівника виробництва$q$, $q$Сортувальника$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$Працівником виробництва$q$, $q$Сортувальником$q$, 1),
  ($q$Andros — 8.1. Zakres obowiązków STAN PODST  zasyp odbiór$q$, $q$uk$q$, $q$lit$q$, $q$підпис Працівника$q$, $q$підпис Виконавця$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Employee’s full name$q$, $q$Contractor’s full name$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Production Worker$q$, $q$Sorter$q$, 3),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$Employee’s signature$q$, $q$Contractor’s signature$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$en$q$, $q$lit$q$, $q$The employee in this position$q$, $q$The person in this position$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Nombre y apellido del trabajador$q$, $q$Nombre y apellido del mandatario$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Trabajador de producción$q$, $q$Clasificador$q$, 3),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$es$q$, $q$lit$q$, $q$Firma del trabajador$q$, $q$Firma del mandatario$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$pl$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$pl$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$pl$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$pl$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Имя и фамилия работника$q$, $q$Имя и фамилия исполнителя$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Работник производства$q$, $q$Сортировщик$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Работника производства$q$, $q$Сортировщика$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$Работником производства$q$, $q$Сортировщиком$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$ru$q$, $q$lit$q$, $q$подпись Работника$q$, $q$подпись Исполнителя$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Ім’я та прізвище працівника$q$, $q$Ім’я та прізвище виконавця$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Працівник виробництва$q$, $q$Сортувальник$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Працівника виробництва$q$, $q$Сортувальника$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$Працівником виробництва$q$, $q$Сортувальником$q$, 1),
  ($q$Andros — 8.2. Zakres ob STAN PODST  sortowanie mycie opakowań$q$, $q$uk$q$, $q$lit$q$, $q$підпис Працівника$q$, $q$підпис Виконавця$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$pl$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$pl$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$pl$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$pl$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Имя и фамилия работника$q$, $q$Имя и фамилия исполнителя$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Работник производства$q$, $q$Сортировщик$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Работника производства$q$, $q$Сортировщика$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$Работником производства$q$, $q$Сортировщиком$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$ru$q$, $q$lit$q$, $q$подпись Работника$q$, $q$подпись Исполнителя$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Imię i nazwisko Pracownika$q$, $q$Imię i nazwisko Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Pracownik Produkcji$q$, $q$Sortowacz$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Pracownika Produkcji$q$, $q$Sortowacza$q$, 2),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$podpis Pracownika$q$, $q$podpis Zleceniobiorcy$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Ім’я та прізвище працівника$q$, $q$Ім’я та прізвище виконавця$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Працівник виробництва$q$, $q$Сортувальник$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Працівника виробництва$q$, $q$Сортувальника$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$Працівником виробництва$q$, $q$Сортувальником$q$, 1),
  ($q$Andros — 8.3. Zakres ob STAN PODS wózkowy odbiór rozładunkowy$q$, $q$uk$q$, $q$lit$q$, $q$підпис Працівника$q$, $q$підпис Виконавця$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$(employee details / dane pracownika)$q$, $q$(contractor details / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$(employer details / oznaczenie pracodawcy)$q$, $q$(principal details / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$(Employee signature / Podpis pracownika)$q$, $q$(Contractor signature / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$Proszę o przekazywanie mojego wynagrodzenia za pracę oraz wszelkich innych należnych świadczeń pieniężnych na mój osobisty rachunek bankowy$q$, $q$Proszę o przekazywanie wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot na mój osobisty rachunek bankowy$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$I kindly request the transfer of my remuneration and any other monetary benefits to my personal$q$, $q$I kindly request the transfer of my remuneration under the contract of mandate and any other amounts due to me to my personal$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$en$q$, $q$lit$q$, $q$notify the Employer$q$, $q$notify the Principal$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$(datos del empleado / dane pracownika)$q$, $q$(datos del mandatario / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$(datos del empleador / oznaczenie pracodawcy)$q$, $q$(datos del mandante / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$(Firma del empleado / Podpis pracownika)$q$, $q$(Firma del mandatario / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$Proszę o przekazywanie mojego wynagrodzenia za pracę oraz wszelkich innych należnych świadczeń pieniężnych na mój osobisty rachunek bankowy$q$, $q$Proszę o przekazywanie wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot na mój osobisty rachunek bankowy$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$Solicito la transferencia de mi remuneración y cualquier otro beneficio monetario a mi cuenta$q$, $q$Solicito la transferencia de mi remuneración derivada del contrato de mandato y de cualquier otro importe que me corresponda a mi cuenta$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$es$q$, $q$lit$q$, $q$al Empleador$q$, $q$al Mandante$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$pl$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$pl$q$, $q$lit$q$, $q$(dane pracownika / dane pracownika)$q$, $q$(dane zleceniobiorcy / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$pl$q$, $q$lit$q$, $q$(oznaczenie pracodawcy / oznaczenie pracodawcy)$q$, $q$(oznaczenie zleceniodawcy / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$pl$q$, $q$lit$q$, $q$(Podpis pracownika / Podpis pracownika)$q$, $q$(Podpis zleceniobiorcy / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$pl$q$, $q$lit$q$, $q$Proszę o przekazywanie mojego wynagrodzenia za pracę oraz wszelkich innych należnych świadczeń pieniężnych na mój osobisty rachunek bankowy$q$, $q$Proszę o przekazywanie wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot na mój osobisty rachunek bankowy$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$(данные работника / dane pracownika)$q$, $q$(данные исполнителя / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$(данные работодателя / oznaczenie pracodawcy)$q$, $q$(данные заказчика / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$(Подпись работника / Podpis pracownika)$q$, $q$(Подпись исполнителя / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$Proszę o przekazywanie mojego wynagrodzenia za pracę oraz wszelkich innych należnych świadczeń pieniężnych na mój osobisty rachunek bankowy$q$, $q$Proszę o przekazywanie wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot na mój osobisty rachunek bankowy$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$Прошу переводить мою заработную плату и любые другие денежные выплаты на мой личный$q$, $q$Прошу переводить вознаграждение по договору поручения и любые другие причитающиеся мне суммы на мой личный$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$о переводе заработной платы на банковский счет$q$, $q$о переводе вознаграждения на банковский счет$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$ru$q$, $q$lit$q$, $q$уведомлять Работодателя$q$, $q$уведомлять Заказчика$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$(дані працівника / dane pracownika)$q$, $q$(дані виконавця / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$(дані роботодавця / oznaczenie pracodawcy)$q$, $q$(дані замовника / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$(Підпис працівника / Podpis pracownika)$q$, $q$(Підпис виконавця / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$Proszę o przekazywanie mojego wynagrodzenia za pracę oraz wszelkich innych należnych świadczeń pieniężnych na mój osobisty rachunek bankowy$q$, $q$Proszę o przekazywanie wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot na mój osobisty rachunek bankowy$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$Прошу переказувати мою заробітну плату та будь-які інші грошові виплати на мій особистий$q$, $q$Прошу переказувати винагороду за договором доручення та будь-які інші належні мені суми на мій особистий$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$про переказ заробітної плати на банківський рахунок$q$, $q$про переказ винагороди на банківський рахунок$q$, 1),
  ($q$Wniosek — wypłata na konto$q$, $q$uk$q$, $q$lit$q$, $q$повідомляти Роботодавця$q$, $q$повідомляти Замовника$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$lit$q$, $q$(employee details / dane pracownika)$q$, $q$(contractor details / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$lit$q$, $q$(employer details / oznaczenie pracodawcy)$q$, $q$(principal details / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$lit$q$, $q$(Employee signature / Podpis pracownika)$q$, $q$(Contractor signature / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$lit$q$, $q$Na podstawie art. 86 &sect; 3 Kodeksu pracy, niniejszym składam wniosek o wypłatę mojego wynagrodzenia za pracę oraz wszelkich innych należnych mi świadczeń pieniężnych$q$, $q$Niniejszym składam wniosek o wypłatę wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$en$q$, $q$lit$q$, $q$Pursuant to Art. 86 § 3 of the Labor Code, I hereby request the payment of my remuneration and any other monetary benefits due to me$q$, $q$I hereby request the payment of my remuneration under the contract of mandate and any other amounts due to me$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$lit$q$, $q$(datos del empleado / dane pracownika)$q$, $q$(datos del mandatario / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$lit$q$, $q$(datos del empleador / oznaczenie pracodawcy)$q$, $q$(datos del mandante / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$lit$q$, $q$(Firma del empleado / Podpis pracownika)$q$, $q$(Firma del mandatario / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$lit$q$, $q$Na podstawie art. 86 &sect; 3 Kodeksu pracy, niniejszym składam wniosek o wypłatę mojego wynagrodzenia za pracę oraz wszelkich innych należnych mi świadczeń pieniężnych$q$, $q$Niniejszym składam wniosek o wypłatę wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$es$q$, $q$lit$q$, $q$En virtud del art. 86 § 3 del Código de Trabajo, solicito por la presente el pago de mi remuneración y cualquier otro beneficio monetario que me corresponda$q$, $q$Solicito por la presente el pago de mi remuneración derivada del contrato de mandato y de cualquier otro importe que me corresponda$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$pl$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$pl$q$, $q$lit$q$, $q$(dane pracownika / dane pracownika)$q$, $q$(dane zleceniobiorcy / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$pl$q$, $q$lit$q$, $q$(oznaczenie pracodawcy / oznaczenie pracodawcy)$q$, $q$(oznaczenie zleceniodawcy / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$pl$q$, $q$lit$q$, $q$(Podpis pracownika / Podpis pracownika)$q$, $q$(Podpis zleceniobiorcy / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$pl$q$, $q$lit$q$, $q$Na podstawie art. 86 &sect; 3 Kodeksu pracy, niniejszym składam wniosek o wypłatę mojego wynagrodzenia za pracę oraz wszelkich innych należnych mi świadczeń pieniężnych$q$, $q$Niniejszym składam wniosek o wypłatę wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$(данные работника / dane pracownika)$q$, $q$(данные исполнителя / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$(данные работодателя / oznaczenie pracodawcy)$q$, $q$(данные заказчика / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$(Подпись работника / Podpis pracownika)$q$, $q$(Подпись исполнителя / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$Na podstawie art. 86 &sect; 3 Kodeksu pracy, niniejszym składam wniosek o wypłatę mojego wynagrodzenia za pracę oraz wszelkich innych należnych mi świadczeń pieniężnych$q$, $q$Niniejszym składam wniosek o wypłatę wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$На основании ст. 86 § 3 Трудового кодекса, настоящим прошу выплачивать мою заработную плату и все другие причитающиеся мне денежные выплаты$q$, $q$Настоящим прошу выплачивать вознаграждение по договору поручения и все другие причитающиеся мне суммы$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$ru$q$, $q$lit$q$, $q$о выплате заработной платы наличными$q$, $q$о выплате вознаграждения наличными$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$re$q$, $q$[ \t]*<div style="[^"]*border-bottom: 1px solid #ccc; padding-bottom: 10px; margin-bottom: 20px;">\s*Wniosek składany zgodnie z obowiązującą od 01\.01\.2019 r\. nowelizacją(?:(?!</?div)[\s\S])*</div>[ \t]*\n?$q$, $q$$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$(дані працівника / dane pracownika)$q$, $q$(дані виконавця / dane zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$(дані роботодавця / oznaczenie pracodawcy)$q$, $q$(дані замовника / oznaczenie zleceniodawcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$(Підпис працівника / Podpis pracownika)$q$, $q$(Підпис виконавця / Podpis zleceniobiorcy)$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$Na podstawie art. 86 &sect; 3 Kodeksu pracy, niniejszym składam wniosek o wypłatę mojego wynagrodzenia za pracę oraz wszelkich innych należnych mi świadczeń pieniężnych$q$, $q$Niniejszym składam wniosek o wypłatę wynagrodzenia z tytułu umowy zlecenia oraz wszelkich innych należnych mi kwot$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$На підставі ст. 86 § 3 Кодексу законів про працю, цим я прошу виплачувати мою заробітну плату та всі інші належні мені грошові виплати$q$, $q$Цим я прошу виплачувати винагороду за договором доручення та всі інші належні мені суми$q$, 1),
  ($q$Wniosek — wypłata do rąk własnych$q$, $q$uk$q$, $q$lit$q$, $q$про виплату заробітної плати готівкою$q$, $q$про виплату винагороди готівкою$q$, 1),
  ($q$Oświadczenie do celów podatkowych$q$, $q$en$q$, $q$lit$q$, $q$(Employee signature / Podpis pracownika)$q$, $q$(Contractor signature / Podpis zleceniobiorcy)$q$, 1),
  ($q$Oświadczenie do celów podatkowych$q$, $q$es$q$, $q$lit$q$, $q$(Firma del empleado / Podpis pracownika)$q$, $q$(Firma del mandatario / Podpis zleceniobiorcy)$q$, 1),
  ($q$Oświadczenie do celów podatkowych$q$, $q$pl$q$, $q$lit$q$, $q$(Podpis pracownika / Podpis pracownika)$q$, $q$(Podpis zleceniobiorcy / Podpis zleceniobiorcy)$q$, 1),
  ($q$Oświadczenie do celów podatkowych$q$, $q$ru$q$, $q$lit$q$, $q$(Подпись работника / Podpis pracownika)$q$, $q$(Подпись исполнителя / Podpis zleceniobiorcy)$q$, 1),
  ($q$Oświadczenie do celów podatkowych$q$, $q$uk$q$, $q$lit$q$, $q$(Підпис працівника / Podpis pracownika)$q$, $q$(Підпис виконавця / Podpis zleceniobiorcy)$q$, 1);

  FOR e IN SELECT * FROM _ed ORDER BY ord LOOP
    SELECT count(*) INTO cnt FROM document_templates WHERE title = e.title;
    IF cnt <> 1 THEN RAISE EXCEPTION 'шаблон «%» знайдено % разів', e.title, cnt; END IF;
    SELECT id, body->>e.lang INTO tid, body_ FROM document_templates WHERE title = e.title;
    IF body_ IS NULL THEN RAISE EXCEPTION '«%» без мови %', e.title, e.lang; END IF;
    IF e.kind = 'lit' THEN
      cnt := (length(body_) - length(replace(body_, e.old, ''))) / length(e.old);
    ELSE
      SELECT count(*) INTO cnt FROM regexp_matches(body_, e.old, 'g');
    END IF;
    IF cnt <> e.expected THEN
      RAISE EXCEPTION '«%» [%]: «%» — знайдено %, очікувалось %', e.title, e.lang, left(e.old, 80), cnt, e.expected;
    END IF;
    body_ := CASE WHEN e.kind = 'lit' THEN replace(body_, e.old, e.new) ELSE regexp_replace(body_, e.old, e.new, 'g') END;
    UPDATE document_templates SET body = jsonb_set(body, ARRAY[e.lang], to_jsonb(body_)), updated_at = now() WHERE id = tid;
    n_upd := n_upd + 1;
  END LOOP;

  INSERT INTO settings (key, value) VALUES ('andros_wnioski_zlecenie_2026_12_21', now()::text) ON CONFLICT (key) DO NOTHING;
  RAISE NOTICE 'замін застосовано: %', n_upd;
END $do$;

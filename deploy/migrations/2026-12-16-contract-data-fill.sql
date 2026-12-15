-- «Дані для умов», частина 2 (15.12.2026, рішення власника: «якщо якісь офіційні дані вже маємо — перенеси, ми виправимо»).
-- 1) переклад обовʼязків (Czynności) для двомовних умов — зберігається поруч з польським текстом;
-- 2) разове перенесення вже наявних офіційних даних у нові поля (лише в порожні);
-- 3) право «Дані для умов» ролі «Офіс-менеджер + дані профілю» (свої міста).
-- Перенесення — разове: маркер у settings, повторний прогін нічого не чіпає (свідомо спорожнене поле не повертається).

ALTER TABLE factory_positions ADD COLUMN IF NOT EXISTS contract_duties_i18n jsonb;
ALTER TABLE factories ADD COLUMN IF NOT EXISTS contract_duties_i18n jsonb;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'contract_official_fill_2026_12') THEN
    RETURN;
  END IF;

  -- Місце виконання роботи: структурована адреса фабрики з форми powiadomienia (TERYT), інакше вільна адреса.
  UPDATE factories f SET contract_workplace = v.place
  FROM (
    SELECT id, CASE
      WHEN coalesce(addr_postal_code, '') <> '' AND coalesce(addr_miejscowosc, '') <> '' AND coalesce(addr_house_no, '') <> ''
        THEN coalesce(nullif(trim(addr_street), ''), trim(addr_miejscowosc)) || ' ' || trim(addr_house_no)
             || coalesce('/' || nullif(trim(addr_apt_no), ''), '') || ', ' || trim(addr_postal_code) || ' ' || trim(addr_miejscowosc)
      ELSE nullif(trim(address), '')
    END AS place FROM factories
  ) v
  WHERE v.id = f.id AND v.place IS NOT NULL AND coalesce(trim(f.contract_workplace), '') = '';

  -- Офіційна назва клієнта: з реєстру платників VAT (VIES) за NIP клієнта, станом на 15.12.2026.
  UPDATE factories f SET legal_name = r.name
  FROM (VALUES
    ('5060126084', 'PREMIUM FRUITS SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('5261158435', 'SCANDIC FOOD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('5262891379', 'SERWIS PLUS SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('5342488823', 'ILS SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('5381579085', 'ALLMIZ SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('6793108059', 'INPOST SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('6793203869', 'NOWOPAK SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7120153342', 'BIMIZ PRODUKT SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7160001727', 'ANDROS POLSKA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7161006661', 'LST-POLSKA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7162850732', 'DORKO SPÓŁKA AKCYJNA'),
    ('7250028983', '''PRINT EXTRA STUDIO GRAFICZNE DRUKARNIA POSPIECH I WSPÓLNICY'' SPÓŁKA JAWNA'),
    ('7261021513', 'AUNDE POLAND SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7271883794', 'TOP 2 FABRYKA CHUSTECZEK SPÓŁKA AKCYJNA'),
    ('7322210155', '"PAK-SERVICE" SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7773245581', 'SUSHI&FOOD FACTOR SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('7791906082', 'EUROCASH SPÓŁKA AKCYJNA'),
    ('9462337230', 'KUŹNIA MATRYCOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
    ('9462566686', 'AGRAM SPÓŁKA AKCYJNA')
  ) AS r(nip, name)
  WHERE regexp_replace(coalesce(f.client_nip, ''), '\D', '', 'g') = r.nip AND coalesce(trim(f.legal_name), '') = '';

  -- Назва посади в умові = Stanowisko з powiadomienia (одне поле на обидва документи): по посаді на фабриці,
  -- інакше спільне для фабрики.
  UPDATE factory_positions fp SET contract_name = v.name
  FROM (
    SELECT fp2.id, coalesce(nullif(trim(fp2.ua_stanowisko), ''), nullif(trim(f.ua_stanowisko), '')) AS name
    FROM factory_positions fp2 JOIN factories f ON f.id = fp2.factory_id
  ) v
  WHERE v.id = fp.id AND v.name IS NOT NULL AND coalesce(trim(fp.contract_name), '') = '';

  -- LST: обовʼязки ті самі, що в PREMIUM FRUITS (рішення власника 15.12.2026) — посада в посаду за назвою,
  -- лише в порожні поля.
  UPDATE factory_positions fp SET contract_duties = src.contract_duties
  FROM factories lst, factory_positions src JOIN factories pf ON pf.id = src.factory_id
  WHERE lst.id = fp.factory_id AND upper(trim(lst.name)) = 'LST' AND upper(trim(pf.name)) = 'PREMIUM FRUITS'
    AND src.position_id = fp.position_id AND coalesce(trim(src.contract_duties), '') <> ''
    AND coalesce(trim(fp.contract_duties), '') = '';

  INSERT INTO settings (key, value) VALUES ('contract_official_fill_2026_12', now()::text);
END $$;

-- Маргарита (Лодзь / Познань) заповнює дані для умов своїх міст: cap + сторінка «Налаштування»
-- (скоуп-адмін бачить там лише вкладки з власними правилами доступу).
UPDATE roles SET caps = caps || '["contractData"]'::jsonb WHERE key = 'office_manager_profile' AND NOT caps ? 'contractData';
UPDATE roles SET pages = pages || '["/settings"]'::jsonb WHERE key = 'office_manager_profile' AND NOT pages ? '/settings';

-- Обовʼязки мовою документа: у двомовній умові перекладений абзац має просити {%Czynności język:xx%}.
-- У шаблоні «Umowa — AGRAM» (uk/ru/es) в обох абзацах стояв польський {%Czynności%} — українська колонка
-- показувала обовʼязки польською. Перший (перекладений) абзац отримує мовний плейсхолдер; шаблони, де він
-- уже є, і одномовні (одне входження) не чіпаються — повторний прогін нічого не міняє.
DO $$
DECLARE l text;
BEGIN
  FOREACH l IN ARRAY ARRAY['uk', 'ru', 'en', 'es'] LOOP
    UPDATE document_templates
    SET body = jsonb_set(body, ARRAY[l], to_jsonb(regexp_replace(body->>l, '\{%Czynności%\}', '{%Czynności język:' || l || '%}')))
    WHERE kind = 'umowa' AND body ? l
      AND position('{%Czynności język:' in body->>l) = 0
      AND (length(body->>l) - length(replace(body->>l, '{%Czynności%}', ''))) / length('{%Czynności%}') >= 2;
  END LOOP;
END $$;

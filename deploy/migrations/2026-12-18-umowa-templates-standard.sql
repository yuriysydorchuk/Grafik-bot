-- Шаблони умов (15.12.2026, рішення власника по зауваженнях до «Дані для умов»):
-- 1) «reprezentowaną przez X – Prezes Zarządu – prezes zarządu»: посада вже є в полі «Представник (ПІБ + посада)»
--    фірми, шаблон дописував її вдруге — прибираємо дописане (усі мови; «– właściciel» шаблону InPost не чіпаємо);
-- 2) «wykonywał zlecenie w m. {адреса}»: у плейсхолдер тепер іде повна адреса місця праці, «w m.» з нею читається
--    криво — «w następującym miejscu: {адреса}» (і в перекладах);
-- 3) стандартні шаблони умови по фірмі: агенційний (ES) і аутсорсинговий (Klinex, ESO). 14.12.2026 обидва
--    стандартні шаблони в бібліотеці привʼязали до переліку фабрик, і фабрика поза переліком лишилась без умови
--    в пакеті. Привʼязані до фабрик шаблони не чіпаємо (шаблон фабрики сильніший за шаблон фірми) — додаємо
--    окремі шаблони «по фірмі» з тим самим текстом, лише коли для фірми такого ще нема.
-- Разово: маркер у settings (повторний прогін не повертає свідомо змінений текст і видалений шаблон).

CREATE OR REPLACE FUNCTION pg_temp._umowa_text_fix(src text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(src,
    '(\{%Reprezentant firmy%\}(?:(?:\s|&nbsp;)*</?[a-z]+>)*)(?:\s|&nbsp;)*(?:&ndash;|–|—|-)(?:\s|&nbsp;)*(?:prezes zarządu|the president of the company|el presidente de la junta|председатель правления|голова правління)',
    '\1', 'gi'),
    '(wykonywał zlecenie) w\s+(<b>\s*)?m\.\s*(<b>\s*)?(\{%Miejsce lub miejsca wykonywania pracy)',
    '\1 w następującym miejscu: \2\3\4', 'g'),
    '(perform the order) in\s*(<b>\s*)?(\{%Miejsce lub miejsca wykonywania pracy)',
    '\1 at the following place: \2\3', 'g'),
    '(realizará el encargo) en\s+(?:la ciudad de\s+)?(<b>\s*)?(?:m\.\s*)?(\{%Miejsce lub miejsca wykonywania pracy)',
    '\1 en el siguiente lugar: \2\3', 'g'),
    '(выполнять поручение) в\s+(?:г\.\s*)?(<b>\s*)?(?:m\.\s*)?(\{%Miejsce lub miejsca wykonywania pracy)',
    '\1 в следующем месте: \2\3', 'g'),
    '(виконуватиме доручення) [ув]\s+(?:м\.\s*)?(<b>\s*)?(?:m\.\s*)?(\{%Miejsce lub miejsca wykonywania pracy)',
    '\1 в такому місці: \2\3', 'g')
$f$;

DO $$
DECLARE
  es_ids jsonb; out_ids jsonb; src document_templates%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'umowa_templates_standard_2026_12') THEN
    RETURN;
  END IF;

  -- 1–2) текст усіх шаблонів умови, усі мови
  UPDATE document_templates t SET body = v.body, updated_at = now()
  FROM (
    SELECT d.id, coalesce(jsonb_object_agg(e.k, CASE WHEN jsonb_typeof(e.v) = 'string'
             THEN to_jsonb(pg_temp._umowa_text_fix(e.v #>> '{}')) ELSE e.v END), '{}'::jsonb) AS body
    FROM document_templates d, jsonb_each(d.body) e(k, v)
    WHERE d.kind = 'umowa'
    GROUP BY d.id
  ) v
  WHERE v.id = t.id AND v.body IS DISTINCT FROM t.body;

  -- 3) стандартний агенційний — фірми з номером KRAZ (ES)
  -- лише фірми, для яких шаблону «по фірмі» ще нема (покриття рахується по кожній фірмі окремо)
  SELECT jsonb_agg(c.id ORDER BY c.id) INTO es_ids FROM companies c WHERE coalesce(trim(c.kraz), '') <> ''
    AND NOT EXISTS (SELECT 1 FROM document_templates t WHERE t.kind = 'umowa' AND t.is_active AND t.scope = 'company' AND t.scope_company_ids @> to_jsonb(c.id));
  SELECT * INTO src FROM document_templates WHERE kind = 'umowa' AND is_active AND title = 'Umowa — APT (дефолт ES)' ORDER BY id LIMIT 1;
  IF es_ids IS NOT NULL AND src.id IS NOT NULL THEN
    INSERT INTO document_templates (kind, title, is_base, scope, scope_company_ids, scope_factory_ids, body, lang_is_manual, lang_source_hash, is_active)
    VALUES ('umowa', 'Umowa — APT (стандартний, ES)', false, 'company', es_ids, '[]'::jsonb, src.body, src.lang_is_manual, src.lang_source_hash, true);
  END IF;

  -- 3) стандартний аутсорсинговий — Klinex і ESO; шаблон «скрізь» теж рахується наявним стандартом
  SELECT jsonb_agg(c.id ORDER BY c.id) INTO out_ids FROM companies c WHERE c.name IN ('Klinex', 'ESO') AND coalesce(trim(c.kraz), '') = ''
    AND NOT EXISTS (SELECT 1 FROM document_templates t WHERE t.kind = 'umowa' AND t.is_active AND t.scope = 'company' AND t.scope_company_ids @> to_jsonb(c.id));
  SELECT * INTO src FROM document_templates WHERE kind = 'umowa' AND is_active AND title = 'Umowa — OUTSOURCING (базовий)' ORDER BY id LIMIT 1;
  IF out_ids IS NOT NULL AND src.id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM document_templates WHERE kind = 'umowa' AND is_active AND scope = 'all') THEN
    INSERT INTO document_templates (kind, title, is_base, scope, scope_company_ids, scope_factory_ids, body, lang_is_manual, lang_source_hash, is_active)
    VALUES ('umowa', 'Umowa — OUTSOURCING (стандартний, Klinex / ESO)', false, 'company', out_ids, '[]'::jsonb, src.body, src.lang_is_manual, src.lang_source_hash, true);
  END IF;

  INSERT INTO settings (key, value) VALUES ('umowa_templates_standard_2026_12', now()::text);
END $$;

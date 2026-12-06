-- Зголошення #30/#8 (рішення власника 04.12.2026): у «Karta szkolenia BHP» клітинка «podpis kierownika komórki
-- organizacyjnej» була порожнім <div> — фабрика вимагає там підпис. Ставимо бокс з плейсхолдером
-- {%Podpis kierownika BHP%}: рендер підставляє зображення uploads/company/bhp-supervisor.png при фінальному
-- підписі пакета (services/contracts.ts), до того бокс порожній, як і решта підписів.
-- Ідемпотентно: мова, де плейсхолдер уже є, пропускається; мова, де порожня клітинка не знайдена рівно один
-- раз (шаблон правили вручну), НЕ чіпається — про неї NOTICE, тоді плейсхолдер додати в редакторі шаблонів.
DO $$
DECLARE
  old_cell constant text := '<div style="height: 25px; margin-bottom: 5px;"></div>';
  new_cell constant text := '<div style="width: 260px; height: 70px; margin: 0 auto 5px auto; border: 1px dashed #ccc; background-color: #fafafa; display: flex; align-items: center; justify-content: center;">{%Podpis kierownika BHP%}</div>';
  r record; l text; b jsonb; hits int; done int := 0; skipped int := 0;
BEGIN
  FOR r IN SELECT id, body FROM document_templates WHERE kind = 'bhp' LOOP
    b := r.body;
    FOR l IN SELECT jsonb_object_keys(r.body) LOOP
      CONTINUE WHEN position('Podpis kierownika BHP' in b->>l) > 0;
      hits := (length(b->>l) - length(replace(b->>l, old_cell, ''))) / length(old_cell);
      IF hits = 1 THEN
        b := jsonb_set(b, ARRAY[l], to_jsonb(replace(b->>l, old_cell, new_cell)));
        done := done + 1;
      ELSE
        skipped := skipped + 1;
        RAISE NOTICE 'bhp template %: мова % — порожню клітинку підпису знайдено % раз(ів), не чіпаю', r.id, l, hits;
      END IF;
    END LOOP;
    IF b IS DISTINCT FROM r.body THEN
      UPDATE document_templates SET body = b, updated_at = now() WHERE id = r.id;
    END IF;
  END LOOP;
  RAISE NOTICE 'bhp supervisor signature: оновлено мовних версій — %, пропущено — %', done, skipped;
END $$;

-- Кампанія продовження умов на 2027 (#91, рішення власника 15.12.2026): аннекс «przedłużenie i stawka» —
-- той самий текст, що «Aneks do umowy zlecenia — przedłużenie», плюс § 2 про нову ставку з дати.
-- Окремий вид (aneks_stawka), щоб звичайний аннекс із задачі «кінець умови» не підхопив цей шаблон.
-- Ідемпотентно: шаблон створюється один раз, з тексту чинного шаблону виду aneks.
INSERT INTO document_templates (kind, title, is_base, scope, scope_company_ids, scope_factory_ids, body, is_active)
SELECT 'aneks_stawka', 'Aneks do umowy zlecenia — przedłużenie i stawka', true, 'all', '[]'::jsonb, '[]'::jsonb,
  jsonb_build_object('pl',
    replace(replace(replace(t.body->>'pl',
      '<strong>§ 4.</strong> Aneks sporządzono', '<strong>§ 5.</strong> Aneks sporządzono'),
      '<strong>§ 3.</strong> Aneks wchodzi', '<strong>§ 4.</strong> Aneks wchodzi'),
      '<p><strong>§ 2.</strong> Pozostałe postanowienia',
      '<p><strong>§ 2.</strong> Od dnia <strong>{%Data nowej stawki data:(d.m.Y)%}</strong> wynagrodzenie Zleceniobiorcy wynosi <strong>{%Nowa stawka%} brutto</strong> za każdą godzinę wykonywania zlecenia.</p>' || chr(10) ||
      '<p><strong>§ 3.</strong> Pozostałe postanowienia')),
  true
FROM document_templates t
WHERE t.kind = 'aneks' AND t.is_active
  AND (t.body->>'pl') LIKE '%<p><strong>§ 2.</strong> Pozostałe postanowienia%'
  AND NOT EXISTS (SELECT 1 FROM document_templates x WHERE x.kind = 'aneks_stawka')
ORDER BY t.id
LIMIT 1;

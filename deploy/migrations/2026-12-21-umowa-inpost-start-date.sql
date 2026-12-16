-- «Umowa — InPost», двомовні версії (ru/uk/en/es): у «zawarta na okres od dnia … do dnia …» стояла дата УКЛАДЕННЯ
-- замість дати початку праці, тож зміна дати «від» у профілі файл не міняла (профіль 915, 16.12.2026).
-- Міняється лише плейсхолдер, за яким у тому самому реченні йде {%Data zakończenia pracy%}; шапка «Zawarta w dniu»
-- лишається. Ідемпотентно: повторний прогін нічого не знаходить. Уже згенеровані файли не змінюються самі.
UPDATE document_templates t
SET body = f.body, updated_at = now()
FROM (
  SELECT d.id, jsonb_object_agg(b.k, regexp_replace(b.v,
    '\{%Data zawarcia umowy%\}((?:(?!\{%).){0,150}\{%Data zakończenia pracy%\})', '{%Data rozpoczęcia pracy%}\1', 'g')) AS body
  FROM document_templates d, jsonb_each_text(d.body) b(k, v)
  WHERE d.kind = 'umowa'
  GROUP BY d.id
) f
WHERE f.id = t.id AND f.body IS DISTINCT FROM t.body;

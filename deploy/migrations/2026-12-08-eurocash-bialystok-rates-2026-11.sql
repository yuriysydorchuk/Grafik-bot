-- Eurocash Białystok: нова таблиця порогів продуктивності з 11.2026
-- (файл клієнта «Stawki EC CD Porosły.xlsx», 08.12.2026; 12 порогів замість 15).
--
-- Сводна бере блок STAWKA EUROCASH найсвіжішого місяця ≤ місяця розрахунку
-- (routes/svodni.ts, from-hours), тож рядок вкладки 2026-11 діє для листопада
-- й далі, а 06–10.2026 лишаються на старій таблиці (рядок 2026-06).
-- Формат блоку: [0] ставка фабрики агенції, [1] діапазони продуктивності,
-- [2] нетто працівника, [3] брутто, [4] номер порогу. Клітинки A рядків
-- нетто/брутто — доплата за нічну годину (3,50 / 4,50): у новому файлі її
-- немає, перенесена зі старого блоку без змін (як і 5,55 у рядку діапазонів).
-- Числа — повної точності, як у файлі (ставки рахуються як формули таблиці).
--
-- Одноразово: якщо у вкладки 2026-11 блок уже є — нічого не міняємо.
do $$
declare
  -- за назвою, не за id (id локальної й прод-бази можуть різнитись)
  lbl text := (select name from factories where name ilike 'EUROCASH BIA%' order by id limit 1);
  src record;
  blk jsonb := '[
    ["STAWKA EUROCASH", 41.2, 43.5, 47.0, 49.0, 53.0, 56.5, 61.0, 63.5, 65.0, 66.5, 68.0, 69.5],
    [5.55, "1 - 109.99", "110 - 119.99", "120 - 129.99", "130 - 139.99", "140 - 149.99", "150 - 159.99", "160 - 174.99", "175 - 189.99", "190 - 199.99", "200 - 219.99", "220 - 249.99", "250 - 300.99"],
    [3.5, 24.6, 25.52, 27.45503116651825, 28.623330365093494, 30.743447484216567, 32.55164737310775, 34.903311258278144, 36.18301886792453, 36.86017012386211, 37.601046294969194, 38.34551220184751, 39.047018196307604],
    [4.5, 30.5, 31.6, 34.00489759572573, 35.45191451469278, 38.34594835262689, 40.87822796081923, 44.1340160284951, 45.94278717720391, 47.0280498664292, 48.11331255565449, 49.19857524487977, 50.283837934105065],
    ["Próg wydajnościowy", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  ]'::jsonb;
begin
  if lbl is null then
    raise notice 'фабрики EUROCASH BIAŁYSTOK немає (порожня база) — пропускаю';
    return;
  end if;
  if exists (select 1 from svodni_tab_meta
             where period_month = '2026-11' and factory_label = lbl and info ? 'stawkaEurocash') then
    raise notice 'блок 2026-11 для % уже є — пропускаю', lbl;
    return;
  end if;
  -- місто/фірма вкладки — як у чинного блоку цієї фабрики
  select city, firm into src from svodni_tab_meta
   where factory_label = lbl and info ? 'stawkaEurocash'
   order by period_month desc limit 1;
  if src is null then
    raise notice 'немає чинного блоку STAWKA EUROCASH для % (нема звідки взяти місто вкладки) — пропускаю', lbl;
    return;
  end if;
  update svodni_tab_meta set info = info || jsonb_build_object('stawkaEurocash', blk)
   where period_month = '2026-11' and factory_label = lbl and city = src.city;
  if not found then
    insert into svodni_tab_meta (period_month, city, firm, factory_label, col_order, info)
    values ('2026-11', src.city, src.firm, lbl, '[]'::jsonb, jsonb_build_object('stawkaEurocash', blk));
  end if;
end $$;

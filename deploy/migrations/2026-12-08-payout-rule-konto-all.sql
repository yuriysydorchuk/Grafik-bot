-- Правило фабрики «усе на конто» (08.12.2026, рішення власника для EUROCASH
-- BIAŁYSTOK): хто за правилами отримує щось на конто — отримує на конто всю
-- виплату, księgowe години при цьому можуть перевищити відпрацьовані (виняток
-- із правила 22.10.2026 «księg. години ≤ відпрацьованих»). Вмикається версією
-- правила в модалці фабрики; типово вимкнено — чинні фабрики не міняються.
ALTER TABLE factory_payout_rules ADD COLUMN IF NOT EXISTS konto_all boolean NOT NULL DEFAULT false;

-- EUROCASH BIAŁYSTOK — правило діє з листопада 2026 (рішення власника 08.12.2026).
-- Фабрика шукається за НАЗВОЮ (id локальної й прод-бази різняться); версія
-- додається лише фабриці без жодної збереженої версії правил — наявні версії
-- не чіпаємо (тоді галочка ставиться з модалки фабрики). На порожній базі — no-op.
INSERT INTO factory_payout_rules (factory_id, effective_from, konto_all, note)
SELECT f.id, DATE '2026-11-01', true, 'усе на конто — рішення власника 08.12.2026'
  FROM factories f
 WHERE f.name ILIKE 'EUROCASH BIA%'
   AND NOT EXISTS (SELECT 1 FROM factory_payout_rules r WHERE r.factory_id = f.id);

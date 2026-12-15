-- Дані для умови окремо від внутрішніх налаштувань (15.12.2026, зголошення #88, рішення власника):
-- назва фабрики й посади в сводній/графіку — внутрішні, в умову йдуть офіційні поля.
--   factories.legal_name            → {%Nazwa Klienta%}
--   factories.contract_workplace    → {%Miejsce wykonywania pracy z projektu%}, {%Miejsce lub miejsca wykonywania pracy%}
--   factory_positions.contract_name → {%Stanowisko%} (порожньо — назва посади з каталогу)
--   factory_positions.contract_rate_brutto → {%Wynagrodzenie%} на цій посаді (порожньо — ставка фабрики «в умові»)
-- Значень не сідимо: офіційні назви клієнтів вписує офіс (Налаштування → Дані для умов).
ALTER TABLE factories ADD COLUMN IF NOT EXISTS legal_name text;
ALTER TABLE factories ADD COLUMN IF NOT EXISTS contract_workplace text;
ALTER TABLE factory_positions ADD COLUMN IF NOT EXISTS contract_name text;
ALTER TABLE factory_positions ADD COLUMN IF NOT EXISTS contract_rate_brutto real;

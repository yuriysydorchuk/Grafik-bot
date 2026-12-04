-- Зголошення #48 (04.12.2026): @нікнейм Telegram працівника — бот записує його при кожній дії людини
-- (bot/index.ts, спільний middleware), профіль показує клікабельний лінк t.me/<нік>. Порожньо, доки
-- людина не напише боту після деплою або якщо ніка в неї немає.
ALTER TABLE workers ADD COLUMN IF NOT EXISTS telegram_username text;

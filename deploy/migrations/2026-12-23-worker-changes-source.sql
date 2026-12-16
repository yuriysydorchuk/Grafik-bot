-- Вкладка «Dane» профілю (#86, крок 1): звідки взялося нове значення й підстава зміни.
-- Лише додаткові колонки журналу: старі рядки лишаються без джерела (його виводимо з автора).
ALTER TABLE worker_changes ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE worker_changes ADD COLUMN IF NOT EXISTS note text;

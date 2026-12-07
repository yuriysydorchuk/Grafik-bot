-- 07.12.2026 — «Dyrektor - Łódź/Poznań»: сторінка «Налаштування» (для адміна зі скоупом міст у ній лише
-- вкладка «Фабрики»: додати/редагувати фабрики своїх міст — lib/scope.ts SCOPE_RULES). Ідемпотентно.
UPDATE roles SET pages = pages || '["/settings"]'::jsonb
 WHERE key = 'dyrektor-lodz-poznan' AND NOT pages ? '/settings';

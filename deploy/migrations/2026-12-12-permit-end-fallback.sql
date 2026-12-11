-- Правило автозадач permit_end (08.12.2026, services/permitEnd.ts): після звільнення — анулювати
-- oświadczenie / zezwolenie na pracę в уряді. Рішення власника: виконавець — той самий, хто
-- виреєстровує з ZUS (правило termination_zus). Рядок правила сідиться кодом (ensureAutoRules) без
-- виконавця, тож ставимо його тут; уже заданого виконавця не перебиваємо.
INSERT INTO task_auto_rules (code, enabled, lead_days, params, fallback_admin_id)
SELECT 'permit_end', true, NULL, '{}'::jsonb, (SELECT fallback_admin_id FROM task_auto_rules WHERE code = 'termination_zus')
ON CONFLICT (code) DO UPDATE SET fallback_admin_id = COALESCE(task_auto_rules.fallback_admin_id, EXCLUDED.fallback_admin_id);

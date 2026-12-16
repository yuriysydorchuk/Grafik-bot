-- Сторінка «Продовження умов» (/contract-renewal, #91) — рішення власника 16.12.2026: кампанію запускають
-- Антон (onton), графіковий (scheduler), офіс-менеджери міст (office_manager — Віта, Лодзь; office_manager_profile —
-- Маргарита, Познань) і директор Лодзь/Познань (dyrektor-lodz-poznan). Скоуп-адмін бачить лише фабрики свого
-- доступу (routes/contracts.ts + SCOPE_RULES). Роутам потрібен ще cap workerDocs — у цих ролей він є.
-- Одноразово: ролі, яким сторінку пізніше заберуть у редакторі ролей, повторний прогін повернув би її.
UPDATE roles SET pages = pages || '["/contract-renewal"]'::jsonb
WHERE key IN ('onton', 'scheduler', 'office_manager', 'office_manager_profile', 'dyrektor-lodz-poznan')
  AND NOT (pages ? '/contract-renewal');

-- 07.12.2026 — автор шаблону листа з графіком: адмін з доступом по містах (регіональний директор) створює
-- власні шаблони і править/видаляє лише їх; наявні шаблони лишаються спільними (NULL). Ідемпотентно.
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;

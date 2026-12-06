-- Журнал дій веб-панелі: рядок на кожен запит до /api від залогіненого адміна
-- (services/adminActivity.ts). Тіл запитів немає — лише назви полів.
CREATE TABLE IF NOT EXISTS admin_activity (
  id serial PRIMARY KEY,
  at timestamp NOT NULL DEFAULT now(),
  admin_id integer NOT NULL,
  session_id text,
  method text NOT NULL,
  route text NOT NULL,
  path text NOT NULL,
  query jsonb,
  body_keys jsonb,
  page text,
  status integer NOT NULL,
  ms integer NOT NULL,
  req_id text
);
CREATE INDEX IF NOT EXISTS admin_activity_at_idx ON admin_activity (at);
CREATE INDEX IF NOT EXISTS admin_activity_admin_at_idx ON admin_activity (admin_id, at);

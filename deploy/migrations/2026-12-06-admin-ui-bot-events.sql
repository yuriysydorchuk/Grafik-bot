-- Дії в інтерфейсі панелі (кліки/переходи/активний час — web/src/lib/activity.ts)
-- і події бота (services/botActivity.ts). Значень полів і вільного тексту немає.
CREATE TABLE IF NOT EXISTS admin_ui_events (
  id serial PRIMARY KEY,
  at timestamp NOT NULL DEFAULT now(),
  admin_id integer NOT NULL,
  session_id text,
  tab text,
  type text NOT NULL,
  text text,
  page text,
  ms integer
);
CREATE INDEX IF NOT EXISTS admin_ui_events_at_idx ON admin_ui_events (at);
CREATE INDEX IF NOT EXISTS admin_ui_events_admin_at_idx ON admin_ui_events (admin_id, at);

CREATE TABLE IF NOT EXISTS bot_events (
  id serial PRIMARY KEY,
  at timestamp NOT NULL DEFAULT now(),
  telegram_id text NOT NULL,
  actor text NOT NULL,
  actor_id integer,
  kind text NOT NULL,
  label text,
  ms integer NOT NULL,
  ok boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS bot_events_at_idx ON bot_events (at);
CREATE INDEX IF NOT EXISTS bot_events_actor_at_idx ON bot_events (actor, actor_id, at);

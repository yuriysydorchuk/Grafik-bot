-- «Powiadomienie не потрібне» (зголошення #74, 10.12.2026): офіс знімає обовʼязок powiadomienia з людини
-- з причиною (по фірмі; company_id NULL — по всіх). Движок легальності вважає обовʼязок виконаним.
CREATE TABLE IF NOT EXISTS ua_notification_skips (
  id serial PRIMARY KEY,
  worker_id integer NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  company_id integer REFERENCES companies(id) ON DELETE CASCADE,
  reason text NOT NULL,
  admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ua_notification_skips_worker_idx ON ua_notification_skips (worker_id);

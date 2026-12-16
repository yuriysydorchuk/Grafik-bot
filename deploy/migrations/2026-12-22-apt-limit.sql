-- Ліміт агенційної праці 18 з 36 місяців (#90, рішення власника 15.12.2026).
ALTER TABLE factories ADD COLUMN IF NOT EXISTS cooperation_form text;
DO $$ BEGIN
  ALTER TABLE factories ADD CONSTRAINT factories_cooperation_form_check CHECK (cooperation_form IN ('apt', 'outsourcing'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS worker_client_since (
  id serial PRIMARY KEY,
  worker_id integer NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  factory_id integer NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
  since date NOT NULL,
  updated_by integer REFERENCES admins(id),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS worker_client_since_worker_factory_uniq ON worker_client_since (worker_id, factory_id);

-- SERWIS PLUS: фірма ES (агенція), але співпраця аутсорсингова — у ліміт не рахується. Лише поки поле порожнє.
UPDATE factories SET cooperation_form = 'outsourcing' WHERE cooperation_form IS NULL AND name ILIKE '%serwis plus%';

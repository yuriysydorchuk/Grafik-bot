-- #87 етап 1 (рішення власника 15.12.2026): видачі готівки з документом «Dowód wypłaty» — services/cashPayouts.ts.
-- Аванс, позначений виплаченим готівкою, отримує номер DW/<фірма>/<рік>/<номер>, PDF і (необовʼязково) скан підписаного.
CREATE TABLE IF NOT EXISTS cash_payouts (
  id serial PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies(id),
  year integer NOT NULL,
  seq integer NOT NULL,
  number text NOT NULL,
  worker_id integer NOT NULL REFERENCES workers(id),
  source text NOT NULL,
  advance_id integer REFERENCES advance_requests(id),
  amount real NOT NULL,
  title text NOT NULL,
  payout_date date NOT NULL,
  issued_by integer REFERENCES admins(id),
  file_path text,
  signed_path text,
  signed_at timestamp,
  signed_by integer REFERENCES admins(id),
  cancelled_at timestamp,
  cancelled_by integer REFERENCES admins(id),
  cancel_reason text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cash_payouts_company_year_seq_uniq ON cash_payouts (company_id, year, seq);
CREATE UNIQUE INDEX IF NOT EXISTS cash_payouts_advance_live_uniq ON cash_payouts (advance_id) WHERE advance_id IS NOT NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS cash_payouts_worker_idx ON cash_payouts (worker_id);

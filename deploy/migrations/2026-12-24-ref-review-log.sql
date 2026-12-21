-- #86 «До розбору» довідників: журнал привʼязок написань (вуз / адреса) до записів довідника.
-- target NULL = «лишити як є» (з розбору зникає); admin_id NULL = автопривʼязка точного збігу.
CREATE TABLE IF NOT EXISTS ref_review_log (
  id serial PRIMARY KEY,
  kind text NOT NULL,
  spelling text NOT NULL,
  sample text,
  target text,
  target_label text,
  rows integer NOT NULL DEFAULT 0,
  admin_id integer REFERENCES admins(id),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ref_review_log_kind_spelling ON ref_review_log (kind, spelling);

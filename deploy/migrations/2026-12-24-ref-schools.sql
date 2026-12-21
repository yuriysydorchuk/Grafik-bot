-- #86 крок «навчальні заклади» (21.12.2026): довідник RAD-on + привʼязка анкети до закладу.
-- Довідка студента / диплом несуть заклад у worker_documents.attrs.schoolUuid (jsonb, без колонки).
CREATE TABLE IF NOT EXISTS ref_schools (
  uuid text PRIMARY KEY,
  name text NOT NULL,
  names jsonb NOT NULL DEFAULT '[]'::jsonb,
  kind text,
  status text,
  city text,
  voivodeship text,
  search text NOT NULL DEFAULT '',
  missing_since date,
  refreshed_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE worker_questionnaires ADD COLUMN IF NOT EXISTS school_uuid text;

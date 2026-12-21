-- #86 крок «адреси» (21.12.2026): реєстр адрес PRG (місцевості / вулиці / коди), стан довідників,
-- навчання «вулиця → urząd skarbowy», нові поля адреси анкети (квартира, привʼязка до реєстру, «вручну»).
CREATE TABLE IF NOT EXISTS ref_addr_places (
  simc text PRIMARY KEY,
  name text NOT NULL,
  teryt_gmi text NOT NULL,
  gmina text NOT NULL,
  search text NOT NULL,
  points integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ref_addr_places_search_idx ON ref_addr_places (search);
CREATE INDEX IF NOT EXISTS ref_addr_places_gmi_idx ON ref_addr_places (teryt_gmi);
CREATE TABLE IF NOT EXISTS ref_addr_streets (
  simc text NOT NULL,
  ulic text NOT NULL,
  name text NOT NULL,
  codes text[] NOT NULL,
  search text NOT NULL,
  points integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS ref_addr_streets_uniq ON ref_addr_streets (simc, ulic);
CREATE TABLE IF NOT EXISTS ref_addr_codes (
  kod text NOT NULL,
  simc text NOT NULL,
  ulic text NOT NULL,
  numbers text[]
);
CREATE UNIQUE INDEX IF NOT EXISTS ref_addr_codes_uniq ON ref_addr_codes (kod, simc, ulic);
CREATE INDEX IF NOT EXISTS ref_addr_codes_simc_idx ON ref_addr_codes (simc, ulic);
-- пошук за початком поштового індексу («20-0…») — LIKE з префіксом потребує text_pattern_ops
CREATE INDEX IF NOT EXISTS ref_addr_codes_kod_prefix ON ref_addr_codes (kod text_pattern_ops);
CREATE TABLE IF NOT EXISTS ref_registry_state (
  key text PRIMARY KEY,
  refreshed_at timestamp,
  rows integer,
  error text,
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ref_tax_office_streets (
  simc text NOT NULL,
  ulic text NOT NULL,
  office text NOT NULL,
  confirmations integer NOT NULL DEFAULT 1,
  last_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ref_tax_office_streets_uniq ON ref_tax_office_streets (simc, ulic, office);
ALTER TABLE worker_questionnaires
  ADD COLUMN IF NOT EXISTS reg_lokal text,
  ADD COLUMN IF NOT EXISTS reg_simc text,
  ADD COLUMN IF NOT EXISTS reg_ulic text,
  ADD COLUMN IF NOT EXISTS reg_manual boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS zam_lokal text,
  ADD COLUMN IF NOT EXISTS zam_simc text,
  ADD COLUMN IF NOT EXISTS zam_ulic text,
  ADD COLUMN IF NOT EXISTS zam_manual boolean NOT NULL DEFAULT false;

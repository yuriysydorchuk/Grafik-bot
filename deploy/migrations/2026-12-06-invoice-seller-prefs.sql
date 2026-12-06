-- Фактури: запамʼятаний спосіб оплати постачальника (06.12.2026).
-- Кшєнгова щоразу вручну перемикала переказ/готівку на фактурах тих самих постачальників;
-- тепер вибір можна запамʼятати за NIP — нові фактури цього постачальника одразу показують
-- його як «авто». Це лише позначка сторінки фактур (у P&L/касу/банк спосіб оплати не йде).
CREATE TABLE IF NOT EXISTS invoice_seller_prefs (
  seller_nip     text PRIMARY KEY,
  payment_method text NOT NULL,
  updated_by     integer REFERENCES admins(id) ON DELETE SET NULL,
  updated_at     timestamp NOT NULL DEFAULT now()
);

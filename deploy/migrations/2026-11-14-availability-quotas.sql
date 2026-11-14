-- #39 (14.11.2026): квоти доступності — режим фабрики + запас місць; «у запас» на повну зміну в доступності.
ALTER TABLE factories ADD COLUMN IF NOT EXISTS availability_mode text NOT NULL DEFAULT 'off';
ALTER TABLE factories ADD COLUMN IF NOT EXISTS availability_extra integer NOT NULL DEFAULT 0;
ALTER TABLE availability ADD COLUMN IF NOT EXISTS waitlist boolean NOT NULL DEFAULT false;

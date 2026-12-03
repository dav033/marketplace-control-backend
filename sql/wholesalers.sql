-- Se aplica después de `schema.sql`, que crea el esquema `marketplace`. Idempotente.
BEGIN;

-- Posibles mayoristas de Venezuela. Aparte de `providers` a propósito: no se les contacta desde el
-- panel, no cuentan en el resumen y no entran en los anuncios de ciudad.
CREATE TABLE IF NOT EXISTS marketplace.wholesalers (
  wholesaler_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  city text NOT NULL,
  categories text[] NOT NULL DEFAULT '{}',
  phone text,
  website_url text,
  address text,
  maps_url text NOT NULL,
  google_type text,
  rating numeric(2,1),
  review_count integer,
  signal text NOT NULL DEFAULT 'unknown' CHECK (signal IN ('probable','unknown')),
  signal_reason text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','interested','discarded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- El despliegue aplica este archivo como `postgres`: sin cambiar el dueño, la aplicación no podría
-- leer la tabla recién creada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    ALTER TABLE marketplace.wholesalers OWNER TO marketplace_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_control') THEN
    GRANT SELECT, INSERT, UPDATE ON marketplace.wholesalers TO marketplace_control;
  END IF;
END;
$$;

COMMIT;

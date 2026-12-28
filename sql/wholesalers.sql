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

-- Solo se listan los que pueden vender globos; `segment` dice por qué.
ALTER TABLE marketplace.wholesalers
  ADD COLUMN IF NOT EXISTS segment text CHECK (segment IN ('globos','fiesta','cadena','miscelaneos','decorador'));

-- Clasifica los mayoristas guardados antes de existir la columna (regla de `balloonSegment`). Los
-- decoradores ya guardados se clasifican cuando una búsqueda los vuelve a encontrar.
UPDATE marketplace.wholesalers SET segment = CASE
    WHEN concat_ws(' | ', display_name, google_type, signal_reason) ~* '(globo|balloon)' THEN 'globos'
    WHEN concat_ws(' | ', display_name, google_type, signal_reason)
      ~* '(fiesta|\yparty|festej|pi[ñn]at|cotill[oó]n|cumplea[ñn]os|confiter|chucher|golosina)' THEN 'fiesta'
    WHEN concat_ws(' | ', display_name, google_type, signal_reason)
      ~* '((super|hiper) ?mercado|super ?mayorista|grandes almacenes|central de mayoristas)' THEN 'cadena'
    WHEN concat_ws(' | ', display_name, google_type, signal_reason)
      ~* '(miscel[aá]ne|quinca|variedad|\ybazar|papeler|\yregalos?\y|art[ií]culos para el hogar)' THEN 'miscelaneos'
  END
WHERE segment IS NULL AND signal = 'probable';

-- Veredicto de relevancia y contactos hallados. Los llena el trabajo en segundo plano; una búsqueda
-- posterior no toca `contacts`.
ALTER TABLE marketplace.wholesalers
  ADD COLUMN IF NOT EXISTS verdict text CHECK (verdict IN ('interesa','dudoso','no_interesa')),
  ADD COLUMN IF NOT EXISTS verdict_reason text,
  ADD COLUMN IF NOT EXISTS contacts jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS contacts_checked_at timestamptz,
  -- Ya se gastó una búsqueda pagada en este negocio: no se repite.
  ADD COLUMN IF NOT EXISTS contacts_paid_at timestamptz;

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

-- Se aplica después de `schema.sql`, que crea el esquema `marketplace`. Idempotente.
BEGIN;

-- Leads para la feria Spielwarenmesse (Núremberg): negocios de fiesta, juguetes y comercio en el
-- extranjero. Aparte de `providers` y `wholesalers` a propósito: solo se consultan como tabla.
CREATE TABLE IF NOT EXISTS marketplace.fair_leads (
  lead_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  country text NOT NULL,
  city text NOT NULL,
  profiles text[] NOT NULL DEFAULT '{}',
  phone text,
  website_url text,
  address text,
  maps_url text NOT NULL,
  google_type text,
  rating numeric(2,1),
  review_count integer,
  email text,
  contact_name text,
  contact_role text,
  contact_linkedin text,
  company_linkedin text,
  enriched_at timestamptz,
  enrich_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seguimiento que escribe el operador: nunca lo pisa una búsqueda ni el enriquecimiento.
ALTER TABLE marketplace.fair_leads ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    ALTER TABLE marketplace.fair_leads OWNER TO marketplace_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_control') THEN
    GRANT SELECT, INSERT, UPDATE ON marketplace.fair_leads TO marketplace_control;
  END IF;
END;
$$;

COMMIT;

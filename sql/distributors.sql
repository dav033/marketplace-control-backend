-- Se aplica después de `wholesalers.sql`. Idempotente.
BEGIN;

-- Interesados en distribuir Sempertex. Aparte de proveedores y de sus conversaciones a propósito.
CREATE TABLE IF NOT EXISTS marketplace.distributor_leads (
  lead_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wholesaler_id uuid UNIQUE REFERENCES marketplace.wholesalers(wholesaler_id) ON DELETE SET NULL,
  wa_id text UNIQUE,
  business_name text NOT NULL,
  city text NOT NULL,
  phone text,
  status text NOT NULL CHECK (status IN ('invited','asking','to_contact','declined')),
  step smallint NOT NULL DEFAULT 0,
  retries smallint NOT NULL DEFAULT 0,
  has_storefront text,
  sells_sempertex text,
  has_documents text,
  transcript jsonb NOT NULL DEFAULT '[]',
  invited_at timestamptz,
  to_contact_at timestamptz,
  form_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE marketplace.distributor_leads ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE marketplace.distributor_leads ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    ALTER TABLE marketplace.distributor_leads OWNER TO marketplace_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_control') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON marketplace.distributor_leads TO marketplace_control;
  END IF;
END;
$$;

COMMIT;

-- Contestadores automáticos y respaldo por correo.
BEGIN;
ALTER TABLE marketplace.distributor_leads
  ADD COLUMN IF NOT EXISTS auto_replies smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_status text CHECK (email_status IN ('sending','sent','failed','unknown')),
  ADD COLUMN IF NOT EXISTS email_to text,
  ADD COLUMN IF NOT EXISTS email_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_sent_at timestamptz,
  -- Falso en todo lo enviado antes de encender el respaldo: eso nunca recibe correo.
  ADD COLUMN IF NOT EXISTS email_armed boolean NOT NULL DEFAULT false;
COMMIT;

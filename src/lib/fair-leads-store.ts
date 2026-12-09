import { query } from './db';
import type { FairFinding, FairEnrichment } from './fair-leads-search';

export type FairLead = {
  lead_id: string;
  display_name: string;
  country: string;
  city: string;
  profiles: string[];
  phone: string | null;
  website_url: string | null;
  address: string | null;
  maps_url: string;
  google_type: string | null;
  rating: number | null;
  review_count: number | null;
  email: string | null;
  contact_name: string | null;
  contact_role: string | null;
  linkedin: string | null;
  linkedin_kind: 'persona' | 'empresa' | null;
  channel: string;
  enriched: boolean;
  notes: string;
};

/** El canal más directo con lo que hay: correo, luego LinkedIn, luego teléfono, luego la web. */
export function contactChannel(lead: { email: string | null; linkedin: string | null; phone: string | null; website_url: string | null }): string {
  if (lead.email) return 'Correo';
  if (lead.linkedin) return 'LinkedIn';
  if (lead.phone) return 'Teléfono';
  if (lead.website_url) return 'Formulario web';
  return 'Sin canal';
}

function siteHost(url: string | null): string | null {
  try { return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, '') : null; } catch { return null; }
}

/** Las sucursales de un mismo sitio web dentro de una tanda cuentan como un solo lead. */
export function oneLeadPerSite(findings: FairFinding[]): FairFinding[] {
  const seen = new Set<string>();
  return findings.filter(finding => {
    const host = siteHost(finding.websiteUrl);
    if (!host) return true;
    const key = `${finding.country}|${host}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Alta o actualización por ficha de Maps. Los perfiles se acumulan; lo ya enriquecido no se pisa. */
export async function saveFairLeads(all: FairFinding[]): Promise<{ added: number; updated: number }> {
  const findings = oneLeadPerSite(all);
  if (!findings.length) return { added: 0, updated: 0 };
  const result = await query<{ added: boolean }>(
    `INSERT INTO marketplace.fair_leads AS l
       (place_id, display_name, country, city, profiles, phone, website_url, address, maps_url, google_type, rating, review_count)
     SELECT "placeId", name, country, city, ARRAY(SELECT jsonb_array_elements_text(profiles)), phone, "websiteUrl",
            address, "mapsUrl", "googleType", rating, "reviewCount"
     FROM jsonb_to_recordset($1::jsonb) AS f(
       "placeId" text, name text, country text, city text, profiles jsonb, phone text, "websiteUrl" text,
       address text, "mapsUrl" text, "googleType" text, rating numeric, "reviewCount" integer)
     WHERE NOT EXISTS (
       -- Una cadena con varias sucursales es un solo lead: se queda la primera ficha de cada sitio web.
       SELECT 1 FROM marketplace.fair_leads x
       WHERE x.country = f.country AND x.place_id <> f."placeId" AND f."websiteUrl" IS NOT NULL AND x.website_url IS NOT NULL
         AND lower(regexp_replace(x.website_url, '^https?://(www\\.)?([^/?#]+).*$', '\\2'))
           = lower(regexp_replace(f."websiteUrl", '^https?://(www\\.)?([^/?#]+).*$', '\\2')))
     ON CONFLICT (place_id) DO UPDATE SET
       profiles = ARRAY(SELECT DISTINCT unnest(l.profiles || EXCLUDED.profiles) ORDER BY 1),
       phone = COALESCE(EXCLUDED.phone, l.phone),
       website_url = COALESCE(EXCLUDED.website_url, l.website_url),
       address = COALESCE(EXCLUDED.address, l.address),
       google_type = COALESCE(EXCLUDED.google_type, l.google_type),
       rating = COALESCE(EXCLUDED.rating, l.rating),
       review_count = COALESCE(EXCLUDED.review_count, l.review_count),
       updated_at = now()
     RETURNING (xmax = 0) AS added`,
    [JSON.stringify(findings)],
  );
  const added = result.rows.filter(row => row.added).length;
  return { added, updated: result.rows.length - added };
}

type Row = Omit<FairLead, 'linkedin' | 'linkedin_kind' | 'channel' | 'enriched'> & {
  contact_linkedin: string | null; company_linkedin: string | null; enriched_at: string | null;
};

export async function listFairLeads(): Promise<FairLead[]> {
  const result = await query<Row>(
    `SELECT lead_id, display_name, country, city, profiles, phone, website_url, address, maps_url, google_type,
            rating::float8 AS rating, review_count, email, contact_name, contact_role, contact_linkedin,
            company_linkedin, enriched_at, notes
     FROM marketplace.fair_leads
     ORDER BY country, city, (email IS NOT NULL) DESC, review_count DESC NULLS LAST, display_name
     LIMIT 5000`,
  );
  return result.rows.map(({ contact_linkedin, company_linkedin, enriched_at, ...row }) => {
    const linkedin = contact_linkedin ?? company_linkedin;
    return {
      ...row,
      linkedin,
      linkedin_kind: contact_linkedin ? 'persona' : company_linkedin ? 'empresa' : null,
      channel: contactChannel({ email: row.email, linkedin, phone: row.phone, website_url: row.website_url }),
      enriched: Boolean(enriched_at),
    };
  });
}

export async function setFairLeadNotes(id: string, notes: string): Promise<boolean> {
  const result = await query(`UPDATE marketplace.fair_leads SET notes = $2, updated_at = now() WHERE lead_id = $1`, [id, notes]);
  return (result.rowCount ?? 0) > 0;
}

/** Los que aún no se han enriquecido, para la siguiente tanda. */
export async function pendingFairLeads(limit: number): Promise<Array<{ id: string; name: string; city: string; country: string; websiteUrl: string | null }>> {
  const result = await query<{ lead_id: string; display_name: string; city: string; country: string; website_url: string | null }>(
    `SELECT lead_id, display_name, city, country, website_url FROM marketplace.fair_leads
     WHERE enriched_at IS NULL AND enrich_attempts < 3 ORDER BY enrich_attempts, created_at, lead_id LIMIT $1`,
    [limit],
  );
  return result.rows.map(row => ({ id: row.lead_id, name: row.display_name, city: row.city, country: row.country, websiteUrl: row.website_url }));
}

export async function countPendingFairLeads(): Promise<number> {
  const result = await query<{ n: string }>(`SELECT count(*)::text AS n FROM marketplace.fair_leads WHERE enriched_at IS NULL AND enrich_attempts < 3`);
  return Number(result.rows[0]?.n ?? 0);
}

export async function saveFairEnrichment(id: string, data: FairEnrichment): Promise<void> {
  await query(
    `UPDATE marketplace.fair_leads SET
       email = COALESCE($2, email), contact_name = COALESCE($3, contact_name), contact_role = COALESCE($4, contact_role),
       contact_linkedin = COALESCE($5, contact_linkedin), company_linkedin = COALESCE($6, company_linkedin),
       enriched_at = CASE WHEN $7 THEN now() ELSE enriched_at END, enrich_attempts = enrich_attempts + 1, updated_at = now()
     WHERE lead_id = $1`,
    [id, data.email, data.contactName, data.contactRole, data.contactLinkedin, data.companyLinkedin, data.complete],
  );
}

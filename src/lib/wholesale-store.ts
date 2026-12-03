import { query } from './db';
import type { Wholesaler, WholesalerStatus } from './contract';
import { suggestIntro } from './distributor-intro';
import type { WholesalerFinding } from './wholesale-search';

/**
 * Los mayoristas viven en su propia tabla, aparte de `providers`: no se les escribe, no cuentan en
 * el resumen ni entran en los anuncios de ciudad.
 */

/**
 * Alta o actualización por ficha de Maps. Lo que decidió el operador (`status`) y la ciudad con la
 * que apareció primero no se pisan; las categorías se acumulan.
 */
export async function saveWholesalers(findings: WholesalerFinding[]): Promise<{ added: number; updated: number }> {
  if (!findings.length) return { added: 0, updated: 0 };
  const result = await query<{ added: boolean }>(
    `INSERT INTO marketplace.wholesalers AS w
       (place_id, display_name, city, categories, phone, website_url, address, maps_url, google_type,
        rating, review_count, signal, signal_reason, segment)
     SELECT "placeId", name, city, ARRAY(SELECT jsonb_array_elements_text(categories)), phone, "websiteUrl",
            address, "mapsUrl", "googleType", rating, "reviewCount", signal, "signalReason", segment
     FROM jsonb_to_recordset($1::jsonb) AS f(
       "placeId" text, name text, city text, categories jsonb, phone text, "websiteUrl" text, address text,
       "mapsUrl" text, "googleType" text, rating numeric, "reviewCount" integer, signal text, "signalReason" text,
       segment text)
     ON CONFLICT (place_id) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       categories = ARRAY(SELECT DISTINCT unnest(w.categories || EXCLUDED.categories) ORDER BY 1),
       phone = COALESCE(EXCLUDED.phone, w.phone),
       website_url = COALESCE(EXCLUDED.website_url, w.website_url),
       address = COALESCE(EXCLUDED.address, w.address),
       google_type = COALESCE(EXCLUDED.google_type, w.google_type),
       rating = COALESCE(EXCLUDED.rating, w.rating),
       review_count = COALESCE(EXCLUDED.review_count, w.review_count),
       signal = EXCLUDED.signal,
       signal_reason = EXCLUDED.signal_reason,
       segment = EXCLUDED.segment,
       updated_at = now()
     RETURNING (xmax = 0) AS added`,
    [JSON.stringify(findings)],
  );
  const added = result.rows.filter(row => row.added).length;
  return { added, updated: result.rows.length - added };
}

export async function listWholesalers(): Promise<Wholesaler[]> {
  const result = await query<Omit<Wholesaler, 'intro'> & { segment: string }>(
    `SELECT w.segment, w.wholesaler_id, w.display_name, w.city, w.categories, w.phone, w.website_url, w.address, w.maps_url,
            w.google_type, w.rating::float8 AS rating, w.review_count, w.signal, w.signal_reason, w.status,
            CASE WHEN l.lead_id IS NULL THEN NULL ELSE jsonb_build_object(
              'status', l.status, 'invited', l.invited_at IS NOT NULL, 'has_storefront', l.has_storefront,
              'sells_sempertex', l.sells_sempertex, 'has_documents', l.has_documents, 'email', l.email) END AS lead
     FROM marketplace.wholesalers w
     LEFT JOIN marketplace.distributor_leads l ON l.wholesaler_id = w.wholesaler_id
     WHERE w.segment IS NOT NULL
     ORDER BY (l.status = 'to_contact') DESC NULLS LAST, (w.status = 'interested') DESC,
              array_position(ARRAY['globos','fiesta','cadena','miscelaneos','decorador'], w.segment),
              w.review_count DESC NULLS LAST, w.display_name
     LIMIT 3000`,
  );
  return result.rows.map(({ segment, ...row }) => ({ ...row, intro: suggestIntro({ display_name: row.display_name, segment, city: row.city }) }));
}

export async function setWholesalerStatus(id: string, status: WholesalerStatus): Promise<boolean> {
  const result = await query(
    `UPDATE marketplace.wholesalers SET status = $2, updated_at = now() WHERE wholesaler_id = $1`,
    [id, status],
  );
  return (result.rowCount ?? 0) > 0;
}

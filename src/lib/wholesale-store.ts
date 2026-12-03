import { query } from './db';
import type { Wholesaler, WholesalerStatus } from './contract';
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
  const result = await query<Wholesaler>(
    `SELECT wholesaler_id, display_name, city, categories, phone, website_url, address, maps_url,
            google_type, rating::float8 AS rating, review_count, signal, signal_reason, status
     FROM marketplace.wholesalers
     WHERE segment IS NOT NULL
     ORDER BY (status = 'interested') DESC,
              array_position(ARRAY['globos','fiesta','cadena','miscelaneos','decorador'], segment), review_count DESC NULLS LAST, display_name
     LIMIT 3000`,
  );
  return result.rows;
}

export async function setWholesalerStatus(id: string, status: WholesalerStatus): Promise<boolean> {
  const result = await query(
    `UPDATE marketplace.wholesalers SET status = $2, updated_at = now() WHERE wholesaler_id = $1`,
    [id, status],
  );
  return (result.rowCount ?? 0) > 0;
}

import { query } from './db';
import type { Wholesaler, WholesalerContact, WholesalerStatus } from './contract';
import { suggestIntro } from './distributor-intro';
import { emailSettings, fallbackState, HUMAN_REPLIED, type FallbackRow } from './distributor-email';
import type { WholesalerFinding } from './wholesale-search';
import type { Verdict } from './wholesale-relevance';
import type { Business } from './wholesale-contacts';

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
        rating, review_count, signal, signal_reason, segment, verdict, verdict_reason)
     SELECT "placeId", name, city, ARRAY(SELECT jsonb_array_elements_text(categories)), phone, "websiteUrl",
            address, "mapsUrl", "googleType", rating, "reviewCount", signal, "signalReason", segment, verdict, "verdictReason"
     FROM jsonb_to_recordset($1::jsonb) AS f(
       "placeId" text, name text, city text, categories jsonb, phone text, "websiteUrl" text, address text,
       "mapsUrl" text, "googleType" text, rating numeric, "reviewCount" integer, signal text, "signalReason" text,
       segment text, verdict text, "verdictReason" text)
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
       verdict = COALESCE(EXCLUDED.verdict, w.verdict),
       verdict_reason = COALESCE(EXCLUDED.verdict_reason, w.verdict_reason),
       updated_at = now()
     RETURNING (xmax = 0) AS added`,
    [JSON.stringify(findings)],
  );
  const added = result.rows.filter(row => row.added).length;
  return { added, updated: result.rows.length - added };
}

export async function listWholesalers(): Promise<Wholesaler[]> {
  const result = await query<Omit<Wholesaler, 'intro' | 'lead'> & { lead: (Wholesaler['lead'] & FallbackRow) | null }>(
    `SELECT w.wholesaler_id, w.display_name, w.city, w.categories, w.phone, w.website_url, w.address, w.maps_url,
            w.google_type, w.rating::float8 AS rating, w.review_count, w.signal, w.signal_reason, w.status,
            NULLIF(w.verdict, 'no_interesa') AS verdict,
            CASE WHEN w.verdict = 'no_interesa' THEN NULL ELSE w.verdict_reason END AS verdict_reason,
            w.contacts, to_char(w.contacts_checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS contacts_checked_at,
            CASE WHEN l.lead_id IS NULL THEN NULL ELSE jsonb_build_object(
              'status', l.status, 'invited', l.invited_at IS NOT NULL, 'has_storefront', l.has_storefront,
              'sells_sempertex', l.sells_sempertex, 'has_documents', l.has_documents, 'email', l.email,
              'invited_at', l.invited_at, 'is_test', l.is_test, 'human_replied', ${HUMAN_REPLIED},
              'auto_reply_seen', l.transcript @> '[{"auto": true}]'::jsonb,
              'suppressed', EXISTS (SELECT 1 FROM marketplace.whatsapp_suppressions s WHERE s.wa_id = l.wa_id),
              'email_status', l.email_status, 'email_sent_at', l.email_sent_at, 'email_to', l.email_to,
              'email_attempts', l.email_attempts, 'email_armed', l.email_armed,
              'relevant', COALESCE(w.verdict = 'interesa', false),
              'email_taken', ARRAY(SELECT o.email_to FROM marketplace.distributor_leads o
                WHERE o.lead_id <> l.lead_id AND o.email_to IS NOT NULL AND o.email_status IN ('sending','sent','unknown'))) END AS lead
     FROM marketplace.wholesalers w
     LEFT JOIN marketplace.distributor_leads l ON l.wholesaler_id = w.wholesaler_id
     -- Lo que no interesa no se lista, salvo que ya haya conversación o el operador lo marcara.
     -- Ya juzgado manda el veredicto; «segment» solo decide mientras no lo está.
     WHERE w.verdict IN ('interesa', 'dudoso') OR (w.verdict IS NULL AND w.segment IS NOT NULL)
        OR l.lead_id IS NOT NULL OR (w.verdict = 'no_interesa' AND w.status = 'interested')
     ORDER BY (l.status = 'to_contact') DESC NULLS LAST, (w.status = 'interested') DESC,
              array_position(ARRAY['globos','fiesta','cadena','miscelaneos','decorador'], w.segment),
              w.review_count DESC NULLS LAST, w.display_name
     LIMIT 3000`,
  );
  const settings = emailSettings();
  return result.rows.map(({ lead, ...row }) => ({
    ...row,
    lead: lead ? {
      status: lead.status, invited: lead.invited, has_storefront: lead.has_storefront, sells_sempertex: lead.sells_sempertex,
      has_documents: lead.has_documents, email: lead.email, human_replied: lead.human_replied,
      auto_reply_seen: lead.auto_reply_seen, email_fallback: fallbackState(lead, row.contacts, settings),
    } : null,
    intro: suggestIntro(row),
  }));
}

export async function setWholesalerStatus(id: string, status: WholesalerStatus): Promise<boolean> {
  const result = await query(
    `UPDATE marketplace.wholesalers SET status = $2, updated_at = now() WHERE wholesaler_id = $1`,
    [id, status],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function listUnjudgedWholesalers() {
  const result = await query<{ wholesaler_id: string; display_name: string; google_type: string | null; website_url: string | null }>(
    `SELECT wholesaler_id, display_name, google_type, website_url
     FROM marketplace.wholesalers WHERE verdict IS NULL ORDER BY created_at`,
  );
  return result.rows;
}

export async function saveWholesalerVerdict(id: string, verdict: Verdict, reason: string): Promise<void> {
  await query(
    `UPDATE marketplace.wholesalers SET verdict = $2, verdict_reason = $3, updated_at = now()
     WHERE wholesaler_id = $1 AND verdict IS NULL`,
    [id, verdict, reason],
  );
}

export type ContactCandidate = Business & { wholesaler_id: string; checked: boolean; contacts: WholesalerContact[] };

/** Todos los que interesan, consultados o no: las sucursales se agrupan y comparten lo ya hallado. */
export async function listContactCandidates(): Promise<ContactCandidate[]> {
  const result = await query<ContactCandidate>(
    `SELECT wholesaler_id, display_name, city, phone, website_url, address,
            contacts_checked_at IS NOT NULL AS checked, contacts
     FROM marketplace.wholesalers WHERE verdict = 'interesa' ORDER BY created_at, wholesaler_id`,
  );
  return result.rows;
}

export async function countPendingContacts(): Promise<number> {
  const result = await query<{ pending: number }>(
    `SELECT count(*)::int AS pending FROM marketplace.wholesalers WHERE verdict = 'interesa' AND contacts_checked_at IS NULL`,
  );
  return result.rows[0]?.pending ?? 0;
}

/** `complete` falso: se guarda lo gratis hallado (sin borrar lo anterior con nada) y sigue pendiente. */
export async function saveWholesalerContacts(ids: string[], contacts: WholesalerContact[], complete: boolean): Promise<void> {
  await query(
    `UPDATE marketplace.wholesalers SET
       contacts = CASE WHEN $3 OR $2::jsonb <> '[]'::jsonb THEN $2::jsonb ELSE contacts END,
       contacts_checked_at = CASE WHEN $3 THEN now() ELSE NULL END,
       updated_at = now()
     WHERE wholesaler_id = ANY($1::uuid[])`,
    [ids, JSON.stringify(contacts), complete],
  );
}

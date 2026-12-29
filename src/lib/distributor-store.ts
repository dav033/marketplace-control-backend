import type { PoolClient } from 'pg';
import { pool, query } from './db';
import type { LeadProgress, Turn } from './distributor-script';

export type Lead = LeadProgress & { lead_id: string; wa_id: string };

/** Alguien escribió y no era un contestador (alias `l`). Lo anterior a la detección no tiene marca: cuenta como persona. */
export const HUMAN_REPLIED = `EXISTS (SELECT 1 FROM jsonb_array_elements(l.transcript) e WHERE e->>'from' = 'them' AND e->>'auto' IS DISTINCT FROM 'true')`;

/** `wa.me` y la API solo sirven con un móvil venezolano (+58 4xx). */
export function venezuelanMobile(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return /^584\d{9}$/.test(digits) ? digits : null;
}

export async function findLeadByWaId(waId: string): Promise<Lead | undefined> {
  const result = await query<Lead>(
    // Una prueba solo retiene el número un día: después vuelve a atenderlo quien lo atendía.
    `SELECT lead_id, wa_id, status, step, retries FROM marketplace.distributor_leads
     WHERE wa_id = $1 AND NOT (is_test AND invited_at < now() - interval '24 hours')`,
    [waId],
  );
  return result.rows[0];
}

/** Anota el mensaje entrante. `false` si Meta lo está reintentando y ya estaba. */
export async function claimInbound(leadId: string, messageId: string, body: string, auto = false): Promise<boolean> {
  const result = await query(
    `UPDATE marketplace.distributor_leads
     SET transcript = transcript || jsonb_build_array(jsonb_build_object('id', $2::text, 'from', 'them', 'text', $3::text, 'at', now(), 'auto', $4::boolean)),
         updated_at = now()
     WHERE lead_id = $1 AND NOT transcript @> jsonb_build_array(jsonb_build_object('id', $2::text))`,
    [leadId, messageId, body.slice(0, 2000), auto],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Gasta la única respuesta a un contestador. Sin cupo devuelve `false`: dos bots no pueden hacer bucle. */
export async function claimAutoReply(leadId: string, reply: string): Promise<boolean> {
  const result = await query(
    `UPDATE marketplace.distributor_leads
     SET auto_replies = auto_replies + 1,
         transcript = transcript || jsonb_build_array(jsonb_build_object('from', 'us', 'text', $2::text, 'at', now())),
         updated_at = now()
     WHERE lead_id = $1 AND status = 'invited' AND auto_replies < 1`,
    [leadId, reply],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function applyTurn(leadId: string, turn: Turn): Promise<void> {
  await query(
    `UPDATE marketplace.distributor_leads SET
       status = $2, step = $3, retries = $4,
       has_storefront = CASE WHEN $5 = 'has_storefront' THEN $6 ELSE has_storefront END,
       sells_sempertex = CASE WHEN $5 = 'sells_sempertex' THEN $6 ELSE sells_sempertex END,
       has_documents = CASE WHEN $5 = 'has_documents' THEN $6 ELSE has_documents END,
       email = CASE WHEN $5 = 'email' THEN $6 ELSE email END,
       transcript = CASE WHEN $7::text IS NULL THEN transcript
         ELSE transcript || jsonb_build_array(jsonb_build_object('from', 'us', 'text', $7::text, 'at', now())) END,
       to_contact_at = CASE WHEN $2 = 'to_contact' THEN COALESCE(to_contact_at, now()) ELSE to_contact_at END,
       updated_at = now()
     WHERE lead_id = $1`,
    [leadId, turn.status, turn.step, turn.retries, turn.answer?.field ?? null, turn.answer?.value ?? null, turn.reply],
  );
}

/** El cierre con el enlace del formulario ya se envió; se conserva la primera fecha. */
export async function markFormSent(leadId: string): Promise<void> {
  await query('UPDATE marketplace.distributor_leads SET form_sent_at = COALESCE(form_sent_at, now()), updated_at = now() WHERE lead_id = $1', [leadId]);
}

/** Se intentó mandar este cierre y nunca se confirmó que saliera. */
export async function formPending(leadId: string, closing: string): Promise<boolean> {
  const result = await query(
    `SELECT 1 FROM marketplace.distributor_leads
     WHERE lead_id = $1 AND form_sent_at IS NULL AND transcript @> jsonb_build_array(jsonb_build_object('from', 'us', 'text', $2::text))`,
    [leadId, closing],
  );
  return result.rows.length > 0;
}

/** Marca a mano como «por contactar», para quien se habló fuera del panel. */
export async function markToContact(wholesalerId: string): Promise<boolean> {
  // Si el número ya está en otra ficha del mismo negocio, esta se guarda sin él.
  const result = await query(
    `INSERT INTO marketplace.distributor_leads AS l (wholesaler_id, wa_id, business_name, city, phone, status, to_contact_at)
     SELECT w.wholesaler_id,
            CASE WHEN d.digits ~ '^584[0-9]{9}$' AND NOT EXISTS (
              SELECT 1 FROM marketplace.distributor_leads o WHERE o.wa_id = d.digits) THEN d.digits END,
            w.display_name, w.city, w.phone, 'to_contact', now()
     FROM marketplace.wholesalers w
     CROSS JOIN LATERAL (SELECT regexp_replace(COALESCE(w.phone, ''), '[^0-9]', '', 'g') AS digits) d
     WHERE w.wholesaler_id = $1
     ON CONFLICT (wholesaler_id) DO UPDATE SET status = 'to_contact', to_contact_at = COALESCE(l.to_contact_at, now()), updated_at = now()`,
    [wholesalerId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Deshace una marca hecha a mano. Lo que tiene conversación o invitación enviada no se borra. */
export async function unmarkToContact(wholesalerId: string): Promise<boolean> {
  const result = await query(
    `DELETE FROM marketplace.distributor_leads
     WHERE wholesaler_id = $1 AND invited_at IS NULL AND transcript = '[]'::jsonb`,
    [wholesalerId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function invitationsInLastDay(): Promise<number> {
  const result = await query<{ total: number }>(
    `SELECT count(*)::int AS total FROM marketplace.distributor_leads WHERE invited_at >= now() - interval '24 hours'`,
  );
  return result.rows[0]?.total ?? 0;
}

/**
 * Cuenta y reserva en la misma transacción, de una en una: dos tandas a la vez no pasan el tope.
 * `null` si ya está lleno; `undefined` si el negocio o el número ya estaban.
 */
async function reserveWithinLimit(limit: number, insert: (client: PoolClient) => Promise<string | undefined>): Promise<string | null | undefined> {
  if (!pool) throw new Error('DATABASE_NOT_CONFIGURED');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('marketplace.distributor_invites'))`);
    const used = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM marketplace.distributor_leads WHERE invited_at >= now() - interval '24 hours'`,
    );
    const leadId = (used.rows[0]?.total ?? 0) >= limit ? null : await insert(client);
    await client.query(leadId ? 'COMMIT' : 'ROLLBACK');
    return leadId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Reserva la invitación antes de enviarla: dos clics no mandan dos mensajes. */
export async function reserveInvitation(wholesalerId: string, waId: string, message: string, limit: number): Promise<string | null | undefined> {
  return reserveWithinLimit(limit, async client => {
    const result = await client.query<{ lead_id: string }>(
      `INSERT INTO marketplace.distributor_leads (wholesaler_id, wa_id, business_name, city, phone, status, invited_at, transcript)
       SELECT wholesaler_id, $2, display_name, city, phone, 'invited', now(),
              jsonb_build_array(jsonb_build_object('from', 'us', 'text', $3::text, 'at', now()))
       FROM marketplace.wholesalers WHERE wholesaler_id = $1
       ON CONFLICT DO NOTHING RETURNING lead_id`,
      [wholesalerId, waId, message],
    );
    return result.rows[0]?.lead_id;
  });
}

/** Envío de prueba al teléfono de alguien del equipo: sin negocio detrás y repetible. */
export async function reserveTestInvitation(waId: string, business: string, city: string, message: string, limit: number): Promise<string | null | undefined> {
  return reserveWithinLimit(limit, async client => {
    // La prueba anterior suelta el número pero se queda: sigue contando en el tope y conserva lo hablado.
    await client.query('UPDATE marketplace.distributor_leads SET wa_id = NULL WHERE wa_id = $1 AND is_test', [waId]);
    const result = await client.query<{ lead_id: string }>(
      `INSERT INTO marketplace.distributor_leads (wa_id, business_name, city, status, invited_at, is_test, transcript)
       VALUES ($1, $2, $3, 'invited', now(), true, jsonb_build_array(jsonb_build_object('from', 'us', 'text', $4::text, 'at', now())))
       ON CONFLICT DO NOTHING RETURNING lead_id`,
      [waId, `PRUEBA · ${business}`, city, message],
    );
    return result.rows[0]?.lead_id;
  });
}

/** La presentación pudo llegar: la reserva se queda y queda marcada en la conversación. */
export async function markDeliveryUnknown(leadId: string): Promise<void> {
  await query(
    `UPDATE marketplace.distributor_leads SET transcript = jsonb_set(transcript, '{0,unconfirmed}', 'true'), updated_at = now() WHERE lead_id = $1`,
    [leadId],
  );
}

export async function releaseInvitation(leadId: string): Promise<void> {
  await query('DELETE FROM marketplace.distributor_leads WHERE lead_id = $1', [leadId]);
}

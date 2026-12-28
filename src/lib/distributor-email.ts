/**
 * Respaldo por correo: si nadie (una persona) contesta la presentación de WhatsApp en unas horas, se
 * manda por correo, una sola vez por negocio. Apagado mientras no se configure.
 */
import type { DistributorEmailFallback, DistributorEmailSettings, WholesalerContact } from './contract';
import { query } from './db';
import { ABOUT_URL, shortBusinessName } from './distributor-intro';
import { sendGraph } from './graph-send';
import { isMailAddress, MailError, sendSmtp, type Mail } from './smtp-send';

const env = (name: string): string => String(import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name] ?? '').trim();

const MAX_DAILY = 20;
const MAX_ATTEMPTS = 3;
const INTERVAL_MS = 5 * 60_000;

/** Con cualquier variable de Graph puesta manda Graph (incompleta = sin configurar); si no, SMTP. */
function mailer(): MailSender | null {
  const graph = ['TENANT_ID', 'CLIENT_ID', 'CLIENT_SECRET', 'MAILBOX'].map(name => env(`DISTRIBUTOR_GRAPH_${name}`));
  if (graph.some(Boolean)) {
    const [tenantId, clientId, clientSecret, mailbox] = graph;
    return tenantId && clientId && clientSecret && isMailAddress(mailbox)
      ? mail => sendGraph({ tenantId, clientId, clientSecret, mailbox }, mail) : null;
  }
  const [host, user, pass, from] = ['DISTRIBUTOR_SMTP_HOST', 'DISTRIBUTOR_SMTP_USER', 'DISTRIBUTOR_SMTP_PASS', 'DISTRIBUTOR_EMAIL_FROM'].map(env);
  if (!host || !user || !pass || !isMailAddress(from)) return null;
  const config = { host, port: Number(env('DISTRIBUTOR_SMTP_PORT') || 465), user, pass, from };
  return mail => sendSmtp(config, mail);
}

export function emailSettings(): Omit<DistributorEmailSettings, 'remaining'> {
  const hours = Number(env('DISTRIBUTOR_EMAIL_AFTER_HOURS') || 4);
  const limit = Number(env('DISTRIBUTOR_EMAIL_DAILY_LIMIT') || MAX_DAILY);
  return {
    enabled: env('DISTRIBUTOR_EMAIL_FALLBACK_ENABLED') === 'true',
    configured: mailer() !== null,
    after_hours: Number.isFinite(hours) && hours > 0 ? hours : 4,
    // Un valor ilegible cierra el envío.
    daily_limit: Number.isInteger(limit) && limit >= 0 ? Math.min(limit, MAX_DAILY) : 0,
    include_unconfirmed: env('DISTRIBUTOR_EMAIL_INCLUDE_UNCONFIRMED') === 'true',
  };
}

/** Niveles A y B son los publicados por el propio negocio; C es de terceros o sin confirmar. */
function pickEmail(contacts: WholesalerContact[], includeUnconfirmed: boolean): string | undefined {
  return contacts.find(contact => contact.kind === 'correo' && (includeUnconfirmed || contact.level !== 'C') && isMailAddress(contact.value))?.value.toLowerCase();
}

/** Lo que cuenta contra el tope y contra repetir una dirección. */
const GONE = `('sending', 'sent', 'unknown')`;

async function emailsInLastDay(): Promise<number> {
  const result = await query<{ total: number }>(
    `SELECT count(*)::int AS total FROM marketplace.distributor_leads
     WHERE email_claimed_at >= now() - interval '24 hours' AND email_status IN ${GONE}`,
  );
  return result.rows[0]?.total ?? 0;
}

export async function emailOutreach(): Promise<DistributorEmailSettings> {
  const settings = emailSettings();
  return { ...settings, remaining: Math.max(0, settings.daily_limit - await emailsInLastDay()) };
}

/** Alguien escribió y no era un contestador. Lo anterior a la detección no tiene marca: cuenta como persona. */
export const HUMAN_REPLIED = `EXISTS (SELECT 1 FROM jsonb_array_elements(l.transcript) e WHERE e->>'from' = 'them' AND e->>'auto' IS DISTINCT FROM 'true')`;

/** `email_armed`: la presentación salió con el respaldo ya encendido. Lo anterior nunca recibe correo. */
const ELIGIBLE = `l.status = 'invited' AND l.invited_at IS NOT NULL AND l.email_armed AND NOT l.is_test AND NOT ${HUMAN_REPLIED}
  AND EXISTS (SELECT 1 FROM marketplace.wholesalers v WHERE v.wholesaler_id = l.wholesaler_id AND v.verdict = 'interesa')
  AND NOT EXISTS (SELECT 1 FROM marketplace.whatsapp_suppressions s WHERE s.wa_id = l.wa_id)
  AND (l.email_status IS NULL OR (l.email_status = 'failed' AND l.email_attempts < ${MAX_ATTEMPTS} AND l.email_claimed_at < now() - interval '1 hour'))`;

export function fallbackMail(business: string): Omit<Mail, 'to'> {
  return {
    subject: 'Sempertex: distribuidores de globos en Venezuela',
    text: `Hola, equipo de ${business}:

Les escribimos hace unas horas por WhatsApp. Somos Sempertex, fabricante colombiano de globos de látex natural, presente en más de 70 países.

Buscamos empresas y emprendedores en Venezuela que quieran ser distribuidores de nuestra marca. Si les interesa, respondan este correo con el nombre y el teléfono de la persona encargada de compras.

Quiénes somos: ${ABOUT_URL}

Si no desean recibir más mensajes, respondan con la palabra BAJA y no les volveremos a escribir.

Equipo Sempertex`,
  };
}

export type MailSender = (mail: Mail) => Promise<void>;

async function sendPending(sender?: MailSender): Promise<number> {
  const settings = emailSettings();
  const send = sender ?? mailer();
  // Sin buzón no se reserva nada: todo sigue pendiente.
  if (!settings.enabled || !send) return 0;
  const due = await query<{ lead_id: string; display_name: string; city: string; contacts: WholesalerContact[] }>(
    `SELECT l.lead_id, w.display_name, w.city, w.contacts
     FROM marketplace.distributor_leads l JOIN marketplace.wholesalers w ON w.wholesaler_id = l.wholesaler_id
     WHERE ${ELIGIBLE} AND l.invited_at <= now() - make_interval(secs => $1)
     ORDER BY l.invited_at`,
    [settings.after_hours * 3600],
  );
  let sent = 0;
  for (const lead of due.rows) {
    const to = pickEmail(lead.contacts, settings.include_unconfirmed);
    if (!to) continue;
    if (await emailsInLastDay() >= settings.daily_limit) break;
    // La reserva vuelve a comprobarlo todo: entre la lista y aquí pudo contestar alguien.
    const claimed = await query(
      `UPDATE marketplace.distributor_leads l
       SET email_status = 'sending', email_to = $2, email_claimed_at = now(), email_attempts = l.email_attempts + 1
       WHERE l.lead_id = $1 AND ${ELIGIBLE}
         AND NOT EXISTS (SELECT 1 FROM marketplace.distributor_leads o
                         WHERE o.lead_id <> l.lead_id AND o.email_to = $2 AND o.email_status IN ${GONE})`,
      [lead.lead_id, to],
    );
    if (!claimed.rowCount) continue;
    try {
      await send({ to, ...fallbackMail(shortBusinessName(lead.display_name, lead.city)) });
    } catch (error) {
      const stage = error instanceof MailError ? error.stage : 'unknown';
      console.error('distributor email failed', lead.lead_id, stage, error instanceof Error ? error.message : error);
      // Fallo nuestro (buzón, red): se suelta sin gastar intento y se deja para la próxima pasada.
      await query(
        `UPDATE marketplace.distributor_leads SET email_status = $2,
           email_attempts = email_attempts - CASE WHEN $2::text IS NULL THEN 1 ELSE 0 END
         WHERE lead_id = $1`,
        [lead.lead_id, stage === 'config' ? null : stage === 'rejected' ? 'failed' : 'unknown'],
      );
      if (stage === 'config') break;
      continue;
    }
    await query(`UPDATE marketplace.distributor_leads SET email_status = 'sent', email_sent_at = now() WHERE lead_id = $1`, [lead.lead_id]);
    sent += 1;
  }
  return sent;
}

let running: Promise<number> | null = null;

/** Una pasada a la vez: así el tope diario no se rebasa. */
export function runEmailFallback(sender?: MailSender): Promise<number> {
  running ??= sendPending(sender).finally(() => { running = null; });
  return running;
}

/** La app es un solo proceso de larga vida (systemd): basta un temporizador. */
export function startEmailFallbackTimer(): void {
  const state = globalThis as typeof globalThis & { __distributorEmailTimer?: NodeJS.Timeout };
  if (state.__distributorEmailTimer || !emailSettings().enabled) return;
  const tick = () => void runEmailFallback().catch(error => console.error('distributor email run failed', error instanceof Error ? error.message : error));
  state.__distributorEmailTimer = setInterval(tick, INTERVAL_MS);
  state.__distributorEmailTimer.unref();
  tick();
}

export type FallbackRow = {
  invited_at: string | null; is_test: boolean; status: string; human_replied: boolean; suppressed: boolean;
  email_status: string | null; email_sent_at: string | null; email_to: string | null; email_attempts: number; email_taken: string[]; email_armed: boolean; relevant: boolean;
};

/** En qué está el correo de un negocio, para el panel. `null` si nunca se le envió la presentación. */
export function fallbackState(row: FallbackRow, contacts: WholesalerContact[], settings = emailSettings()): DistributorEmailFallback | null {
  if (!row.invited_at || row.is_test) return null;
  const of = (state: DistributorEmailFallback['state'], reason: DistributorEmailFallback['reason'] = null, due_at: string | null = null) =>
    ({ state, reason, due_at, sent_at: row.email_sent_at, to: row.email_to });
  if (row.email_status === 'sent') return of('sent');
  if (row.email_status === 'sending') return of('pending', 'sending');
  if (row.email_status === 'unknown') return of('not_possible', 'delivery_unknown');
  if (row.suppressed || row.status === 'declined') return of('not_needed', 'opted_out');
  if (row.human_replied || row.status !== 'invited') return of('not_needed', 'human_replied');
  if (!row.email_armed) return of('not_needed', 'before_activation');
  if (!row.relevant) return of('not_needed', 'not_relevant');
  if (row.email_status === 'failed' && row.email_attempts >= MAX_ATTEMPTS) return of('not_possible', 'send_failed');
  const to = pickEmail(contacts, settings.include_unconfirmed);
  if (!to) return of('not_possible', pickEmail(contacts, true) ? 'unconfirmed_email' : 'no_email');
  if (row.email_taken.includes(to)) return of('not_possible', 'duplicate_email');
  const due = Date.parse(row.invited_at) + settings.after_hours * 3_600_000;
  const reason = !settings.enabled ? 'disabled' : !settings.configured ? 'unconfigured'
    : Date.now() < due ? 'waiting' : row.email_status === 'failed' ? 'retrying' : 'queued';
  return of('pending', reason, new Date(due).toISOString());
}

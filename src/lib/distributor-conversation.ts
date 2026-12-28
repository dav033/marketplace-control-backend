import { INTRO_BODY, INTRO_TEMPLATE, manualBody } from './distributor-intro';
import { ASK_PURCHASING, detectAutoReply, type AutoReply } from './distributor-auto';
import { emailOutreach, emailSettings } from './distributor-email';
import { CLOSING, GOODBYE, closingMessage, distributorTurn } from './distributor-script';
import type { DistributorFollowUp, DistributorOutreach } from './contract';
import {
  applyTurn, claimAutoReply, claimInbound, invitationsInLastDay, markFormSent, releaseInvitation, reserveInvitation, reserveTestInvitation, venezuelanMobile, type Lead,
} from './distributor-store';
import { query } from './db';
import { isOptOut } from './registration-chat';
import { getTemplateInfo, isWhatsappConfigured, markAsRead, normalizeTestNumber, sendTemplate, sendText } from './whatsapp';
import { isDuplicate, isSuppressed, recordOutboundMessage, suppress } from './whatsapp-store';

const env = (name: string) => import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name];
const dailyLimit = () => Number(env('DISTRIBUTOR_DAILY_INVITE_LIMIT') || 30);

const autoReplyEnabled = () => env('DISTRIBUTOR_AUTO_REPLY_ENABLED') === 'true';

/** Qué envíos automáticos hay tras la presentación. */
export async function distributorFollowUp(): Promise<DistributorFollowUp> {
  return { auto_reply_enabled: autoReplyEnabled(), email_fallback: await emailOutreach() };
}

/** La presentación y si Meta ya deja enviarla. */
export async function distributorOutreach(): Promise<DistributorOutreach> {
  const [template, used] = await Promise.all([getTemplateInfo(INTRO_TEMPLATE), invitationsInLastDay()]);
  return { message: manualBody(), approved: Boolean(template), dailyLimit: dailyLimit(), remaining: Math.max(0, dailyLimit() - used) };
}

/** La pestaña «Conversaciones» lee `whatsapp_messages`. Si falla, el guion sigue igual. */
async function logThread(write: Promise<unknown>): Promise<void> {
  await write.catch((error) => console.error('distributor message not logged', error instanceof Error ? error.message : error));
}

/** Responde a un contacto de distribución. Nunca pasa por el agente de registro de proveedores. */
export async function replyToDistributor(lead: Lead, message: { messageId: string; text: string; fromButton?: boolean }): Promise<void> {
  const optOut = isOptOut(message.text);
  // Un botón solo lo pulsa una persona.
  const auto = optOut || message.fromButton ? null : detectAutoReply(message.text);
  if (!(await claimInbound(lead.lead_id, message.messageId, message.text, Boolean(auto)))) return;
  await logThread(isDuplicate(message.messageId, lead.wa_id, message.text));

  if (!optOut && await isSuppressed(lead.wa_id)) return;
  // Un contestador no avanza el guion ni cuenta como respuesta.
  if (auto) return answerAutoReply(lead, auto);
  const closing = closingMessage(env('DISTRIBUTOR_FORM_URL'));
  const turn = optOut
    ? { status: 'declined' as const, step: lead.step, retries: 0, reply: GOODBYE }
    : distributorTurn(lead, message.text, closing);
  if (optOut) await suppress(lead.wa_id, message.text.slice(0, 200), 'whatsapp-inbound');

  await applyTurn(lead.lead_id, turn);
  if (!turn.reply || !isWhatsappConfigured()) return;
  await markAsRead(message.messageId).catch(() => {});
  await sendText(lead.wa_id, turn.reply, { exact: true });
  // Solo cuando el enlace salió de verdad: `CLOSING` es el cierre sin formulario.
  if (turn.reply === closing && closing !== CLOSING) await logThread(markFormSent(lead.lead_id));
  await logThread(recordOutboundMessage(lead.wa_id, turn.reply));
}

/** A un menú se le pide un asesor; a un saludo, la persona de compras. A una ausencia, nada. */
async function answerAutoReply(lead: Lead, auto: AutoReply): Promise<void> {
  if (!autoReplyEnabled() || !isWhatsappConfigured() || auto.kind === 'away') return;
  const reply = auto.kind === 'menu' && auto.option ? auto.option : ASK_PURCHASING;
  if (!(await claimAutoReply(lead.lead_id, reply))) return;
  try {
    await sendText(lead.wa_id, reply, { exact: true });
  } catch (error) {
    console.error('distributor auto reply failed', error instanceof Error ? error.message : error);
    return;
  }
  await logThread(recordOutboundMessage(lead.wa_id, reply));
}

/** Audio, foto y demás: el guion no los lee, pero los mandó alguien y ya no toca el correo. */
export async function noteDistributorAttachment(lead: Lead, messageId: string): Promise<void> {
  await claimInbound(lead.lead_id, messageId, '[adjunto]');
}

export type InviteItem = { id: string; business: string };
export type InviteOutcome = { id: string; ok: boolean; error?: string };
export type InviteBatch = { ok: true; sent: number; results: InviteOutcome[]; limitReached: boolean } | { ok: false; status: number; error: string };

/**
 * Envía la presentación a los negocios que el operador revisó, como el envío de proveedores. Con
 * `testNumber`, solo sale el primero y a ese teléfono, para probar el recorrido sin tocar a nadie.
 */
export async function inviteBatch(items: InviteItem[], testNumber?: string): Promise<InviteBatch> {
  if (!isWhatsappConfigured()) return { ok: false, status: 503, error: 'WhatsApp no está configurado en el servidor.' };
  const test = testNumber ? normalizeTestNumber(testNumber) : undefined;
  if (testNumber && !test) return { ok: false, status: 400, error: 'El número de prueba no es válido.' };

  const results: InviteOutcome[] = [];
  let limitReached = false;
  for (const item of test ? items.slice(0, 1) : items) {
    if (await invitationsInLastDay() >= dailyLimit()) { limitReached = true; break; }
    const error = await inviteOne(item, test ?? undefined);
    results.push(error ? { id: item.id, ok: false, error } : { id: item.id, ok: true });
  }
  return { ok: true, sent: results.filter(result => result.ok).length, results, limitReached };
}

/** Devuelve por qué no salió, o nada si salió. */
async function inviteOne(item: InviteItem, testNumber?: string): Promise<string | undefined> {
  const found = await query<{ phone: string | null; city: string }>('SELECT phone, city FROM marketplace.wholesalers WHERE wholesaler_id = $1', [item.id]);
  const row = found.rows[0];
  if (!row) return 'Ese negocio ya no existe.';
  const waId = testNumber ?? venezuelanMobile(row.phone);
  if (!waId) return 'No tiene un móvil venezolano.';
  if (await isSuppressed(waId)) return 'Ese número pidió que no le escribamos.';
  const template = await getTemplateInfo(INTRO_TEMPLATE);
  if (!template) return 'Meta todavía no ha aprobado la plantilla.';

  const leadId = testNumber
    ? await reserveTestInvitation(waId, item.business, row.city, INTRO_BODY)
    : await reserveInvitation(item.id, waId, INTRO_BODY, emailSettings().enabled);
  if (!leadId) return 'Ese negocio o ese número ya está registrado.';
  try {
    await sendTemplate(waId, INTRO_TEMPLATE, template.language, [], { exact: Boolean(testNumber) });
  } catch (error) {
    await releaseInvitation(leadId);
    console.error('distributor invitation failed', error instanceof Error ? error.message : error);
    return 'WhatsApp no aceptó el envío.';
  }
  await logThread(recordOutboundMessage(waId, INTRO_BODY));
  return undefined;
}

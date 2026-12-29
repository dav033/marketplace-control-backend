import { INTRO_BODY, INTRO_TEMPLATE, manualBody } from './distributor-intro';
import { ASK_PURCHASING, detectAutoReply, type AutoReply } from './distributor-auto';
import { CLOSING, OPT_OUT_BYE, TEXT_ONLY, closingMessage, distributorTurn, parseYesNo } from './distributor-script';
import type { DistributorFollowUp, DistributorOutreach } from './contract';
import {
  applyTurn, claimAutoReply, claimInbound, invitationsInLastDay, markDeliveryUnknown, markFormSent, releaseInvitation, reserveInvitation, reserveTestInvitation, venezuelanMobile, type Lead,
} from './distributor-store';
import { query } from './db';
import { isOptOut } from './registration-chat';
import { getTemplateInfo, isWhatsappConfigured, markAsRead, normalizeTestNumber, sendTemplate, sendText } from './whatsapp';
import { isDuplicate, isSuppressed, recordOutboundMessage, suppress } from './whatsapp-store';

const env = (name: string) => import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name];
const dailyLimit = () => Number(env('DISTRIBUTOR_DAILY_INVITE_LIMIT') || 30);

const autoReplyEnabled = () => env('DISTRIBUTOR_AUTO_REPLY_ENABLED') === 'true';

/** Cortesías que rodean una baja sin cambiarla. */
const COURTESY = /\b(hola|buen(as|os)( (dias|tardes|noches))?|por favor|porfavor|porfa|muchas gracias|gracias|les pido( que)?|les agradezco( que)?)\b/g;
/** La frase entera pide que no nos contacten; como mucho dice por dónde. Ni terceros ni formatos. */
const STOP_CONTACT = /^(no )?no (me |nos )?(escriban|escribas|escriba|contacten|contactes|contacte|(manden|mandes|mande|envien|envies|envie) (mas )?(mensajes|informacion|publicidad|nada)|(quiero|queremos|deseo|deseamos) (recibir )?(mas )?(mensajes|publicidad))( mas)?( por (whatsapp|aqui|este (medio|numero|chat))| a este numero| de (ustedes|sempertex))?( mas)?$/;

/** La baja en esta captación: lo de `isOptOut`, o una frase que solo pide no ser contactado. */
function asksToStop(text: string): boolean {
  if (isOptOut(text)) return true;
  // Un menú o un contestador puede ofrecer «BAJA» como opción: ahí vale solo lo de `isOptOut`.
  const auto = detectAutoReply(text);
  if (/(^|\s)\d\s*[.)\-]\s*\p{L}/u.test(text) || (auto && !('welcome' in auto))) return false;
  return text.split(/[.!?;\n]+/).some(sentence => {
    const plain = sentence.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').replace(COURTESY, ' ').replace(/\s+/g, ' ').trim();
    return isOptOut(plain) || STOP_CONTACT.test(plain);
  });
}

/** Qué envíos automáticos hay tras la presentación. */
export function distributorFollowUp(): DistributorFollowUp {
  return { auto_reply_enabled: autoReplyEnabled() };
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
  const optOut = asksToStop(message.text);
  // Un botón solo lo pulsa una persona.
  // En una pregunta, un sí o un no corto es la respuesta, aunque suene a aviso de ausencia.
  const answering = lead.status === 'asking' && parseYesNo(message.text) !== null;
  const auto = optOut || message.fromButton || answering ? null : detectAutoReply(message.text);
  if (!(await claimInbound(lead.lead_id, message.messageId, message.text, Boolean(auto)))) return;
  await logThread(isDuplicate(message.messageId, lead.wa_id, message.text));

  if (!optOut && await isSuppressed(lead.wa_id)) return;
  // Un contestador no avanza el guion ni cuenta como respuesta. Con la respuesta a bots apagada se le
  // contesta como antes, por si el detector se equivocó y era una persona.
  if (auto && (autoReplyEnabled() || lead.status === 'invited')) return answerAutoReply(lead, auto);
  // Cerrado el guion, a un contestador no se le reenvía ni se le explica nada.
  if (auto && lead.status === 'to_contact') return;
  const closing = closingMessage(env('DISTRIBUTOR_FORM_URL'));
  // Solo se despide a quien queda bloqueado ahora: una segunda «BAJA» no recibe otra respuesta.
  const newlyOut = optOut && await suppress(lead.wa_id, message.text.slice(0, 200), 'whatsapp-inbound');
  const turn = optOut
    ? { status: 'declined' as const, step: lead.step, retries: 0, reply: newlyOut ? OPT_OUT_BYE : null }
    : distributorTurn(lead, message.text, closing);

  await applyTurn(lead.lead_id, turn);
  if (!turn.reply || !isWhatsappConfigured()) return;
  await markAsRead(message.messageId).catch(() => {});
  // El cierre que seguro no salió se reintenta ya; si no se sabe, no se repite (pueden pedir el enlace).
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sendText(lead.wa_id, turn.reply, { exact: true });
      break;
    } catch (error) {
      if (turn.reply !== closing || attempt >= 3 || !definitelyNotSent(error)) throw error;
    }
  }
  // Solo cuando el enlace salió de verdad: `CLOSING` es el cierre sin formulario.
  if (turn.reply === closing && closing !== CLOSING) await logThread(markFormSent(lead.lead_id));
  await logThread(recordOutboundMessage(lead.wa_id, turn.reply));
}

/**
 * A un menú se le pide un asesor; a un saludo, la persona de compras. A una ausencia, nada. Apagado,
 * sale la aclaración del guion (nunca una despedida: un bot no rechaza). En ambos casos una sola vez, sin gastar la aclaración de la persona.
 */
async function answerAutoReply(lead: Lead, auto: AutoReply): Promise<void> {
  if (!isWhatsappConfigured()) return;
  const reply = !autoReplyEnabled() ? distributorTurn(lead, '').reply
    : auto.kind === 'away' ? null : auto.kind === 'menu' && auto.option ? auto.option : ASK_PURCHASING;
  if (!reply || !(await claimAutoReply(lead.lead_id, reply))) return;
  try {
    await sendText(lead.wa_id, reply, { exact: true });
  } catch (error) {
    console.error('distributor auto reply failed', error instanceof Error ? error.message : error);
    return;
  }
  await logThread(recordOutboundMessage(lead.wa_id, reply));
}

/** Audio, foto y demás: el guion no los lee, pero los mandó alguien y ya no toca el correo. */
export async function noteDistributorAttachment(lead: Lead, messageId: string, reaction = false): Promise<void> {
  if (!(await claimInbound(lead.lead_id, messageId, '[adjunto]'))) return;
  // Solo a mitad de las preguntas, donde esperan respuesta; una vez por pregunta, aunque manden varias fotos.
  const key = `${lead.lead_id}:${lead.step}`;
  if (reaction || lead.status !== 'asking' || toldTextOnly.has(key) || !isWhatsappConfigured()) return;
  toldTextOnly.add(key);
  if (await isSuppressed(lead.wa_id)) return;
  await sendText(lead.wa_id, TEXT_ONLY, { exact: true });
  await logThread(recordOutboundMessage(lead.wa_id, TEXT_ONLY));
}
const toldTextOnly = new Set<string>();

export type InviteItem = { id: string; business: string; phone?: string };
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
    if (error === LIMIT) { limitReached = true; break; }
    results.push(error ? { id: item.id, ok: false, error } : { id: item.id, ok: true });
  }
  return { ok: true, sent: results.filter(result => result.ok).length, results, limitReached };
}

const LIMIT = 'Se alcanzó el tope diario.';

/** Meta lo rechazó o ni se intentó. Con un corte, una demora o un 5xx no se sabe si lo aceptó. */
function definitelyNotSent(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error.cause as { code?: string } | undefined)?.code ?? '';
  return /^WHATSAPP_(REQUEST_4\d\d|NOT_CONFIGURED)$/.test(error.message) || ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
}

/** Devuelve por qué no salió, o nada si salió. */
async function inviteOne(item: InviteItem, testNumber?: string): Promise<string | undefined> {
  const found = await query<{ phone: string | null; city: string }>('SELECT phone, city FROM marketplace.wholesalers WHERE wholesaler_id = $1', [item.id]);
  const row = found.rows[0];
  if (!row) return 'Ese negocio ya no existe.';
  // El panel manda el teléfono que mostró: si la ficha cambió, no se escribe a otro número a ciegas.
  if (item.phone !== undefined && item.phone.trim() !== (row.phone ?? '').trim()) {
    return 'El teléfono cambió desde que se cargó la lista. Recarga la página y revísalo.';
  }
  const waId = testNumber ?? venezuelanMobile(row.phone);
  if (!waId) return 'No tiene un móvil venezolano.';
  if (await isSuppressed(waId)) return 'Ese número pidió que no le escribamos.';
  const template = await getTemplateInfo(INTRO_TEMPLATE);
  if (!template) return 'Meta todavía no ha aprobado la plantilla.';

  const leadId = testNumber
    ? await reserveTestInvitation(waId, item.business, row.city, INTRO_BODY, dailyLimit())
    : await reserveInvitation(item.id, waId, INTRO_BODY, dailyLimit());
  if (leadId === null) return LIMIT;
  if (!leadId) return 'Ese negocio o ese número ya está registrado.';
  try {
    await sendTemplate(waId, INTRO_TEMPLATE, template.language, [], { exact: Boolean(testNumber) });
  } catch (error) {
    console.error('distributor invitation failed', error instanceof Error ? error.message : error);
    if (definitelyNotSent(error)) {
      await releaseInvitation(leadId);
      return 'WhatsApp no aceptó el envío.';
    }
    await markDeliveryUnknown(leadId);
    return 'No se sabe si WhatsApp lo entregó: queda registrado y no se reenvía.';
  }
  await logThread(recordOutboundMessage(waId, INTRO_BODY));
  return undefined;
}

import { INTROS, introParameters, manualBody, type IntroKind, type IntroValues } from './distributor-intro';
import { GOODBYE, distributorTurn } from './distributor-script';
import type { DistributorOutreach } from './contract';
import {
  applyTurn, claimInbound, invitationsInLastDay, releaseInvitation, reserveInvitation, reserveTestInvitation, venezuelanMobile, type Lead,
} from './distributor-store';
import { query } from './db';
import { isOptOut } from './registration-chat';
import { fillTemplate, getTemplateInfo, isWhatsappConfigured, markAsRead, normalizeTestNumber, sendTemplate, sendText } from './whatsapp';
import { isDuplicate, isSuppressed, recordOutboundMessage, suppress } from './whatsapp-store';

const env = (name: string) => import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name];
const dailyLimit = () => Number(env('DISTRIBUTOR_DAILY_INVITE_LIMIT') || 30);

/** Las dos presentaciones y si Meta ya deja enviarlas. */
export async function distributorOutreach(): Promise<DistributorOutreach> {
  const intro = async (kind: IntroKind) => ({ message: manualBody(kind), approved: Boolean(await getTemplateInfo(INTROS[kind].template)) });
  const [tienda, distribuidor, used] = await Promise.all([intro('tienda'), intro('distribuidor'), invitationsInLastDay()]);
  return { tienda, distribuidor, dailyLimit: dailyLimit(), remaining: Math.max(0, dailyLimit() - used) };
}

/** La pestaña «Conversaciones» lee `whatsapp_messages`. Si falla, el guion sigue igual. */
async function logThread(write: Promise<unknown>): Promise<void> {
  await write.catch((error) => console.error('distributor message not logged', error instanceof Error ? error.message : error));
}

/** Responde a un contacto de distribución. Nunca pasa por el agente de registro de proveedores. */
export async function replyToDistributor(lead: Lead, message: { messageId: string; text: string }): Promise<void> {
  if (!(await claimInbound(lead.lead_id, message.messageId, message.text))) return;
  await logThread(isDuplicate(message.messageId, lead.wa_id, message.text));

  const optOut = isOptOut(message.text);
  if (!optOut && await isSuppressed(lead.wa_id)) return;
  const turn = optOut
    ? { status: 'declined' as const, step: lead.step, retries: 0, reply: GOODBYE }
    : distributorTurn(lead, message.text);
  if (optOut) await suppress(lead.wa_id, message.text.slice(0, 200), 'whatsapp-inbound');

  await applyTurn(lead.lead_id, turn);
  if (!turn.reply || !isWhatsappConfigured()) return;
  await markAsRead(message.messageId).catch(() => {});
  await sendText(lead.wa_id, turn.reply, { exact: true });
  await logThread(recordOutboundMessage(lead.wa_id, turn.reply));
}

export type InviteItem = { id: string; kind: IntroKind; business: string; detail: string };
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
  const template = await getTemplateInfo(INTROS[item.kind].template);
  if (!template) return 'Meta todavía no ha aprobado la plantilla.';

  const parameters = introParameters(item.kind, { business: item.business, detail: item.detail, city: row.city });
  const message = fillTemplate(INTROS[item.kind].body, parameters);
  const leadId = testNumber
    ? await reserveTestInvitation(waId, item.business, row.city, message)
    : await reserveInvitation(item.id, waId, message);
  if (!leadId) return 'Ese negocio o ese número ya está registrado.';
  try {
    await sendTemplate(waId, INTROS[item.kind].template, template.language, parameters, { exact: Boolean(testNumber) });
  } catch (error) {
    await releaseInvitation(leadId);
    console.error('distributor invitation failed', error instanceof Error ? error.message : error);
    return 'WhatsApp no aceptó el envío.';
  }
  await logThread(recordOutboundMessage(waId, message));
  return undefined;
}

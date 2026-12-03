import { INTROS, introParameters, manualBody, type IntroKind, type IntroValues } from './distributor-intro';
import { GOODBYE, distributorTurn } from './distributor-script';
import type { DistributorOutreach } from './contract';
import {
  applyTurn, claimInbound, invitationsInLastDay, releaseInvitation, reserveInvitation, venezuelanMobile, type Lead,
} from './distributor-store';
import { query } from './db';
import { isOptOut } from './registration-chat';
import { fillTemplate, getTemplateInfo, isWhatsappConfigured, markAsRead, sendTemplate, sendText } from './whatsapp';
import { isSuppressed, suppress } from './whatsapp-store';

const env = (name: string) => import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name];
const dailyLimit = () => Number(env('DISTRIBUTOR_DAILY_INVITE_LIMIT') || 20);

/** Las dos presentaciones y si Meta ya deja enviarlas. */
export async function distributorOutreach(): Promise<DistributorOutreach> {
  const intro = async (kind: IntroKind) => ({ message: manualBody(kind), approved: Boolean(await getTemplateInfo(INTROS[kind].template)) });
  const [tienda, distribuidor] = await Promise.all([intro('tienda'), intro('distribuidor')]);
  return { tienda, distribuidor };
}

/** Responde a un contacto de distribución. Nunca pasa por el agente de registro de proveedores. */
export async function replyToDistributor(lead: Lead, message: { messageId: string; text: string }): Promise<void> {
  if (!(await claimInbound(lead.lead_id, message.messageId, message.text))) return;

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
}

export type InviteResult = { ok: true } | { ok: false; status: number; error: string };

/** Envía la plantilla de presentación a un negocio, uno a uno y por decisión del operador. */
export async function inviteWholesaler(wholesalerId: string, kind: IntroKind, values: IntroValues): Promise<InviteResult> {
  const fail = (status: number, error: string): InviteResult => ({ ok: false, status, error });
  if (!isWhatsappConfigured()) return fail(503, 'WhatsApp no está configurado en el servidor.');

  const found = await query<{ phone: string | null }>('SELECT phone FROM marketplace.wholesalers WHERE wholesaler_id = $1', [wholesalerId]);
  if (!found.rows[0]) return fail(404, 'Ese negocio ya no existe.');
  const waId = venezuelanMobile(found.rows[0].phone);
  if (!waId) return fail(400, 'Ese negocio no tiene un móvil venezolano.');
  if (await isSuppressed(waId)) return fail(409, 'Ese número pidió que no le escribamos.');

  const template = await getTemplateInfo(INTROS[kind].template);
  if (!template) return fail(409, 'Meta todavía no ha aprobado la plantilla.');
  if (await invitationsInLastDay() >= dailyLimit()) return fail(429, `Ya se enviaron ${dailyLimit()} presentaciones en las últimas 24 horas.`);

  const parameters = introParameters(values);
  const leadId = await reserveInvitation(wholesalerId, waId, fillTemplate(INTROS[kind].body, parameters));
  if (!leadId) return fail(409, 'Ese negocio o ese número ya está registrado.');
  try {
    await sendTemplate(waId, INTROS[kind].template, template.language, parameters);
  } catch (error) {
    await releaseInvitation(leadId);
    console.error('distributor invitation failed', error instanceof Error ? error.message : error);
    return fail(502, 'WhatsApp no aceptó el envío.');
  }
  return { ok: true };
}

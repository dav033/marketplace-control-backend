import { isMailAddress, MailError, type Mail } from './smtp-send';

/**
 * Envío desde un buzón de Microsoft 365 por Graph con credenciales de aplicación (permiso `Mail.Send`).
 * Los errores solo llevan el estado y el código: nunca el token, el secreto ni la respuesta entera.
 */

export type GraphConfig = { tenantId: string; clientId: string; clientSecret: string; mailbox: string; timeoutMs?: number };

/** Ni llegó a conectar: seguro que no salió. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

const reason = (error: unknown) => error instanceof Error ? (error.cause as { code?: string } | undefined)?.code ?? error.name : 'error';

async function accessToken(config: GraphConfig): Promise<string> {
  try {
    const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeoutMs ?? 20_000),
    });
    const body = await response.json().catch(() => null) as { access_token?: unknown; error?: unknown } | null;
    if (response.ok && typeof body?.access_token === 'string') return body.access_token;
    throw new MailError('config', `token de Microsoft: ${response.status} ${String(body?.error ?? '')}`.trim());
  } catch (error) {
    throw error instanceof MailError ? error : new MailError('config', `token de Microsoft: ${reason(error)}`);
  }
}

export async function sendGraph(config: GraphConfig, mail: Mail): Promise<void> {
  if (!isMailAddress(mail.to)) throw new MailError('rejected', 'destinatario no válido');
  const token = await accessToken(config);
  let response: Response;
  try {
    response = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(config.mailbox)}/sendMail`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: { subject: mail.subject, body: { contentType: 'Text', content: mail.text }, toRecipients: [{ emailAddress: { address: mail.to } }] },
        saveToSentItems: true,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeoutMs ?? 20_000),
    });
  } catch (error) {
    const code = reason(error);
    throw new MailError(NOT_CONNECTED.has(code) ? 'config' : 'unknown', `Graph: ${code}`);
  }
  if (response.status === 202) return;
  const body = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
  const detail = `Graph: ${response.status} ${String(body?.error?.code ?? '')}`.trim();
  // Permisos, buzón o límite de ritmo valen para todos los correos: se para la pasada sin gastar intentos.
  if ([401, 403, 404, 429].includes(response.status)) throw new MailError('config', detail);
  // Otro 4xx es un rechazo de este correo; con 5xx o una respuesta rara no se sabe si salió.
  throw new MailError(response.status >= 400 && response.status < 500 ? 'rejected' : 'unknown', detail);
}

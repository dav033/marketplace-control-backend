import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { connect } from 'node:tls';

/** Envío mínimo por SMTP con TLS implícito (puerto 465), sirve con cualquier buzón. */

export type Mail = { to: string; subject: string; text: string };
export type SmtpConfig = { host: string; port: number; user: string; pass: string; from: string; timeoutMs?: number };

/**
 * `config`: no salió por el servidor o las credenciales. `rejected`: el servidor rechazó este correo.
 * `unknown`: se entregó el contenido y no hubo respuesta, así que no se puede reenviar.
 */
export class MailError extends Error {
  readonly stage: 'config' | 'rejected' | 'unknown';
  constructor(stage: 'config' | 'rejected' | 'unknown', message: string) {
    super(message);
    this.stage = stage;
  }
}

export const isMailAddress = (value: string) => /^[^\s<>(),;:"\\@]+@[^\s<>(),;:"\\@]+\.[a-z]{2,}$/i.test(value);

const base64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');

function message(config: SmtpConfig, mail: Mail): string {
  const domain = config.from.split('@')[1];
  return [
    `From: Sempertex <${config.from}>`,
    `To: <${mail.to}>`,
    `Subject: =?UTF-8?B?${base64(mail.subject)}?=`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    `List-Unsubscribe: <mailto:${config.from}?subject=BAJA>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(base64(mail.text).match(/.{1,76}/g) ?? []),
    '.',
  ].join('\r\n');
}

export async function sendSmtp(config: SmtpConfig, mail: Mail): Promise<void> {
  if (!isMailAddress(config.from)) throw new MailError('config', 'remitente no válido');
  if (!isMailAddress(mail.to)) throw new MailError('rejected', 'destinatario no válido');
  const socket = connect({ host: config.host, port: config.port, servername: isIP(config.host) ? undefined : config.host });
  socket.setTimeout(config.timeoutMs ?? 20_000, () => socket.destroy(new Error('tiempo agotado')));
  socket.setEncoding('utf8');
  let buffer = '';
  let failure: Error | undefined;
  let wake = () => {};
  socket.on('data', chunk => { buffer += chunk; wake(); });
  socket.on('error', error => { failure = error; wake(); });
  socket.on('close', () => { failure ??= new Error('conexión cerrada'); wake(); });

  /** La respuesta termina en la línea «250 …»; las intermedias llevan guion. */
  async function reply(): Promise<number> {
    for (;;) {
      const end = /^(\d{3})(?: [^\n]*)?\r?\n/m.exec(buffer);
      if (end) {
        buffer = buffer.slice(end.index + end[0].length);
        return Number(end[1]);
      }
      if (failure) throw failure;
      await new Promise<void>(resolve => { wake = resolve; });
    }
  }

  let delivering = false;
  async function step(command: string | null, expected: number, stage: 'config' | 'rejected') {
    if (command !== null) socket.write(`${command}\r\n`);
    const code = await reply();
    if (Math.floor(code / 100) !== Math.floor(expected / 100)) throw new MailError(stage, `SMTP ${code}`);
  }

  try {
    await step(null, 220, 'config');
    await step(`EHLO ${config.from.split('@')[1]}`, 250, 'config');
    await step(`AUTH PLAIN ${base64(`\0${config.user}\0${config.pass}`)}`, 235, 'config');
    await step(`MAIL FROM:<${config.from}>`, 250, 'config');
    await step(`RCPT TO:<${mail.to}>`, 250, 'rejected');
    await step('DATA', 354, 'rejected');
    delivering = true;
    await step(message(config, mail), 250, 'rejected');
    socket.write('QUIT\r\n');
  } catch (error) {
    if (error instanceof MailError) throw error;
    throw new MailError(delivering ? 'unknown' : 'config', error instanceof Error ? error.message : 'error SMTP');
  } finally {
    socket.end();
  }
}

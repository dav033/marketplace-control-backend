/**
 * Guion para captar distribuidores Sempertex en Venezuela: presentación, tres preguntas de sondeo,
 * correo y cierre en «por contactar». El formulario todavía no existe; se enviará cuando se tenga.
 *
 * Es determinista a propósito: son preguntas de sí o no, y así nada se promete ni se inventa.
 */

export const ABOUT_URL = 'https://sempertex.com/pages/nuestra-empresa';

const INTRO = `🎈 *Una marca global llega a Venezuela*

Hola, somos Sempertex SAS de Colombia, la única empresa fabricante de globos de látex natural en Colombia, con presencia en más de 70 países. Nos hemos consolidado como una de las marcas más reconocidas del mundo en decoración y celebración, gracias a nuestra innovación, calidad certificada y amplio portafolio de productos.

💜 Hoy queremos conectar con empresas y emprendedores venezolanos que busquen un aliado estratégico para hacer crecer su negocio y ser DISTRIBUIDORES de una marca líder a nivel nacional e internacional.

📩 Nos encantaría conocerte y contarte cómo podemos crecer juntos.

¿Nos permite continuar por este medio con la información?`;

/** La plantilla tal como se registra en Meta. */
export const DISTRIBUTOR_TEMPLATE = {
  name: 'sempertex_distribuidor_venezuela',
  language: 'es',
  category: 'MARKETING',
  components: [
    { type: 'BODY', text: INTRO },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Sí, continuar' },
        { type: 'QUICK_REPLY', text: 'No, gracias' },
        { type: 'URL', text: 'Quiénes somos', url: ABOUT_URL },
      ],
    },
  ],
} as const;

/** El mismo mensaje para escribirlo a mano desde WhatsApp, con el enlace en el texto. */
export const MANUAL_INTRO = `${INTRO}\n\nQuiénes somos: ${ABOUT_URL}`;

export const QUESTIONS = [
  { field: 'has_storefront', text: '¿Tiene un negocio abierto al público? (Sí / No)' },
  { field: 'sells_sempertex', text: '¿Actualmente vende en su negocio la marca Sempertex? (Sí / No)' },
  { field: 'has_documents', text: '¿Cuenta con estos documentos? (Sí / No)\n✔️ RIF\n✔️ Acta Constitutiva / Última Asamblea de accionistas\n✔️ Cédula de Identidad (C.I.)' },
] as const;

export type AnswerField = (typeof QUESTIONS)[number]['field'] | 'email';

export const ASK_EMAIL = 'Para terminar, ¿nos comparte su correo electrónico?';
const ASK_EMAIL_AGAIN = 'No logramos leer el correo. ¿Nos lo escribe completo, por favor? (por ejemplo, nombre@empresa.com)';
export const EMAIL_SAVED = 'Gracias, guardamos su correo.';
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i;

export function findEmail(text: string): string | null {
  return EMAIL.exec(text)?.[0].toLowerCase() ?? null;
}

export const CLOSING = '¡Gracias! 🎈 Registramos su interés en ser distribuidor Sempertex. Le enviaremos el formulario apenas esté disponible y un asesor le contactará.';
export const GOODBYE = 'Entendido, gracias por su tiempo. Si más adelante le interesa ser distribuidor Sempertex, puede escribirnos por aquí.';
const ABOUT = `Con gusto. Puede conocernos aquí: ${ABOUT_URL}\n\n¿Nos permite continuar por este medio con la información? (Sí / No)`;

export type LeadStatus = 'invited' | 'asking' | 'to_contact' | 'declined';

export type LeadProgress = { status: LeadStatus; step: number; retries: number };

export type Turn = LeadProgress & { reply: string | null; answer?: { field: AnswerField; value: string } };

const YES = /^(si+|claro|dale|ok|okay|correcto|afirmativo|continuar|listo|por supuesto|de acuerdo|me interesa)(?![a-z])/;
const NO = /^(no|negativo)(?![a-z])/;

/** Solo respuestas cortas: la contestación automática de un negocio no cuenta como un sí. */
export function parseYesNo(text: string): 'si' | 'no' | null {
  if (/^\s*👍/u.test(text)) return 'si';
  const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain || plain.split(' ').length > 6) return null;
  if (NO.test(plain)) return 'no';
  return YES.test(plain) ? 'si' : null;
}

/** Qué se contesta y en qué queda el contacto. `reply: null` es no contestar. */
export function distributorTurn(lead: LeadProgress, text: string): Turn {
  const answer = parseYesNo(text);
  const silent: Turn = { status: lead.status, step: lead.step, retries: lead.retries, reply: null };

  // Ya está en manos de un asesor: no se le responde en automático, salvo que mande su correo.
  if (lead.status === 'to_contact') {
    const email = findEmail(text);
    return email ? { ...silent, reply: EMAIL_SAVED, answer: { field: 'email', value: email } } : silent;
  }

  if (lead.status !== 'asking') {
    if (answer === 'si') return { status: 'asking', step: 0, retries: 0, reply: QUESTIONS[0].text };
    if (lead.status === 'declined') return silent;
    if (answer === 'no') return { status: 'declined', step: 0, retries: 0, reply: GOODBYE };
    // Una sola aclaración: insistir ante un contestador automático acabaría en bucle.
    return lead.retries ? silent : { status: 'invited', step: 0, retries: 1, reply: ABOUT };
  }

  const question = QUESTIONS[lead.step];
  // Pasadas las preguntas queda el correo.
  if (!question) return emailTurn(lead, text);
  if (!answer && !lead.retries) return { ...silent, retries: 1, reply: `Para continuar, responda Sí o No, por favor.\n\n${question.text}` };

  // A la segunda respuesta libre se guarda tal cual y se sigue: la lee el asesor.
  const value = answer ?? text.trim().slice(0, 200);
  return {
    status: 'asking',
    step: lead.step + 1,
    retries: 0,
    reply: QUESTIONS[lead.step + 1]?.text ?? ASK_EMAIL,
    answer: { field: question.field, value },
  };
}

/** Se pide dos veces como mucho: sin correo, el asesor sigue teniendo su WhatsApp. */
function emailTurn(lead: LeadProgress, text: string): Turn {
  const email = findEmail(text);
  const done: Turn = { status: 'to_contact', step: lead.step, retries: 0, reply: CLOSING };
  if (email) return { ...done, answer: { field: 'email', value: email } };
  if (!lead.retries && parseYesNo(text) !== 'no') return { status: 'asking', step: lead.step, retries: 1, reply: ASK_EMAIL_AGAIN };
  return done;
}

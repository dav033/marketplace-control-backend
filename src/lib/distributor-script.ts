import { ABOUT_URL } from './distributor-intro.ts';

/**
 * Qué se contesta después de la presentación (`distributor-intro.ts`): tres preguntas de sondeo,
 * correo y cierre en «por contactar». El cierre lleva el formulario si `DISTRIBUTOR_FORM_URL` está configurado.
 *
 * Es determinista a propósito: son preguntas de sí o no, y así nada se promete ni se inventa.
 */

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

/** Con un enlace https el cierre lleva el formulario; sin él (o si no lo es), queda `CLOSING`. */
export function closingMessage(formUrl?: string): string {
  const url = formUrl?.trim() ?? '';
  if (/\s/.test(url) || !URL.canParse(url) || new URL(url).protocol !== 'https:') return CLOSING;
  return `📋 ¡Gracias! Si te interesa conocer las oportunidades de ser distribuidor Sempertex, te invitamos a diligenciar el siguiente formulario y un asesor te contactará:\n\n🔗 Quiero ser distribuidor: ${url}`;
}

/** A quien pide la baja no se le invita a escribir: ya no se le contesta. */
export const OPT_OUT_BYE = 'Listo, no le volveremos a escribir. Gracias por su tiempo.';
export const TEXT_ONLY = 'Por este medio solo podemos leer mensajes escritos. ¿Nos responde por texto, por favor?';
export const GOODBYE = 'Entendido, gracias por su tiempo. Si más adelante le interesa ser distribuidor Sempertex, puede escribirnos por aquí.';
const CONTINUE = '¿Nos permite continuar por este medio con la información? (Sí / No)';
const ABOUT = `Con gusto. Puede conocernos aquí: ${ABOUT_URL}\n\n${CONTINUE}`;

export type LeadStatus = 'invited' | 'asking' | 'to_contact' | 'declined';

export type LeadProgress = { status: LeadStatus; step: number; retries: number };

export type Turn = LeadProgress & { reply: string | null; answer?: { field: AnswerField; value: string } };

const YES = /^(si+|sip|sisi|claro|dale|ok|okay|correcto|afirmativo|continuar|listo|por supuesto|de acuerdo|me interesa)(?![a-z])/;
const NO = /^(no|nop|negativo|(aun|todavia) no)(?![a-z])/;
/** «Ahora no» ante la presentación es un no; en una pregunta puede ser la respuesta y se trata allí. */
const LATER = /^((hola|buen(as|os)( (dias|tardes|noches))?) )?((por ahora|por el momento|de momento|ahora|ahorita) no|no (por ahora|por el momento|ahora|ahorita))(?![a-z])(?! (estamos|nos encontramos|podemos))/;
/** A mitad de las preguntas solo corta un mensaje que entero es no seguir; lo más largo responde la pregunta. */
const REFUSES = /^((no|hola) )?(ya )?(no (me|nos) interesa|no (estoy|estamos) interesad[oa]s?|no (quiero|queremos|deseo) (continuar|seguir|participar))( (muchas )?gracias)?$/;
/** Aclaraciones y reenvíos por paso: con un contestador no hay bucle. */
const MAX_REPLIES = 3;
/** Pedir el formulario tiene más margen: las preguntas contestadas no deben dejarlo sin el enlace. */
const MAX_FORM_REPLIES = 6;
/** Saludos y muletillas: no son la respuesta a ninguna pregunta. */
const FILLER = /^(hola|buenas|buenos dias|buenas (tardes|noches)|saludos|dime|digame|aja|epa)( (dime|digame|buenas|buenos dias))?$/;
const EMAIL_ATTEMPT = /@|arroba|correo|mail|\.com\b|punto com|hotmail|yahoo|outlook/;

const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (text: string) => fold(text).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Lo que se contesta con seguridad, sin prometer condiciones, precios ni plazos. */
const FAQ: Array<[RegExp, string]> = [
  [/(donde|como) (sacaron|consiguieron|obtuvieron|tienen).{0,15}(numero|contacto|telefono)|quien (les|te) (dio|paso)/,
    'Tomamos el número de la información pública de su negocio en internet. Si prefiere que no le escribamos más, responda BAJA.'],
  [/\bquien(es)? (eres|es|son|habla)\b|que es esto|de que se trata|que empresa/,
    `Somos Sempertex, fabricante de globos de látex natural, y buscamos distribuidores en Venezuela. Puede conocernos aquí: ${ABOUT_URL}`],
  [/cuanto (cuesta|vale|sale|es\b|hay que|se (necesita|requiere|invierte))|\b(precios?|inversion|costos?|catalogo)\b/,
    'Los precios y las condiciones para distribuidores se los explica un asesor.'],
  [/cuando.{0,25}(llaman|llamaran|contactan|contactaran|escriben|comunican)/,
    'Un asesor de Sempertex le contactará.'],
];
const faq = (text: string) => FAQ.find(([pattern]) => pattern.test(words(text)))?.[1];

/** Pide el formulario o dice que no le abre. Nombrar un enlace no basta: los contestadores lo hacen. */
function asksForForm(text: string): boolean {
  const plain = words(text);
  if (/\b(nuestr[oa]s?|catalogo)\b/.test(plain) || /\bya\b.*\b(llen|envie|complet|dilig|registr)/.test(plain)) return false;
  const form = '(link|enlace|formulario)';
  // «Envíe el formulario con sus datos» es una instrucción de un contestador, no una petición a nosotros.
  const broken = new RegExp(`\\bno (me )?(abre|funciona|carga|sirve|llego|ha llegado|deja)\\b.{0,25}\\b${form}\\b|\\b${form}\\b.{0,25}\\bno (me )?(abre|funciona|carga|sirve|llego|deja)\\b`);
  if (broken.test(plain)) return true;
  if (/\b(llena|llene|llenen|completa|complete|completen|diligencie|diligencien|registrate|registrese|sus datos|tus datos)\b/.test(plain)) return false;
  return [
    `^(y |hola )?(el |ese )?${form}( por favor)?$`,
    `^(y |hola )?(por favor )?(manda|manden|envia|envien|pasa|comparte)(me|nos)? (otra vez )?(el |ese )?${form}( otra vez| de nuevo| por favor)*$`,
    `\\b(mandame|mandanos|mandeme|enviame|envianos|envieme|reenvia\\w*|pasame|pasanos|quiero|queremos|necesito|necesitamos|me (puede|pueden|puedes) \\w+|donde esta|cual es)\\b.{0,25}\\b${form}\\b`,
    `\\b${form}\\b.{0,25}\\b(otra vez|de nuevo)\\b`,
  ].some(pattern => new RegExp(pattern).test(plain));
}

/** Solo respuestas cortas: la contestación automática de un negocio no cuenta como un sí. */
export function parseYesNo(text: string): 'si' | 'no' | null {
  if (/^\s*👍/u.test(text)) return 'si';
  const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain || plain.split(' ').length > 6) return null;
  if (NO.test(plain)) return 'no';
  return YES.test(plain) ? 'si' : null;
}

/** Un «no» o un «sí» claro al empezar, aunque detrás vengan frases hechas. */
export function leadingAnswer(text: string): 'si' | 'no' | null {
  const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^[^a-z]*((hola|buen(as|os)( (dias|tardes|noches))?)\b[^a-z]*)?/, '');
  const tail = String.raw`(?=\s*([,.;:!]|$)|\s+(gracias|claro|(me|nos) interesa|(estoy|estamos) interesad))`;
  if (new RegExp(`^(no${tail}|negativo\\b)`).test(plain)) return 'no';
  return new RegExp(`^si+${tail}`).test(plain) ? 'si' : null;
}

/** Qué se contesta y en qué queda el contacto. `reply: null` es no contestar. */
export function distributorTurn(lead: LeadProgress, text: string, closing = CLOSING): Turn {
  // Ante la presentación también vale el «no, gracias…» largo; en las preguntas se guarda lo que diga.
  const opening = lead.status === 'invited' || lead.status === 'declined';
  const plain = words(text);
  const later = opening && !text.includes('?') && plain.split(' ').length <= 6 && LATER.test(plain);
  const answer = later ? 'no' : parseYesNo(text) ?? (opening && !text.includes('?') ? leadingAnswer(text) : null);
  // Ante la presentación, un texto largo sin «?» que nombra precios o catálogo suele ser de un contestador.
  const asked = !opening || text.replace(/(https?:\/\/|wa\.me\/)\S+/g, ' ').includes('?') || plain.split(' ').length <= 15;
  const info = asked ? faq(text) : undefined;
  const silent: Turn = { status: lead.status, step: lead.step, retries: lead.retries, reply: null };

  // Ya está en manos de un asesor: no se le responde en automático, salvo que mande su correo.
  if (lead.status === 'to_contact') {
    const email = findEmail(text);
    // Sus preguntas aquí solo con «?»: un contestador nombra precios y catálogos sin preguntar nada.
    const reply = email ? EMAIL_SAVED : asksForForm(text) ? closing : text.includes('?') ? info ?? null : null;
    const capped = lead.retries >= (reply === closing ? MAX_FORM_REPLIES : MAX_REPLIES);
    const turn: Turn = { ...silent, retries: reply && !capped ? lead.retries + 1 : lead.retries, reply: capped ? null : reply };
    return email ? { ...turn, answer: { field: 'email', value: email } } : turn;
  }

  if (lead.status !== 'asking') {
    if (answer === 'si') return { status: 'asking', step: 0, retries: 0, reply: QUESTIONS[0].text };
    if (lead.status === 'declined') return silent;
    if (answer === 'no') return { status: 'declined', step: 0, retries: 0, reply: GOODBYE };
    // Sus preguntas se contestan, con tope; lo demás se aclara una vez: insistir ante un contestador acabaría en bucle.
    if (info && lead.retries < 3) return { status: 'invited', step: 0, retries: lead.retries + 1, reply: `${info}\n\n${CONTINUE}` };
    return lead.retries ? silent : { status: 'invited', step: 0, retries: 1, reply: ABOUT };
  }

  if (REFUSES.test(plain)) return { status: 'declined', step: lead.step, retries: 0, reply: GOODBYE };

  const question = QUESTIONS[lead.step];
  const pending = question?.text ?? ASK_EMAIL;
  // Un saludo o una pregunta suya no son la respuesta: se atiende y se repite lo pendiente.
  // `retries` guarda las dos cuentas del paso: impar si ya se repreguntó, y de dos en dos las aclaraciones (con tope).
  const clarify = (reply: string): Turn => lead.retries >> 1 < MAX_REPLIES ? { ...silent, retries: lead.retries + 2, reply } : silent;
  const reasked = lead.retries % 2;
  if (FILLER.test(plain)) return clarify(pending);
  if (!answer && !findEmail(text) && (info || text.trim().endsWith('?'))) {
    return clarify(`${info ?? 'Esa consulta se la responde un asesor.'}\n\n${pending}`);
  }
  // Pasadas las preguntas queda el correo.
  if (!question) return emailTurn(lead, text, closing);
  // «No, …» con explicación también es un no.
  const no = !answer && !/\b(si|pero)\b/.test(plain) && leadingAnswer(text) === 'no' ? 'no' : null;
  if (!answer && !no && !reasked) return { ...silent, retries: lead.retries + 1, reply: `Para continuar, responda Sí o No, por favor.\n\n${question.text}` };

  // A la segunda respuesta libre se guarda tal cual y se sigue: la lee el asesor.
  const value = answer ?? no ?? text.trim().slice(0, 200);
  const next = QUESTIONS[lead.step + 1]?.text ?? ASK_EMAIL;
  return {
    status: 'asking',
    step: lead.step + 1,
    retries: 0,
    reply: info ? `${info}\n\n${next}` : next,
    answer: { field: question.field, value },
  };
}

/** Se pide dos veces como mucho: sin correo, el asesor sigue teniendo su WhatsApp. */
function emailTurn(lead: LeadProgress, text: string, closing: string): Turn {
  const email = findEmail(text);
  const done: Turn = { status: 'to_contact', step: lead.step, retries: 0, reply: closing };
  if (email) return { ...done, answer: { field: 'email', value: email } };
  // Solo se insiste si intentó darlo o dijo que sí: «ahora no» o «no tengo» cierran con el enlace.
  const tried = parseYesNo(text) === 'si' || (EMAIL_ATTEMPT.test(fold(text)) && !/\bno (tengo|tenemos|uso|usamos|manejo)\b/.test(words(text)));
  if (!(lead.retries % 2) && tried) return { status: 'asking', step: lead.step, retries: lead.retries + 1, reply: parseYesNo(text) === 'si' && !EMAIL_ATTEMPT.test(fold(text)) ? '¿Nos escribe su correo electrónico, por favor?' : ASK_EMAIL_AGAIN };
  return done;
}

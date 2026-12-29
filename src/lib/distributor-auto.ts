/**
 * Reconoce las respuestas automáticas de WhatsApp Business (saludo, ausencia, menú). Solo señales
 * deterministas y ante la duda es una persona: perder a alguien que contestó es peor que no ver un bot.
 */

import { leadingAnswer, parseYesNo } from './distributor-script.ts';

export type AutoReply = { kind: 'greeting' | 'away' } | { kind: 'menu'; option?: string };

/** Lo único que se le pide a un contestador, una sola vez. */
export const ASK_PURCHASING = 'Hola, somos Sempertex. ¿Podrían comunicarnos con la persona encargada de compras o distribución?';

/** Menos que esto lo escribe una persona. */
const MIN_LENGTH = 40;

const HUMAN = /\b(me interesa|estoy interesad[oa]|estamos interesad[oa]s|no me interesa|quien(es)? (es|son|habla)|claro que si)\b|^si+\b/;
/** Solas bastan. */
const STRONG = [
  /gracias por (comunicar(te|se|nos)?|contactar(te|se|nos)?|escribir(nos|le a)|(tu|su) mensaje)/,
  /(en breve|pronto|lo antes posible|a la brevedad|en unos minutos)\b.{0,40}\b(atender|(atender|responder|contestar|comunicar)(a|e|emos)\b)/,
  /\b(atender|responder|contestar)(a|emos)\b.{0,40}(en breve|pronto|lo antes posible|a la brevedad)/,
  /(mensaje|respuesta) automatic[oa]|asistente virtual|soy un bot/,
];
/** Solo se le dice a un cliente que llega: es su bienvenida aunque nombre su catálogo o pida datos. */
const TO_CUSTOMER = /\b(en un momento|en breve|pronto|en unos minutos)\b.{0,30}\b(seras?|sera|seran)\s+atendid[oa]s?\b|\bmientras (te|le|les) atendemos\b|\b(envia|deja|indica|regala|escribe)nos\s+(tu|su)\s+nombre\b|\bagregar(te|le|lo|la)? a (nuestros )?contactos\b/;
/** Una persona también las escribe: hacen falta dos señales. */
const WEAK = [/bienvenid[oa]s? a\b/, /como (te |le |les )?(podemos|puedo) (ayudar|servir)/, /horario(s)? de atencion/];
/** Lo que un contestador pregunta por sistema («¿en qué podemos ayudarte?»): no es una pregunta de verdad. */
const OFFER = /(en que|como|con que)\s+(?:(?:te|le|les|lo|la)\s+)?(?:(?:podemos|puedo|podriamos)\s+)?(?:(?:te|le|les)\s+)?(ayudar|servir|atender|colaborar|apoyar)(te|le|les|los|las)?(\s+hoy)?\s*\?*/g;
/** Con una pregunta o una petición de verdad, es una persona. */
const ASKS = /\?|\b(podrian?|podrias|pueden|puedes|puede|pudieran)\s+(\w+\s+)?(enviar|mandar|compartir|dar|decir|indicar|explicar|informar|cotizar|llamar|pasar)|\b(enviar|mandar|compartir|pasar)(nos|me)\b|\b(envien|manden|envie(me|nos)|mande(me|nos)|enviame|mandame|indiquen(me|nos)|diga(me|nos)|digan(me|nos))\b|\b(quisiera|quisieramos|quiero|queremos|necesito|necesitamos|me gustaria|nos gustaria|estamos buscando|solicito|solicitamos|catalogo|cotizacion|precios?)\b/;
/** Negativa o sí dichos a propósito: mandan sobre cualquier frase de contestador. */
const REFUSAL = /^[^a-z]*((hola|buen(as|os)( (dias|tardes|noches))?)\b[^a-z]*)?(no[^a-z]*$|no[\s,.;:!]+gracias\b|negativo\b)|\bno (me|nos) interesa\b|\bno (estoy|estamos) interesad/;
/** Frente a un «no» a secas al empezar, esto dice que es un aviso y no una negativa. */
const UNAVAILABLE = /(mensaje|respuesta) automatic[oa]|no (estamos|nos encontramos) (disponibles?|atendiendo|en linea|laborando)|no (podemos|podremos) (atender|responder|contestar)|fuera de(l| nuestro)? horario|(estamos|nos encontramos) (cerrados|fuera de)/;
const AWAY = /no (estamos|nos encontramos) (disponibles?|atendiendo|en linea|laborando)|no (podemos|podremos) (atender|responder|contestar)|en este momento no\b|fuera de(l| nuestro)? horario|(estamos|nos encontramos) (cerrados|fuera de)/;

const OPTION_LINE = /^[\s*_•>-]*(\d{1,2})(?:\ufe0f?\u20e3|\s*[.):\-–]|\s+(?=\p{L}))\s*(.*)$/u;
const INSTRUCTION = /(escrib|marqu|marca|respond|selecci|elij|elige|digit|envi|indiqu|presion)\w*\b.{0,40}\b(numero|opcion)|\bmenu\b|(una|las siguientes) opci[oó]n(es)?/;
const INLINE = /(?:escrib[ae]|marqu?[ea]|digit[ea]|respond[ea]|envi[ea]|presion[ea])\s+(?:el\s+)?(?:numero\s+)?\*?(\d{1,2})\*?\s+(?:para|si)\b/;
/** Por orden de preferencia: una persona, y si no, quien compra o distribuye. */
const PERSON = [/asesor|agente|persona|humano|ejecutiv|representante|vendedor/, /compras|distribu/];

const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function menu(plain: string): AutoReply | null {
  const lines = plain.split('\n').map(line => OPTION_LINE.exec(line.trim())).filter(match => match !== null);
  if (!((lines.length >= 2 && INSTRUCTION.test(plain)) || INLINE.test(plain))) return null;
  for (const wanted of PERSON) {
    const line = lines.find(match => wanted.test(match[2]));
    if (line) return { kind: 'menu', option: line[1] };
    for (const part of plain.split(/[\n,;.]+/).filter(part => wanted.test(part))) {
      const key = INLINE.exec(part)?.[1] ?? /\b(\d{1,2})\s+para\b/.exec(part)?.[1]
        ?? /(?:marqu?e|escriba|escribe|digite|responda|envie)\s+(?:el\s+)?(?:numero\s+)?\*?(\d{1,2})\b/.exec(part)?.[1];
      if (key) return { kind: 'menu', option: key };
    }
  }
  if (/(escrib[ae]|respond[ae]|envi[ea])\s+["'*]*asesor\b/.test(plain)) return { kind: 'menu', option: 'asesor' };
  return { kind: 'menu' };
}

/** `null`: lo escribió una persona, o no hay forma de saberlo. */
export function detectAutoReply(text: string): AutoReply | null {
  const plain = fold(text.trim());
  const answers = [parseYesNo(text), leadingAnswer(text)];
  if (REFUSAL.test(plain) || answers.includes('si')) return null;
  if (/^[^a-z]*((aun|todavia|ahora|por ahora|en este momento)\s+)?no\b/.test(plain) && UNAVAILABLE.test(plain) && !ASKS.test(plain)) return { kind: 'away' };
  if (answers.includes('no')) return null;
  if (plain.length < MIN_LENGTH) return null;
  const options = menu(plain);
  if (options) return options;
  const flat = plain.replace(/[*_~]/g, '').replace(/\s+/g, ' ');
  if (HUMAN.test(flat)) return null;
  const said = flat.replace(/(https?:\/\/|www\.|wa\.me\/)\S+/g, ' ').replace(OFFER, ' ');
  // Quien pide que no le escriban nunca es un contestador: la baja se mira frase a frase solo en personas.
  if (TO_CUSTOMER.test(flat) && !said.includes('?') && !/\bno (me |nos )?(escrib|contact|mand|envi)/.test(flat)) return AWAY.test(flat) ? { kind: 'away' } : { kind: 'greeting' };
  if (ASKS.test(said)) return null;
  const strong = STRONG.filter(signal => signal.test(flat)).length;
  const weak = WEAK.filter(signal => signal.test(flat)).length;
  if (AWAY.test(flat) && (strong || weak || /fuera de(l| nuestro)? horario/.test(flat))) return { kind: 'away' };
  return strong || weak >= 2 ? { kind: 'greeting' } : null;
}

/**
 * ¿Nos interesa este negocio para distribuir globos de látex? Interesa quien vende globos o
 * artículos de fiesta; no interesan decoradores, agencias de festejo ni otros rubros.
 *
 * La categoría con la que apareció no se usa: es solo la consulta que lo encontró.
 */
import { fetchPage } from './contact-scrape';

export type Verdict = 'interesa' | 'dudoso' | 'no_interesa';
export type Relevance = { verdict: Verdict; reason: string; sells: 'globos' | 'fiesta' | null };

export type RelevanceInput = {
  name: string;
  types: string[];
  websiteUrl?: string | null;
};

export type PageFetcher = (url: string, timeoutMs?: number) => Promise<{ status: number; html: string }>;

export const VERDICT_LABEL: Record<Verdict, string> = { interesa: 'Interesa', dudoso: 'Dudoso', no_interesa: 'No interesa' };

function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Rótulos que dicen que es un comercio, aunque el nombre hable de eventos o festejos. */
const SHOP_NAME = /distribu|mayorist|al mayor|\btienda\b|import|pinater|cotillon|suministro|articulos (de|para) (fiesta|festej)/;
const DECORATOR_NAME = /decora|\bdeco\b|decoglobo|festej|agencia|eventos?\b|events?\b|recepciones|salon de|producc|arreglos? de globo/;
const SERVICE_TYPE = /organizador de eventos|organizacion de eventos|salon (para|de) (eventos|bodas|fiestas)|decorador|pabellon de baile|alquiler|servicio de fiestas/;
/** Google llama «servicio de fiestas infantiles» también a piñaterías: ahí manda el nombre. */
const PARTY_SERVICE_TYPE = /servicio de fiestas/;

const FLORIST = /florister|florist|\bflores\b/;
const SUPERMARKET_TYPE = /supermercado|hipermercado|^mercado|de alimentos|de alimentacion|del campo|de carnes/;
const SUPERMARKET_NAME = /super ?mayorist|supermercado|hiper ?mayorist|\bmakro\b|\bforum\b|viveres|alimentos|frigorific|market group/;
/** Rubros ajenos: ni siquiera se mira su web. */
const OFF_TYPE = /ferreteria|ropa|iluminacion|lampara|medic|hospital|farmac|mueble|repuesto|automo|restaurante|licor|higiene|limpieza/;
const OFF_NAME = /ferreter|iluminacion|lampazo|escobas/;
/** Rubros que casi nunca venden globos: solo los salva lo que diga su web o su nombre. */
const UNLIKELY_TYPE = /confiteria|frutos secos|pasteleria|panaderia|papel|plastico|acrilico|joyeria|hosteleria|oficina|escolar/;

/** Categoría de Maps de quien arma figuras y decoraciones con globos: es decorador, no tienda. */
const BALLOON_ARTIST_TYPE = /profesional de los globos|artista de globos/;
const BALLOON_NAME = /globo(?!s? aerostatic)|balloon/;
const BALLOON_TYPE = /tienda de globos|mayorista de globos/;
const PARTY_NAME = /\bparty\b|pinat|cotillon|confeti|articulos (de|para) (fiesta|festej|cumpleanos)|desechables, fiestas/;
const PARTY_TYPE = /articulos de fiesta|proveedor de pinatas/;
/** «Piñatas Fulano» suele ser quien las fabrica, salvo que además se presente como comercio. */
const PINATA_NAME = /pinata/;
const PINATA_SHOP_NAME = /pinateria|cotillon|party|distribu|mayorist|al mayor|tienda/;
/** Comida para fiestas: que Google la llame tienda de fiesta no basta. */
const FOOD_NAME = /pasapalo/;

/** En plural: «globo» suelto suele ser una lámpara; «globos oculares» o «terráqueos» no cuentan. */
const BALLOON_TEXT = /\bglobos\b(?! (oculares|terraqueos|aerostaticos))|\bballoons\b/;
const PARTY_TEXT = /articulos (de|para) (fiestas?|cumpleanos|pinater)|cotillon|pinater|decoracion(es)? para fiestas|party supplies/;

/** Sitios que sin sesión solo muestran un muro de acceso. */
const UNREADABLE_HOST = /(^|\.)(instagram|facebook|tiktok|youtube|wa|whatsapp)\.(com|me)$/i;
const LINK_HINT = /product|tienda|shop|catalog|categor|collection|globo|fiesta|nosotros|quienes/i;
const MAX_PAGES = 3;
const TIMEOUT_MS = 10_000;
/** Menos texto que esto es una página que se arma con JavaScript: no se ha leído nada. */
const MIN_TEXT = 200;

const visibleText = (html: string) => fold(html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
  // La descripción del sitio es texto aunque vaya en un atributo.
  .replace(/<meta\b[^>]*\bcontent\s*=\s*"([^"]*)"[^>]*>/gi, ' $1 ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&([a-z])(acute|tilde|uml);/gi, '$1')
  .replace(/&nbsp;|\s+/g, ' '));

function internalLinks(html: string, base: URL): string[] {
  const links: string[] = [];
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)/gi)) {
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (url.host !== base.host || !/^https?:$/.test(url.protocol) || url.href === base.href) continue;
    if (/\.(pdf|jpe?g|png|webp|zip)$/i.test(url.pathname) || !LINK_HINT.test(url.pathname)) continue;
    if (!links.includes(url.href)) links.push(url.href);
  }
  // Primero las que ya nombran lo que buscamos.
  return links.sort((a, b) => Number(/globo|fiesta/i.test(b)) - Number(/globo|fiesta/i.test(a)));
}

/** `pending`: tiene una web que se podría leer, pero esta vez no se pudo. */
type Site = { readable: boolean; pending?: boolean; sells: 'globos' | 'fiesta' | null };

async function readSite(websiteUrl: string, fetcher: PageFetcher): Promise<Site> {
  let base: URL;
  try { base = new URL(websiteUrl); } catch { return { readable: false, sells: null }; }
  if (!/^https?:$/.test(base.protocol) || UNREADABLE_HOST.test(base.hostname)) return { readable: false, sells: null };
  const queue = [base.href];
  let readable = false;
  let party = false;
  for (let index = 0; index < queue.length && index < MAX_PAGES; index += 1) {
    const { html } = await fetcher(queue[index], TIMEOUT_MS);
    if (!html) continue;
    const text = visibleText(html);
    if (BALLOON_TEXT.test(text)) return { readable: true, sells: 'globos' };
    readable ||= text.length >= MIN_TEXT;
    party ||= PARTY_TEXT.test(text);
    if (index === 0) queue.push(...internalLinks(html, base));
  }
  return { readable, pending: !readable, sells: party ? 'fiesta' : null };
}

const no = (reason: string): Relevance => ({ verdict: 'no_interesa', reason, sells: null });

export async function assessRelevance(input: RelevanceInput, fetcher: PageFetcher = fetchPage): Promise<Relevance> {
  const name = fold(input.name);
  const types = input.types.map(fold);
  const primary = types[0] ?? '';
  const label = input.types[0] ?? '';
  const typed = (pattern: RegExp) => types.some(type => pattern.test(type));
  const shop = SHOP_NAME.test(name);
  const balloonName = BALLOON_NAME.test(name);
  const partyName = PARTY_NAME.test(name);

  if (FLORIST.test(primary) || (FLORIST.test(name) && !shop)) return no(FLORIST.test(primary) ? `tipo en Maps: ${label}` : 'floristería según su nombre');
  if (DECORATOR_NAME.test(name) && !shop) return no('decorador o agencia de festejos según su nombre');
  if (BALLOON_ARTIST_TYPE.test(primary) && !shop && !partyName) {
    return { verdict: 'dudoso', reason: `tipo en Maps: ${label} (suele ser decorador)`, sells: 'globos' };
  }
  // «Globos» en el nombre no basta si Maps dice que presta un servicio de fiestas.
  if (PARTY_SERVICE_TYPE.test(primary) && balloonName && !shop && !partyName) {
    return { verdict: 'dudoso', reason: `tipo en Maps: ${label} (suele ser decorador)`, sells: 'globos' };
  }
  if (SERVICE_TYPE.test(primary) && !shop) {
    if (!PARTY_SERVICE_TYPE.test(primary)) return no(`tipo en Maps: ${label} (servicio, no venta)`);
    if (!balloonName && !partyName) return no(`tipo en Maps: ${label}, y el nombre no indica tienda`);
  }
  if (SUPERMARKET_TYPE.test(primary) && !balloonName && !partyName) return no(`tipo en Maps: ${label}`);
  if (SUPERMARKET_NAME.test(name) && !balloonName && !partyName) return no('supermercado o alimentos según su nombre');
  if ((OFF_TYPE.test(primary) || OFF_NAME.test(name)) && !balloonName && !partyName) return no(`rubro ajeno (tipo en Maps: ${label || 'sin tipo'})`);

  if (balloonName) return { verdict: 'interesa', reason: 'su nombre habla de globos', sells: 'globos' };
  const pinataOnly = PINATA_NAME.test(name) && !PINATA_SHOP_NAME.test(name) && !/articulos de fiesta/.test(primary) && !BALLOON_TYPE.test(primary);
  if (partyName && !pinataOnly) return { verdict: 'interesa', reason: 'su nombre indica fiesta, cotillón o piñatería', sells: 'fiesta' };

  const site: Site = input.websiteUrl ? await readSite(input.websiteUrl, fetcher) : { readable: false, sells: null };
  if (site.sells === 'globos') return { verdict: 'interesa', reason: 'vende globos según su web', sells: 'globos' };
  if (site.sells === 'fiesta') return { verdict: 'interesa', reason: 'vende artículos de fiesta según su web', sells: 'fiesta' };

  const web = site.readable ? 'su web no menciona globos ni fiesta en las páginas leídas'
    : input.websiteUrl ? 'su web no se pudo leer' : 'sin web';
  if (pinataOnly) return { verdict: 'dudoso', reason: `su nombre solo habla de piñatas; ${web}`, sells: 'fiesta' };
  // El tipo de Maps vale cuando nada lo contradice: una web leída que no habla de ello pesa más.
  const byType = BALLOON_TYPE.test(primary) ? 'globos' : PARTY_TYPE.test(primary) ? 'fiesta' : null;
  if (byType) {
    if (site.readable) return { verdict: 'dudoso', reason: `tipo en Maps: ${label}, pero ${web}`, sells: null };
    if (FOOD_NAME.test(name)) return { verdict: 'dudoso', reason: `su nombre habla de comida; ${web}`, sells: null };
    return { verdict: 'interesa', reason: `tipo en Maps: ${label}`, sells: byType };
  }
  // Indicios secundarios: un segundo tipo de Maps o una palabra de fiesta en el nombre.
  if (typed(BALLOON_TYPE) || typed(PARTY_TYPE)) return { verdict: 'dudoso', reason: `Maps lo marca también como fiesta o globos; ${web}`, sells: 'fiesta' };
  if (/fiesta|cumplea/.test(name)) return { verdict: 'dudoso', reason: `su nombre habla de fiesta; ${web}`, sells: 'fiesta' };
  // Si su web no cargó no está descartado con certeza: queda como dudoso.
  if (UNLIKELY_TYPE.test(primary) && !site.pending) return no(`tipo en Maps: ${label}, sin señal de globos ni fiesta; ${web}`);
  return { verdict: 'dudoso', reason: `tipo en Maps: ${label || 'sin tipo'}, sin señal clara; ${web}`, sells: null };
}

/** Varios a la vez sin golpear a nadie: cada negocio es un sitio distinto. */
export async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...await Promise.all(items.slice(start, start + size).map(work)));
  }
  return results;
}

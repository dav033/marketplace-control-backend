import { searchSerperMaps, SERPER_MAPS_CREDITS, type SerperPlace } from './serper-maps';
import { DECORATOR_CATEGORY, WHOLESALE_CATEGORIES } from './wholesale-catalog';
import type { WholesaleSignal } from './contract';

/** Serper admite 5 consultas por segundo en esta cuenta; se lanzan de cuatro en cuatro. */
const PARALLEL_QUERIES = 4;

export type WholesalerFinding = {
  placeId: string;
  name: string;
  city: string;
  categories: string[];
  phone: string | null;
  websiteUrl: string | null;
  address: string | null;
  mapsUrl: string;
  googleType: string | null;
  rating: number | null;
  reviewCount: number | null;
  signal: WholesaleSignal;
  signalReason: string | null;
  segment: Segment | null;
};

/** Por qué puede vender globos. Todos son mayoristas salvo `decorador`. */
export type Segment = 'globos' | 'fiesta' | 'cadena' | 'miscelaneos' | 'decorador';

export type WholesaleSearchResult = {
  findings: WholesalerFinding[];
  queries: number;
  failedQueries: number;
  credits: number;
};

const WHOLESALE_WORDS = /(?<![a-z])(al por mayor|al mayor|mayor y detal|super ?mayorist\w*|mayorist\w*|mayoreo|distribuidor\w*|distribuciones|distribucion|importador\w*|importaciones|import|suministros?|proveedor\w*|fabrica\w*|industrias?)(?![a-z])/;

function fold(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Rótulos que dicen venta al por mayor sin ambigüedad. */
const EXPLICIT_LABEL = /(?<![a-z])(al por mayor|super ?mayorist\w*|mayorist\w*|mayoreo|distribuidor\w*|importador\w*)(?![a-z])/;
/** Google le pone este rótulo a las piñaterías de barrio: no dice nada sobre venta al por mayor. */
const PINATA_SHOP_LABEL = /^proveedor de pinatas$/;
/** Un negocio que Google pone ante todo como tienda o servicio al público. */
const RETAIL_PRIMARY_LABEL = /^(tienda|jugueteria|pasteleria|panaderia|servicio de fiestas)/;

/**
 * ¿Hay indicio de que vende al por mayor? Sale del rótulo de Google o del propio nombre; no es una
 * verificación. A una tienda al detal Google le cuelga rótulos secundarios como "Proveedor de
 * piñatas", así que en ellas solo cuenta un rótulo explícito o lo que diga el nombre.
 */
export function wholesaleSignal(name: string, types: string[]): { signal: WholesaleSignal; reason: string | null } {
  const retail = RETAIL_PRIMARY_LABEL.test(fold(types[0] ?? ''));
  const byType = types
    .filter(type => !PINATA_SHOP_LABEL.test(fold(type)))
    .find(type => (retail ? EXPLICIT_LABEL : WHOLESALE_WORDS).test(fold(type)));
  if (byType) return { signal: 'probable', reason: `Google lo clasifica como «${byType}»` };
  const word = WHOLESALE_WORDS.exec(fold(name))?.[1];
  if (word) return { signal: 'probable', reason: `Su nombre dice «${word}»` };
  return { signal: 'unknown', reason: null };
}

const BALLOON_WORDS = /globo|balloon/;
const PARTY_WORDS = /fiesta|(?<![a-z])party|festej|pinat|cotillon|cumpleanos|confiter|chucher|golosina/;
/** Comercio mayorista de surtido general. */
const CHAIN_WORDS = /(super|hiper) ?mercado|super ?mayorista|grandes almacenes|central de mayoristas|mercado mayorista(?! de)/;
const NOT_A_GENERAL_CHAIN = /carnes|charcut|frigorifico|alimentos frescos/;
const MISC_WORDS = /miscelane|quinca|variedad|(?<![a-z])bazar|papeler|(?<![a-z])regalos?(?![a-z])|articulos para el hogar|tienda general/;
const DECORATOR_LABEL = /profesional de los globos|organizador de eventos|organizacion de eventos|servicio de fiestas|decoradora? de (eventos|fiestas)/;
const DECORATOR_NAME = /decora\w*.*(globo|fiesta|evento|festej)|(globo|fiesta|evento|festej).*decora/;

function wholesaleSegment(text: string): Segment | null {
  if (BALLOON_WORDS.test(text)) return 'globos';
  if (PARTY_WORDS.test(text)) return 'fiesta';
  if (CHAIN_WORDS.test(text) && !NOT_A_GENERAL_CHAIN.test(text)) return 'cadena';
  return MISC_WORDS.test(text) ? 'miscelaneos' : null;
}

/**
 * ¿Puede vender globos? Un mayorista entra si menciona globos o fiesta, si es una cadena de surtido
 * general o si vende misceláneos; un fabricante de bolsas o una ferretería no. Un decorador o agencia
 * de festejos entra aunque no venda al mayor.
 */
export function balloonSegment(name: string, types: string[], wholesale: boolean): Segment | null {
  const segment = wholesale ? wholesaleSegment(fold([name, ...types].join(' | '))) : null;
  if (segment) return segment;
  const decorator = types.some(type => DECORATOR_LABEL.test(fold(type))) || DECORATOR_NAME.test(fold(name));
  return decorator ? 'decorador' : null;
}

const SEGMENT_NOTE: Record<Exclude<Segment, 'decorador'>, string> = {
  globos: 'menciona globos',
  fiesta: 'rubro de fiesta',
  cadena: 'cadena o supermercado mayorista',
  miscelaneos: 'vende misceláneos',
};

function describe(segment: Segment | null, wholesaleReason: string | null, types: string[]): string | null {
  if (!segment) return wholesaleReason;
  if (segment === 'decorador') return `Decorador o agencia de festejos${types[0] ? ` (Google: «${types[0]}»)` : ''}`;
  return `${wholesaleReason} · ${SEGMENT_NOTE[segment]}`;
}

/** `gl=ve` solo ordena resultados; quien decide el país es la dirección o el prefijo del teléfono. */
export function isInVenezuela(place: SerperPlace): boolean {
  if (/venezuela\s*$/i.test(String(place.address ?? '').trim())) return true;
  return String(place.phoneNumber ?? '').trim().startsWith('+58');
}

export function toFinding(place: SerperPlace, city: string, category: string): WholesalerFinding | undefined {
  const name = String(place.title ?? '').trim();
  if (!place.cid || !name || !isInVenezuela(place)) return undefined;
  const types = [place.type, ...(place.types ?? [])].map(type => String(type ?? '').trim()).filter(Boolean);
  const { signal, reason } = wholesaleSignal(name, types);
  const segment = balloonSegment(name, types, signal === 'probable');
  const rating = Number(place.rating);
  const reviews = Number(place.ratingCount);
  const website = String(place.website ?? '').trim();
  return {
    placeId: place.cid,
    name,
    city,
    categories: [category],
    phone: place.phoneNumber?.trim() || null,
    websiteUrl: /^https?:\/\//i.test(website) ? website : null,
    address: place.address?.trim() || null,
    mapsUrl: `https://www.google.com/maps?cid=${encodeURIComponent(place.cid)}`,
    googleType: types[0] ?? null,
    rating: Number.isFinite(rating) && rating > 0 && rating <= 5 ? rating : null,
    reviewCount: Number.isInteger(reviews) && reviews > 0 ? reviews : null,
    signal,
    signalReason: describe(segment, reason, types),
    segment,
  };
}

export async function searchWholesalers(
  input: { city: string; categories: string[] },
  search: (query: string, country: string) => Promise<SerperPlace[] | undefined> = searchSerperMaps,
): Promise<WholesaleSearchResult> {
  const jobs = WHOLESALE_CATEGORIES
    .filter(category => input.categories.includes(category.name))
    .flatMap(category => category.queries.map(query => ({ category: category.name, query: `${query} ${input.city} Venezuela` })));
  const byId = new Map<string, WholesalerFinding>();
  let failedQueries = 0;
  for (let start = 0; start < jobs.length; start += PARALLEL_QUERIES) {
    const slice = jobs.slice(start, start + PARALLEL_QUERIES);
    const responses = await Promise.all(slice.map(job => search(job.query, 've')));
    responses.forEach((places, index) => {
      if (!places) { failedQueries += 1; return; }
      for (const place of places) {
        const finding = toFinding(place, input.city, slice[index].category);
        // Solo quien puede vender globos: el resto ni se guarda ni se cuenta.
        if (!finding?.segment) continue;
        const decorator = finding.segment === 'decorador';
        if (decorator && !input.categories.includes(DECORATOR_CATEGORY)) continue;
        const category = decorator ? DECORATOR_CATEGORY : slice[index].category;
        const seen = byId.get(finding.placeId);
        if (!seen) byId.set(finding.placeId, { ...finding, categories: [category] });
        else if (!seen.categories.includes(category)) seen.categories.push(category);
      }
    });
  }
  return {
    findings: [...byId.values()],
    queries: jobs.length,
    failedQueries,
    credits: (jobs.length - failedQueries) * SERPER_MAPS_CREDITS,
  };
}

import { searchSerperMaps, SERPER_MAPS_CREDITS, type SerperPlace } from './serper-maps';
import { WHOLESALE_CATEGORIES } from './wholesale-catalog';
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
};

export type WholesaleSearchResult = {
  findings: WholesalerFinding[];
  queries: number;
  failedQueries: number;
  credits: number;
};

const WHOLESALE_WORDS = /(?<![a-z])(al por mayor|al mayor|mayor y detal|mayorist\w*|mayoreo|distribuidor\w*|distribuciones|distribucion|importador\w*|importaciones|import|suministros?|proveedor\w*|fabrica\w*|industrias?)(?![a-z])/;

function fold(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * ¿Hay indicio de que vende al por mayor? Sale del rótulo de Google o del propio nombre; no es una
 * verificación, y por eso lo que no lo tiene queda "sin señal" en vez de descartarse: muchos
 * mayoristas venezolanos figuran como "Comercio".
 */
export function wholesaleSignal(name: string, types: string[]): { signal: WholesaleSignal; reason: string | null } {
  const byType = types.find(type => WHOLESALE_WORDS.test(fold(type)));
  if (byType) return { signal: 'probable', reason: `Google lo clasifica como «${byType}»` };
  const word = WHOLESALE_WORDS.exec(fold(name))?.[1];
  if (word) return { signal: 'probable', reason: `Su nombre dice «${word}»` };
  return { signal: 'unknown', reason: null };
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
    signalReason: reason,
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
        if (!finding) continue;
        const seen = byId.get(finding.placeId);
        if (!seen) byId.set(finding.placeId, finding);
        else if (!seen.categories.includes(slice[index].category)) seen.categories.push(slice[index].category);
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

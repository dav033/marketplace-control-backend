import { searchSerperMaps, SERPER_MAPS_CREDITS, type SerperPlace } from './serper-maps';
import { searchSerperWeb, SERPER_WEB_CREDITS, type SerperWebResult } from './serper-web';
import { scrapeProviderContact } from './contact-scrape';
import type { FairCountry } from './fair-leads-catalog';
import { FAIR_PROFILES } from './fair-leads-catalog';

export type FairFinding = {
  placeId: string;
  name: string;
  country: string;
  city: string;
  profiles: string[];
  phone: string | null;
  websiteUrl: string | null;
  address: string | null;
  mapsUrl: string;
  googleType: string | null;
  rating: number | null;
  reviewCount: number | null;
};

export type FairEnrichment = {
  email: string | null;
  contactName: string | null;
  contactRole: string | null;
  contactLinkedin: string | null;
  companyLinkedin: string | null;
  /** Falso si alguna búsqueda no respondió: el lead se vuelve a intentar, no se da por revisado. */
  complete: boolean;
  credits: number;
};

const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** ¿Está en ese país? Lo dice la dirección, el prefijo del teléfono o una de sus ciudades. */
export function isInCountry(place: SerperPlace, country: FairCountry): boolean {
  const address = String(place.address ?? '');
  if (country.addressWord.test(address)) return true;
  if (String(place.phoneNumber ?? '').trim().replace(/\s/g, '').startsWith(country.dial)) return true;
  return country.cities.some(city => fold(address).includes(fold(city)));
}

export function toFairFinding(place: SerperPlace, country: FairCountry, city: string, profile: string): FairFinding | undefined {
  const name = String(place.title ?? '').trim();
  if (!place.cid || !name || !isInCountry(place, country)) return undefined;
  const rating = Number(place.rating);
  const reviews = Number(place.ratingCount);
  const website = String(place.website ?? '').trim();
  return {
    placeId: place.cid,
    name,
    country: country.name,
    city,
    profiles: [profile],
    phone: place.phoneNumber?.trim() || null,
    websiteUrl: /^https?:\/\//i.test(website) ? website : null,
    address: place.address?.trim() || null,
    mapsUrl: `https://www.google.com/maps?cid=${encodeURIComponent(place.cid)}`,
    googleType: String(place.type ?? place.types?.[0] ?? '').trim() || null,
    rating: Number.isFinite(rating) && rating > 0 && rating <= 5 ? rating : null,
    reviewCount: Number.isInteger(reviews) && reviews > 0 ? reviews : null,
  };
}

export type FairSearchResult = { findings: FairFinding[]; queries: number; failedQueries: number; credits: number };

/** Un perfil en una ciudad: sus dos consultas a Maps, en inglés y ordenadas por el país. */
export async function searchFairLeads(
  input: { country: FairCountry; city: string; profile: string },
  search: (query: string, gl: string, language: string) => Promise<SerperPlace[] | undefined> = searchSerperMaps,
): Promise<FairSearchResult> {
  const profile = FAIR_PROFILES.find(item => item.name === input.profile);
  const queries = (profile?.queries ?? []).map(query => `${query} ${input.city}`);
  const responses = await Promise.all(queries.map(query => search(query, input.country.gl, 'en')));
  const byId = new Map<string, FairFinding>();
  let failedQueries = 0;
  for (const places of responses) {
    if (!places) { failedQueries += 1; continue; }
    for (const place of places) {
      const finding = toFairFinding(place, input.country, input.city, input.profile);
      if (finding && !byId.has(finding.placeId)) byId.set(finding.placeId, finding);
    }
  }
  return {
    findings: [...byId.values()],
    queries: queries.length,
    failedQueries,
    credits: (queries.length - failedQueries) * SERPER_MAPS_CREDITS,
  };
}

// --- Enriquecimiento: correo de su web y LinkedIn por búsqueda web -------------------------------

const STOP = new Set(['the', 'and', 'for', 'llc', 'ltd', 'co', 'company', 'trading', 'est', 'fzco', 'fze', 'sdn', 'bhd', 'pte', 'inc', 'group', 'store', 'stores', 'shop', 'shops', 'centre', 'center', 'of', 'al', 'el']);

/** Palabras que distinguen al negocio: sin términos genéricos ni formas legales. */
export function nameTokens(name: string): string[] {
  return [...new Set(fold(name).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(word => word.length > 1 && !STOP.has(word)))];
}

/** ¿El texto habla de este negocio? Exige todas sus palabras distintivas (o 2 de 3 si son muchas). */
export function mentionsBusiness(text: string, name: string): boolean {
  const tokens = nameTokens(name);
  if (!tokens.length) return false;
  const haystack = ` ${fold(text).replace(/[^a-z0-9]+/g, ' ')} `;
  const hits = tokens.filter(token => haystack.includes(` ${token} `)).length;
  return tokens.length >= 4 ? hits >= Math.ceil(tokens.length * 2 / 3) : hits === tokens.length;
}

const COMPANY_URL = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[^/?#\s]+/i;
const PERSON_URL = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#\s]+/i;
const clean = (url: string) => url.split(/[?#]/)[0].replace(/\/+$/, '');

export function pickCompanyLinkedin(results: SerperWebResult[], name: string): string | null {
  const found = results.find(result => COMPANY_URL.test(result.link) && mentionsBusiness(`${result.title}`, name));
  return found ? clean(COMPANY_URL.exec(found.link)![0]) : null;
}

/** "Jane Doe - General Manager - Acme Party | LinkedIn" → nombre y cargo, si la ficha es de ese negocio. */
export function pickKeyContact(results: SerperWebResult[], name: string): { name: string; role: string; url: string } | null {
  for (const result of results) {
    if (!PERSON_URL.test(result.link)) continue;
    // Los resultados en árabe traen marcas de dirección invisibles pegadas al nombre y al cargo.
    const title = result.title.replace(/[‎‏‪-‮]/g, '').replace(/\s*[|·]\s*LinkedIn.*$/i, '').trim();
    const [person, role, ...rest] = title.split(/\s+[-–—]\s+/);
    if (!person || !role || /\d/.test(person) || person.split(' ').length > 5) continue;
    // La empresa tiene que salir en el titular; el cargo solo en el titular, nunca del extracto.
    if (!mentionsBusiness([role, ...rest].join(' '), name)) continue;
    return { name: person.trim(), role: role.trim(), url: clean(PERSON_URL.exec(result.link)![0]) };
  }
  return null;
}

/** "Hamleys | Dubai Mall" y "Toys For Less - Al Barsha" son la misma empresa: LinkedIn la conoce sin la sucursal. */
export function companyName(name: string): string {
  return name.split(/\s+[|–—-]\s+/)[0].replace(/\s*[|]\s*$/, '').trim() || name;
}

export async function enrichFairLead(
  lead: { name: string; city: string; websiteUrl: string | null; gl: string },
  deps: {
    web?: (query: string, gl: string) => Promise<SerperWebResult[] | undefined>;
    scrape?: (url: string) => Promise<{ email?: string }>;
  } = {},
): Promise<FairEnrichment> {
  const web = deps.web ?? searchSerperWeb;
  const scrape = deps.scrape ?? ((url: string) => scrapeProviderContact(url, { timeoutMs: 4000, maxPages: 2 }));
  const company_ = companyName(lead.name);
  const quoted = `"${company_.replace(/"/g, '')}"`;
  // Serper admite 5 consultas por segundo: las dos de un lead van una tras otra, y el correo en paralelo.
  const emailJob = lead.websiteUrl ? scrape(lead.websiteUrl).catch(() => ({} as { email?: string })) : Promise.resolve({} as { email?: string });
  const company = await web(`site:linkedin.com/company ${quoted} ${lead.city}`, lead.gl);
  const people = await web(`site:linkedin.com/in (owner OR founder OR "managing director" OR "general manager" OR buyer OR purchasing OR procurement) ${quoted} ${lead.city}`, lead.gl);
  const scraped = await emailJob;
  const contact = people ? pickKeyContact(people, company_) : null;
  return {
    email: scraped.email ?? null,
    contactName: contact?.name ?? null,
    contactRole: contact?.role ?? null,
    contactLinkedin: contact?.url ?? null,
    companyLinkedin: company ? pickCompanyLinkedin(company, company_) : null,
    complete: Boolean(company && people),
    credits: ((company ? 1 : 0) + (people ? 1 : 0)) * SERPER_WEB_CREDITS,
  };
}

/**
 * Canales de contacto para reclutar distribuidores mayoristas, mejores que el teléfono de Maps.
 * Cada contacto sale con nivel y motivo: A = persona con nombre (dueño, gerente, compras) con correo
 * o número propio; B = correo o WhatsApp distinto publicado por el negocio (su web o Linktree);
 * C = correo de un directorio o solo de un extracto de búsqueda. El teléfono de Maps no cuenta.
 *
 * Fuentes gratis (siempre): web del negocio, Linktree e Infoguía. Una sola búsqueda de pago, y solo
 * si las gratis no dieron correo. Instagram no se consulta: su robots.txt prohíbe leerlo de forma
 * automática. No se decodifica ningún correo protegido ni se adivina ninguna dirección.
 */
import { resolveMx } from 'node:dns/promises';
import { fetchPage, isPlausibleEmail, pickBestEmail } from './contact-scrape';
import { NON_COMMERCIAL_MAILBOX } from './contact-verify';
import { searchSerperWeb, type SerperWebResult } from './serper-web';
import { isSerperConfigured } from './serper-maps';
import { companyName, mentionsBusiness, nameTokens } from './fair-leads-search';
import type { WholesalerContact } from './contract';

export type Business = { display_name: string; city?: string | null; phone?: string | null; website_url?: string | null; address?: string | null };
/** Un negocio con todas sus sucursales: se busca una sola vez. `phones`: últimos 10 dígitos de los de Maps. */
export type Group<B extends Business = Business> = { key: string; name: string; website?: URL; cities: string[]; phones: string[]; addresses: string[]; branches: B[] };
/** `pagina`: leído en la página `source`; `extracto`: solo visto en el resultado de búsqueda; `ficha`: es la web que da Maps. */
type Evidence = { source: string; seen: 'pagina' | 'extracto' | 'ficha'; via: string };
type Found = {
  emails: Array<{ value: string } & Evidence>;
  whatsapp: Array<{ number: string | null; link: string } & Evidence>;
  people: Array<{ name: string; role: string } & Evidence>;
};

export type ContactDeps = {
  fetchPage?: typeof fetchPage;
  /** `null`: no hay clave de búsqueda. */
  search?: typeof searchSerperWeb | null;
  resolveMx?: (domain: string) => Promise<Array<{ exchange: string }>>;
};
/** Lo que comparte una corrida: los sitios que bloquearon y los dominios ya comprobados. */
export type ContactRun = { deps: ContactDeps; blockedHosts: Set<string>; mx: Map<string, boolean | undefined> };
export const newContactRun = (deps: ContactDeps = {}): ContactRun => ({ deps, blockedHosts: new Set(), mx: new Map() });

const emptyFound = (): Found => ({ emails: [], whatsapp: [], people: [] });
const TIMEOUT_MS = 8000;
const MAX_CHARS = 2_000_000; // El pie, donde está el contacto, queda fuera con 600 kB en algunas tiendas.
const MAX_SITE_PAGES = 4;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const squash = (value: string) => fold(value).replace(/[^a-z0-9]/g, '');
const digits = (value: string) => value.replace(/\D/g, '');
const decodeEntities = (value: string) => value
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/&([a-z])(?:acute|tilde|grave|uml);/gi, '$1');

const SOCIAL_HOSTS = /(?:^|\.)(?:instagram\.com|facebook\.com|fb\.com|tiktok\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|wa\.me|whatsapp\.com|wa\.link|mercadolibre\.com\.ve)$/i;
const INSTAGRAM_HOST = /(?:^|\.)instagram\.com$/i;
const LINKTREE_HOST = /(?:^|\.)linktr\.ee$/i;
const CONTACT_PATH = /\/(?:contacto|contactanos|contactenos|contact|contact-us|nosotros|quienes-somos|about|about-us)(?:\.\w+)?\/?$/i;
const CHALLENGE = /<title>\s*(?:just a moment|attention required|access denied|403 - forbidden)|cf-chl-|checking your browser/i;
const OBFUSCATED = /data-cfemail|\/cdn-cgi\/l\/email-protection|[a-z0-9._-]\s*(?:\[|\()\s*(?:at|arroba)\s*(?:\]|\))\s*[a-z0-9]|[a-z0-9._-]&#(?:64|x40);[a-z0-9]/i;
/** Palabras que por sí solas no identifican a nadie. */
const GENERIC = new Set(['mercado', 'mayorista', 'mayor', 'detal', 'distribuidora', 'distribuidor', 'distribuciones', 'comercial', 'comercializadora', 'corporacion', 'inversiones', 'import', 'importadora', 'global', 'party', 'fiesta', 'fiestas', 'globos', 'pinateria', 'confiteria', 'floristeria', 'flores', 'regalos', 'oferta', 'centro', 'bazar', 'market', 'de', 'la', 'del', 'los', 'las', 'venezuela', 'caracas', 'valencia', 'maracaibo', 'barquisimeto', 'maracay']);

/** Nombre sin sucursal, lema, dominio ni forma legal. */
function cleanName(name: string): string {
  return companyName(name)
    .replace(/\.(?:com|net|org)(?:\.ve)?\b.*$/i, '')
    .replace(/[\s,]+c\s*[.,]?\s*a\.?\s*$/i, '')
    .replace(/"/g, '')
    .trim() || name;
}

function parseUrl(value: string | null | undefined, base?: string): URL | undefined {
  if (!value) return undefined;
  try {
    const url = base ? new URL(value, base) : new URL(value.includes('://') ? value : `https://${value}`);
    return ['http:', 'https:'].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** En "tienda.plataforma.shop" la plataforma no es el negocio: su correo se descarta. */
function platformOf(host: string, name: string): string | undefined {
  const labels = host.toLowerCase().replace(/^www\./, '').split('.');
  const suffix = labels.length > 2 && labels.at(-1)!.length === 2 && ['com', 'net', 'org', 'co', 'gob', 'edu'].includes(labels.at(-2)!) ? 2 : 1;
  const root = labels.at(-suffix - 1);
  return root && labels.length > suffix + 1 && !squash(name).includes(root) ? root : undefined;
}

function addEmail(found: Found, value: string, host: string, name: string, evidence: Evidence, platform?: string) {
  const email = value.toLowerCase().replace(/^(?:u00[0-9a-f]{2}|%20)+/, '').replace(/\.+$/, '');
  if (!isPlausibleEmail(email)) return;
  const domain = squash((email.split('@')[1] ?? '').split('.')[0]);
  if (platform && domain === platform) return;
  // Propio dominio o correo gratuito (la regla del scraper), o un dominio que es el nombre del negocio.
  const ownName = domain.length >= 5 && domain === squash(name);
  if (!pickBestEmail([email], host) && !ownName) return;
  if (!found.emails.some(item => item.value === email)) found.emails.push({ value: email, ...evidence });
}

function addWhatsapp(found: Found, text: string, evidence: Evidence) {
  const links = text.matchAll(/(?:wa\.me\/(?:message\/[A-Za-z0-9]+|\+?\d{10,15})|wa\.link\/[A-Za-z0-9]+|whatsapp\.com\/send\/?\?(?:[^"'\s<>\\]*?&(?:amp;)?)?phone=(?:\+|%2B)?\d{10,15})/gi);
  for (const [link] of links) {
    const number = /(?:wa\.me\/\+?|phone=(?:\+|%2B)?)(\d{10,15})/i.exec(link)?.[1] ?? null;
    const key = number?.slice(-10) ?? `https://${link}`;
    if (found.whatsapp.some(item => (item.number?.slice(-10) ?? item.link) === key)) continue;
    found.whatsapp.push({ number, link: `https://${link}`, ...evidence });
  }
}

function addPerson(found: Found, name: string, role: string, evidence: Evidence) {
  if (!found.people.some(item => item.name === name)) found.people.push({ name, role, ...evidence });
}

/** "Gerente General: Nombre Apellido". Solo lo escrito así; no se deduce ningún nombre. */
function readPeople(found: Found, text: string, evidence: Evidence) {
  const named = /(?:[Gg]erente(?: [Gg]eneral| de [Cc]ompras| de [Vv]entas)?|[Dd]ueñ[oa]|[Pp]ropietari[oa]|[Ff]undador[a]?|(?:[Jj]efe|[Ee]ncargad[oa]) de [Cc]ompras)\s*[:,]\s*(\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+){1,3})/gu;
  for (const match of text.matchAll(named)) addPerson(found, match[1], match[0].slice(0, match[0].indexOf(match[1])).replace(/[\s:,]+$/, ''), evidence);
}

const visibleText = (html: string) => decodeEntities(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');

function readPage(found: Found, html: string, url: URL, group: Group, via: string, platform?: string) {
  const evidence: Evidence = { source: url.href, seen: 'pagina', via };
  const mailtos = [...html.matchAll(/mailto:([^"'?\s>\\&]+)/gi)].map(match => { try { return decodeURIComponent(match[1]); } catch { return match[1]; } });
  for (const email of [...mailtos, ...(html.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? [])]) {
    addEmail(found, email, url.host, group.name, evidence, platform);
  }
  addWhatsapp(found, html, evidence);
  readPeople(found, visibleText(html), evidence);
}

type Page = { html: string; url: URL; blocked: boolean };
type Visit = (url: URL) => Promise<Page>;

/** Una página, sin insistir: ante un bloqueo o un reto anti-bots se deja ese sitio. */
function visitor(run: ContactRun): Visit {
  const cache = new Map<string, Page>();
  const load = run.deps.fetchPage ?? fetchPage;
  return async url => {
    const cached = cache.get(url.href);
    if (cached) return cached;
    // Instagram prohíbe la lectura automática: no se pide aunque algo lo enlace como web.
    if (run.blockedHosts.has(url.hostname) || INSTAGRAM_HOST.test(url.hostname)) return { html: '', url, blocked: true };
    await sleep(700);
    let page = await load(url.href, TIMEOUT_MS, MAX_CHARS);
    // Sin respuesta (corte o demora, no un bloqueo): un solo reintento.
    if (page.status === 0) page = await load(url.href, TIMEOUT_MS, MAX_CHARS);
    const blocked = [401, 403, 429, 503].includes(page.status) || CHALLENGE.test(page.html);
    if (blocked) run.blockedHosts.add(url.hostname);
    const result = { html: blocked ? '' : page.html, url: parseUrl(page.url) ?? url, blocked };
    cache.set(url.href, result);
    return result;
  };
}

async function readWebsite(found: Found, group: Group, visit: Visit) {
  const website = group.website;
  if (!website) return;
  if (SOCIAL_HOSTS.test(website.hostname)) {
    // No se entra a redes (piden sesión): si Maps da un enlace de WhatsApp, ese ya es el contacto.
    addWhatsapp(found, website.href, { source: website.href, seen: 'ficha', via: 'ficha de Maps' });
    return;
  }
  const linktrees = new Set<string>();
  const addLinktrees = (html: string) => {
    for (const [, path] of html.matchAll(/linktr\.ee\/([A-Za-z0-9._-]+)/gi)) linktrees.add(`https://linktr.ee/${path}`);
  };
  if (LINKTREE_HOST.test(website.hostname)) {
    linktrees.add(website.href);
  } else {
    const queue = [website, new URL('/', website)];
    const guesses = ['/contacto', '/nosotros', '/contact'].map(path => new URL(path, website));
    const visited = new Set<string>();
    for (let index = 0; visited.size < MAX_SITE_PAGES; index += 1) {
      if (index === queue.length) queue.push(...guesses.splice(0));
      const next = queue[index];
      if (!next) break;
      if (visited.has(next.href)) continue;
      visited.add(next.href);
      const page = await visit(next);
      if (page.blocked) break;
      if (!page.html) continue;
      readPage(found, page.html, page.url, group, 'web propia', platformOf(page.url.hostname, group.name));
      addLinktrees(page.html);
      // Los enlaces que el sitio llama contacto/nosotros van antes que las rutas supuestas.
      for (const [, href] of page.html.matchAll(/href=["']([^"'#]+)["']/gi)) {
        const link = parseUrl(href, page.url.href);
        if (link && link.host === page.url.host && CONTACT_PATH.test(link.pathname) && !queue.some(item => item.href === link.href)) queue.push(link);
      }
    }
  }
  for (const linktree of [...linktrees].slice(0, 2)) {
    const page = await visit(new URL(linktree));
    if (page.html) readPage(found, page.html, page.url, group, 'Linktree', 'linktr');
  }
}

const nameIn = (text: string, name: string) => mentionsBusiness(text, name) || (squash(name).length >= 8 && squash(text).includes(squash(name)));
const distinctiveTokens = (name: string) => nameTokens(name).filter(token => !GENERIC.has(token));
const hasMapsPhone = (text: string, group: Group) => group.phones.some(phone => digits(text).includes(phone));
const inPlace = (text: string, group: Group) =>
  group.cities.some(city => fold(text).includes(fold(city))) || group.addresses.some(street => squash(text).includes(street));

/** El dominio lleva el nombre distintivo del negocio, o es la web que da Maps. */
function isOwnSite(url: URL, group: Group): boolean {
  if (SOCIAL_HOSTS.test(url.hostname) || LINKTREE_HOST.test(url.hostname)) return false;
  const host = url.hostname.replace(/^www\./, '');
  if (group.website && host === group.website.hostname.replace(/^www\./, '')) return true;
  const root = squash(host.split('.')[0]);
  return distinctiveTokens(group.name).some(token => token.length >= 5 && root.includes(token)) || root === squash(group.name);
}

/** ¿La página es de este negocio? Nombre en el título y además su teléfono, ciudad o dirección. */
function pageIsBusiness(html: string, url: URL, group: Group): boolean {
  const title = decodeEntities(/<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? '');
  if (!nameIn(title, group.name)) return false;
  const text = visibleText(html);
  // En su propia web la ciudad puede estar en cualquier parte.
  if (hasMapsPhone(text, group) || (isOwnSite(url, group) && inPlace(text, group))) return true;
  // En una ajena, la ciudad solo en la cabecera o en los datos estructurados: los directorios listan todas en su menú.
  const about = [title, ...[...html.matchAll(/<meta[^>]+description[^>]*>|<script[^>]+ld\+json[^>]*>[\s\S]*?<\/script>/gi)].map(match => match[0])].join(' ');
  return inPlace(decodeEntities(about), group);
}

/** ¿El resultado de búsqueda es claramente este negocio? Nombre en título o URL, y además ciudad, teléfono o dominio propio. */
function isSameBusiness(result: SerperWebResult, group: Group): boolean {
  const head = `${result.title} ${result.link}`;
  const all = `${head} ${result.snippet}`;
  const url = parseUrl(result.link);
  if (url && group.website && !SOCIAL_HOSTS.test(url.hostname) && !LINKTREE_HOST.test(url.hostname) && url.hostname.replace(/^www\./, '') === group.website.hostname.replace(/^www\./, '')) return true;
  if (!nameIn(head, group.name)) return false;
  if (hasMapsPhone(all, group)) return true;
  const distinctive = distinctiveTokens(group.name);
  if (!distinctive.length) return false;
  return inPlace(all, group) || (distinctive.length >= 2 && /venezuela|\+58/.test(fold(all)));
}

/** Página ajena a la web de Maps: solo cuenta si es de este negocio. De un directorio solo se toma el correo (su WhatsApp suele ser suyo). */
function readOtherPage(found: Found, page: Page, group: Group, via: string) {
  if (!page.html || !pageIsBusiness(page.html, page.url, group)) return;
  const own = isOwnSite(page.url, group);
  const read = emptyFound();
  readPage(read, page.html, page.url, group, own ? 'web propia' : via, platformOf(page.url.hostname, group.name));
  if (own) found.whatsapp.push(...read.whatsapp);
  for (const item of read.people) addPerson(found, item.name, item.role, item);
  // El correo del propio directorio (info@directorio) no vale: se filtra sin el dominio de la página.
  for (const item of read.emails) {
    const filtered = emptyFound();
    addEmail(filtered, item.value, own ? page.url.host : group.website?.host ?? '', group.name, item);
    for (const email of filtered.emails) {
      const known = found.emails.findIndex(other => other.value === email.value);
      if (known < 0) found.emails.push(email);
      else if (found.emails[known].seen === 'extracto') found.emails[known] = email;
    }
  }
}

/** Infoguía (directorio venezolano): su buscador es gratis y lleva a la ficha, o a una lista donde se elige por nombre. */
async function readDirectory(found: Found, group: Group, visit: Visit) {
  let page = await visit(new URL(`https://infoguia.com/busqueda.asp?txt=${encodeURIComponent(group.name)}`));
  if (!/\/is\.asp/i.test(page.url.pathname)) {
    const slug = fold(group.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const cities = group.cities.map(city => fold(city).replace(/\s+/g, '-'));
    const links = [...page.html.matchAll(/href="([^"#]*is\.asp\?[^"#]*emp=[^"#]*)/gi)]
      .map(match => match[1].replace(/&amp;/g, '&'))
      .filter(link => link.includes(`emp=${slug}`));
    const link = links.find(item => cities.some(city => item.includes(city))) ?? links[0];
    if (!link) return;
    page = await visit(new URL(link, 'https://infoguia.com/'));
  }
  readOtherPage(found, page, group, 'Infoguía');
}

async function readResults(found: Found, results: SerperWebResult[], group: Group, visit: Visit, via: string) {
  const readPages = new Set<string>();
  for (const result of results.filter(item => isSameBusiness(item, group))) {
    const url = parseUrl(result.link);
    if (!url) continue;
    const text = `${result.title} ${result.snippet}`;
    const evidence: Evidence = { source: result.link, seen: 'extracto', via };
    const host = isOwnSite(url, group) ? url.host : group.website?.host ?? '';
    for (const email of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? []) addEmail(found, email, host, group.name, evidence);
    addWhatsapp(found, `${result.link} ${result.snippet}`, evidence);
    readPeople(found, text, evidence);
    if (!SOCIAL_HOSTS.test(url.hostname) && !LINKTREE_HOST.test(url.hostname) && readPages.size < 3 && !readPages.has(url.href)) {
      readPages.add(url.href);
      readOtherPage(found, await visit(url), group, 'página de la búsqueda');
    }
  }
}

/** `undefined`: el DNS no respondió, así que no se sabe. */
async function hasMx(run: ContactRun, domain: string): Promise<boolean | undefined> {
  if (!run.mx.has(domain)) {
    try {
      run.mx.set(domain, (await (run.deps.resolveMx ?? resolveMx)(domain)).some(record => record.exchange && record.exchange !== '.'));
    } catch (error) {
      run.mx.set(domain, ['ENOTFOUND', 'ENODATA'].includes((error as NodeJS.ErrnoException).code ?? '') ? false : undefined);
    }
  }
  return run.mx.get(domain);
}

/** Persona cuyo nombre lleva el buzón, leída en la misma fuente: solo entonces el contacto es suyo. */
const ownerOf = (found: Found, mailbox: string, source: string) =>
  found.people.find(person => person.source === source && nameTokens(person.name).some(token => token.length >= 4 && squash(mailbox).includes(token)));

/** Nivel y motivo de cada correo y WhatsApp; lo que no se sostiene no sale. */
async function classify(found: Found, group: Group, run: ContactRun, visit: Visit): Promise<WholesalerContact[]> {
  const contacts: WholesalerContact[] = [];
  for (const item of found.emails) {
    const [mailbox, domain] = item.value.split('@');
    // compras@ y proveedores@ son justo a quien se le escribe aquí.
    if (NON_COMMERCIAL_MAILBOX.test(item.value) && !/^(?:compras|proveedores)$/.test(mailbox)) continue; // buzón no comercial
    const mx = await hasMx(run, domain);
    if (mx === false) continue; // el dominio no recibe correo
    const url = parseUrl(item.source)!;
    const own = isOwnSite(url, group) || item.via === 'Linktree';
    let level: Level = own ? 'B' : 'C';
    let reason = own ? `publicado en ${item.via}` : `en ${item.via}, página de un tercero confirmada como este negocio`;
    if (item.seen === 'extracto') {
      const page = SOCIAL_HOSTS.test(url.hostname) || LINKTREE_HOST.test(url.hostname) ? undefined : await visit(url);
      level = 'C';
      if (!page?.html) reason = 'solo en el extracto de búsqueda: la página no se pudo leer (sin confirmar)';
      else if (!own && !pageIsBusiness(page.html, page.url, group)) continue; // la página del extracto no es claramente este negocio
      else if (fold(page.html).includes(item.value)) {
        level = own ? 'B' : 'C';
        reason = own ? 'comprobado en la página de su web' : 'comprobado en una página de un tercero sobre el negocio';
      } else if (OBFUSCATED.test(page.html)) reason = 'solo en el extracto: la página protege sus correos y no se decodifican (sin confirmar)';
      else continue; // la página fuente no publica ese correo
    }
    const person = level === 'B' ? ownerOf(found, mailbox, item.source) : undefined;
    contacts.push({
      kind: 'correo', value: item.value, level: person ? 'A' : level,
      reason: `${reason}${person ? `; buzón de ${person.name} (${person.role})` : ''}${mx ? '' : '; MX sin comprobar'}`,
      source: item.source, via: item.via, person: person?.name,
    });
  }
  for (const item of found.whatsapp) {
    // Fuera: enlace sin número a la vista, el mismo teléfono de Maps, o visto solo en un extracto.
    if (!item.number || group.phones.includes(item.number.slice(-10)) || item.seen === 'extracto') continue;
    if (contacts.some(other => other.kind === 'whatsapp' && other.value.slice(-10) === item.number!.slice(-10))) continue;
    contacts.push({ kind: 'whatsapp', value: item.number, level: 'B', reason: `WhatsApp distinto al de Maps publicado en ${item.via}`, source: item.source, via: item.via });
  }
  return contacts.sort((a, b) => a.level.localeCompare(b.level));
}

export function groupBusinesses<B extends Business>(businesses: B[]): Group<B>[] {
  const groups = new Map<string, Group<B>>();
  for (const business of businesses) {
    const name = cleanName(business.display_name);
    const website = parseUrl(business.website_url);
    const shared = website && !SOCIAL_HOSTS.test(website.hostname) && !LINKTREE_HOST.test(website.hostname) && !platformOf(website.hostname, name);
    const key = shared ? website.hostname.replace(/^www\./, '') : squash(name);
    const group = groups.get(key) ?? { key, name, website, cities: [], phones: [], addresses: [], branches: [] };
    groups.set(key, group);
    group.branches.push(business);
    if (business.city && !group.cities.includes(business.city)) group.cities.push(business.city);
    const phone = digits(business.phone ?? '').slice(-10);
    if (phone.length === 10) group.phones.push(phone);
    // Un tramo de calle lo bastante largo para identificar; códigos de local o de mapa no sirven.
    const street = (business.address ?? '').split(',').map(squash).find(part => part.length >= 14);
    if (street) group.addresses.push(street);
  }
  return [...groups.values()];
}

/**
 * Los contactos de un negocio, mejores primero. `paid`: consulta el cupo y anota el crédito justo
 * antes de pagar. `complete` es falso si la búsqueda hacía falta y no llegó a correr o falló: lo
 * gratis vale, pero el negocio sigue pendiente. Un sitio que bloquea cuenta como leído.
 */
export async function findContacts(group: Group, run: ContactRun, paid: () => Promise<boolean>): Promise<{ contacts: WholesalerContact[]; complete: boolean; rejected?: boolean }> {
  const found = emptyFound();
  const visit = visitor(run);
  await readWebsite(found, group, visit);
  await readDirectory(found, group, visit);
  const contacts = await classify(found, group, run, visit);
  if (contacts.some(contact => contact.kind === 'correo')) return { contacts, complete: true };

  const search = run.deps.search === undefined ? (isSerperConfigured() ? searchSerperWeb : null) : run.deps.search;
  if (!search || !(await paid())) return { contacts, complete: false };
  await sleep(250); // Serper admite 5 consultas por segundo.
  const answer = await search(`"${group.name}" ${group.cities[0] ?? 'Venezuela'} ("@gmail.com" OR "@hotmail.com") distribuidor`, 've', paid);
  if (!answer) return { contacts, complete: false, ...(answer === null ? { rejected: true } : {}) };
  await readResults(found, answer, group, visit, 'búsqueda: correo gratuito y redes');
  return { contacts: await classify(found, group, run, visit), complete: true };
}

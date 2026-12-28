/**
 * Canales de contacto para reclutar distribuidores mayoristas, mejores que el teléfono de Maps.
 * Cada contacto sale con nivel y motivo: A = persona con nombre (dueño, gerente, compras) con correo
 * o número propio; B = correo o WhatsApp distinto publicado por el negocio (su web, Linktree o
 * perfil); C = correo de un directorio o solo de un extracto de búsqueda. Instagram solo y el
 * teléfono de Maps no cuentan. Lo que no se sostiene queda en `discarded` con el porqué. No toca la base.
 *
 *   node --experimental-strip-types --import ./scripts/ts-resolver.mjs scripts/wholesaler-contacts.ts \
 *     [--input .muestra-mayoristas.json] [--out .contactos-mayoristas.json] [--max-credits 100]
 *
 * Fuentes gratis (siempre): web del negocio, Linktree, Infoguía y la ficha pública de Instagram. La
 * búsqueda solo corre con SERPER_API_KEY (`node --env-file=.env …`). La salida lleva datos
 * personales: no se versiona.
 */
import { resolveMx } from 'node:dns/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fetchPage, isPlausibleEmail, pickBestEmail, pickInstagram } from '../src/lib/contact-scrape';
import { NON_COMMERCIAL_MAILBOX } from '../src/lib/contact-verify';
import { searchSerperWeb, SERPER_WEB_CREDITS, type SerperWebResult } from '../src/lib/serper-web';
import { companyName, mentionsBusiness, nameTokens, pickKeyContact } from '../src/lib/fair-leads-search';

type Business = { display_name: string; city?: string | null; phone?: string | null; website_url?: string | null; address?: string | null };
/** Un negocio con todas sus sucursales: se busca una sola vez. `phones`: últimos 10 dígitos de los de Maps. */
type Group = { name: string; website?: URL; cities: string[]; phones: string[]; addresses: string[]; branches: Business[] };
/** `pagina`: leído en la página `source`; `extracto`: solo visto en el resultado de búsqueda; `ficha`: es la web que da Maps. */
type Evidence = { source: string; seen: 'pagina' | 'extracto' | 'ficha'; via: string };
type Found = {
  emails: Array<{ value: string } & Evidence>;
  whatsapp: Array<{ number: string | null; link: string } & Evidence>;
  instagram: Array<{ value: string } & Evidence>;
  people: Array<{ name: string; role: string } & Evidence>;
  /** Páginas con un correo ofuscado o protegido: no se decodifica, se deja para verlo a mano. */
  protectedEmailPages: string[];
  notes: string[];
};
type Level = 'A' | 'B' | 'C';
type Contact = { kind: 'correo' | 'whatsapp'; value: string; level: Level; reason: string; source: string; via: string; person?: string };
type Discarded = { kind: string; value: string; why: string; source: string };

const emptyFound = (): Found => ({ emails: [], whatsapp: [], instagram: [], people: [], protectedEmailPages: [], notes: [] });
const ROLE = /gerente|due[ñn][oa]|propietari|compras|owner|manager|buyer|purchasing|founder|fundador|director|president|ceo/i;

const { values: args } = parseArgs({
  options: {
    input: { type: 'string', default: '.muestra-mayoristas.json' },
    out: { type: 'string', default: '.contactos-mayoristas.json' },
    'max-credits': { type: 'string', default: '100' },
  },
});
const maxCredits = Number(args['max-credits']);
if (!Number.isInteger(maxCredits) || maxCredits < 0) throw new Error('--max-credits debe ser un entero >= 0');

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

/** En "tienda.plataforma.shop" la plataforma no es el negocio: su correo e Instagram se descartan. */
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

function addInstagram(found: Found, value: string, evidence: Evidence) {
  const key = value.toLowerCase().replace(/\.+$/, '');
  if (!found.instagram.some(item => item.value.toLowerCase() === key)) found.instagram.push({ value: value.replace(/\.+$/, ''), ...evidence });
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
  if (OBFUSCATED.test(html) && !found.protectedEmailPages.includes(url.href)) found.protectedEmailPages.push(url.href);
  addWhatsapp(found, html, evidence);
  readPeople(found, visibleText(html), evidence);
  for (const [link] of html.matchAll(/instagram\.com\/[A-Za-z0-9._]{1,30}/gi)) {
    const handle = pickInstagram(link);
    if (!handle || /linktr/i.test(handle) || (platform && squash(handle).includes(platform))) continue;
    addInstagram(found, handle, evidence);
  }
}

type Page = { html: string; url: URL; blocked: boolean };
const pageCache = new Map<string, Page>();
/** Sitios que respondieron con bloqueo o reto: no se vuelve a pedirles nada en la corrida. */
const blockedHosts = new Set<string>();

/** Una página, sin insistir: ante un bloqueo o un reto anti-bots se deja ese sitio. */
async function visit(found: Found, url: URL): Promise<Page> {
  const cached = pageCache.get(url.href);
  if (cached) return cached;
  if (blockedHosts.has(url.hostname)) {
    found.notes.push(`Sin leer ${url.href}: el sitio ya había bloqueado.`);
    return { html: '', url, blocked: true };
  }
  await sleep(700);
  let page = await fetchPage(url.href, TIMEOUT_MS, MAX_CHARS);
  // Sin respuesta (corte o demora, no un bloqueo): un solo reintento.
  if (page.status === 0) page = await fetchPage(url.href, TIMEOUT_MS, MAX_CHARS);
  const blocked = [401, 403, 429, 503].includes(page.status) || CHALLENGE.test(page.html);
  if (blocked) {
    blockedHosts.add(url.hostname);
    found.notes.push(`Bloqueo o reto en ${url.href} (HTTP ${page.status}); no se insiste.`);
  } else if (!page.html) found.notes.push(`No se pudo leer ${url.href} (HTTP ${page.status}).`);
  const result = { html: blocked ? '' : page.html, url: parseUrl(page.url) ?? url, blocked };
  pageCache.set(url.href, result);
  return result;
}

async function readWebsite(found: Found, group: Group) {
  const website = group.website;
  if (!website) return;
  if (SOCIAL_HOSTS.test(website.hostname)) {
    // No se entra a redes (piden sesión): la dirección que da Maps ya es el contacto.
    const handle = /(?:^|\.)instagram\.com$/i.test(website.hostname) ? pickInstagram(website.href) : undefined;
    if (handle) addInstagram(found, handle, { source: website.href, seen: 'ficha', via: 'ficha de Maps' });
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
      const page = await visit(found, next);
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
    const page = await visit(found, new URL(linktree));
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

/** Página ajena a la web de Maps: solo cuenta si es de este negocio. De un directorio solo se toma el correo (su WhatsApp e Instagram suelen ser suyos). */
function readOtherPage(found: Found, page: Page, group: Group, via: string) {
  if (!page.html || !pageIsBusiness(page.html, page.url, group)) return;
  const own = isOwnSite(page.url, group);
  const read = emptyFound();
  readPage(read, page.html, page.url, group, own ? 'web propia' : via, platformOf(page.url.hostname, group.name));
  if (own) {
    found.whatsapp.push(...read.whatsapp);
  }
  // El de un directorio es solo candidato: el perfil tiene que confirmar nombre y lugar.
  for (const item of read.instagram) {
    if (!(via === 'Infoguía' && /infoguia/i.test(item.value))) addInstagram(found, item.value, item);
  }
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
  found.protectedEmailPages.push(...read.protectedEmailPages.filter(link => !found.protectedEmailPages.includes(link)));
}

/** Infoguía (directorio venezolano): su buscador es gratis y lleva a la ficha, o a una lista donde se elige por nombre. */
async function readDirectory(found: Found, group: Group) {
  let page = await visit(found, new URL(`https://infoguia.com/busqueda.asp?txt=${encodeURIComponent(group.name)}`));
  if (!/\/is\.asp/i.test(page.url.pathname)) {
    const slug = fold(group.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const cities = group.cities.map(city => fold(city).replace(/\s+/g, '-'));
    const links = [...page.html.matchAll(/href="([^"#]*is\.asp\?[^"#]*emp=[^"#]*)/gi)]
      .map(match => match[1].replace(/&amp;/g, '&'))
      .filter(link => link.includes(`emp=${slug}`));
    const link = links.find(item => cities.some(city => item.includes(city))) ?? links[0];
    if (!link) return;
    page = await visit(found, new URL(link, 'https://infoguia.com/'));
  }
  readOtherPage(found, page, group, 'Infoguía');
}

async function readResults(found: Found, results: SerperWebResult[], group: Group, readPages: Set<string>, via: string) {
  const matches = results.filter(result => isSameBusiness(result, group));
  const person = pickKeyContact(matches, group.name);
  if (person && ROLE.test(person.role)) addPerson(found, person.name, person.role, { source: person.url, seen: 'extracto', via });
  for (const result of matches) {
    const url = parseUrl(result.link);
    if (!url) continue;
    const text = `${result.title} ${result.snippet}`;
    const evidence: Evidence = { source: result.link, seen: 'extracto', via };
    const host = isOwnSite(url, group) ? url.host : group.website?.host ?? '';
    for (const email of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? []) addEmail(found, email, host, group.name, evidence);
    addWhatsapp(found, `${result.link} ${result.snippet}`, evidence);
    // Solo el perfil (no una publicación ajena que lo menciona).
    if (/(?:^|\.)instagram\.com$/i.test(url.hostname) && /^\/[A-Za-z0-9._]+\/?$/.test(url.pathname)) {
      const handle = pickInstagram(result.link);
      if (handle) addInstagram(found, handle, evidence);
    }
    readPeople(found, text, evidence);
    if (!SOCIAL_HOSTS.test(url.hostname) && !LINKTREE_HOST.test(url.hostname) && readPages.size < 3 && !readPages.has(url.href)) {
      readPages.add(url.href);
      readOtherPage(found, await visit(found, url), group, 'página de la búsqueda');
    }
  }
}

let instagramClosed = false;
/**
 * Ficha pública del perfil, pedida sin sesión y sin fingir ser un navegador ni un rastreador: con
 * agente de navegador Instagram devuelve una página vacía. Ante un bloqueo se deja Instagram.
 */
async function readProfile(handle: string): Promise<{ url: string; title: string; bio: string } | undefined> {
  if (instagramClosed) return undefined;
  const url = `https://www.instagram.com/${handle.slice(1)}/`;
  await sleep(1500);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if ([401, 403, 429].includes(response.status) || /\/(?:accounts\/login|challenge)/.test(response.url)) {
      instagramClosed = true;
      return undefined;
    }
    if (!response.ok) return undefined;
    const html = await response.text();
    const meta = (attribute: string) => decodeEntities(new RegExp(`<meta[^>]+content="([^"]*)"[^>]*${attribute}|<meta[^>]+${attribute}[^>]*content="([^"]*)"`, 'i').exec(html)?.slice(1).find(Boolean) ?? '');
    const title = meta('property="og:title"');
    return title.toLowerCase().includes(`@${handle.slice(1).toLowerCase()}`) ? { url, title, bio: meta('name="description"') } : undefined;
  } catch {
    return undefined;
  }
}

type Profile = { handle: string; status: string; source: string };

/** Confirma cada Instagram y toma correo o WhatsApp de su descripción pública. */
async function checkInstagram(found: Found, group: Group, discarded: Discarded[]): Promise<Profile[]> {
  const profiles: Profile[] = [];
  for (const item of found.instagram.slice(0, 4)) {
    const declared = item.seen === 'ficha' || (item.seen === 'pagina' && (item.via === 'web propia' || item.via === 'Linktree'));
    const profile = await readProfile(item.value);
    if (!profile) {
      if (declared) profiles.push({ handle: item.value, status: `enlazado por ${item.via}; no se pudo leer el perfil`, source: item.source });
      else discarded.push({ kind: 'instagram', value: item.value, why: 'no se pudo leer el perfil y solo salió en la búsqueda', source: item.source });
      continue;
    }
    const text = `${profile.title} ${profile.bio}`;
    const located = hasMapsPhone(text, group) || inPlace(text, group);
    if (!declared && !(located && (nameIn(text, group.name) || hasMapsPhone(text, group)))) {
      discarded.push({ kind: 'instagram', value: item.value, why: 'el perfil no confirma nombre y ciudad, dirección o teléfono', source: profile.url });
      continue;
    }
    profiles.push({ handle: item.value, status: declared ? `perfil leído; enlazado por ${item.via}` : 'perfil leído; coincide nombre y lugar o teléfono', source: profile.url });
    const evidence: Evidence = { source: profile.url, seen: 'pagina', via: 'perfil de Instagram' };
    for (const email of profile.bio.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? []) addEmail(found, email, group.website?.host ?? '', group.name, evidence);
    addWhatsapp(found, profile.bio, evidence);
    for (const [, number] of profile.bio.matchAll(/(?:whats?app|wsp|\bws\b)\D{0,15}((?:\+?58|0)[\s().-]*4\d{2}(?:[\s().-]*\d){7})/gi)) {
      addWhatsapp(found, `wa.me/58${digits(number).slice(-10)}`, evidence);
    }
    readPeople(found, profile.bio, evidence);
  }
  return profiles;
}

const mxCache = new Map<string, boolean | undefined>();
/** `undefined`: el DNS no respondió, así que no se sabe. */
async function hasMx(domain: string): Promise<boolean | undefined> {
  if (!mxCache.has(domain)) {
    try {
      mxCache.set(domain, (await resolveMx(domain)).some(record => record.exchange && record.exchange !== '.'));
    } catch (error) {
      mxCache.set(domain, ['ENOTFOUND', 'ENODATA'].includes((error as NodeJS.ErrnoException).code ?? '') ? false : undefined);
    }
  }
  return mxCache.get(domain);
}

/** Persona cuyo nombre lleva el buzón, leída en la misma fuente: solo entonces el contacto es suyo. */
const ownerOf = (found: Found, mailbox: string, source: string) =>
  found.people.find(person => person.source === source && nameTokens(person.name).some(token => token.length >= 4 && squash(mailbox).includes(token)));

/** Nivel y motivo de cada correo y WhatsApp; lo que no se sostiene va a `discarded`. */
async function classify(found: Found, group: Group, discarded: Discarded[]): Promise<Contact[]> {
  const contacts: Contact[] = [];
  for (const item of found.emails) {
    const drop = (why: string) => discarded.push({ kind: 'correo', value: item.value, why, source: item.source });
    const [mailbox, domain] = item.value.split('@');
    // compras@ y proveedores@ son justo a quien se le escribe aquí.
    if (NON_COMMERCIAL_MAILBOX.test(item.value) && !/^(?:compras|proveedores)$/.test(mailbox)) { drop('buzón no comercial'); continue; }
    const mx = await hasMx(domain);
    if (mx === false) { drop('el dominio no recibe correo (sin MX)'); continue; }
    const url = parseUrl(item.source)!;
    const own = isOwnSite(url, group) || item.via === 'Linktree' || item.via === 'perfil de Instagram';
    let level: Level = own ? 'B' : 'C';
    let reason = own ? `publicado en ${item.via}` : `en ${item.via}, página de un tercero confirmada como este negocio`;
    if (item.seen === 'extracto') {
      const page = SOCIAL_HOSTS.test(url.hostname) || LINKTREE_HOST.test(url.hostname) ? undefined : await visit(found, url);
      level = 'C';
      if (!page?.html) reason = 'solo en el extracto de búsqueda: la página no se pudo leer (sin confirmar)';
      else if (!own && !pageIsBusiness(page.html, page.url, group)) { drop('la página del extracto no es claramente este negocio'); continue; }
      else if (fold(page.html).includes(item.value)) {
        level = own ? 'B' : 'C';
        reason = own ? 'comprobado en la página de su web' : 'comprobado en una página de un tercero sobre el negocio';
      } else if (OBFUSCATED.test(page.html)) reason = 'solo en el extracto: la página protege sus correos y no se decodifican (sin confirmar)';
      else { drop('la página fuente no publica ese correo'); continue; }
    }
    const person = level === 'B' ? ownerOf(found, mailbox, item.source) : undefined;
    contacts.push({
      kind: 'correo', value: item.value, level: person ? 'A' : level,
      reason: `${reason}${person ? `; buzón de ${person.name} (${person.role})` : ''}${mx ? '' : '; MX sin comprobar'}`,
      source: item.source, via: item.via, person: person?.name,
    });
  }
  for (const item of found.whatsapp) {
    const value = item.number ?? item.link;
    const drop = (why: string) => discarded.push({ kind: 'whatsapp', value, why, source: item.source });
    if (!item.number) drop('enlace sin número a la vista: no se sabe si es otra línea');
    else if (group.phones.includes(item.number.slice(-10))) drop('es el mismo teléfono de Maps');
    else if (item.seen === 'extracto') drop('solo en el extracto de búsqueda, sin confirmar');
    else if (!contacts.some(other => other.kind === 'whatsapp' && other.value.slice(-10) === item.number!.slice(-10))) {
      contacts.push({ kind: 'whatsapp', value: item.number, level: 'B', reason: `WhatsApp distinto al de Maps publicado en ${item.via}`, source: item.source, via: item.via });
    }
  }
  return contacts.sort((a, b) => a.level.localeCompare(b.level));
}

function groupBusinesses(businesses: Business[]): Group[] {
  const groups = new Map<string, Group>();
  for (const business of businesses) {
    const name = cleanName(business.display_name);
    const website = parseUrl(business.website_url);
    const shared = website && !SOCIAL_HOSTS.test(website.hostname) && !LINKTREE_HOST.test(website.hostname) && !platformOf(website.hostname, name);
    const key = shared ? website.hostname.replace(/^www\./, '') : squash(name);
    const group = groups.get(key) ?? { name, website, cities: [], phones: [], addresses: [], branches: [] };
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

/** Por tandas (todos los negocios, luego la siguiente consulta): si se agota el tope, nadie se queda sin la primera. */
const QUERIES: Array<{ label: string; needed: (found: Found) => boolean; query: (name: string, city: string) => string }> = [
  { label: 'búsqueda: correo', needed: found => !found.emails.length, query: (name, city) => `"${name}" ${city} correo contacto` },
  { label: 'búsqueda: instagram', needed: found => !found.instagram.length, query: (name, city) => `"${name}" ${city} instagram` },
  { label: 'búsqueda: correo gratuito y redes', needed: found => !found.emails.length, query: (name, city) => `"${name}" ${city} ("@gmail.com" OR "@hotmail.com") distribuidor` },
  { label: 'búsqueda: dueño o compras', needed: found => !found.people.length, query: (name, city) => `"${name}" ${city} Venezuela (propietario OR dueño OR "gerente general" OR "gerente de compras" OR fundador)` },
];

const businesses = JSON.parse(readFileSync(args.input!, 'utf8')) as Business[];
const results = groupBusinesses(businesses).map(group => ({ group, found: emptyFound() }));
for (const [index, { group, found }] of results.entries()) {
  console.error(`[${index + 1}/${results.length}] ${group.name}`);
  await readWebsite(found, group);
  await readDirectory(found, group);
}

const hasKey = Boolean(process.env.SERPER_API_KEY?.trim());
let credits = 0;
let failedSearches = 0;
let capped = false;
const creditsByQuery = new Map<string, number>();
if (!hasKey) {
  console.log('Sin SERPER_API_KEY: solo fuentes gratis; no hubo búsqueda.');
} else {
  const readPages = results.map(() => new Set<string>());
  search: for (const step of QUERIES) {
    console.error(`${step.label} (${credits}/${maxCredits} créditos)`);
    for (const [index, { group, found }] of results.entries()) {
      if (!step.needed(found)) continue;
      if (credits + SERPER_WEB_CREDITS > maxCredits) { capped = true; break search; }
      credits += SERPER_WEB_CREDITS;
      creditsByQuery.set(step.label, (creditsByQuery.get(step.label) ?? 0) + SERPER_WEB_CREDITS);
      await sleep(250); // Serper admite 5 consultas por segundo.
      const answer = await searchSerperWeb(step.query(group.name, group.cities[0] ?? 'Venezuela'), 've');
      if (!answer) { failedSearches += 1; continue; }
      await readResults(found, answer, group, readPages[index], step.label);
    }
  }
}

console.error('Comprobando perfiles, correos y WhatsApp…');
const report = [];
for (const { group, found } of results) {
  const discarded: Discarded[] = [];
  const instagram = await checkInstagram(found, group, discarded);
  const contacts = await classify(found, group, discarded);
  report.push({
    name: group.name,
    level: contacts[0]?.level ?? 'nada',
    branches: group.branches.map(branch => ({ name: branch.display_name, city: branch.city, mapsPhone: branch.phone, website: branch.website_url })),
    contacts,
    instagram,
    /** Personas vistas sin correo ni número propio: no suben el nivel. */
    people: found.people.filter(person => !contacts.some(contact => contact.person === person.name)),
    discarded,
    protectedEmailPages: found.protectedEmailPages,
    notes: found.notes,
  });
}

const levels = Object.fromEntries(['A', 'B', 'C', 'nada'].map(level => [level, report.filter(row => row.level === level).length]));
/** Qué fuente dio contactos: negocios y contactos por cada una, con los créditos de cada consulta. */
const sources = [...new Set([...report.flatMap(row => row.contacts.map(contact => contact.via)), ...creditsByQuery.keys()])].map(via => ({
  fuente: via,
  contactos: report.flatMap(row => row.contacts).filter(contact => contact.via === via).length,
  negocios: report.filter(row => row.contacts.some(contact => contact.via === via)).length,
  creditos: creditsByQuery.get(via) ?? 0,
}));
const summary = {
  filas: businesses.length,
  negocios: report.length,
  niveles: levels,
  conInstagramConfirmado: report.filter(row => row.instagram.length).length,
  personasSinContacto: report.reduce((total, row) => total + row.people.length, 0),
  creditos: credits,
  topeCreditos: maxCredits,
  topeAlcanzado: capped,
  busquedasFallidas: failedSearches,
  sitiosBloqueados: [...blockedHosts, ...(instagramClosed ? ['instagram.com'] : [])],
};
writeFileSync(args.out!, JSON.stringify({ summary, sources, businesses: report }, null, 2));
for (const level of ['A', 'B', 'C', 'nada']) {
  console.log(`\nNivel ${level} (${levels[level]})`);
  for (const row of report.filter(item => item.level === level)) {
    console.log(`  ${row.name}${row.contacts.length ? `: ${row.contacts.map(contact => `${contact.value} [${contact.level}, ${contact.via}]`).join('; ')}` : ''}`);
  }
}
console.table(sources);
console.log(summary);
console.log(`Créditos usados: ${credits} de ${maxCredits}. Detalle por negocio en ${args.out}`);

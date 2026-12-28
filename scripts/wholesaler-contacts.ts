/**
 * Experimento: ¿se consiguen mejores canales que el teléfono de Maps para mayoristas de globos?
 * Compara `scrapeProviderContact` (línea base) con sitio + Linktree + búsqueda web. No toca la base.
 *
 *   node --experimental-strip-types --import ./scripts/ts-resolver.mjs scripts/wholesaler-contacts.ts \
 *     [--input .muestra-mayoristas.json] [--out .contactos-mayoristas.json] [--max-credits 100]
 *
 * La búsqueda solo corre con SERPER_API_KEY (`node --env-file=.env …`). La salida lleva datos
 * personales: no se versiona.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fetchPage, isPlausibleEmail, pickBestEmail, pickInstagram, scrapeProviderContact } from '../src/lib/contact-scrape';
import { searchSerperWeb, SERPER_WEB_CREDITS, type SerperWebResult } from '../src/lib/serper-web';
import { companyName, mentionsBusiness, nameTokens, pickKeyContact } from '../src/lib/fair-leads-search';

type Business = { display_name: string; city?: string | null; phone?: string | null; website_url?: string | null; address?: string | null };
/** `pagina`: leído en la página `source`; `extracto`: solo visto en el resultado de búsqueda; `ficha`: es la web que da Maps. */
type Evidence = { source: string; seen: 'pagina' | 'extracto' | 'ficha' };
type Found = {
  emails: Array<{ value: string } & Evidence>;
  whatsapp: Array<{ number: string | null; link: string; direct: boolean } & Evidence>;
  instagram: Array<{ value: string } & Evidence>;
  people: Array<{ name: string; role: string } & Evidence>;
  /** Páginas con un correo ofuscado o protegido: no se decodifica, se deja para verlo a mano. */
  protectedEmailPages: string[];
  notes: string[];
};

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

const SOCIAL_HOSTS = /(?:^|\.)(?:instagram\.com|facebook\.com|fb\.com|tiktok\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|wa\.me|whatsapp\.com|wa\.link|mercadolibre\.com\.ve)$/i;
const LINKTREE_HOST = /(?:^|\.)linktr\.ee$/i;
const CONTACT_PATH = /\/(?:contacto|contactanos|contactenos|contact|contact-us|nosotros|quienes-somos|about|about-us)(?:\.\w+)?\/?$/i;
const CHALLENGE = /<title>\s*(?:just a moment|attention required|access denied)|cf-chl-|checking your browser/i;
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

const phones = (business: Business) => digits(business.phone ?? '').slice(-10);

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

function addWhatsapp(found: Found, text: string, business: Business, evidence: Evidence) {
  const links = text.matchAll(/(?:wa\.me\/(?:message\/[A-Za-z0-9]+|\+?\d{10,15})|wa\.link\/[A-Za-z0-9]+|whatsapp\.com\/send\/?\?(?:[^"'\s<>\\]*?&(?:amp;)?)?phone=(?:\+|%2B)?\d{10,15})/gi);
  for (const [link] of links) {
    const number = /(?:wa\.me\/\+?|phone=(?:\+|%2B)?)(\d{10,15})/i.exec(link)?.[1] ?? null;
    const key = number?.slice(-10) ?? `https://${link}`;
    if (found.whatsapp.some(item => (item.number?.slice(-10) ?? item.link) === key)) continue;
    // Sin número a la vista (wa.me/message/…) no se puede saber si es otra línea: no cuenta como directo.
    found.whatsapp.push({ number, link: `https://${link}`, direct: Boolean(number) && key !== phones(business), ...evidence });
  }
}

function addInstagram(found: Found, value: string, evidence: Evidence) {
  const key = value.toLowerCase().replace(/\.+$/, '');
  if (!found.instagram.some(item => item.value.toLowerCase() === key)) found.instagram.push({ value: value.replace(/\.+$/, ''), ...evidence });
}

function readPage(found: Found, html: string, url: URL, business: Business, platform?: string) {
  const name = cleanName(business.display_name);
  const evidence: Evidence = { source: url.href, seen: 'pagina' };
  const mailtos = [...html.matchAll(/mailto:([^"'?\s>\\&]+)/gi)].map(match => { try { return decodeURIComponent(match[1]); } catch { return match[1]; } });
  for (const email of [...mailtos, ...(html.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? [])]) {
    addEmail(found, email, url.host, name, evidence, platform);
  }
  if (OBFUSCATED.test(html) && !found.protectedEmailPages.includes(url.href)) found.protectedEmailPages.push(url.href);
  addWhatsapp(found, html, business, evidence);
  for (const [link] of html.matchAll(/instagram\.com\/[A-Za-z0-9._]{1,30}/gi)) {
    const handle = pickInstagram(link);
    if (!handle || /linktr/i.test(handle) || (platform && squash(handle).includes(platform))) continue;
    addInstagram(found, handle, evidence);
  }
}

/** Una página, sin insistir: ante un bloqueo o un reto anti-bots se deja ese sitio. */
async function visit(found: Found, url: URL): Promise<{ html: string; url: URL; blocked: boolean }> {
  await sleep(400);
  const page = await fetchPage(url.href, TIMEOUT_MS, MAX_CHARS);
  const blocked = [401, 403, 429, 503].includes(page.status) || CHALLENGE.test(page.html);
  if (blocked) found.notes.push(`Bloqueo o reto en ${url.href} (HTTP ${page.status}); no se insiste.`);
  else if (!page.html) found.notes.push(`No se pudo leer ${url.href} (HTTP ${page.status}).`);
  return { html: blocked ? '' : page.html, url: parseUrl(page.url) ?? url, blocked };
}

async function readWebsite(found: Found, business: Business) {
  const website = parseUrl(business.website_url);
  if (!website) return;
  if (SOCIAL_HOSTS.test(website.hostname)) {
    // No se entra a redes (piden sesión): la dirección que da Maps ya es el contacto.
    const handle = /(?:^|\.)instagram\.com$/i.test(website.hostname) ? pickInstagram(website.href) : undefined;
    if (handle) addInstagram(found, handle, { source: website.href, seen: 'ficha' });
    addWhatsapp(found, website.href, business, { source: website.href, seen: 'ficha' });
    return;
  }
  const name = cleanName(business.display_name);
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
      readPage(found, page.html, page.url, business, platformOf(page.url.hostname, name));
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
    if (page.html) readPage(found, page.html, page.url, business, 'linktr');
  }
}

/** ¿El resultado es claramente este negocio? Nombre en título o URL, y además ciudad, teléfono o dominio propio. */
function isSameBusiness(result: SerperWebResult, business: Business): boolean {
  const name = cleanName(business.display_name);
  const head = `${result.title} ${result.link}`;
  const all = `${head} ${result.snippet}`;
  const website = parseUrl(business.website_url);
  const host = parseUrl(result.link)?.hostname.replace(/^www\./, '');
  if (website && !SOCIAL_HOSTS.test(website.hostname) && !LINKTREE_HOST.test(website.hostname) && host === website.hostname.replace(/^www\./, '')) return true;
  if (!mentionsBusiness(head, name) && !(squash(name).length >= 8 && squash(head).includes(squash(name)))) return false;
  const phone = phones(business);
  if (phone.length === 10 && digits(all).includes(phone)) return true;
  const distinctive = nameTokens(name).filter(token => !GENERIC.has(token));
  if (!distinctive.length) return false;
  if (business.city && fold(all).includes(fold(business.city))) return true;
  return distinctive.length >= 2 && /venezuela|\+58/.test(fold(all));
}

const ROLE = /gerente|due[ñn][oa]|propietari|compras|owner|manager|buyer|purchasing|founder|fundador|director|president|ceo/i;

async function readResults(found: Found, results: SerperWebResult[], business: Business, readPages: Set<string>) {
  const name = cleanName(business.display_name);
  const website = parseUrl(business.website_url);
  const host = website && !SOCIAL_HOSTS.test(website.hostname) ? website.host : '';
  const matches = results.filter(result => isSameBusiness(result, business));
  const person = pickKeyContact(matches, name);
  if (person && ROLE.test(person.role) && !found.people.some(item => item.name === person.name)) {
    found.people.push({ name: person.name, role: person.role, source: person.url, seen: 'extracto' });
  }
  for (const result of matches) {
    const url = parseUrl(result.link);
    if (!url) continue;
    const text = `${result.title} ${result.snippet}`;
    const evidence: Evidence = { source: result.link, seen: 'extracto' };
    for (const email of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) ?? []) addEmail(found, email, host, name, evidence);
    addWhatsapp(found, `${result.link} ${result.snippet}`, business, evidence);
    // Solo el perfil (no una publicación ajena que lo menciona).
    if (/(?:^|\.)instagram\.com$/i.test(url.hostname) && /^\/[A-Za-z0-9._]+\/?$/.test(url.pathname)) {
      const handle = pickInstagram(result.link);
      if (handle) addInstagram(found, handle, evidence);
    }
    const named = /(?:[Gg]erente(?: [Gg]eneral| de [Cc]ompras)?|[Dd]ueñ[oa]|[Pp]ropietari[oa]|(?:[Jj]efe|[Ee]ncargad[oa]) de [Cc]ompras)\s*[:,]\s*(\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+){1,3})/u.exec(text);
    if (named && !found.people.some(item => item.name === named[1])) {
      found.people.push({ name: named[1], role: named[0].slice(0, named[0].indexOf(named[1])).replace(/[\s:,]+$/, ''), ...evidence });
    }
    // De una página ajena solo se toma el correo: su WhatsApp e Instagram suelen ser del directorio.
    if (!SOCIAL_HOSTS.test(url.hostname) && !LINKTREE_HOST.test(url.hostname) && url.host !== host && readPages.size < 2 && !readPages.has(url.href)) {
      readPages.add(url.href);
      const page = await visit(found, url);
      const title = /<title[^>]*>([^<]*)/i.exec(page.html)?.[1] ?? '';
      if (!mentionsBusiness(title, name)) continue;
      const read: Found = { emails: [], whatsapp: [], instagram: [], people: [], protectedEmailPages: [], notes: [] };
      readPage(read, page.html, page.url, business, platformOf(page.url.hostname, name));
      // El correo de la propia página ajena (info@directorio) no vale: se filtra con el dominio del negocio.
      const own: Found = { ...read, emails: [] };
      for (const item of read.emails) addEmail(own, item.value, host, name, item);
      for (const item of own.emails) {
        const known = found.emails.findIndex(other => other.value === item.value);
        if (known < 0) found.emails.push(item);
        else found.emails[known] = item;
      }
      found.protectedEmailPages.push(...read.protectedEmailPages.filter(link => !found.protectedEmailPages.includes(link)));
    }
  }
}

/** Por tandas (todos los negocios, luego la siguiente consulta): si se agota el tope, nadie se queda sin la primera. */
const QUERIES: Array<{ needed: (found: Found) => boolean; query: (name: string, city: string) => string }> = [
  { needed: found => !found.emails.length, query: (name, city) => `"${name}" ${city} correo contacto` },
  { needed: found => !found.instagram.length, query: (name, city) => `"${name}" ${city} instagram` },
  { needed: found => !found.people.length, query: (name, city) => `site:linkedin.com/in (gerente OR dueño OR propietario OR compras) "${name}" ${city}` },
  { needed: found => !found.people.length, query: (name, city) => `"${name}" ${city} (gerente OR dueño OR "jefe de compras")` },
];

function summarize(label: string, rows: Array<{ email: boolean; whatsapp: boolean; instagram: boolean; person: boolean }>) {
  const count = (test: (row: (typeof rows)[number]) => boolean) => rows.filter(test).length;
  return {
    version: label,
    correo: count(row => row.email),
    whatsappDirecto: count(row => row.whatsapp),
    instagram: count(row => row.instagram),
    persona: count(row => row.person),
    nada: count(row => !row.email && !row.whatsapp && !row.instagram && !row.person),
  };
}

const businesses = JSON.parse(readFileSync(args.input!, 'utf8')) as Business[];
const results: Array<{ business: Business; baseline: Awaited<ReturnType<typeof scrapeProviderContact>>; found: Found }> = [];
for (const [index, business] of businesses.entries()) {
  console.error(`[${index + 1}/${businesses.length}] ${business.display_name}`);
  const baseline = business.website_url ? await scrapeProviderContact(business.website_url) : {};
  const found: Found = { emails: [], whatsapp: [], instagram: [], people: [], protectedEmailPages: [], notes: [] };
  await readWebsite(found, business);
  results.push({ business, baseline, found });
}

const hasKey = Boolean(process.env.SERPER_API_KEY?.trim());
let credits = 0;
let failedSearches = 0;
let capped = false;
if (!hasKey) {
  console.log('Sin SERPER_API_KEY: solo se revisaron los sitios web; no hubo búsqueda.');
} else {
  const readPages = results.map(() => new Set<string>());
  search: for (const [round, step] of QUERIES.entries()) {
    console.error(`Búsqueda, tanda ${round + 1}/${QUERIES.length} (${credits}/${maxCredits} créditos)`);
    for (const [index, { business, found }] of results.entries()) {
      if (!step.needed(found)) continue;
      if (credits + SERPER_WEB_CREDITS > maxCredits) { capped = true; break search; }
      credits += SERPER_WEB_CREDITS;
      await sleep(250); // Serper admite 5 consultas por segundo.
      const answer = await searchSerperWeb(step.query(cleanName(business.display_name), business.city ?? 'Venezuela'), 've');
      if (!answer) { failedSearches += 1; continue; }
      await readResults(found, answer, business, readPages[index]);
    }
  }
}

const summary = [
  summarize('base (scrapeProviderContact)', results.map(({ baseline }) => ({ email: Boolean(baseline.email), whatsapp: false, instagram: Boolean(baseline.instagram), person: false }))),
  summarize(hasKey ? 'nuevo (web + búsqueda)' : 'nuevo (solo web)', results.map(({ found }) => ({
    email: found.emails.length > 0,
    whatsapp: found.whatsapp.some(item => item.direct),
    instagram: found.instagram.length > 0,
    person: found.people.length > 0,
  }))),
];
const extra = {
  negocios: results.length,
  correoProtegidoSinLeer: results.filter(({ found }) => !found.emails.length && found.protectedEmailPages.length).length,
  whatsappSinNumero: results.filter(({ found }) => found.whatsapp.some(item => !item.number)).length,
  creditos: credits,
  topeCreditos: maxCredits,
  topeAlcanzado: capped,
  busquedasFallidas: failedSearches,
};
writeFileSync(args.out!, JSON.stringify({ summary, ...extra, businesses: results.map(({ business, baseline, found }) => ({ name: business.display_name, city: business.city, mapsPhone: business.phone, website: business.website_url, baseline, ...found })) }, null, 2));
console.table(summary);
console.log(extra);
console.log(`Créditos usados: ${credits} de ${maxCredits}. Detalle por negocio en ${args.out}`);

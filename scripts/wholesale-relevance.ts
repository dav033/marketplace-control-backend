// Clasifica los negocios ya guardados y, si se pide, prueba la búsqueda nueva. No toca la base de datos.
//
//   node --experimental-strip-types --import ./scripts/ts-resolver.mjs scripts/wholesale-relevance.ts
//   SERPER_API_KEY=... node ... scripts/wholesale-relevance.ts --search [--max-credits 60]
//
// Entrada: .negocios-actuales.json. Salida (sin versionar): .negocios-clasificados.json
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { isSerperConfigured, searchSerperMaps, SERPER_MAPS_CREDITS } from '../src/lib/serper-maps.ts';
import { WHOLESALE_CATEGORIES } from '../src/lib/wholesale-catalog.ts';
import { assessRelevance, inBatches, VERDICT_LABEL, type Verdict } from '../src/lib/wholesale-relevance.ts';
import { searchWholesalers, type WholesalerFinding } from '../src/lib/wholesale-search.ts';

const CITIES = ['Maracaibo', 'Barquisimeto', 'Valencia', 'Maracay', 'Caracas'];
const VERDICTS: Verdict[] = ['interesa', 'dudoso', 'no_interesa'];

const { values } = parseArgs({ options: { search: { type: 'boolean' }, 'max-credits': { type: 'string' } } });
const maxCredits = Number(values['max-credits'] ?? 60);
if (!Number.isInteger(maxCredits) || maxCredits < 0) throw new Error('--max-credits debe ser un entero mayor o igual que 0.');

type Stored = { display_name: string; city: string; google_type: string | null; website_url: string | null; maps_url: string };
type Row = { name: string; city: string; verdict: Verdict; reason: string };

function report(title: string, rows: Row[]) {
  console.log(`\n== ${title}: ${rows.length} (${VERDICTS.map(v => `${VERDICT_LABEL[v]} ${rows.filter(row => row.verdict === v).length}`).join(', ')})`);
  for (const verdict of VERDICTS) {
    console.log(`\n-- ${VERDICT_LABEL[verdict]}`);
    for (const row of rows.filter(row => row.verdict === verdict)) console.log(`${row.name} [${row.city}] — ${row.reason}`);
  }
}

const file = JSON.parse(await readFile('.negocios-actuales.json', 'utf8')) as { wholesalers: Stored[] };
const stored = await inBatches(file.wholesalers, 8, async business => {
  const { verdict, reason } = await assessRelevance({
    name: business.display_name,
    types: business.google_type ? [business.google_type] : [],
    websiteUrl: business.website_url,
  });
  return { name: business.display_name, city: business.city, verdict, reason };
});
report('Guardados', stored);
const output: { stored: Row[]; search?: unknown } = { stored };

if (values.search || values['max-credits'] !== undefined) {
  if (!isSerperConfigured()) throw new Error('Falta SERPER_API_KEY.');
  // Primero la primera consulta de cada categoría en cada ciudad: si el tope corta, corta parejo.
  const allowed = new Set([0, 1]
    .flatMap(index => WHOLESALE_CATEGORIES.flatMap(category => CITIES.map(city => `${category.queries[index]} ${city} Venezuela`)))
    .slice(0, Math.floor(maxCredits / SERPER_MAPS_CREDITS)));
  console.log(`\nTope: ${maxCredits} créditos; se lanzan ${allowed.size} consultas (${allowed.size * SERPER_MAPS_CREDITS} créditos como máximo).`);
  const found = new Map<string, WholesalerFinding>();
  let answered = 0;
  for (const city of CITIES) {
    const result = await searchWholesalers(
      { city, categories: WHOLESALE_CATEGORIES.map(category => category.name) },
      async (query, country) => {
        if (!allowed.has(query)) return undefined;
        const places = await searchSerperMaps(query, country);
        if (places) answered += 1;
        return places;
      },
    );
    for (const finding of [...result.findings, ...result.rejected]) if (!found.has(finding.placeId)) found.set(finding.placeId, finding);
  }
  const known = new Set(file.wholesalers.map(business => business.maps_url));
  const rows = [...found.values()].map(finding => ({
    name: finding.name, city: finding.city, verdict: finding.verdict!, reason: finding.signalReason!,
    isNew: !known.has(finding.mapsUrl), mapsUrl: finding.mapsUrl, websiteUrl: finding.websiteUrl, googleType: finding.googleType,
  }));
  report('Encontrados en la búsqueda', rows);
  console.log(`\nNuevos frente al archivo: ${rows.filter(row => row.isNew).length} (${VERDICTS.map(v => `${VERDICT_LABEL[v]} ${rows.filter(row => row.isNew && row.verdict === v).length}`).join(', ')})`);
  console.log(`Consultas respondidas: ${answered}/${allowed.size}; créditos gastados: ${answered * SERPER_MAPS_CREDITS} de ${maxCredits}.`);
  output.search = rows;
}

await writeFile('.negocios-clasificados.json', JSON.stringify(output, null, 2));
console.log('\nEscrito .negocios-clasificados.json');

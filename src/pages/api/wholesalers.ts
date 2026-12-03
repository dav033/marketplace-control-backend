import type { APIRoute } from 'astro';
import { json } from '../../lib/api-auth';
import { logCurationEvent } from '../../lib/curation-log';
import { pool } from '../../lib/db';
import { isSerperConfigured } from '../../lib/serper-maps';
import { parseWholesaleRequest } from '../../lib/wholesale-request';
import { searchWholesalers } from '../../lib/wholesale-search';
import { saveWholesalers, setWholesalerStatus } from '../../lib/wholesale-store';

/** Una búsqueda a la vez por ciudad: un doble clic no debe pagar dos veces las mismas consultas. */
const running = new Set<string>();

export const POST: APIRoute = async ({ request }) => {
  const parsed = parseWholesaleRequest(await request.json().catch(() => null));
  if ('error' in parsed) return json({ ok: false, error: parsed.error }, 400);
  if (!pool) return json({ ok: false, error: 'No hay base de datos configurada.' }, 503);

  try {
    if (parsed.action === 'status') {
      const found = await setWholesalerStatus(parsed.id, parsed.status);
      return found ? json({ ok: true }) : json({ ok: false, error: 'Ese mayorista ya no existe.' }, 404);
    }

    if (!isSerperConfigured()) return json({ ok: false, error: 'La búsqueda en Google Maps no está configurada en el servidor.' }, 503);
    const key = parsed.city.toLowerCase();
    if (running.has(key)) return json({ ok: false, error: `Ya hay una búsqueda en curso para ${parsed.city}.` }, 409);
    running.add(key);
    try {
      const result = await searchWholesalers(parsed);
      if (result.failedQueries === result.queries) return json({ ok: false, error: 'Google Maps no respondió. Intenta de nuevo.' }, 502);
      const saved = await saveWholesalers(result.findings);
      const summary = {
        found: result.findings.length,
        probable: result.findings.filter(item => item.signal === 'probable').length,
        added: saved.added,
        updated: saved.updated,
        queries: result.queries,
        failedQueries: result.failedQueries,
        credits: result.credits,
      };
      logCurationEvent('wholesale_search', { city: parsed.city, categories: parsed.categories.length, ...summary });
      return json({ ok: true, ...summary });
    } finally {
      running.delete(key);
    }
  } catch (error) {
    console.error('wholesalers request failed', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'No se pudo completar la operación.' }, 500);
  }
};

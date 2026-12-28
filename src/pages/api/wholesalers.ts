import type { APIRoute } from 'astro';
import { json } from '../../lib/api-auth';
import { logCurationEvent } from '../../lib/curation-log';
import { pool } from '../../lib/db';
import { inviteBatch } from '../../lib/distributor-conversation';
import { markToContact, unmarkToContact } from '../../lib/distributor-store';
import { isSerperConfigured } from '../../lib/serper-maps';
import { parseWholesaleRequest } from '../../lib/wholesale-request';
import { startContactJob } from '../../lib/wholesale-contact-job';
import { searchWholesalers } from '../../lib/wholesale-search';
import { countPendingContacts, saveWholesalers, setWholesalerStatus } from '../../lib/wholesale-store';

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

    if (parsed.action === 'to_contact') {
      const done = parsed.value ? await markToContact(parsed.id) : await unmarkToContact(parsed.id);
      return done ? json({ ok: true }) : json({ ok: false, error: 'No se pudo cambiar: ya hay una conversación o el negocio no existe.' }, 409);
    }

    if (parsed.action === 'invite') {
      const result = await inviteBatch(parsed.items, parsed.testNumber);
      return result.ok ? json(result) : json({ ok: false, error: result.error }, result.status);
    }

    // Sin clave también sirve: las fuentes gratis corren y lo que necesite buscar queda pendiente.
    if (parsed.action === 'find_contacts') {
      const pending = await countPendingContacts();
      void startContactJob();
      return json({ ok: true, pending });
    }

    if (!isSerperConfigured()) return json({ ok: false, error: 'La búsqueda en Google Maps no está configurada en el servidor.' }, 503);
    const key = parsed.city.toLowerCase();
    if (running.has(key)) return json({ ok: false, error: `Ya hay una búsqueda en curso para ${parsed.city}.` }, 409);
    running.add(key);
    try {
      const result = await searchWholesalers(parsed);
      if (result.failedQueries === result.queries) return json({ ok: false, error: 'Google Maps no respondió. Intenta de nuevo.' }, 502);
      const saved = await saveWholesalers(result.findings);
      // Sin esperar: la respuesta no depende de la búsqueda de contactos.
      void startContactJob();
      const summary = {
        found: result.findings.length,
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

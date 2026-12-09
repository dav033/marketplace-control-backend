import type { APIRoute } from 'astro';
import { json } from '../../lib/api-auth';
import { logCurationEvent } from '../../lib/curation-log';
import { pool } from '../../lib/db';
import { FAIR_COUNTRIES, FAIR_PROFILES } from '../../lib/fair-leads-catalog';
import { enrichFairLead, searchFairLeads } from '../../lib/fair-leads-search';
import { countPendingFairLeads, pendingFairLeads, saveFairEnrichment, saveFairLeads, setFairLeadNotes } from '../../lib/fair-leads-store';
import { isSerperConfigured } from '../../lib/serper-maps';

/** Una búsqueda a la vez por ciudad y perfil: un doble clic no debe pagar dos veces las mismas consultas. */
const running = new Set<string>();
/** Más de esto por petición no cabe en el tiempo del proxy; el panel manda tandas. */
const ENRICH_BATCH = 4;

export const POST: APIRoute = async ({ request }) => {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'El cuerpo de la solicitud no es JSON válido.' }, 400);
  if (!pool) return json({ ok: false, error: 'No hay base de datos configurada.' }, 503);
  // Las notas son del operador y no gastan créditos: no dependen de Serper.
  if (body.action === 'notes') {
    const id = String(body.id ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || typeof body.notes !== 'string') return json({ ok: false, error: 'Lead o nota no válidos.' }, 400);
    const notes = body.notes.replace(/\r\n/g, '\n').trim();
    if (notes.length > 4000) return json({ ok: false, error: 'La nota es demasiado larga (máximo 4000 letras).' }, 400);
    try {
      return (await setFairLeadNotes(id, notes)) ? json({ ok: true }) : json({ ok: false, error: 'Ese lead ya no existe.' }, 404);
    } catch (error) {
      console.error('fair-leads notes failed', error instanceof Error ? error.message : error);
      return json({ ok: false, error: 'No se pudo guardar la nota.' }, 500);
    }
  }
  if (!isSerperConfigured()) return json({ ok: false, error: 'La búsqueda en Google no está configurada en el servidor.' }, 503);

  try {
    if (body.action === 'search') {
      const country = FAIR_COUNTRIES.find(item => item.name === body.country);
      const city = country?.cities.find(item => item === body.city);
      const profile = FAIR_PROFILES.find(item => item.name === body.profile);
      if (!country || !city || !profile) return json({ ok: false, error: 'País, ciudad o perfil no válido. Recarga la página.' }, 400);
      const key = `${country.name}|${city}|${profile.name}`;
      if (running.has(key)) return json({ ok: false, error: 'Ya hay una búsqueda en curso para esa combinación.' }, 409);
      running.add(key);
      try {
        const result = await searchFairLeads({ country, city, profile: profile.name });
        if (result.failedQueries === result.queries) return json({ ok: false, error: 'Google Maps no respondió. Intenta de nuevo.' }, 502);
        const saved = await saveFairLeads(result.findings);
        logCurationEvent('fair_leads_search', { country: country.name, city, profile: profile.name, found: result.findings.length, ...saved, credits: result.credits });
        return json({ ok: true, found: result.findings.length, added: saved.added, updated: saved.updated, failedQueries: result.failedQueries, credits: result.credits });
      } finally {
        running.delete(key);
      }
    }

    if (body.action === 'enrich') {
      if (running.has('enrich')) return json({ ok: false, error: 'Ya hay una tanda en curso.' }, 409);
      running.add('enrich');
      try {
        const batch = await pendingFairLeads(ENRICH_BATCH);
        let credits = 0;
        let emails = 0;
        let linkedin = 0;
        let incomplete = 0;
        await Promise.all(batch.map(async lead => {
          const gl = FAIR_COUNTRIES.find(item => item.name === lead.country)?.gl ?? 'us';
          const data = await enrichFairLead({ name: lead.name, city: lead.city, websiteUrl: lead.websiteUrl, gl });
          await saveFairEnrichment(lead.id, data);
          credits += data.credits;
          if (data.email) emails += 1;
          if (data.contactLinkedin || data.companyLinkedin) linkedin += 1;
          if (!data.complete) incomplete += 1;
        }));
        const pending = await countPendingFairLeads();
        // Si toda la tanda quedó incompleta, repetirla no avanza: el panel se detiene en vez de gastar en vano.
        return json({ ok: true, processed: batch.length, emails, linkedin, incomplete, credits, pending, stalled: batch.length > 0 && incomplete === batch.length });
      } finally {
        running.delete('enrich');
      }
    }

    return json({ ok: false, error: 'Acción desconocida.' }, 400);
  } catch (error) {
    console.error('fair-leads request failed', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'No se pudo completar la operación.' }, 500);
  }
};

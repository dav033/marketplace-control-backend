import type { APIRoute } from 'astro';
import { assertServiceAuth, json } from '../../../lib/api-auth';
import { FAIR_COUNTRIES, FAIR_PROFILES } from '../../../lib/fair-leads-catalog';
import { SERPER_MAPS_CREDITS } from '../../../lib/serper-maps';
import { listFairLeads, countPendingFairLeads } from '../../../lib/fair-leads-store';

export const GET: APIRoute = async ({ request }) => {
  const denied = assertServiceAuth(request);
  if (denied) return denied;
  const catalog = {
    countries: FAIR_COUNTRIES.map(country => ({ name: country.name, cities: [...country.cities] })),
    profiles: FAIR_PROFILES.map(profile => ({ name: profile.name, credits: profile.queries.length * SERPER_MAPS_CREDITS })),
  };
  try {
    return json({ leads: await listFairLeads(), pending: await countPendingFairLeads(), catalog });
  } catch (error) {
    console.error('fair-leads list failed', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'FAIR_LEADS_UNAVAILABLE' }, 503);
  }
};

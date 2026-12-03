import type { APIRoute } from 'astro';
import { assertServiceAuth, json } from '../../../lib/api-auth';
import { VENEZUELA_CITIES, WHOLESALE_CATEGORIES } from '../../../lib/wholesale-catalog';
import { SERPER_MAPS_CREDITS } from '../../../lib/serper-maps';
import { listWholesalers } from '../../../lib/wholesale-store';
import { distributorTemplateApproved } from '../../../lib/distributor-conversation';
import { MANUAL_INTRO } from '../../../lib/distributor-script';

export const GET: APIRoute = async ({ request }) => {
  const denied = assertServiceAuth(request);
  if (denied) return denied;
  const catalog = {
    cities: [...VENEZUELA_CITIES],
    categories: WHOLESALE_CATEGORIES.map(category => ({ name: category.name, credits: category.queries.length * SERPER_MAPS_CREDITS })),
  };
  try {
    const outreach = { message: MANUAL_INTRO, templateApproved: await distributorTemplateApproved() };
    return json({ wholesalers: await listWholesalers(), catalog, outreach });
  } catch (error) {
    console.error('wholesalers list failed', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'WHOLESALERS_UNAVAILABLE' }, 503);
  }
};

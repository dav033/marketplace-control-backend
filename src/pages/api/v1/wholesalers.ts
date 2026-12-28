import type { APIRoute } from 'astro';
import { assertServiceAuth, json } from '../../../lib/api-auth';
import { VENEZUELA_CITIES, WHOLESALE_CATEGORIES } from '../../../lib/wholesale-catalog';
import { SERPER_MAPS_CREDITS } from '../../../lib/serper-maps';
import { isContactJobRunning } from '../../../lib/wholesale-contact-job';
import { countPendingContacts, listWholesalers } from '../../../lib/wholesale-store';
import { distributorFollowUp, distributorOutreach } from '../../../lib/distributor-conversation';

export const GET: APIRoute = async ({ request }) => {
  const denied = assertServiceAuth(request);
  if (denied) return denied;
  const catalog = {
    cities: [...VENEZUELA_CITIES],
    categories: WHOLESALE_CATEGORIES.map(category => ({ name: category.name, credits: category.queries.length * SERPER_MAPS_CREDITS })),
  };
  try {
    return json({
      wholesalers: await listWholesalers(), catalog, outreach: await distributorOutreach(),
      follow_up: await distributorFollowUp(),
      contact_search: { running: isContactJobRunning(), pending: await countPendingContacts() },
    });
  } catch (error) {
    console.error('wholesalers list failed', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'WHOLESALERS_UNAVAILABLE' }, 503);
  }
};

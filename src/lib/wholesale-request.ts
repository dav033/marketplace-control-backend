import { isIntroKind } from './distributor-intro';
import type { InviteItem } from './distributor-conversation';
import { WHOLESALE_CATEGORIES } from './wholesale-catalog';
import type { WholesalerStatus } from './contract';

export type WholesaleRequest =
  | { action: 'search'; city: string; categories: string[] }
  | { action: 'status'; id: string; status: WholesalerStatus }
  | { action: 'invite'; items: InviteItem[]; testNumber?: string }
  | { action: 'to_contact'; id: string; value: boolean };

const STATUSES: readonly string[] = ['new', 'interested', 'discarded'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CITY = /^\p{L}[\p{L} .'-]{1,59}$/u;

export function parseWholesaleRequest(body: unknown): WholesaleRequest | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'El cuerpo de la solicitud no es JSON válido.' };
  const payload = body as Record<string, unknown>;
  if (payload.action === 'status') {
    const id = String(payload.id ?? '');
    const status = String(payload.status ?? '');
    if (!UUID.test(id) || !STATUSES.includes(status)) return { error: 'Mayorista o estado no válido.' };
    return { action: 'status', id, status: status as WholesalerStatus };
  }
  if (payload.action === 'invite') return parseInvite(payload);
  if (payload.action === 'to_contact') {
    const id = String(payload.id ?? '');
    if (!UUID.test(id)) return { error: 'Mayorista no válido.' };
    return { action: 'to_contact', id, value: payload.value !== false };
  }
  if (payload.action !== 'search') return { error: 'Acción desconocida.' };
  const city = String(payload.city ?? '').replace(/\s+/g, ' ').trim();
  if (!CITY.test(city)) return { error: 'Escribe una ciudad de Venezuela.' };
  const wanted = Array.isArray(payload.categories) ? payload.categories : [];
  const categories = WHOLESALE_CATEGORIES.map(category => category.name).filter(name => wanted.includes(name));
  if (!categories.length) {
    // Lo marcado no está en el catálogo: la página se abrió antes de que cambiaran las categorías.
    return { error: wanted.length ? 'Las categorías cambiaron. Recarga la página y vuelve a buscar.' : 'Elige al menos una categoría.' };
  }
  return { action: 'search', city, categories };
}

/** Más de esto por petición no cabe en el tiempo del proxy: el panel manda tandas. */
export const MAX_INVITES_PER_REQUEST = 5;

function parseInvite(payload: Record<string, unknown>): WholesaleRequest | { error: string } {
  // Manda mensajes reales: no puede salir por una petición perdida ni desde una página vieja.
  if (payload.confirm !== true || !Array.isArray(payload.items)) return { error: 'El envío cambió. Recarga la página y vuelve a intentarlo.' };
  if (!payload.items.length || payload.items.length > MAX_INVITES_PER_REQUEST) return { error: `Se envían entre 1 y ${MAX_INVITES_PER_REQUEST} por tanda.` };
  // Meta rechaza saltos de línea y espacios repetidos dentro de un hueco.
  const text = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  const items: InviteItem[] = [];
  for (const raw of payload.items as Array<Record<string, unknown>>) {
    const id = String(raw?.id ?? '');
    if (!UUID.test(id) || !isIntroKind(raw.kind)) return { error: 'Mayorista no válido.' };
    const business = text(raw.business);
    const detail = text(raw.detail);
    if (business.length < 2 || business.length > 80) return { error: 'Revisa el nombre del negocio (máximo 80 letras).' };
    if (raw.kind === 'tienda' && (detail.length < 3 || detail.length > 160)) return { error: `Revisa qué trabaja ${business} (máximo 160 letras).` };
    items.push({ id, kind: raw.kind, business, detail });
  }
  const testNumber = String(payload.testNumber ?? '').trim();
  return { action: 'invite', items, ...(testNumber ? { testNumber } : {}) };
}

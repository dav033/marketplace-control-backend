import { WHOLESALE_CATEGORIES } from './wholesale-catalog';
import type { WholesalerStatus } from './contract';

export type WholesaleRequest =
  | { action: 'search'; city: string; categories: string[] }
  | { action: 'status'; id: string; status: WholesalerStatus }
  | { action: 'invite'; id: string }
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
  if (payload.action === 'invite' || payload.action === 'to_contact') {
    const id = String(payload.id ?? '');
    if (!UUID.test(id)) return { error: 'Mayorista no válido.' };
    return payload.action === 'invite' ? { action: 'invite', id } : { action: 'to_contact', id, value: payload.value !== false };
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

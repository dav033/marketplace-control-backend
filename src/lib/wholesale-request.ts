import { isIntroKind, type IntroKind, type IntroValues } from './distributor-intro';
import { WHOLESALE_CATEGORIES } from './wholesale-catalog';
import type { WholesalerStatus } from './contract';

export type WholesaleRequest =
  | { action: 'search'; city: string; categories: string[] }
  | { action: 'status'; id: string; status: WholesalerStatus }
  | { action: 'invite'; id: string; kind: IntroKind; values: IntroValues }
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
    if (payload.action === 'to_contact') return { action: 'to_contact', id, value: payload.value !== false };
    if (!isIntroKind(payload.kind)) return { error: 'La presentación cambió. Recarga la página y vuelve a intentarlo.' };
    // Meta rechaza saltos de línea y espacios repetidos dentro de un hueco.
    const text = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
    const values = { name: text(payload.name), business: text(payload.business), detail: text(payload.detail) };
    if (values.name.length < 2 || values.name.length > 60) return { error: 'Escribe a quién saludas.' };
    if (values.business.length < 2 || values.business.length > 80) return { error: 'Escribe el nombre del negocio (máximo 80 letras).' };
    if (values.detail.length < 3 || values.detail.length > 160) return { error: 'Escribe un detalle real del negocio (máximo 160 letras).' };
    return { action: 'invite', id, kind: payload.kind, values };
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

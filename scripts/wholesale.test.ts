// Mayoristas de Venezuela: qué cuenta como indicio de venta al por mayor, qué se descarta por país
// y cómo se juntan las consultas.
import assert from 'node:assert/strict';
import { parseWholesaleRequest } from '../src/lib/wholesale-request.ts';
import { isInVenezuela, searchWholesalers, toFinding, wholesaleSignal } from '../src/lib/wholesale-search.ts';

// Fichas reales de Maps (2026-12-03).
assert.equal(wholesaleSignal('Oferta Party Centro', ['Mayorista']).signal, 'probable');
assert.equal(wholesaleSignal('PeluchesAlMayor.com.ve Regalos al Mayor y detal', ['Tienda de globos']).signal, 'probable');
assert.equal(wholesaleSignal('Distribuidora R.P.P., C.A.', ['Comercio']).reason, 'Su nombre dice «distribuidora»');
assert.equal(wholesaleSignal('Coloplas', ['Proveedor de productos de limpieza']).signal, 'probable');
assert.equal(wholesaleSignal('Party King', ['Tienda de artículos de fiesta', 'Proveedor de piñatas']).signal, 'unknown');
assert.equal(wholesaleSignal('Piñateria My Holly', ['Servicio de fiestas infantiles', 'Proveedor de piñatas']).signal, 'unknown');
assert.equal(wholesaleSignal('Naguaplast, C.A.', ['Tienda de artículos de hostelería', 'Mayorista']).signal, 'probable');
assert.equal(wholesaleSignal('Envases Caracas', ['Proveedor de plástico']).signal, 'probable');
// "mayor" suelto no basta: es un adjetivo o el nombre de una calle.
assert.equal(wholesaleSignal('Panadería Plaza Mayor', ['Panadería']).signal, 'unknown');
assert.equal(wholesaleSignal('Importadísima Boutique', ['Tienda de ropa']).signal, 'unknown');

assert.equal(isInVenezuela({ address: 'Calle Plaza, Valencia 2001, Carabobo, Venezuela' }), true);
assert.equal(isInVenezuela({ phoneNumber: '+58 241-8360867' }), true);
assert.equal(isInVenezuela({ address: 'Av. del Puerto, 46021 Valencia, España', phoneNumber: '+34 963 000000' }), false);

const party = { cid: '1', title: 'Party King', type: 'Tienda de artículos de fiesta', address: 'Caracas, Miranda, Venezuela', phoneNumber: '+58 212-9932155', website: 'javascript:alert(1)', rating: 4, ratingCount: 511 };
const finding = toFinding(party, 'Caracas', 'Globos y artículos de fiesta');
assert.equal(finding?.websiteUrl, null);
assert.equal(finding?.mapsUrl, 'https://www.google.com/maps?cid=1');
assert.equal(toFinding({ ...party, cid: undefined }, 'Caracas', 'x'), undefined);

const asked: string[] = [];
const result = await searchWholesalers(
  { city: 'Caracas', categories: ['Globos y artículos de fiesta', 'Decoración y papelería'] },
  async (query, country) => {
    assert.equal(country, 've');
    asked.push(query);
    const wholesaler = { ...party, cid: '3', title: 'Distribuidora Fiesta' };
    return asked.length === 2 ? undefined : [party, wholesaler, { cid: '2', title: 'Distribuidora Madrid', address: 'Madrid, España' }];
  },
);
assert.equal(asked.length, 4);
assert.ok(asked.every(query => query.endsWith(' Caracas Venezuela')));
// La tienda sin señal (Party King) no se trae.
assert.deepEqual(result.findings.map(item => item.name), ['Distribuidora Fiesta']);
assert.deepEqual(result.findings[0].categories, ['Globos y artículos de fiesta', 'Decoración y papelería']);
assert.deepEqual([result.queries, result.failedQueries, result.credits], [4, 1, 9]);

assert.deepEqual(parseWholesaleRequest({ action: 'search', city: ' Puerto  Ordaz ', categories: ['Flores y follajes', 'Inventada'] }),
  { action: 'search', city: 'Puerto Ordaz', categories: ['Flores y follajes'] });
assert.ok('error' in parseWholesaleRequest({ action: 'search', city: 'Caracas', categories: [] }));
assert.ok('error' in parseWholesaleRequest({ action: 'search', city: 'x" OR 1', categories: ['Flores y follajes'] }));
assert.ok('error' in parseWholesaleRequest({ action: 'status', id: 'abc', status: 'discarded' }));
assert.ok('error' in parseWholesaleRequest(null));

console.log('wholesale tests passed');

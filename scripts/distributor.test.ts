// Captación de distribuidores: qué cuenta como sí o no y cómo avanza el guion hasta «por contactar».
import assert from 'node:assert/strict';
import { CLOSING, DISTRIBUTOR_TEMPLATE, GOODBYE, QUESTIONS, distributorTurn, parseYesNo, type LeadProgress } from '../src/lib/distributor-script.ts';
import { venezuelanMobile } from '../src/lib/distributor-store.ts';
import { extractInboundMessages } from '../src/lib/whatsapp.ts';
import { parseWholesaleRequest } from '../src/lib/wholesale-request.ts';

assert.equal(parseYesNo('Sí, continuar'), 'si');
assert.equal(parseYesNo('si claro'), 'si');
assert.equal(parseYesNo('👍'), 'si');
assert.equal(parseYesNo('No, gracias'), 'no');
assert.equal(parseYesNo('no tengo el acta'), 'no');
assert.equal(parseYesNo('¿Quiénes son?'), null);
assert.equal(parseYesNo('Gracias por comunicarte con nosotros'), null);
assert.equal(parseYesNo('Si deseas hacer un pedido escribe el número del producto que buscas'), null);
assert.equal(parseYesNo('Siempre a la orden'), null);

assert.ok(DISTRIBUTOR_TEMPLATE.components[0].text.length <= 1024);

let lead: LeadProgress = { status: 'invited', step: 0, retries: 0 };
const say = (text: string) => { const turn = distributorTurn(lead, text); lead = turn; return turn; };
assert.equal(say('Sí, continuar').reply, QUESTIONS[0].text);
assert.deepEqual(say('si').answer, { field: 'has_storefront', value: 'si' });
assert.ok(say('depende').reply?.startsWith('Para continuar'));
assert.deepEqual(say('vendo otras marcas por ahora').answer, { field: 'sells_sempertex', value: 'vendo otras marcas por ahora' });
const last = say('no');
assert.deepEqual([last.status, last.reply, last.answer?.field], ['to_contact', CLOSING, 'has_documents']);
assert.equal(say('gracias').reply, null);

const invited: LeadProgress = { status: 'invited', step: 0, retries: 0 };
assert.deepEqual([distributorTurn(invited, 'No, gracias').status, distributorTurn(invited, 'No, gracias').reply], ['declined', GOODBYE]);
const asked = distributorTurn(invited, 'quien habla');
assert.equal(asked.status, 'invited');
// Ante un contestador automático no se insiste dos veces.
assert.equal(distributorTurn(asked, 'quien habla').reply, null);
assert.equal(distributorTurn({ status: 'declined', step: 0, retries: 0 }, 'si').status, 'asking');

assert.equal(venezuelanMobile('+58 414-1234567'), '584141234567');
assert.equal(venezuelanMobile('+58 212-9932155'), null);

const payload = { entry: [{ changes: [{ value: { messages: [{ type: 'button', from: '584141234567', id: 'wamid.1', timestamp: '1', button: { text: 'Sí, continuar' } }] } }] }] };
assert.deepEqual(extractInboundMessages(payload).map((m) => [m.text, m.fromButton]), [['Sí, continuar', true]]);

const id = '3f1c2b4a-1111-2222-3333-444455556666';
assert.deepEqual(parseWholesaleRequest({ action: 'invite', id }), { action: 'invite', id });
assert.deepEqual(parseWholesaleRequest({ action: 'to_contact', id, value: false }), { action: 'to_contact', id, value: false });
assert.ok('error' in parseWholesaleRequest({ action: 'invite', id: 'x' }));

console.log('distributor tests passed');

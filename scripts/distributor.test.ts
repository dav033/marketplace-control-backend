// Captación de distribuidores: qué cuenta como sí o no y cómo avanza el guion hasta «por contactar».
import assert from 'node:assert/strict';
import { ASK_EMAIL, CLOSING, EMAIL_SAVED, GOODBYE, QUESTIONS, distributorTurn, findEmail, parseYesNo, type LeadProgress } from '../src/lib/distributor-script.ts';
import { INTROS, introParameters, shortBusinessName, suggestIntro, templateDefinition } from '../src/lib/distributor-intro.ts';
import { venezuelanMobile } from '../src/lib/distributor-store.ts';
import { extractInboundMessages, fillTemplate } from '../src/lib/whatsapp.ts';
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

for (const kind of ['tienda', 'distribuidor'] as const) {
  const { components } = templateDefinition(kind);
  assert.ok(components[0].text?.includes('Soy Jurleydis, de Sempertex SAS de Colombia'));
  assert.ok(!components[0].text?.includes('abastece'));
  assert.deepEqual(components[0].text?.match(/\{\{\d\}\}/g), ['{{1}}', '{{2}}']);
}
const values = { business: 'Fiesta Express', detail: 'artículos para fiestas', city: 'Valencia' };
assert.ok(fillTemplate(INTROS.tienda.body, introParameters('tienda', values)).includes('Vi que en Fiesta Express trabajan artículos para fiestas.'));
assert.ok(fillTemplate(INTROS.distribuidor.body, introParameters('distribuidor', values)).includes('Vi a Fiesta Express en Valencia.'));
assert.equal(shortBusinessName('Nora Import Caracas - Distribuidora de artículos desechables'), 'Nora Import Caracas');
assert.equal(shortBusinessName('Papelería en Maracay | La Real, C.A.'), 'Papelería en Maracay');
assert.equal(shortBusinessName('e-LuxPro'), 'e-LuxPro');
assert.equal(shortBusinessName('Floristería del Corazón. Barquisimeto', 'Barquisimeto'), 'Floristería del Corazón');
assert.equal(shortBusinessName('Nora Import Caracas', 'Caracas'), 'Nora Import Caracas');
assert.deepEqual(suggestIntro({ display_name: 'VLC Decoraciones', segment: 'decorador' }), { kind: 'tienda', business: 'VLC Decoraciones', detail: 'decoración para fiestas y eventos' });
assert.equal(suggestIntro({ display_name: 'Makro', segment: 'cadena' }).kind, 'distribuidor');
assert.equal(parseYesNo('Sí, me interesa'), 'si');

let lead: LeadProgress = { status: 'invited', step: 0, retries: 0 };
const say = (text: string) => { const turn = distributorTurn(lead, text); lead = turn; return turn; };
assert.equal(say('Sí, continuar').reply, QUESTIONS[0].text);
assert.deepEqual(say('si').answer, { field: 'has_storefront', value: 'si' });
assert.ok(say('depende').reply?.startsWith('Para continuar'));
assert.deepEqual(say('vendo otras marcas por ahora').answer, { field: 'sells_sempertex', value: 'vendo otras marcas por ahora' });
const documents = say('no');
assert.deepEqual([documents.status, documents.reply, documents.answer?.field], ['asking', ASK_EMAIL, 'has_documents']);
assert.ok(say('mi correo es ventas arroba empresa').reply?.startsWith('No logramos leer'));
const last = say('Claro: Ventas@Empresa.com.ve.');
assert.deepEqual([last.status, last.reply, last.answer], ['to_contact', CLOSING, { field: 'email', value: 'ventas@empresa.com.ve' }]);
assert.equal(say('gracias').reply, null);
assert.equal(say('mejor a compras@empresa.com').reply, EMAIL_SAVED);

// Sin correo no se insiste más de la cuenta y el contacto no se pierde.
const emailStep: LeadProgress = { status: 'asking', step: QUESTIONS.length, retries: 0 };
assert.deepEqual([distributorTurn(emailStep, 'no tengo').status, distributorTurn({ ...emailStep, retries: 1 }, 'luego').status], ['to_contact', 'to_contact']);
assert.equal(findEmail('sin correo @tienda'), null);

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
const item = { id, kind: 'tienda', business: 'Fiesta  Express', detail: 'globos\npara eventos.' };
assert.deepEqual(parseWholesaleRequest({ action: 'invite', confirm: true, items: [item], testNumber: ' 3001234567 ' }),
  { action: 'invite', items: [{ id, kind: 'tienda', business: 'Fiesta Express', detail: 'globos para eventos' }], testNumber: '3001234567' });
assert.ok('error' in parseWholesaleRequest({ action: 'invite', items: [item] }));
assert.ok('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: Array(6).fill(item) }));
assert.ok('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: [{ ...item, detail: '' }] }));
assert.ok(!('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: [{ ...item, kind: 'distribuidor', detail: '' }] })));
assert.deepEqual(parseWholesaleRequest({ action: 'to_contact', id, value: false }), { action: 'to_contact', id, value: false });
assert.ok('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: [{ ...item, id: 'x' }] }));

console.log('distributor tests passed');

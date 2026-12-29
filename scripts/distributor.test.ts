// Captación de distribuidores: qué cuenta como sí o no y cómo avanza el guion hasta «por contactar».
import assert from 'node:assert/strict';
import { ASK_EMAIL, CLOSING, EMAIL_SAVED, GOODBYE, QUESTIONS, closingMessage, distributorTurn, findEmail, parseYesNo, type LeadProgress } from '../src/lib/distributor-script.ts';
import { ABOUT_URL, INTRO_BODY, manualBody, shortBusinessName, suggestIntro, templateDefinition } from '../src/lib/distributor-intro.ts';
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

const definition = templateDefinition();
assert.deepEqual([definition.name, definition.language, definition.category], ['sempertex_presentacion_distribuidor_ve4', 'es', 'MARKETING']);
assert.deepEqual(definition.components[0], { type: 'BODY', text: INTRO_BODY });
assert.ok(INTRO_BODY.startsWith('🎈 Una marca global llega a Venezuela\n\nHola, somos Sempertex'));
assert.ok(INTRO_BODY.endsWith('¿Nos permite continuar por este medio con la información?'));
assert.ok(!INTRO_BODY.includes('{{'));
assert.equal(manualBody(), `${INTRO_BODY}\n\nQuiénes somos: ${ABOUT_URL}`);
assert.equal(shortBusinessName('Nora Import Caracas - Distribuidora de artículos desechables'), 'Nora Import Caracas');
assert.equal(shortBusinessName('Papelería en Maracay | La Real, C.A.'), 'Papelería en Maracay');
assert.equal(shortBusinessName('e-LuxPro'), 'e-LuxPro');
assert.equal(shortBusinessName('Floristería del Corazón. Barquisimeto', 'Barquisimeto'), 'Floristería del Corazón');
assert.equal(shortBusinessName('Nora Import Caracas', 'Caracas'), 'Nora Import Caracas');
assert.deepEqual(suggestIntro({ display_name: 'VLC Decoraciones - Globos' }), { business: 'VLC Decoraciones' });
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
// Ante un contestador automático no se insiste dos veces; sus preguntas sí se contestan, con tope.
assert.equal(distributorTurn(asked, 'gracias por escribirnos').reply, null);
assert.equal(distributorTurn({ ...asked, retries: 3 }, 'quien habla').reply, null);
assert.equal(distributorTurn({ status: 'declined', step: 0, retries: 0 }, 'si').status, 'asking');

// La base se simula más abajo: la URL tiene que existir antes de cargar `db.ts`.
process.env.DATABASE_URL = 'postgres://x:x@127.0.0.1:1/x';
const { venezuelanMobile } = await import('../src/lib/distributor-store.ts');

assert.equal(venezuelanMobile('+58 414-1234567'), '584141234567');
assert.equal(venezuelanMobile('+58 212-9932155'), null);

const payload = { entry: [{ changes: [{ value: { messages: [{ type: 'button', from: '584141234567', id: 'wamid.1', timestamp: '1', button: { text: 'Sí, continuar' } }] } }] }] };
assert.deepEqual(extractInboundMessages(payload).map((m) => [m.text, m.fromButton]), [['Sí, continuar', true]]);

const id = '3f1c2b4a-1111-2222-3333-444455556666';
const item = { id, business: 'Fiesta  Express.' };
assert.deepEqual(parseWholesaleRequest({ action: 'invite', confirm: true, items: [item], testNumber: ' 3001234567 ' }),
  { action: 'invite', items: [{ id, business: 'Fiesta Express' }], testNumber: '3001234567' });
assert.ok('error' in parseWholesaleRequest({ action: 'invite', items: [item] }));
assert.ok('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: Array(6).fill(item) }));
for (const bad of [{ ...item, id: 'x' }, { id }, { ...item, business: ' ' }, { ...item, kind: 'tienda' }, { ...item, detail: 'globos' }, null]) {
  assert.ok('error' in parseWholesaleRequest({ action: 'invite', confirm: true, items: [bad] }), JSON.stringify(bad));
}
assert.deepEqual(parseWholesaleRequest({ action: 'to_contact', id, value: false }), { action: 'to_contact', id, value: false });

// El cierre solo cambia con un enlace https.
const formUrl = 'https://example.com/formulario';
const withForm = closingMessage(` ${formUrl} `);
assert.equal(withForm, `📋 ¡Gracias! Si te interesa conocer las oportunidades de ser distribuidor Sempertex, te invitamos a diligenciar el siguiente formulario y un asesor te contactará:\n\n🔗 Quiero ser distribuidor: ${formUrl}`);
for (const bad of [undefined, '', 'http://example.com', 'pronto', 'https://']) assert.equal(closingMessage(bad), CLOSING);
assert.equal(distributorTurn(emailStep, 'a@b.co', withForm).reply, withForm);

// Envío y cierre de punta a punta, con la base y Meta simuladas: nada sale a la red.
Object.assign(process.env, { WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', WHATSAPP_BUSINESS_ACCOUNT_ID: 'w', WHATSAPP_REDIRECT_ALL_TO: '', DISTRIBUTOR_DAILY_INVITE_LIMIT: '30' });
const sql: string[] = [];
const sent: any[] = [];
let templateStatus = 'PENDING';
let textFails = false;
const { pool } = await import('../src/lib/db.ts');
pool!.query = (async (text: string) => {
  sql.push(text);
  if (text.includes('count(*)')) return { rows: [{ total: 0 }], rowCount: 1 };
  if (text.includes('SELECT phone, city')) return { rows: [{ phone: '+58 414-1234567', city: 'Valencia' }], rowCount: 1 };
  if (text.includes('whatsapp_suppressions')) return { rows: [], rowCount: 0 };
  return { rows: [{ lead_id: 'lead', message_id: 'm' }], rowCount: 1 };
}) as never;
// La reserva va en una transacción: usa la misma base simulada.
pool!.connect = (async () => ({ query: pool!.query, release() {} })) as never;
globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
  if (String(url).includes('message_templates')) {
    return Response.json({ data: [{ name: 'sempertex_presentacion_distribuidor_ve4', status: templateStatus, language: 'es', components: [{ type: 'BODY', text: INTRO_BODY }] }] });
  }
  const body = JSON.parse(init!.body!);
  if (textFails && body.type === 'text') return Response.json({ error: { message: 'no' } }, { status: 400 });
  sent.push(body);
  return Response.json({ messages: [{ id: 'wamid.out' }] });
}) as typeof fetch;
const { inviteBatch, replyToDistributor, distributorOutreach } = await import('../src/lib/distributor-conversation.ts');

assert.deepEqual(await distributorOutreach(), { message: manualBody(), approved: false, dailyLimit: 30, remaining: 30 });
const pending = await inviteBatch([{ id, business: 'Fiesta Express' }]);
assert.ok(pending.ok && pending.sent === 0 && pending.results[0].error?.includes('no ha aprobado'));
assert.equal(sent.length, 0);
assert.ok(!sql.some((text) => text.includes('INSERT INTO marketplace.distributor_leads')));

// La plantilla se cachea diez minutos: se adelanta el reloj para leerla ya aprobada.
templateStatus = 'APPROVED';
const realNow = Date.now;
Date.now = () => realNow() + 11 * 60 * 1000;
const approved = await inviteBatch([{ id, business: 'Fiesta Express' }]);
Date.now = realNow;
assert.ok(approved.ok && approved.sent === 1);
assert.deepEqual(sent[0].template, { name: 'sempertex_presentacion_distribuidor_ve4', language: { code: 'es' } });

const formSent = () => sql.filter((text) => text.includes('form_sent_at')).length;
const closeLead = () => replyToDistributor({ lead_id: 'lead', wa_id: '584141234567', status: 'asking', step: QUESTIONS.length, retries: 0 }, { messageId: 'wamid.in', text: 'a@b.co' });
process.env.DISTRIBUTOR_FORM_URL = '';
await closeLead();
assert.deepEqual([sent.at(-1).text.body, formSent()], [CLOSING, 0]);
process.env.DISTRIBUTOR_FORM_URL = formUrl;
textFails = true;
await assert.rejects(closeLead);
assert.equal(formSent(), 0);
textFails = false;
await closeLead();
assert.deepEqual([sent.at(-1).text.body, formSent()], [withForm, 1]);
await pool!.end();

console.log('distributor tests passed');

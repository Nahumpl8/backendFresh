/**
 * Pruebas de la Cloud API de Meta (utils/whatsappCloud.js) y del camino
 * 'cloud' del agente. Sin red, sin base de datos ni IA.
 *
 *   node --test test/whatsappCloud.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const C = require('../utils/whatsappCloud');
const W = require('../utils/whatsappAgente');

const conEnv = (t, vars) => {
    const antes = { ...process.env };
    t.after(() => { process.env = antes; });
    for (const [k, v] of Object.entries(vars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
};

const envoltura = (field, value) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '111' }, ...value } }] }],
});

test('firmaValida: solo con el secreto y el cuerpo exactos', (t) => {
    conEnv(t, { META_APP_SECRET: 'secreto' });
    const cuerpo = Buffer.from('{"a":1}');
    const firma = 'sha256=' + crypto.createHmac('sha256', 'secreto').update(cuerpo).digest('hex');
    assert.strictEqual(C.firmaValida(cuerpo, firma), true);
    assert.strictEqual(C.firmaValida(Buffer.from('{"a":2}'), firma), false);
    assert.strictEqual(C.firmaValida(cuerpo, 'sha256=abc'), false);
    assert.strictEqual(C.firmaValida(cuerpo, undefined), false);
    delete process.env.META_APP_SECRET;
    assert.strictEqual(C.firmaValida(cuerpo, firma), false);
});

test('leerWebhook: mensajes de clientes con su nombre; estados ignorados', () => {
    const r = C.leerWebhook(envoltura('messages', {
        contacts: [{ wa_id: '5217711234567', profile: { name: 'Ana' } }],
        messages: [
            { from: '5217711234567', id: 'wamid.1', type: 'text', text: { body: 'Hola' } },
            { from: '5217711234567', id: 'wamid.2', type: 'image', image: { id: 'x' } },
        ],
        statuses: [{ id: 'wamid.0', status: 'delivered' }],
    }));
    assert.strictEqual(r.ecos.length, 0);
    assert.deepStrictEqual(r.mensajes.map((m) => [m.phoneNumberId, m.waId, m.id, m.nombre, m.texto]), [
        ['111', '5217711234567', 'wamid.1', 'Ana', 'Hola'],
        ['111', '5217711234567', 'wamid.2', 'Ana', ''],
    ]);
    assert.deepStrictEqual(C.leerWebhook(envoltura('messages', { statuses: [{ id: 'w', status: 'read' }] })).mensajes, []);
    assert.deepStrictEqual(C.leerWebhook({ object: 'page' }), { mensajes: [], ecos: [], historial: [], contactos: [] });
});

test('leerWebhook: lo que manda el equipo desde el celular llega como eco', () => {
    const r = C.leerWebhook(envoltura('smb_message_echoes', {
        message_echoes: [{ from: '5217710000000', to: '5217711234567', id: 'wamid.e', type: 'text', text: { body: 'Hola, soy Shade' } }],
    }));
    assert.deepStrictEqual(r.ecos, [{ phoneNumberId: '111', waId: '5217711234567' }]);
    assert.strictEqual(r.mensajes.length, 0);
});

test('textoDeMensaje: botones, listas y ubicación', () => {
    assert.strictEqual(C.textoDeMensaje({ type: 'button', button: { text: 'Sí' } }), 'Sí');
    assert.strictEqual(C.textoDeMensaje({ type: 'interactive', interactive: { button_reply: { title: 'Confirmar' } } }), 'Confirmar');
    assert.match(C.textoDeMensaje({ type: 'location', location: { latitude: 20.1, longitude: -98.7 } }), /maps\?q=20\.1,-98\.7/);
    assert.strictEqual(C.textoDeMensaje({ type: 'audio' }), '');
});

test('enviar: sin token no manda nada y deja en bandeja texto, imagen y documento', async (t) => {
    conEnv(t, { WHATSAPP_CLOUD_TOKEN: undefined });
    C.bandeja.length = 0;
    const r = await C.enviar('111', '5217711234567', [
        { texto: 'hola' },
        { imagen: 'https://i.ibb.co/x/a.webp' },
        { documento: { id: 'm1', nombre: 'Lista.pdf', pie: 'Lista' } },
    ]);
    assert.deepStrictEqual(r, { ok: true, enviados: 3, simulado: true });
    const [c1, c2, c3] = C.bandeja[0].cuerpos;
    assert.deepStrictEqual(c1, { type: 'text', text: { body: 'hola', preview_url: true } });
    assert.match(c2.image.link, /\/api\/whatsapp\/foto\/.+\.jpg$/);      // WebP → JPEG
    assert.deepStrictEqual(c3, { type: 'document', document: { id: 'm1', filename: 'Lista.pdf', caption: 'Lista' } });
});

test('atiende: el camino cloud tiene su propio interruptor y lista de prueba', (t) => {
    conEnv(t, { WHATSAPP_AGENTE_ACTIVO: 'true', WHATSAPP_AGENTE_SOLO: undefined, WHATSAPP_CLOUD_ACTIVO: undefined, WHATSAPP_CLOUD_SOLO: undefined });
    assert.strictEqual(W.atiende('7711234567'), true);
    assert.strictEqual(W.atiende('7711234567', 'cloud'), false);      // prender ManyChat no prende Cloud
    process.env.WHATSAPP_AGENTE_ACTIVO = 'false';
    process.env.WHATSAPP_CLOUD_ACTIVO = 'true';
    process.env.WHATSAPP_CLOUD_SOLO = '7711234567';
    assert.strictEqual(W.atiende('5217711234567', 'cloud'), true);    // con el 521 de Meta
    assert.strictEqual(W.atiende('5217719999999', 'cloud'), false);
    assert.strictEqual(W.atiende('7711234567'), false);
    assert.strictEqual(W.atiende('7711234567', 'otro'), false);
});

test('idCloud: un chat por número nuestro y cliente', () => {
    assert.strictEqual(W.idCloud('111', '5217711234567'), 'cloud:111:5217711234567');
});

test('leerWebhook: mensajes y ecos también van al historial', () => {
    const r = C.leerWebhook(envoltura('messages', {
        messages: [{ from: '5217711234567', id: 'wamid.1', timestamp: '1767300000', type: 'image', image: { caption: 'mi lista' } }],
    }));
    assert.deepStrictEqual(r.historial.map((h) => [h.waId, h.mensajeId, h.de, h.texto, h.origen]), [['5217711234567', 'wamid.1', 'cliente', 'mi lista', 'webhook']]);
    assert.strictEqual(r.historial[0].at.getTime(), 1767300000 * 1000);
    const e = C.leerWebhook(envoltura('smb_message_echoes', {
        message_echoes: [{ from: '5217710000000', to: '5217711234567', id: 'wamid.e', type: 'text', text: { body: 'Hola, soy Shade' } }],
    }));
    assert.deepStrictEqual(e.historial.map((h) => [h.de, h.texto, h.origen]), [['negocio', 'Hola, soy Shade', 'eco']]);
});

test('leerWebhook: historial sincronizado, quién escribió cada mensaje', () => {
    const r = C.leerWebhook(envoltura('history', {
        history: [{
            metadata: { phase: 0, chunk_order: 1, progress: 100 },
            threads: [{ id: '5217711234567', messages: [
                { from: '5217711234567', id: 'h1', timestamp: '1760000000', type: 'text', text: { body: '¿Tienen aguacate?' } },
                { from: '5217710000000', id: 'h2', timestamp: '1760000100', type: 'text', text: { body: 'Sí, a $40 el kilo' } },
                { from: '5217711234567', id: 'h3', timestamp: '1760000200', type: 'audio', audio: {} },
            ] }],
        }],
    }));
    assert.deepStrictEqual(r.historial.map((h) => [h.mensajeId, h.de, h.texto, h.origen]), [
        ['h1', 'cliente', '¿Tienen aguacate?', 'historial'],
        ['h2', 'negocio', 'Sí, a $40 el kilo', 'historial'],
        ['h3', 'cliente', '[audio]', 'historial'],
    ]);
    assert.strictEqual(r.mensajes.length, 0);                       // el historial no se contesta
    // Si no quiso compartir el historial llega con errores y sin hilos.
    assert.deepStrictEqual(C.leerWebhook(envoltura('history', { history: [{ errors: [{ code: 2593109 }] }] })).historial, []);
});

test('leerWebhook: contactos de la app del celular', () => {
    const r = C.leerWebhook(envoltura('smb_app_state_sync', {
        state_sync: [
            { type: 'contact', contact: { full_name: 'Ana Tizayuca', first_name: 'Ana', phone_number: '+52 1 771 123 4567' }, action: 'add', metadata: { timestamp: '1767300000' } },
            { type: 'contact', contact: { phone_number: '5217719999999' }, action: 'remove', metadata: { timestamp: '1767300000' } },
        ],
    }));
    assert.deepStrictEqual(r.contactos.map((c) => [c.telefono, c.nombre, c.accion]), [
        ['5217711234567', 'Ana Tizayuca', 'add'],
        ['5217719999999', '', 'remove'],
    ]);
});

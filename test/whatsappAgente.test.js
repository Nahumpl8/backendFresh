/**
 * Pruebas del agente de WhatsApp (utils/whatsappAgente.js, utils/manychat.js y
 * el canal 'whatsapp' de utils/telegramAgente.js). Sin base de datos ni IA.
 *
 *   node --test test/whatsappAgente.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const W = require('../utils/whatsappAgente');
const M = require('../utils/manychat');
const A = require('../utils/telegramAgente');

const nombres = (hs) => hs.map((h) => h.name);

test('partirTexto: corta en saltos de línea y no pierde nada', () => {
    assert.deepStrictEqual(M.partirTexto('hola'), ['hola']);
    assert.deepStrictEqual(M.partirTexto('   '), []);
    const largo = Array.from({ length: 300 }, (_, i) => `• línea ${i} con texto de relleno`).join('\n');
    const partes = M.partirTexto(largo);
    assert.ok(partes.length > 1);
    assert.ok(partes.every((p) => p.length <= 4000));
    assert.strictEqual(partes.join('\n'), largo);
});

test('urlImagen: JPEG y PNG tal cual, lo demás por el convertidor', () => {
    assert.strictEqual(M.urlImagen('https://i.ibb.co/x/a.jpg'), 'https://i.ibb.co/x/a.jpg');
    assert.strictEqual(M.urlImagen('https://i.ibb.co/x/a.PNG'), 'https://i.ibb.co/x/a.PNG');
    const u = M.urlImagen('https://i.ibb.co/x/a.webp');
    const m = u.match(/\/api\/whatsapp\/foto\/([A-Za-z0-9_-]+)\.jpg$/);
    assert.ok(m);
    assert.strictEqual(Buffer.from(m[1], 'base64url').toString(), 'https://i.ibb.co/x/a.webp');
});

test('atiende: apagado por defecto, y con lista de prueba solo esos números', (t) => {
    const antes = { ...process.env };
    t.after(() => { process.env = antes; });
    delete process.env.WHATSAPP_AGENTE_ACTIVO;
    delete process.env.WHATSAPP_AGENTE_SOLO;
    assert.strictEqual(W.atiende('7711234567'), false);

    process.env.WHATSAPP_AGENTE_ACTIVO = 'true';
    assert.strictEqual(W.atiende('7711234567'), true);

    process.env.WHATSAPP_AGENTE_SOLO = '771 123 4567, +52 1 771 765 4321';
    assert.strictEqual(W.atiende('+5217711234567'), true);
    assert.strictEqual(W.atiende('5217717654321'), true);
    assert.strictEqual(W.atiende('7710000000'), false);
});

test('pausado', () => {
    const ahora = new Date('2026-12-18T12:00:00Z');
    assert.strictEqual(W.pausado(null, ahora), false);
    assert.strictEqual(W.pausado({ pausadoHasta: null }, ahora), false);
    assert.strictEqual(W.pausado({ pausadoHasta: new Date('2026-12-18T13:00:00Z') }, ahora), true);
    assert.strictEqual(W.pausado({ pausadoHasta: new Date('2026-12-18T11:00:00Z') }, ahora), false);
});

test('herramientas por canal', () => {
    const cliente = { _id: 'x' };
    assert.deepStrictEqual(nombres(A.herramientasPara(A.CANALES.telegram, cliente)), nombres(A.HERRAMIENTAS).filter((n) => n !== 'datos_entrega'));
    const wa = nombres(A.herramientasPara(A.CANALES.whatsapp, cliente));
    assert.ok(wa.includes('enviar_lista_precios'));                    // como enlace al PDF
    assert.ok(wa.includes('cotizar_pedido') && wa.includes('confirmar_pedido'));
    assert.ok(!wa.includes('datos_entrega'));                           // con ficha no hace falta
    const sinFicha = nombres(A.herramientasPara(A.CANALES.whatsapp, null));
    assert.ok(sinFicha.includes('datos_entrega') && sinFicha.includes('cotizar_pedido') && sinFicha.includes('confirmar_pedido'));
    assert.ok(sinFicha.includes('preguntar_al_equipo') && sinFicha.includes('consultar_envio'));
    assert.ok(!nombres(A.herramientasPara(A.CANALES.telegram, cliente)).includes('datos_entrega'));
});

test('reglas y contexto de WhatsApp', () => {
    assert.match(A.REGLAS_WHATSAPP, /^Eres el asistente de pedidos de Fresh Market por WhatsApp/);
    assert.match(A.REGLAS_WHATSAPP, /utm_source=whatsapp/);
    assert.strictEqual(A.REGLAS, A.CANALES.telegram.reglas);          // Telegram no cambia
    const ctx = A.contextoCliente(null, ['jueves, 24 Diciembre 2026'], new Date('2026-12-18T18:00:00Z'));
    assert.match(ctx, /Sin ficha/);
    assert.match(ctx, /jueves, 24 Diciembre 2026/);
    assert.doesNotMatch(ctx, /Direcciones/);
});

test('esInstruccion: "Dile que…" lo redacta el agente, lo demás va tal cual', () => {
    for (const t of ['Dile con tus palabras que mañana salen', 'dile que sí', 'Pregúntale su colonia', 'avísale que ya va', 'Explícale cómo pagar', 'Coméntale que hay promo']) {
        assert.ok(A.esInstruccion(t), t);
    }
    for (const t of ['Hola, mañana te entregamos', 'Diles que sí', 'Dilema: no hay', 'Mañana dile que sí', '']) {
        assert.ok(!A.esInstruccion(t), t);
    }
});

const cotizacionDePrueba = (envio) => ({
    envio, total: 500 + envio,
    documentos: [{ total: 500 + envio, envio, regalo: '', nota: '' }],
    resumen: ['• Despensa Familiar — $500', `• Envío — ${envio ? `$${envio}` : 'gratis'}`, `TOTAL: $${500 + envio}`, 'Entrega: miércoles'].join('\n'),
});

test('aplicarBienvenida: si cobra envío, el envío va gratis', () => {
    const r = A.aplicarBienvenida(cotizacionDePrueba(40));
    assert.strictEqual(r.total, 500);
    assert.strictEqual(r.documentos[0].total, 500);
    assert.strictEqual(r.documentos[0].envio, 0);
    assert.match(r.documentos[0].nota, /BIENVENIDA.*envío gratis/);
    assert.match(r.resumen, /Envío — gratis 🎁/);
    assert.match(r.resumen, /TOTAL: \$500/);
    assert.strictEqual(r.documentos[0].regalo, '');
});

test('aplicarBienvenida: con envío gratis, penca de plátano', () => {
    const r = A.aplicarBienvenida(cotizacionDePrueba(0));
    assert.strictEqual(r.total, 500);
    assert.match(r.documentos[0].regalo, /plátano/);
    assert.match(r.resumen, /Regalo de bienvenida: penca de plátano\n• Envío/);
});

test('reglas de WhatsApp: cliente nuevo', () => {
    assert.match(A.REGLAS_WHATSAPP, /CLIENTE NUEVO/);
    assert.match(A.REGLAS_WHATSAPP, /¿A qué dirección te lo llevamos\?/);
    assert.doesNotMatch(A.REGLAS_WHATSAPP, /en un solo mensaje su nombre/);
    assert.doesNotMatch(A.REGLAS, /CLIENTE NUEVO/);                   // Telegram no cambia
});

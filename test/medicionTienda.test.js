/**
 * Pruebas de la medición anónima de la tienda (carritos abandonados y recetario).
 * Sin base de datos: funciones puras de utils/medicionTienda.js.
 *
 *   node --test test/medicionTienda.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const M = require('../utils/medicionTienda');

// miércoles 9 dic 2026, 12:00 MX (UTC-6)
const AHORA = new Date('2026-12-09T18:00:00Z');
const hace = (horas) => new Date(AHORA.getTime() - horas * 3600e3);
const SID = 'a1b2c3d4-e5f6-4711-8899-aabbccddeeff';

test('limpiarEvento', async (t) => {
    await t.test('receta: solo slugs válidos', () => {
        assert.deepStrictEqual(M.limpiarEvento({ tipo: 'receta_vista', receta: 'pozole-rojo' }), { tipo: 'receta_vista', receta: 'pozole-rojo' });
        assert.strictEqual(M.limpiarEvento({ tipo: 'receta_agregada', receta: 'Pozole Rojo' }), null);
        assert.strictEqual(M.limpiarEvento({ tipo: 'receta_vista', receta: { $gt: '' } }), null);
    });
    await t.test('carrito: sid obligatorio, números acotados, nunca "pedido" desde la tienda', () => {
        assert.strictEqual(M.limpiarEvento({ tipo: 'carrito', sid: 'x' }), null);
        assert.deepStrictEqual(
            M.limpiarEvento({ tipo: 'carrito', sid: SID, etapa: 'pedido', total: '412.4', piezas: -3, recetas: ['pozole-rojo', 'pozole-rojo', 'MAL slug', 7] }),
            { tipo: 'carrito', sid: SID, etapa: 'carrito', total: 412, piezas: 0, recetas: ['pozole-rojo'] },
        );
        assert.strictEqual(M.limpiarEvento({ tipo: 'carrito', sid: SID, etapa: 'checkout', total: 1e9 }).total, 100000);
    });
    await t.test('tipo desconocido se ignora', () => {
        assert.strictEqual(M.limpiarEvento({ tipo: 'borrar' }), null);
        assert.strictEqual(M.limpiarEvento(), null);
    });
});

test('datosPedido', () => {
    assert.deepStrictEqual(M.datosPedido({ recetas: ['caldo-de-res', 'x y'], sesionTienda: SID }), { recetas: ['caldo-de-res'], sesionTienda: SID });
    assert.deepStrictEqual(M.datosPedido({ recetas: 'caldo', sesionTienda: '<script>' }), { recetas: [], sesionTienda: '' });
});

test('rangoDias: días de CDMX', () => {
    const r = M.rangoDias('2026-12-07', '2026-12-13');
    assert.strictEqual(r.inicio.toISOString(), '2026-12-07T06:00:00.000Z');
    assert.strictEqual(r.fin.toISOString(), '2026-12-14T06:00:00.000Z');
    assert.strictEqual(M.rangoDias('2026-12-13', '2026-12-07'), null);
    assert.strictEqual(M.rangoDias('ayer', '2026-12-07'), null);
    assert.strictEqual(M.diaMX(new Date('2026-12-10T05:30:00Z')), '2026-12-09');
});

test('resumenEmbudo', async (t) => {
    const sesiones = [
        { etapaNum: 1, total: 200, updatedAt: hace(5) },   // abandonado en carrito
        { etapaNum: 2, total: 350, updatedAt: hace(10) },  // abandonado eligiendo día
        { etapaNum: 3, total: 500, updatedAt: hace(4) },   // abandonado en sus datos
        { etapaNum: 3, total: 450, updatedAt: hace(1) },   // aún en curso
        { etapaNum: 4, total: 600, updatedAt: hace(30) },  // pedido
        { etapaNum: 4, total: 0, updatedAt: hace(30) },    // pedido (total no importa)
        { etapaNum: 1, total: 0, updatedAt: hace(8) },     // lo vació
    ];
    const r = M.resumenEmbudo(sesiones, AHORA);
    await t.test('etapas acumuladas', () => {
        assert.deepStrictEqual([r.carritos, r.resumen, r.checkout, r.pedidos], [6, 5, 4, 2]);
        assert.strictEqual(r.vaciados, 1);
    });
    await t.test('abandonados: más de 3 h sin movimiento y sin pedido', () => {
        assert.strictEqual(r.enCurso, 1);
        assert.strictEqual(r.abandonados, 3);
        assert.strictEqual(r.montoAbandonado, 1050);
        assert.deepStrictEqual(r.abandonoPorEtapa, { carrito: 1, resumen: 1, checkout: 1 });
        assert.deepStrictEqual(r.montoPorEtapa, { carrito: 200, resumen: 350, checkout: 500 });
        assert.strictEqual(r.tasaAbandono, 60);   // 3 de 5 cerrados
    });
    await t.test('sin datos', () => {
        assert.strictEqual(M.resumenEmbudo([], AHORA).tasaAbandono, null);
    });
});

test('resumenRecetas', () => {
    const recetas = [
        { slug: 'pozole-rojo', titulo: 'Pozole rojo', activa: true },
        { slug: 'caldo-de-res', titulo: 'Caldo de res', activa: true },
        { slug: 'vieja', titulo: 'Vieja', activa: false },
    ];
    const metricas = [
        { receta: 'pozole-rojo', dia: '2026-12-08', vistas: 10, agregadas: 2 },
        { receta: 'pozole-rojo', dia: '2026-12-09', vistas: 5, agregadas: 1 },
        { receta: 'caldo-de-res', dia: '2026-12-09', vistas: 3, agregadas: 0 },
    ];
    const pedidos = [
        { recetas: ['pozole-rojo'], total: 400 },
        { recetas: ['pozole-rojo', 'caldo-de-res'], total: 600 },
        { total: 900 },
    ];
    const r = M.resumenRecetas(recetas, metricas, pedidos);
    assert.deepStrictEqual(r.recetas.map((f) => [f.slug, f.vistas, f.agregadas, f.pedidos, f.ventas]), [
        ['pozole-rojo', 15, 3, 2, 1000],
        ['caldo-de-res', 3, 0, 1, 600],
    ]);
    assert.deepStrictEqual([r.vistas, r.agregadas, r.pedidos, r.ventas], [18, 3, 2, 1000]);
});

/**
 * Pruebas de inventario por piezas y precio por volumen (ropa). Sin base de
 * datos: funciones puras de utils/inventario.js y utils/promoVolumen.js.
 *
 *   node --test test/inventario.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const I = require('../utils/inventario');
const V = require('../utils/promoVolumen');

const GORRO = { _id: 'g1', title: 'Gorro Swiss Tech gris $250', stock: 6, variantes: [] };
const TERMICO = { _id: 't1', title: 'Térmico Heat Plus playera', stock: null, variantes: [{ nombre: 'L', stock: 2 }, { nombre: 'XL', stock: 3 }] };
const JITOMATE = { _id: 'j1', title: '1 kg de Jitomate $28', stock: null, variantes: [] };
const productos = new Map([GORRO, TERMICO, JITOMATE].map((p) => [p._id, p]));
const linea = (_id, variante) => ({ _id, title: 'x', price: 0, ...(variante !== undefined ? { variante } : {}) });

test('precio por volumen', async (t) => {
    await t.test('tabla 1 a 4', () => {
        assert.deepStrictEqual([0, 1, 2, 3, 4].map((n) => V.precioVolumen(n)), [0, 250, 430, 550, 700]);
    });
    await t.test('de la 5ª en adelante $175 cada una', () => {
        assert.deepStrictEqual([5, 6, 7, 8].map((n) => V.precioVolumen(n)), [875, 1050, 1225, 1400]);
    });
    await t.test('entradas raras', () => {
        assert.strictEqual(V.precioVolumen(-2), 0);
        assert.strictEqual(V.precioVolumen('3'), 550);
        assert.strictEqual(V.precioVolumen(2.7), 430);
    });
    await t.test('repartir suma exacto y en enteros', () => {
        for (const n of [1, 2, 3, 4, 5, 6, 7]) {
            const r = V.repartir(V.precioVolumen(n), n);
            assert.strictEqual(r.length, n);
            assert.strictEqual(r.reduce((a, b) => a + b, 0), V.precioVolumen(n));
            assert.ok(r.every((x) => Number.isInteger(x)));
            assert.ok(Math.max(...r) - Math.min(...r) <= 1);
        }
        assert.deepStrictEqual(V.repartir(430, 2), [215, 215]);
        assert.deepStrictEqual(V.repartir(550, 3), [184, 183, 183]);
        assert.deepStrictEqual(V.repartir(100, 0), []);
    });
});

test('qué productos llevan conteo', () => {
    assert.strictEqual(I.controlaStock(GORRO), true);
    assert.strictEqual(I.controlaStock(TERMICO), true);
    assert.strictEqual(I.controlaStock(JITOMATE), false);
    assert.strictEqual(I.controlaStock({ stock: 0, variantes: [] }), true, 'stock 0 = agotado, no "sin conteo"');
    assert.strictEqual(I.controlaStock(undefined), false);
    assert.strictEqual(I.disponibles(GORRO), 6);
    assert.strictEqual(I.disponibles(TERMICO), 5);
    assert.strictEqual(I.disponibles(JITOMATE), Infinity);
});

test('piezas de un pedido', async (t) => {
    await t.test('cuenta por producto y talla; ignora lo que no lleva conteo', () => {
        const r = I.piezasDe([linea('g1'), linea('g1'), linea('t1', 'XL'), linea('t1', 'xl'), linea('t1', 'L'), linea('j1'), linea('zzz')], productos);
        assert.deepStrictEqual(r, [
            { productId: 'g1', variante: '', cantidad: 2 },
            { productId: 't1', variante: 'XL', cantidad: 2 },
            { productId: 't1', variante: 'L', cantidad: 1 },
        ]);
    });
    await t.test('acepta _id como objeto (documento completo del panel)', () => {
        assert.deepStrictEqual(I.piezasDe([{ _id: { _id: 'g1' } }], productos), [{ productId: 'g1', variante: '', cantidad: 1 }]);
    });
    await t.test('sin talla en un producto con tallas: error claro', () => {
        assert.throws(() => I.piezasDe([linea('t1')], productos), { name: 'SinStockError', message: 'Elige la talla de Térmico Heat Plus playera' });
    });
    await t.test('talla que no existe: error', () => {
        assert.throws(() => I.piezasDe([linea('t1', 'XXL')], productos), { message: 'Térmico Heat Plus playera no tiene la talla XXL' });
    });
    await t.test('la talla en un producto sin tallas se ignora', () => {
        assert.deepStrictEqual(I.piezasDe([linea('g1', 'XL')], productos), [{ productId: 'g1', variante: '', cantidad: 1 }]);
    });
    await t.test('sin productos: vacío', () => {
        assert.deepStrictEqual(I.piezasDe(undefined, productos), []);
    });
});

test('diferencia al editar un pedido', () => {
    const antes = [{ productId: 'g1', variante: '', cantidad: 2 }, { productId: 't1', variante: 'L', cantidad: 1 }];
    const despues = [{ productId: 'g1', variante: '', cantidad: 1 }, { productId: 't1', variante: 'XL', cantidad: 1 }];
    assert.deepStrictEqual(I.diferencia(antes, despues), [
        { productId: 'g1', variante: '', cantidad: -1 },
        { productId: 't1', variante: 'XL', cantidad: 1 },
        { productId: 't1', variante: 'L', cantidad: -1 },
    ]);
    assert.deepStrictEqual(I.diferencia(antes, antes), []);
    assert.deepStrictEqual(I.diferencia([], despues), despues);
});

test('mensajes de sin existencias', () => {
    assert.strictEqual(I.mensajeSinStock(GORRO, '', 0), 'Se acabó Gorro Swiss Tech gris. Quítalo de tu pedido para continuar.');
    assert.strictEqual(I.mensajeSinStock(TERMICO, 'XL', 1), 'Solo queda 1 de Térmico Heat Plus playera talla XL.');
    assert.strictEqual(I.mensajeSinStock(TERMICO, 'L', 2), 'Solo quedan 2 de Térmico Heat Plus playera talla L.');
});

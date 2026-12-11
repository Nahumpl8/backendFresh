/**
 * Pruebas del asistente del panel y del historial de despensas.
 * Sin base de datos ni IA: funciones puras de utils/asistente.js y
 * utils/despensasHistorial.js.
 *
 *   node --test test/asistente.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const A = require('../utils/asistente');
const H = require('../utils/despensasHistorial');

const HOY = '2026-12-10';   // jueves

test('fechaEntrega: formato de la tienda', () => {
    assert.strictEqual(A.fechaEntrega('2026-12-23'), 'miércoles, 23 Diciembre 2026');
    assert.strictEqual(A.fechaEntrega('2027-01-02'), 'sábado, 2 Enero 2027');
    assert.strictEqual(A.fechaEntrega('2026-02-30'), null);
    assert.strictEqual(A.fechaEntrega('23/12/2026'), null);
});

test('prepararFechas', async (t) => {
    const actual = {
        fechas: ['martes, 8 Diciembre 2026', 'jueves, 10 Diciembre 2026', 'sábado, 12 Diciembre 2026'],
        fechasApartado: ['miércoles, 23 Diciembre 2026'],
    };
    await t.test('cambia solo la lista que viene y conserva días ya pasados que estaban', () => {
        const p = A.prepararFechas({ fechas: ['2026-12-12', '2026-12-08', '2026-12-11', '2026-12-10'] }, actual, HOY);
        assert.deepStrictEqual(p.datos, { fechas: ['martes, 8 Diciembre 2026', 'jueves, 10 Diciembre 2026', 'viernes, 11 Diciembre 2026', 'sábado, 12 Diciembre 2026'] });
        assert.deepStrictEqual(p.antes, { fechas: actual.fechas });
        assert.match(p.resumen, /\+ viernes, 11 Diciembre 2026/);
        assert.doesNotMatch(p.resumen, /−/);
    });
    await t.test('quitar un día y avisar de domingo', () => {
        const p = A.prepararFechas({ fechasApartado: ['2026-12-20'] }, actual, HOY);
        assert.match(p.resumen, /− miércoles, 23 Diciembre 2026/);
        assert.match(p.resumen, /domingo, 20 Diciembre 2026 es domingo/);
    });
    await t.test('rechaza lo que no sirve', () => {
        assert.match(A.prepararFechas({ fechas: ['2026-12-01'] }, actual, HOY).error, /ya pasó/);
        assert.match(A.prepararFechas({ fechas: ['mañana'] }, actual, HOY).error, /no es una fecha válida/);
        assert.match(A.prepararFechas({ fechas: ['2027-12-01'] }, actual, HOY).error, /demasiado lejos/);
        assert.match(A.prepararFechas({ fechas: ['2026-12-12', '2026-12-10', '2026-12-08'] }, actual, HOY).error, /nada que cambiar/);
        assert.match(A.prepararFechas({}, actual, HOY).error, /nada que cambiar/);
    });
});

test('regexTexto ignora acentos y escapa', () => {
    assert.ok(A.regexTexto('jamon').test('250g de Jamón FUD'));
    assert.ok(A.regexTexto('PIÑA').test('1 Piña miel'));
    assert.ok(!A.regexTexto('a.b').test('axb'));
});

const pedidos = [
    { telefono: '1', total: 500, despensa: 'Especial', via: 'web', createdAt: new Date('2026-12-08T18:00:00Z'), newProducts: [{ title: '250g de Jamón FUD' }] },
    { telefono: '1', total: 300, despensa: 'Pedido', createdAt: new Date('2026-12-09T18:00:00Z'), newProducts: [{ title: '250g de Jamón FUD' }, { title: '250g de jamon de pavo' }] },
    { telefono: '2', total: 200, despensa: 'Especial', createdAt: new Date('2026-12-09T05:00:00Z'), newProducts: [] },
];

test('resumen de ventas y clientes por producto: solo conteos', () => {
    const r = A.agruparPedidos(pedidos, 'dia');
    assert.deepStrictEqual([r.pedidos, r.ventas, r.clientesDistintos, r.ticketPromedio], [3, 1000, 2, 333]);
    assert.deepStrictEqual(r.grupos.map((g) => [g.grupo, g.pedidos]), [['2026-12-08', 2], ['2026-12-09', 1]]);
    assert.strictEqual(A.agruparPedidos(pedidos, 'ninguno').grupos, undefined);
    const c = A.contarProducto(pedidos, A.regexTexto('jamon'));
    assert.deepStrictEqual([c.pedidos, c.clientesDistintos, c.piezas], [2, 1, 3]);
    assert.strictEqual(JSON.stringify(c).includes('telefono'), false);
});

test('historial de despensas', async (t) => {
    const prod = (id, title, price) => ({ _id: id, title, price });
    const d = { name: 'Especial', price: 600, products: [{ productId: prod('a', '1kg de Jitomate', 30), cantidad: 1, unidad: 'kg' }] };
    await t.test('la firma ignora precios de productos pero no el contenido', () => {
        const f1 = H.fotoDe(d);
        const f2 = H.fotoDe({ ...d, products: [{ ...d.products[0], productId: prod('a', '1kg de Jitomate', 45) }] });
        const f3 = H.fotoDe({ ...d, products: [{ ...d.products[0], cantidad: 2 }] });
        assert.strictEqual(f1.firma, f2.firma);
        assert.notStrictEqual(f1.firma, f3.firma);
        assert.deepStrictEqual(f1.productos[0], { productId: 'a', nombre: '1kg de Jitomate', cantidad: 1, unidad: 'kg', precio: 30 });
    });

    await t.test('semanaDe usa el día de entrega', () => {
        assert.strictEqual(H.semanaDe({ fecha: 'sábado, 12 Diciembre 2026' }), '2026-12-07');
        assert.strictEqual(H.semanaDe({ fecha: 'lunes, 14 Diciembre 2026' }), '2026-12-14');
        assert.strictEqual(H.semanaDe({ fecha: '', createdAt: new Date('2026-12-14T05:00:00Z') }), '2026-12-07'); // domingo 13 en Pachuca
    });

    await t.test('análisis: ventas, cambios y rotación', () => {
        const ps = [
            { despensa: 'Especial', despensaQuantity: 2, total: 1200, fecha: 'martes, 8 Diciembre 2026', deletedProducts: [{ nombre: 'Jitomate' }], newProducts: [{ title: 'Aguacate' }] },
            { despensa: 'especial', despensaQuantity: 1, total: 600, fecha: 'martes, 15 Diciembre 2026', deletedProducts: [{ nombre: 'jitomate' }, 'Cebolla'] },
            { despensa: 'Básica', despensaQuantity: 1, total: 400, fecha: 'martes, 8 Diciembre 2026' },
            { despensa: 'Pedido', despensaQuantity: 0, total: 350 },
            { despensa: 'REPOSICION', despensaQuantity: 1, total: 0, deletedProducts: ['Jitomate'] },
            { despensa: 'Básica', despensaQuantity: 1, total: 400, fecha: 'martes, 8 Diciembre 2026', deletedProducts: [{ nombre: '600 g de Cebolla' }] },
        ];
        const v = (dia, ids) => ({ despensa: 'x1', nombre: 'Especial', precio: 600, createdAt: new Date(`${dia}T18:00:00Z`), productos: ids.map((id) => ({ productId: id, nombre: id.toUpperCase() })) });
        const versiones = [v('2026-11-30', ['a', 'b']), v('2026-12-07', ['a', 'c']), v('2026-12-14', ['a', 'c', 'd'])];
        const r = H.analisisDespensas({ pedidos: ps, versiones, inicio: new Date('2026-12-01T06:00:00Z') });

        assert.deepStrictEqual(r.despensas.map((x) => [x.nombre, x.piezas, x.ventas, x.semanasConVentas]), [['Especial', 3, 1800, 2], ['Básica', 2, 800, 1]]);
        const esp = r.despensas[0];
        assert.strictEqual(esp.porcentajeConCambios, 100);
        assert.deepStrictEqual(esp.masQuitados[0], { nombre: 'Jitomate', veces: 2 });
        assert.deepStrictEqual(esp.masPuestos, [{ nombre: 'Aguacate', veces: 1 }]);
        assert.deepStrictEqual(r.productosMasQuitados.map((x) => x.nombre), ['Cebolla', 'Jitomate']);
        assert.deepStrictEqual(r.semanas, [{ semana: '2026-12-07', piezas: { Especial: 2, 'Básica': 2 } }, { semana: '2026-12-14', piezas: { Especial: 1 } }]);

        const rot = r.rotacion[0];
        assert.strictEqual(rot.cambiosDeContenido, 2);
        assert.deepStrictEqual(rot.entraron, [{ nombre: 'C', dia: '2026-12-07' }, { nombre: 'D', dia: '2026-12-14' }]);
        assert.deepStrictEqual(rot.salieron, [{ nombre: 'B', dia: '2026-12-07' }]);
        assert.deepStrictEqual(rot.fijos, ['A']);
    });
});

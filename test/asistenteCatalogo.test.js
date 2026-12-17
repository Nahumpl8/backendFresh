/**
 * Pruebas del asistente del panel, etapa 2 (productos y despensas).
 * Sin base de datos: funciones puras de utils/asistenteCatalogo.js.
 *
 *   node --test test/asistenteCatalogo.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const C = require('../utils/asistenteCatalogo');

const ID = (n) => String(n).padStart(24, 'a');
const CATS = ['Verduras 🥕', 'Frutas 🍎', 'Carne de Res 🥩'];
const jitomate = { _id: ID(1), title: '500g de Jitomate $30', price: 30, minUnit: 0.5, unit: 'g', categories: ['Verduras 🥕'], inStock: true, showInWeb: true, img: 'https://i.ibb.co/x/jit.webp' };
const res = { _id: ID(2), title: '1 kg de Carne de Res en Trozo $170', price: 170, categories: [], inStock: true, showInWeb: true };
const uva = { _id: ID(3), title: '500g Uva roja $18', price: 18, categories: ['Frutas 🍎'], inStock: false, showInWeb: false };
const mapa = (...ps) => new Map(ps.map((p) => [String(p._id), p]));

test('tituloConPrecio', () => {
    assert.strictEqual(C.tituloConPrecio('500g de Jitomate $30', 55), '500g de Jitomate $55');
    assert.strictEqual(C.tituloConPrecio('500g de Jícama', 20), '500g de Jícama $20');
    assert.strictEqual(C.tituloConPrecio('Aceite $1,250', 1300), 'Aceite $1300');
});

test('prepararCambiosProductos', async (t) => {
    await t.test('precio, nombre y aviso de salto grande', () => {
        const p = C.prepararCambiosProductos([{ productoId: ID(1), precio: 55 }], mapa(jitomate), CATS);
        assert.deepStrictEqual(p.datos.productos[0].set, { price: 55, title: '500g de Jitomate $55', nombreSinUnidades: 'Jitomate' });
        assert.deepStrictEqual(p.antes[ID(1)], { price: 30, title: '500g de Jitomate $30', nombreSinUnidades: null });
        assert.match(p.resumen, /\$30 → \$55/);
        assert.match(p.resumen, /sube 83 %/);
    });
    await t.test('reactivar, categoría y varios en una tarjeta', () => {
        const p = C.prepararCambiosProductos([
            { productoId: ID(3), precio: 35, existencia: true, enTienda: true },
            { productoId: ID(2), categoria: 'Carne de Res 🥩' },
        ], mapa(uva, res), CATS);
        assert.strictEqual(p.datos.productos.length, 2);
        assert.deepStrictEqual(p.datos.productos[1].set, { categories: ['Carne de Res 🥩'] });   // sin tocar el título
        assert.match(p.resumen, /^2 productos:/);
        assert.match(p.resumen, /con existencia, se muestra en la tienda/);
    });
    await t.test('rechaza lo que no sirve', () => {
        assert.match(C.prepararCambiosProductos([{ productoId: ID(9), precio: 5 }], mapa(jitomate), CATS).error, /No encontré/);
        assert.match(C.prepararCambiosProductos([{ productoId: ID(1), precio: -3 }], mapa(jitomate), CATS).error, /precio/);
        assert.match(C.prepararCambiosProductos([{ productoId: ID(1), categoria: 'Inventada' }], mapa(jitomate), CATS).error, /no existe/);
        assert.match(C.prepararCambiosProductos([{ productoId: ID(1), foto: 'https://otro.com/a.jpg' }], mapa(jitomate), CATS).error, /foto/);
        assert.match(C.prepararCambiosProductos([{ productoId: ID(1), precio: 30 }], mapa(jitomate), CATS).error, /nada que cambiar/);
        assert.match(C.prepararCambiosProductos([{ productoId: ID(1), precio: 31 }, { productoId: ID(1), precio: 32 }], mapa(jitomate), CATS).error, /dos veces/);
    });
});

test('prepararProductoNuevo', async (t) => {
    const titulos = new Set(['500g de jitomate $30']);
    await t.test('desde cero', () => {
        const p = C.prepararProductoNuevo({ titulo: '1 pza de Piña miel', precio: 45, categoria: 'Frutas 🍎', cantidad: 1, unidad: 'pza', foto: 'https://i.ibb.co/a/pina.webp' }, { titulos, categorias: CATS });
        assert.deepStrictEqual(
            [p.datos.producto.title, p.datos.producto.nombreSinUnidades, p.datos.producto.minUnit, p.datos.producto.showInWeb, p.datos.producto.img],
            ['1 pza de Piña miel $45', 'Piña miel', 1, true, 'https://i.ibb.co/a/pina.webp'],
        );
        assert.deepStrictEqual(p.fotos, ['https://i.ibb.co/a/pina.webp']);
    });
    await t.test('basado en otra presentación copia categoría, unidad y foto', () => {
        const p = C.prepararProductoNuevo({ titulo: '1kg de Jitomate saladet', precio: 100, cantidad: 1 }, { titulos, categorias: CATS, base: jitomate });
        assert.deepStrictEqual([p.datos.producto.categories, p.datos.producto.unit, p.datos.producto.img], [['Verduras 🥕'], 'g', jitomate.img]);
        assert.match(p.resumen, /Basado en "500g de Jitomate \$30" \(usa su foto\)/);
    });
    await t.test('rechaza duplicados y datos faltantes', () => {
        assert.match(C.prepararProductoNuevo({ titulo: '500g de Jitomate', precio: 30, categoria: 'Verduras 🥕', cantidad: 0.5, unidad: 'kg' }, { titulos, categorias: CATS }).error, /Ya existe/);
        assert.match(C.prepararProductoNuevo({ titulo: 'Mango', precio: 30, cantidad: 1, unidad: 'kg' }, { titulos, categorias: CATS }).error, /categoría/);
        assert.match(C.prepararProductoNuevo({ titulo: 'Mango', precio: 30, categoria: 'Frutas 🍎', unidad: 'kg' }, { titulos, categorias: CATS }).error, /cantidad/);
        assert.match(C.prepararProductoNuevo({ titulo: 'Mango', precio: 30, categoria: 'Frutas 🍎', cantidad: 1, unidad: 'costal' }, { titulos, categorias: CATS }).error, /unidad/);
    });
});

test('prepararCambioDespensa', async (t) => {
    const despensa = {
        _id: ID(10), name: 'Especial', price: 600, showInWeb: true, allowChanges: true,
        products: [
            { productId: { _id: ID(1), title: '500g de Jitomate $30', nombreSinUnidades: 'Jitomate' }, cantidad: 1, unidad: 'kg' },
            { productId: { _id: ID(4), title: 'Pierna y muslo', nombreSinUnidades: 'Pierna y muslo' }, cantidad: 1, unidad: 'kg' },
        ],
    };
    const nuevos = mapa({ _id: ID(5), title: '1kg de Calabaza $30', nombreSinUnidades: 'Calabaza', inStock: false });
    await t.test('quitar, agregar, cambiar cantidad, precio y no cambios', () => {
        const p = C.prepararCambioDespensa({
            despensaId: ID(10), quitar: [ID(4)], agregar: [{ productoId: ID(5), cantidad: 1, unidad: 'kg' }],
            precio: 620, permiteCambios: false,
        }, despensa, nuevos);
        assert.deepStrictEqual(p.datos.set.products, [{ productId: ID(1), cantidad: 1, unidad: 'kg' }, { productId: ID(5), cantidad: 1, unidad: 'kg' }]);
        assert.deepStrictEqual([p.datos.set.price, p.datos.set.allowChanges], [620, false]);
        assert.deepStrictEqual(Object.keys(p.antes).sort(), ['allowChanges', 'firmaProductos', 'price']);
        assert.match(p.resumen, /− 1 kg Pierna y muslo/);
        assert.match(p.resumen, /\+ 1 kg Calabaza/);
        assert.match(p.resumen, /sin existencia/);
        assert.match(p.resumen, /Ya no se permiten cambios/);
    });
    await t.test('agregar uno que ya trae cambia su cantidad', () => {
        const p = C.prepararCambioDespensa({ agregar: [{ productoId: ID(1), cantidad: 2, unidad: 'kg' }] }, despensa, mapa(jitomate));
        assert.match(p.resumen, /~ Jitomate: 1 kg → 2 kg/);
    });
    await t.test('errores', () => {
        assert.match(C.prepararCambioDespensa({}, null).error, /No encontré/);
        assert.match(C.prepararCambioDespensa({ quitar: [ID(9)] }, despensa).error, /no trae/);
        assert.match(C.prepararCambioDespensa({ precio: 600 }, despensa).error, /nada que cambiar/);
    });
});

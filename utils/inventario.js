/**
 * Inventario por piezas (ropa y artículos de temporada).
 *
 * Un producto lleva conteo si tiene `stock` (número) o `variantes` (tallas o
 * colores, cada una con su `stock`). Los demás productos no se tocan.
 *
 * Cada pieza de un pedido es una entrada en `newProducts` ({ _id, title, price,
 * variante }), igual que hoy: el panel y la tienda repiten la entrada por pieza.
 * Al guardar el pedido se apartan las piezas con una actualización atómica por
 * producto/variante (dos personas no pueden llevarse la última) y se anotan en
 * `Pedido.stockReservado`; al borrarlo se devuelven y al editarlo se ajusta la
 * diferencia.
 *
 * Arriba la lógica pura (probada en test/inventario.test.js), abajo la base de datos.
 */

const mongoose = require('mongoose');

class SinStockError extends Error {
    constructor(mensaje, datos = {}) {
        super(mensaje);
        this.name = 'SinStockError';
        Object.assign(this, datos);
    }
}

const texto = (v) => String(v == null ? '' : v).trim();
const idDe = (v) => texto(v && v._id ? v._id : v);
const clave = (productId, variante) => `${productId}|${variante}`;

/** ¿Lleva conteo de piezas? */
const controlaStock = (p) => !!p && ((p.variantes || []).length > 0 || (p.stock !== null && p.stock !== undefined));

/** Piezas disponibles en total (todas las variantes). Infinity si no lleva conteo. */
function disponibles(p) {
    if (!controlaStock(p)) return Infinity;
    if ((p.variantes || []).length) return p.variantes.reduce((s, v) => s + Math.max(0, Number(v.stock) || 0), 0);
    return Math.max(0, Number(p.stock) || 0);
}

/** Nombre para los mensajes: título sin el precio ("Gorro gris $250" -> "Gorro gris"). */
const nombreCorto = (p) => texto(p && (p.nombreSinUnidades || p.title)).split('$')[0].trim();

/**
 * Cuántas piezas pide `newProducts` de cada producto con conteo.
 * @param productos Map id -> producto (solo hace falta que estén los de los ids del pedido)
 * @returns [{ productId, variante, cantidad }] agrupado
 * @throws SinStockError si falta la talla o no existe en ese producto
 */
function piezasDe(newProducts, productos) {
    const cuenta = new Map();
    for (const linea of newProducts || []) {
        const id = idDe(linea && linea._id);
        const p = productos.get(id);
        if (!controlaStock(p)) continue;
        let variante = texto(linea.variante);
        if ((p.variantes || []).length) {
            if (!variante) throw new SinStockError(`Elige la talla de ${nombreCorto(p)}`, { productId: id });
            const v = p.variantes.find((x) => x.nombre.toLowerCase() === variante.toLowerCase());
            if (!v) throw new SinStockError(`${nombreCorto(p)} no tiene la talla ${variante}`, { productId: id, variante });
            variante = v.nombre;
        } else {
            variante = '';
        }
        const k = clave(id, variante);
        const c = cuenta.get(k) || { productId: id, variante, cantidad: 0 };
        c.cantidad++;
        cuenta.set(k, c);
    }
    return [...cuenta.values()];
}

/** Lo que hay que apartar (+) o devolver (-) para pasar de `antes` a `despues`. */
function diferencia(antes = [], despues = []) {
    const d = new Map();
    const sumar = (lista, signo) => {
        for (const x of lista) {
            const id = idDe(x.productId);
            const k = clave(id, texto(x.variante));
            const c = d.get(k) || { productId: id, variante: texto(x.variante), cantidad: 0 };
            c.cantidad += signo * (Number(x.cantidad) || 0);
            d.set(k, c);
        }
    };
    sumar(despues, 1);
    sumar(antes, -1);
    return [...d.values()].filter((x) => x.cantidad !== 0);
}

/** Mensaje para el cliente cuando no alcanza. */
function mensajeSinStock(p, variante, quedan) {
    const que = `${nombreCorto(p)}${variante ? ` talla ${variante}` : ''}`;
    if (!quedan) return `Se acabó ${que}. Quítalo de tu pedido para continuar.`;
    return `Solo queda${quedan === 1 ? '' : 'n'} ${quedan} de ${que}.`;
}

// ---------------------------------------------------------------------------
// Base de datos
// ---------------------------------------------------------------------------
const Product = () => mongoose.model('Product');

async function cargar(ids) {
    const validos = [...new Set(ids.map(idDe))].filter((id) => mongoose.isValidObjectId(id));
    if (!validos.length) return new Map();
    const lista = await Product().find({ _id: { $in: validos } }, 'title nombreSinUnidades stock variantes').lean();
    return new Map(lista.map((p) => [String(p._id), p]));
}

/** Devuelve piezas al inventario. No falla: si la talla ya no existe solo avisa en el log. */
async function devolver(piezas = []) {
    for (const x of piezas) {
        const n = Number(x.cantidad) || 0;
        if (n <= 0) continue;
        const r = x.variante
            ? await Product().updateOne({ _id: x.productId, 'variantes.nombre': x.variante }, { $inc: { 'variantes.$.stock': n } })
            : await Product().updateOne({ _id: x.productId, stock: { $ne: null } }, { $inc: { stock: n } });
        if (!r.modifiedCount) console.warn(`⚠️ Inventario: no se pudieron devolver ${n} de ${x.productId} ${x.variante || ''}`);
    }
}

/**
 * Aparta piezas; todo o nada. Si alguna no alcanza, devuelve las que ya apartó
 * y lanza SinStockError con lo que queda.
 */
async function apartar(piezas = [], productos = null) {
    const hechas = [];
    for (const x of piezas) {
        const n = Number(x.cantidad) || 0;
        if (n <= 0) continue;
        const r = x.variante
            ? await Product().updateOne(
                { _id: x.productId, variantes: { $elemMatch: { nombre: x.variante, stock: { $gte: n } } } },
                { $inc: { 'variantes.$.stock': -n } })
            : await Product().updateOne({ _id: x.productId, stock: { $gte: n } }, { $inc: { stock: -n } });
        if (!r.modifiedCount) {
            await devolver(hechas);
            const p = (await cargar([x.productId])).get(String(x.productId)) || (productos && productos.get(String(x.productId)));
            const quedan = p ? (x.variante ? Number((p.variantes || []).find((v) => v.nombre === x.variante)?.stock) || 0 : Number(p.stock) || 0) : 0;
            throw new SinStockError(mensajeSinStock(p, x.variante, quedan), { productId: String(x.productId), variante: x.variante, quedan });
        }
        hechas.push(x);
    }
}

/**
 * Pedido nuevo: aparta lo que pide y regresa la lista para `stockReservado`.
 * Si no hay productos con conteo no toca la base y regresa [].
 */
async function paraPedidoNuevo(newProducts) {
    if (!(newProducts || []).length) return [];
    const productos = await cargar(newProducts.map((l) => l && l._id));
    const piezas = piezasDe(newProducts, productos);
    await apartar(piezas, productos);
    return piezas;
}

/**
 * Pedido editado: ajusta el inventario a los productos nuevos y regresa el
 * `stockReservado` actualizado.
 */
async function ajustarPedido(reservadoAntes = [], newProducts = []) {
    const productos = await cargar([...newProducts.map((l) => l && l._id), ...reservadoAntes.map((x) => x.productId)]);
    const despues = piezasDe(newProducts, productos);
    const d = diferencia(reservadoAntes, despues);
    await apartar(d.filter((x) => x.cantidad > 0), productos);
    await devolver(d.filter((x) => x.cantidad < 0).map((x) => ({ ...x, cantidad: -x.cantidad })));
    return despues;
}

/**
 * Revisión antes de mandar el pedido (la tienda la usa para avisar sin dejar
 * pedidos a medias). No aparta nada.
 * @param items [{ id, variante, cantidad }]
 * @returns { ok, faltantes: [{ id, variante, quedan, mensaje }] }
 */
async function revisar(items = []) {
    const productos = await cargar(items.map((i) => i && i.id));
    const faltantes = [];
    for (const i of items) {
        const p = productos.get(idDe(i.id));
        if (!controlaStock(p)) continue;
        const variante = texto(i.variante);
        const quedan = (p.variantes || []).length
            ? Number((p.variantes.find((v) => v.nombre === variante) || {}).stock) || 0
            : Number(p.stock) || 0;
        if ((Number(i.cantidad) || 0) > quedan) faltantes.push({ id: idDe(i.id), variante, quedan, mensaje: mensajeSinStock(p, variante, quedan) });
    }
    return { ok: !faltantes.length, faltantes };
}

module.exports = {
    SinStockError,
    controlaStock, disponibles, piezasDe, diferencia, mensajeSinStock,
    apartar, devolver, paraPedidoNuevo, ajustarPedido, revisar,
};

/**
 * Asistente del panel, etapa 2: productos y despensas.
 *
 * Igual que con las fechas (utils/asistente.js), aquí nada escribe: cada
 * función `preparar*` valida y arma la propuesta { datos, antes, resumen }, y
 * `aplicar*` la ejecuta cuando la persona toca Confirmar. `antes` guarda cómo
 * estaba cada campo que se toca; si al confirmar ya no está igual (alguien lo
 * cambió en el panel), no se aplica para no pisar su cambio.
 */

const { extractNameFromTitle } = require('./extractName');
const { normalizar } = require('./telegramPedidos');

const MAX_PRODUCTOS = 40;
const SALTO_PRECIO = 0.5;   // avisar si el precio sube o baja más de 50 %: suele ser un dedazo
const UNIDADES = ['kg', 'g', 'pza', 'l', 'ml', 'paquete', 'penca', 'manojo', 'charola', 'bolsa', 'lata', 'caja'];

const ID = /^[a-f0-9]{24}$/;
const dinero = (n) => '$' + (Math.round(Number(n) * 100) / 100).toLocaleString('es-MX');
const esFoto = (url) => /^https:\/\/(i\.ibb\.co|ibb\.co|(www\.)?freshmarket\.mx)\//.test(String(url || ''));
const precioValido = (n) => Number.isFinite(Number(n)) && Number(n) > 0 && Number(n) <= 20000;

/** "500g de Jitomate $30" + 55 -> "500g de Jitomate $55" (los títulos llevan el precio al final). */
function tituloConPrecio(titulo, precio) {
    const base = String(titulo || '').trim().replace(/\s*\$[\d,.\s]+$/, '').trim();
    return `${base} $${Math.round(Number(precio) * 100) / 100}`;
}

function avisoSalto(nombre, antes, despues) {
    if (!antes || !despues) return null;
    const cambio = (despues - antes) / antes;
    return Math.abs(cambio) > SALTO_PRECIO
        ? `Ojo: ${nombre} ${cambio > 0 ? 'sube' : 'baja'} ${Math.round(Math.abs(cambio) * 100)} %. Revisa que esté bien.`
        : null;
}

// ---------------------------------------------------------------------------
// Cambios a productos existentes (precio, nombre, existencia, tienda, categoría, costo, foto)
// ---------------------------------------------------------------------------

/**
 * @param {Array} cambios  [{ productoId, precio?, titulo?, existencia?, enTienda?, categoria?, costo?, foto? }]
 * @param {Map}   actuales id -> producto (lean)
 * @param {Array} categorias categorías que ya existen
 */
function prepararCambiosProductos(cambios, actuales, categorias = []) {
    if (!Array.isArray(cambios) || !cambios.length) return { error: 'No hay cambios.' };
    if (cambios.length > MAX_PRODUCTOS) return { error: `Son demasiados productos para una sola tarjeta (máximo ${MAX_PRODUCTOS}).` };
    const datos = [], antes = {}, lineas = [], avisos = [], fotos = [];
    const vistos = new Set();
    for (const c of cambios) {
        const id = String(c.productoId || '');
        const p = actuales.get(id);
        if (!ID.test(id) || !p) return { error: `No encontré el producto ${id}. Búscalo otra vez con buscar_productos.` };
        if (vistos.has(id)) return { error: `"${p.title}" viene dos veces.` };
        vistos.add(id);

        const set = {}, partes = [];
        const precio = c.precio != null ? Number(c.precio) : p.price;
        if (c.precio != null) {
            if (!precioValido(c.precio)) return { error: `El precio de "${p.title}" no es válido.` };
            if (Number(c.precio) !== p.price) {
                set.price = Number(c.precio);
                partes.push(`${dinero(p.price)} → ${dinero(set.price)}`);
                const a = avisoSalto(p.title, p.price, set.price);
                if (a) avisos.push(a);
            }
        }
        // Si cambia el precio o el nombre, el título lleva el precio vigente al final.
        const tituloNuevo = (c.precio != null || c.titulo) ? tituloConPrecio(c.titulo || p.title, precio) : p.title;
        if (tituloNuevo !== p.title) {
            set.title = tituloNuevo;
            set.nombreSinUnidades = extractNameFromTitle(tituloNuevo);
            if (c.titulo) partes.push(`nombre: "${tituloNuevo}"`);
        }
        if (c.existencia != null && Boolean(c.existencia) !== (p.inStock !== false)) {
            set.inStock = Boolean(c.existencia);
            partes.push(set.inStock ? 'con existencia' : 'sin existencia');
        }
        if (c.enTienda != null && Boolean(c.enTienda) !== (p.showInWeb !== false)) {
            set.showInWeb = Boolean(c.enTienda);
            partes.push(set.showInWeb ? 'se muestra en la tienda' : 'se oculta de la tienda');
        }
        if (c.categoria != null) {
            if (!categorias.includes(c.categoria)) return { error: `La categoría "${c.categoria}" no existe. Usa una de: ${categorias.join(', ')}.` };
            if (JSON.stringify(p.categories || []) !== JSON.stringify([c.categoria])) {
                set.categories = [c.categoria];
                partes.push(`categoría ${c.categoria}`);
            }
        }
        if (c.costo != null) {
            if (!Number.isFinite(Number(c.costo)) || Number(c.costo) < 0) return { error: `El costo de "${p.title}" no es válido.` };
            if (Number(c.costo) !== p.cost) { set.cost = Number(c.costo); partes.push(`costo ${dinero(set.cost)}`); }
        }
        if (c.foto != null) {
            if (!esFoto(c.foto)) return { error: 'La foto tiene que ser una de las que se suben en el chat.' };
            if (c.foto !== p.img) { set.img = c.foto; fotos.push(c.foto); partes.push('foto nueva'); }
        }
        if (!Object.keys(set).length) continue;
        datos.push({ id, set });
        antes[id] = Object.fromEntries(Object.keys(set).map((k) => [k, p[k] === undefined ? null : p[k]]));
        lineas.push(`• ${p.title}: ${partes.join(', ') || `nombre: "${tituloNuevo}"`}`);
    }
    if (!datos.length) return { error: 'Esos productos ya están así; no hay nada que cambiar.' };
    return {
        datos: { productos: datos },
        antes,
        resumen: [`${datos.length} producto${datos.length === 1 ? '' : 's'}:`, ...lineas, ...avisos].join('\n'),
        fotos,
    };
}

// ---------------------------------------------------------------------------
// Producto nuevo
// ---------------------------------------------------------------------------

/**
 * @param {object} n        { titulo, precio, categoria, cantidad, unidad, descripcion?, costo?, proveedor?, foto?, enTienda?, basadoEn? }
 * @param {object} ctx      { titulos: Set de títulos normalizados existentes, categorias: [], base: producto (lean) | null }
 */
function prepararProductoNuevo(n = {}, { titulos = new Set(), categorias = [], base = null } = {}) {
    if (!precioValido(n.precio)) return { error: 'Falta el precio o no es válido.' };
    const titulo = tituloConPrecio(n.titulo, n.precio);
    const nombre = extractNameFromTitle(titulo);
    if (!nombre || nombre.length < 2) return { error: 'Falta el nombre del producto (por ejemplo "500g de Uva roja").' };
    if (titulos.has(normalizar(titulo))) return { error: `Ya existe un producto que se llama "${titulo}".` };

    const categoria = n.categoria || (base && (base.categories || [])[0]);
    if (!categoria || !categorias.includes(categoria)) return { error: `Falta la categoría o no existe. Usa una de: ${categorias.join(', ')}.` };
    const cantidad = Number(n.cantidad != null ? n.cantidad : base && base.minUnit);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 100) return { error: 'Falta la cantidad de la presentación (por ejemplo 0.5 para 500 g).' };
    const unidad = String(n.unidad || (base && base.unit) || '').trim();
    if (!unidad || !(UNIDADES.includes(unidad.toLowerCase()) || (base && unidad === base.unit))) return { error: `La unidad tiene que ser una de: ${UNIDADES.join(', ')}.` };
    const foto = n.foto || (base && base.img) || '';
    if (n.foto && !esFoto(n.foto)) return { error: 'La foto tiene que ser una de las que se suben en el chat.' };

    const producto = {
        title: titulo,
        nombreSinUnidades: nombre,
        desc: String(n.descripcion || (base && base.desc) || nombre).trim().slice(0, 500),
        img: foto,
        categories: [categoria],
        tags: [],
        price: Number(n.precio),
        minUnit: cantidad,
        unit: unidad,
        inStock: true,
        showInWeb: n.enTienda !== false,
        ...(n.costo != null && Number.isFinite(Number(n.costo)) ? { cost: Number(n.costo) } : {}),
        ...((n.proveedor || (base && base.proveedor)) ? { proveedor: String(n.proveedor || base.proveedor).trim() } : {}),
    };
    const lineas = [
        `• ${titulo}`,
        `• ${categoria} · presentación ${cantidad} ${unidad}${producto.cost != null ? ` · costo ${dinero(producto.cost)}` : ''}${producto.proveedor ? ` · ${producto.proveedor}` : ''}`,
        `• ${producto.showInWeb ? 'Se verá en la tienda' : 'Oculto en la tienda (solo panel)'}${foto ? '' : ' · sin foto'}`,
        ...(base ? [`• Basado en "${base.title}"${!n.foto && base.img ? ' (usa su foto)' : ''}`] : []),
    ];
    return { datos: { producto }, antes: null, resumen: lineas.join('\n'), fotos: foto ? [foto] : [] };
}

// ---------------------------------------------------------------------------
// Despensas
// ---------------------------------------------------------------------------

const firmaProductos = (lista) => JSON.stringify((lista || []).map((p) => [String(p.productId && p.productId._id || p.productId), p.cantidad, p.unidad]));

/**
 * @param {object} c          { despensaId, precio?, enTienda?, permiteCambios?, agregar?: [{productoId, cantidad, unidad}], quitar?: [productoId] }
 * @param {object} despensa   la actual, con products.productId poblado (lean)
 * @param {Map}    productos  id -> producto (lean) de los que se agregan
 */
function prepararCambioDespensa(c = {}, despensa, productos = new Map()) {
    if (!despensa) return { error: 'No encontré esa despensa. Usa ver_despensas para ver los ids.' };
    const nombreDe = (p) => (p.productId ? (p.productId.nombreSinUnidades || p.productId.title) : '(producto borrado)');
    const set = {}, lineas = [], avisos = [];

    let lista = (despensa.products || []).map((p) => ({
        productId: String(p.productId && p.productId._id || p.productId), cantidad: p.cantidad, unidad: p.unidad, nombre: nombreDe(p),
    }));
    for (const id of c.quitar || []) {
        const i = lista.findIndex((p) => p.productId === String(id));
        if (i === -1) return { error: `La despensa ${despensa.name} no trae el producto ${id}.` };
        lineas.push(`  − ${lista[i].cantidad} ${lista[i].unidad} ${lista[i].nombre}`);
        lista.splice(i, 1);
    }
    for (const a of c.agregar || []) {
        const id = String(a.productoId || '');
        const prod = productos.get(id);
        if (!ID.test(id) || !prod) return { error: `No encontré el producto ${id}. Búscalo con buscar_productos.` };
        const cantidad = Number(a.cantidad);
        const unidad = String(a.unidad || '').trim();
        if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 100) return { error: `La cantidad de ${prod.title} no es válida.` };
        if (!unidad) return { error: `Falta la unidad de ${prod.title} (kg, g, pza…).` };
        const nombre = prod.nombreSinUnidades || prod.title;
        const ya = lista.find((p) => p.productId === id);
        if (ya) {
            lineas.push(`  ~ ${ya.nombre}: ${ya.cantidad} ${ya.unidad} → ${cantidad} ${unidad}`);
            ya.cantidad = cantidad; ya.unidad = unidad;
        } else {
            lineas.push(`  + ${cantidad} ${unidad} ${nombre}`);
            lista.push({ productId: id, cantidad, unidad, nombre });
            if (prod.inStock === false) avisos.push(`Ojo: ${prod.title} está marcado sin existencia.`);
        }
    }
    if (firmaProductos(lista) !== firmaProductos(despensa.products)) {
        set.products = lista.map(({ productId, cantidad, unidad }) => ({ productId, cantidad, unidad }));
        lineas.unshift('Productos:');
    }
    if (c.precio != null) {
        if (!precioValido(c.precio)) return { error: 'El precio de la despensa no es válido.' };
        if (Number(c.precio) !== despensa.price) {
            set.price = Number(c.precio);
            lineas.push(`Precio: ${dinero(despensa.price)} → ${dinero(set.price)}`);
            const a = avisoSalto(despensa.name, despensa.price, set.price);
            if (a) avisos.push(a);
        }
    }
    if (c.enTienda != null && Boolean(c.enTienda) !== (despensa.showInWeb !== false)) {
        set.showInWeb = Boolean(c.enTienda);
        lineas.push(set.showInWeb ? 'Se muestra en la tienda' : 'Se oculta de la tienda');
    }
    if (c.permiteCambios != null && Boolean(c.permiteCambios) !== (despensa.allowChanges !== false)) {
        set.allowChanges = Boolean(c.permiteCambios);
        lineas.push(set.allowChanges ? 'Se permiten cambios' : 'Ya no se permiten cambios');
    }
    if (!Object.keys(set).length) return { error: 'La despensa ya está así; no hay nada que cambiar.' };
    const antes = {
        ...(set.products ? { firmaProductos: firmaProductos(despensa.products) } : {}),
        ...Object.fromEntries(['price', 'showInWeb', 'allowChanges'].filter((k) => k in set).map((k) => [k, despensa[k] === undefined ? null : despensa[k]])),
    };
    return { datos: { despensaId: String(despensa._id), set }, antes, resumen: [`Despensa ${despensa.name}`, ...lineas, ...avisos].join('\n'), fotos: [] };
}

// ---------------------------------------------------------------------------
// Aplicar (con la base)
// ---------------------------------------------------------------------------

const igual = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
const CAMBIO_AJENO = 'Alguien cambió esto en el panel desde que se propuso. Pídele al asistente que lo vuelva a proponer.';

async function aplicarProductos(accion) {
    const Product = require('../models/Product');
    const ids = accion.datos.productos.map((x) => x.id);
    const actuales = new Map((await Product.find({ _id: { $in: ids } }).lean()).map((p) => [String(p._id), p]));
    for (const { id, set } of accion.datos.productos) {
        const p = actuales.get(id);
        if (!p) throw new Error('Uno de los productos ya no existe.');
        for (const k of Object.keys(set)) if (!igual(p[k], accion.antes[id][k])) throw new Error(`${p.title}: ${CAMBIO_AJENO}`);
    }
    await Product.bulkWrite(accion.datos.productos.map(({ id, set }) => ({ updateOne: { filter: { _id: id }, update: { $set: set } } })));
}

async function aplicarProductoNuevo(accion) {
    const Product = require('../models/Product');
    const p = accion.datos.producto;
    if (await Product.exists({ title: p.title })) throw new Error(`Ya existe "${p.title}".`);
    const nuevo = await Product.create(p);
    return { productoId: String(nuevo._id) };
}

async function aplicarDespensa(accion, porUsuario) {
    const Despensas = require('../models/Despensas');
    const { despensaId, set } = accion.datos;
    const d = await Despensas.findById(despensaId).lean();
    if (!d) throw new Error('La despensa ya no existe.');
    if (accion.antes.firmaProductos && firmaProductos(d.products) !== accion.antes.firmaProductos) throw new Error(`${d.name}: ${CAMBIO_AJENO}`);
    for (const k of ['price', 'showInWeb', 'allowChanges']) if (k in set && !igual(d[k], accion.antes[k])) throw new Error(`${d.name}: ${CAMBIO_AJENO}`);
    await Despensas.updateOne({ _id: despensaId }, { $set: set }, { runValidators: true });
    await require('./despensasHistorial').guardarVersion(despensaId, porUsuario);
}

module.exports = {
    UNIDADES, tituloConPrecio, esFoto, firmaProductos,
    prepararCambiosProductos, prepararProductoNuevo, prepararCambioDespensa,
    aplicarProductos, aplicarProductoNuevo, aplicarDespensa,
};

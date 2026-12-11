/**
 * Historial de las despensas y análisis de cuáles funcionan mejor.
 *
 * Cada vez que se crea o edita una despensa se guarda una versión
 * (models/DespensaVersion) si su contenido cambió. El análisis cruza esas
 * versiones con los pedidos:
 *   - cuáles se venden más (pedidos, piezas y ventas por despensa y semana);
 *   - qué productos les cambian más los clientes (deletedProducts) y qué ponen;
 *   - qué productos entraron y salieron de cada despensa con el tiempo.
 *
 * Las ventas y los cambios salen de los pedidos, así que sirven hacia atrás;
 * el contenido semana a semana empieza desde que se guarda la primera versión.
 */

const crypto = require('crypto');
const { normalizar, leerFecha } = require('./telegramPedidos');

const TZ = 'America/Mexico_City';
const TOP = 8;

// "Pedido" (personalizado) y "REPOSICION" se capturan como despensa pero no lo son.
const NO_SON_DESPENSA = ['', 'pedido', 'reposicion'];
const esPersonalizado = (nombre) => NO_SON_DESPENSA.includes(normalizar(nombre));

/** Lo que importa de una despensa (con `products.productId` poblado) para el historial. */
function fotoDe(d) {
    const productos = (d.products || []).map((p) => {
        const prod = p.productId && typeof p.productId === 'object' && p.productId._id ? p.productId : null;
        return {
            productId: prod ? prod._id : p.productId,
            nombre: prod ? (prod.nombreSinUnidades || prod.title) : '',
            cantidad: p.cantidad,
            unidad: p.unidad,
            precio: prod ? prod.price || 0 : 0,
        };
    });
    const base = {
        nombre: d.name,
        precio: d.price || 0,
        showInWeb: d.showInWeb !== false,
        productos,
    };
    // La firma ignora los precios de los productos: si sube el jitomate la despensa no cambió.
    const firma = crypto.createHash('sha1').update(JSON.stringify([
        base.nombre, base.precio, base.showInWeb,
        productos.map((p) => [String(p.productId), p.cantidad, p.unidad]),
    ])).digest('hex');
    return { ...base, firma };
}

/** Guarda una versión de la despensa si cambió desde la última. Nunca lanza. */
async function guardarVersion(despensaId, por = null) {
    try {
        const Despensas = require('../models/Despensas');
        const DespensaVersion = require('../models/DespensaVersion');
        require('../models/Product');   // para el populate, aunque lo llame un script
        const d = await Despensas.findById(despensaId).populate('products.productId', 'title nombreSinUnidades price').lean();
        if (!d) return null;
        const foto = fotoDe(d);
        const ultima = await DespensaVersion.findOne({ despensa: d._id }).sort({ createdAt: -1 }).select('firma').lean();
        if (ultima && ultima.firma === foto.firma) return null;
        return await DespensaVersion.create({ despensa: d._id, ...foto, por });
    } catch (e) {
        console.warn('⚠️ No se guardó la versión de la despensa:', e.message);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Análisis (funciones puras)
// ---------------------------------------------------------------------------

/** Lunes ("2026-12-07") de la semana de entrega de un pedido; si no trae fecha legible, la de creación. */
function semanaDe(pedido) {
    const f = leerFecha(pedido.fecha);
    let dia;
    if (f) dia = new Date(Date.UTC(f.y, f.m - 1, f.d));
    else if (pedido.createdAt) dia = new Date(`${new Date(pedido.createdAt).toLocaleDateString('en-CA', { timeZone: TZ })}T00:00:00Z`);
    else return null;
    const lunes = new Date(dia.getTime() - ((dia.getUTCDay() + 6) % 7) * 864e5);
    return lunes.toISOString().slice(0, 10);
}

// Sin el gramaje del principio: "600 g de Pierna y muslo" y "Pierna y muslo" son el mismo producto.
const nombreItem = (x) => String((x && typeof x === 'object' ? (x.nombre || x.title || x.name) : x) || '')
    .trim().replace(/^\d+(?:[.,]\d+)?\s*(?:g|gr|grs|kg|kgs|ml|l|lt|pza|pzas|piezas?)\.?\s+(?:de\s+)?/i, '').trim();

/** Contador que agrupa sin importar mayúsculas ni acentos y recuerda el primer nombre visto. */
function contador() {
    const m = new Map();
    return {
        sumar(nombre, n = 1) {
            if (!nombre) return;
            const k = normalizar(nombre);
            const e = m.get(k) || { nombre, veces: 0 };
            e.veces += n;
            m.set(k, e);
        },
        top(n = TOP) { return [...m.values()].sort((a, b) => b.veces - a.veces || a.nombre.localeCompare(b.nombre)).slice(0, n); },
    };
}

/**
 * @param {object} p
 * @param {Array} p.pedidos    pedidos del periodo (despensa, despensaQuantity, total, deletedProducts, newProducts, fecha, createdAt)
 * @param {Array} p.versiones  versiones de despensas hasta el fin del periodo (incluye la última anterior al inicio)
 * @param {Date}  [p.inicio]   inicio del periodo (para separar la versión base de los cambios)
 */
function analisisDespensas({ pedidos = [], versiones = [], inicio = null } = {}) {
    const porDespensa = new Map();
    const quitadosTotal = contador();
    const semanas = new Map();

    for (const p of pedidos) {
        if (esPersonalizado(p.despensa)) continue;
        const k = normalizar(p.despensa);
        let d = porDespensa.get(k);
        if (!d) {
            d = { nombre: p.despensa, pedidos: 0, piezas: 0, ventas: 0, conCambios: 0, semanas: new Set(), quitados: contador(), puestos: contador() };
            porDespensa.set(k, d);
        }
        const piezas = Math.max(1, Number(p.despensaQuantity) || 1);
        d.pedidos++;
        d.piezas += piezas;
        d.ventas += Number(p.total) || 0;
        const semana = semanaDe(p);
        if (semana) {
            d.semanas.add(semana);
            const s = semanas.get(semana) || {};
            s[d.nombre] = (s[d.nombre] || 0) + piezas;
            semanas.set(semana, s);
        }
        const quitados = (p.deletedProducts || []).map(nombreItem).filter(Boolean);
        if (quitados.length) d.conCambios++;
        for (const q of quitados) { d.quitados.sumar(q); quitadosTotal.sumar(q); }
        for (const x of (p.newProducts || []).map(nombreItem).filter(Boolean)) d.puestos.sumar(x);
    }

    const despensas = [...porDespensa.values()].map((d) => ({
        nombre: d.nombre,
        pedidos: d.pedidos,
        piezas: d.piezas,
        ventas: Math.round(d.ventas),
        semanasConVentas: d.semanas.size,
        piezasPorSemana: d.semanas.size ? Math.round((d.piezas / d.semanas.size) * 10) / 10 : 0,
        pedidosConCambios: d.conCambios,
        porcentajeConCambios: d.pedidos ? Math.round((d.conCambios / d.pedidos) * 100) : 0,
        masQuitados: d.quitados.top(),
        masPuestos: d.puestos.top(),
    })).sort((a, b) => b.piezas - a.piezas || b.ventas - a.ventas);

    return {
        despensas,
        productosMasQuitados: quitadosTotal.top(10),
        semanas: [...semanas.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([semana, piezas]) => ({ semana, piezas })),
        rotacion: rotacion(versiones, inicio),
    };
}

/** Qué productos entraron y salieron de cada despensa entre versiones. */
function rotacion(versiones, inicio) {
    const porDespensa = new Map();
    for (const v of [...versiones].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))) {
        const k = String(v.despensa);
        if (!porDespensa.has(k)) porDespensa.set(k, []);
        porDespensa.get(k).push(v);
    }
    const desde = inicio ? new Date(inicio).getTime() : -Infinity;
    const res = [];
    for (const lista of porDespensa.values()) {
        // La base es la última versión antes del periodo (si la hay); los cambios, las del periodo.
        const antes = lista.filter((v) => new Date(v.createdAt).getTime() < desde);
        const durante = lista.filter((v) => new Date(v.createdAt).getTime() >= desde);
        const consideradas = [...antes.slice(-1), ...durante];
        if (!consideradas.length) continue;
        const nombres = (v) => new Map((v.productos || []).map((p) => [String(p.productId || normalizar(p.nombre)), p.nombre]));
        const entraron = [], salieron = [];
        for (let i = 1; i < consideradas.length; i++) {
            const a = nombres(consideradas[i - 1]), b = nombres(consideradas[i]);
            const dia = new Date(consideradas[i].createdAt).toLocaleDateString('en-CA', { timeZone: TZ });
            for (const [id, n] of b) if (!a.has(id)) entraron.push({ nombre: n, dia });
            for (const [id, n] of a) if (!b.has(id)) salieron.push({ nombre: n, dia });
        }
        const conjuntos = consideradas.map(nombres);
        const fijos = [...conjuntos[0].entries()].filter(([id]) => conjuntos.every((c) => c.has(id))).map(([, n]) => n);
        const ultima = consideradas[consideradas.length - 1];
        res.push({
            despensa: ultima.nombre,
            precioActual: ultima.precio,
            cambiosDeContenido: durante.length - (antes.length ? 0 : 1),
            entraron, salieron, fijos,
        });
    }
    return res.sort((a, b) => b.cambiosDeContenido - a.cambiosDeContenido || a.despensa.localeCompare(b.despensa));
}

/** Carga pedidos y versiones del rango [inicio, fin) y arma el análisis. */
async function cargarAnalisis(inicio, fin) {
    const Pedido = require('../models/Pedidos');
    const DespensaVersion = require('../models/DespensaVersion');
    const [pedidos, versiones] = await Promise.all([
        Pedido.find({ createdAt: { $gte: inicio, $lt: fin } })
            .select('despensa despensaQuantity total deletedProducts newProducts fecha createdAt').lean(),
        DespensaVersion.find({ createdAt: { $lt: fin } }).select('despensa nombre precio productos createdAt').lean(),
    ]);
    return analisisDespensas({ pedidos, versiones, inicio });
}

module.exports = { fotoDe, guardarVersion, semanaDe, analisisDespensas, cargarAnalisis };

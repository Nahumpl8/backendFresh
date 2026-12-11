/**
 * Asistente del panel (etapa 1): consultas y cambio de fechas de entrega.
 *
 * Reglas que no dependen del modelo:
 *  - Las herramientas de consulta solo regresan conteos y totales, nunca
 *    nombres, teléfonos ni direcciones de clientes.
 *  - Las de cambio NO escriben: crean una propuesta (models/AsistenteAccion)
 *    que se aplica cuando la persona toca "Confirmar" (routes/asistente.js).
 *
 * Aquí van las herramientas y las funciones puras; el ciclo con Claude está en
 * routes/asistente.js.
 */

const { normalizar } = require('./telegramPedidos');
const { rangoDias, diaMX } = require('./medicionTienda');

const TZ = 'America/Mexico_City';
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MAX_FECHAS = 14;
const DIAS_ADELANTE = 120;
const PROPUESTA_MIN = 30;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dinero = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-MX');

/** "2026-12-23" -> "miércoles, 23 Diciembre 2026" (el formato de la tienda y el panel). null si no es fecha. */
function fechaEntrega(iso) {
    if (!ISO.test(String(iso || ''))) return null;
    const [a, m, d] = iso.split('-').map(Number);
    const f = new Date(Date.UTC(a, m - 1, d));
    if (f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) return null;
    return `${DIAS[f.getUTCDay()]}, ${d} ${MESES[m - 1]} ${a}`;
}

/** Hoy en Pachuca como "AAAA-MM-DD". */
const hoyISO = (ahora = new Date()) => diaMX(ahora);
const sumarDias = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Valida una lista de días (AAAA-MM-DD) y la pasa al formato de entrega,
 * ordenada y sin repetidos. Un día que ya pasó solo vale si ya estaba
 * (`previas`): la semana en curso conserva sus días de entrega anteriores.
 */
function listaFechas(lista, hoy, previas = []) {
    if (!Array.isArray(lista)) return { error: 'La lista de fechas no es válida.' };
    const isos = [...new Set(lista.map((x) => String(x).trim()))].sort();
    if (isos.length > MAX_FECHAS) return { error: `Son demasiadas fechas (máximo ${MAX_FECHAS}).` };
    for (const iso of isos) {
        if (!fechaEntrega(iso)) return { error: `"${iso}" no es una fecha válida (usa AAAA-MM-DD).` };
        if (iso < hoy && !previas.includes(fechaEntrega(iso))) return { error: `${fechaEntrega(iso)} ya pasó.` };
        if (iso > sumarDias(hoy, DIAS_ADELANTE)) return { error: `${fechaEntrega(iso)} está demasiado lejos.` };
    }
    return { fechas: isos.map(fechaEntrega), domingos: isos.filter((i) => new Date(`${i}T00:00:00Z`).getUTCDay() === 0).map(fechaEntrega) };
}

const mismas = (a = [], b = []) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * Arma la propuesta de cambio de fechas. Cada lista que venga reemplaza
 * completa a la actual; la que no venga no se toca.
 * @returns {{ datos, antes, resumen } | { error }}
 */
function prepararFechas(entrada = {}, actual = {}, hoy = hoyISO()) {
    const datos = {}, antes = {}, lineas = [], avisos = [];
    const campos = [
        ['fechas', 'Días de entrega de la semana (los ve la tienda)'],
        ['fechasApartado', 'Días para apartar (solo el panel)'],
    ];
    for (const [campo, titulo] of campos) {
        if (entrada[campo] === undefined) continue;
        const previas = actual[campo] || [];
        const r = listaFechas(entrada[campo], hoy, previas);
        if (r.error) return { error: r.error };
        if (mismas(previas, r.fechas)) continue;
        datos[campo] = r.fechas;
        antes[campo] = previas;
        const quita = previas.filter((f) => !r.fechas.includes(f));
        const pone = r.fechas.filter((f) => !previas.includes(f));
        lineas.push(`${titulo}:`);
        if (pone.length) lineas.push(...pone.map((f) => `  + ${f}`));
        if (quita.length) lineas.push(...quita.map((f) => `  − ${f}`));
        lineas.push(`  Quedan: ${r.fechas.length ? r.fechas.join(' · ') : '(ninguna)'}`);
        if (r.domingos.length) avisos.push(`Ojo: ${r.domingos.join(', ')} es domingo.`);
    }
    if (!Object.keys(datos).length) return { error: 'Las fechas ya están así; no hay nada que cambiar.' };
    return { datos, antes, resumen: [...lineas, ...avisos].join('\n') };
}

/** Texto de búsqueda -> regex que ignora acentos y mayúsculas ("jamon" encuentra "Jamón"). */
function regexTexto(texto) {
    const base = normalizar(texto).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60);
    const vocales = { a: '[aáà]', e: '[eéè]', i: '[iíì]', o: '[oóò]', u: '[uúüù]', n: '[nñ]' };
    return new RegExp(base.replace(/[aeioun]/g, (c) => vocales[c]), 'i');
}

/** Rango de días; sin fechas, los últimos 30 días. */
function rango(desde, hasta, ahora = new Date()) {
    const h = hasta || hoyISO(ahora);
    const d = desde || sumarDias(h, -29);
    return rangoDias(d, h) ? { desde: d, hasta: h, ...rangoDias(d, h) } : null;
}

/** Agrupa pedidos (solo conteos y dinero, nunca datos del cliente). */
function agruparPedidos(pedidos, por) {
    const clave = {
        dia: (p) => diaMX(p.createdAt),
        semana: (p) => { const d = new Date(`${diaMX(p.createdAt)}T00:00:00Z`); return new Date(d - ((d.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); },
        entrega: (p) => p.fecha || '(sin fecha)',
        despensa: (p) => p.despensa || '(sin despensa)',
        fuente: (p) => p.fuente || 'desconocido',
        via: (p) => (p.via === 'web' ? 'tienda web' : 'panel / WhatsApp'),
    }[por];
    const total = { pedidos: 0, ventas: 0, clientes: new Set() };
    const grupos = new Map();
    for (const p of pedidos) {
        total.pedidos++; total.ventas += p.total || 0; total.clientes.add(p.telefono);
        if (!clave) continue;
        const k = clave(p);
        const g = grupos.get(k) || { grupo: k, pedidos: 0, ventas: 0, clientes: new Set() };
        g.pedidos++; g.ventas += p.total || 0; g.clientes.add(p.telefono);
        grupos.set(k, g);
    }
    const fuera = (g) => ({ ...g, ventas: Math.round(g.ventas), clientes: g.clientes.size });
    return {
        pedidos: total.pedidos,
        ventas: Math.round(total.ventas),
        clientesDistintos: total.clientes.size,
        ticketPromedio: total.pedidos ? Math.round(total.ventas / total.pedidos) : 0,
        ...(clave ? { grupos: [...grupos.values()].map(fuera).sort((a, b) => (por === 'dia' || por === 'semana' ? a.grupo.localeCompare(b.grupo) : b.pedidos - a.pedidos)).slice(0, 60) } : {}),
    };
}

/** Cuántos pedidos y clientes llevaron productos que coinciden con el texto (sueltos o como cambio). */
function contarProducto(pedidos, re) {
    const productos = new Map();
    const telefonos = new Set();
    let conProducto = 0, piezas = 0;
    for (const p of pedidos) {
        const items = (p.newProducts || []).filter((x) => re.test(normalizar(x && (x.title || x.nombre))) || re.test(String(x && (x.title || x.nombre) || '')));
        if (!items.length) continue;
        conProducto++;
        telefonos.add(p.telefono);
        piezas += items.length;
        for (const x of items) {
            const t = String(x.title || x.nombre);
            productos.set(t, (productos.get(t) || 0) + 1);
        }
    }
    return {
        pedidos: conProducto,
        clientesDistintos: telefonos.size,
        piezas,
        porProducto: [...productos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([producto, veces]) => ({ producto, veces })),
    };
}

// ---------------------------------------------------------------------------
// Herramientas para Claude
// ---------------------------------------------------------------------------

const RANGO = {
    desde: { type: 'string', description: 'Primer día, AAAA-MM-DD (hora de Pachuca). Sin él: 30 días antes de "hasta".' },
    hasta: { type: 'string', description: 'Último día, AAAA-MM-DD. Sin él: hoy.' },
};

const HERRAMIENTAS = [
    {
        name: 'ver_fechas',
        description: 'Fechas de entrega configuradas: las de la semana (las ve la tienda) y las de apartado (solo el panel).',
        input_schema: { type: 'object', properties: {} },
    },
    {
        name: 'proponer_cambio_fechas',
        description: 'Propone cambiar las fechas de entrega. NO aplica nada: el usuario verá una tarjeta y debe tocar Confirmar. Cada lista que mandes REEMPLAZA completa a la actual (incluye las que se quedan); omite la lista que no cambia. Usa ver_fechas antes.',
        input_schema: {
            type: 'object',
            properties: {
                fechas: { type: 'array', items: { type: 'string' }, description: 'Días de entrega de la semana en curso, AAAA-MM-DD.' },
                fechasApartado: { type: 'array', items: { type: 'string' }, description: 'Días futuros para apartar pedidos desde el panel, AAAA-MM-DD.' },
            },
        },
    },
    {
        name: 'buscar_productos',
        description: 'Busca productos del catálogo por nombre (ignora acentos). Regresa precio, categoría, si hay existencia y si se ve en la tienda.',
        input_schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
    },
    {
        name: 'clientes_que_pidieron',
        description: 'Cuántos pedidos y cuántos clientes distintos pidieron un producto (suelto, extra o como cambio de despensa) en un rango. Solo conteos. No cuenta lo que ya venía dentro de una despensa.',
        input_schema: { type: 'object', properties: { producto: { type: 'string' }, ...RANGO }, required: ['producto'] },
    },
    {
        name: 'resumen_ventas',
        description: 'Pedidos, ventas, clientes distintos y ticket promedio de un rango, opcionalmente agrupados.',
        input_schema: {
            type: 'object',
            properties: {
                ...RANGO,
                agruparPor: { type: 'string', enum: ['ninguno', 'dia', 'semana', 'entrega', 'despensa', 'fuente', 'via'], description: 'dia/semana = cuándo se hizo el pedido; entrega = día de entrega; via = tienda web o panel.' },
            },
        },
    },
    {
        name: 'ver_despensas',
        description: 'Despensas actuales con su precio, si se ven en la tienda y sus productos.',
        input_schema: { type: 'object', properties: {} },
    },
    {
        name: 'analisis_despensas',
        description: 'Cuáles despensas se venden más (por semana), qué productos les quitan o cambian más los clientes, qué ponen en su lugar y qué productos entraron o salieron de cada despensa. El contenido semana a semana solo existe desde que se empezó a guardar el historial (diciembre 2026); ventas y cambios salen de los pedidos y sirven hacia atrás.',
        input_schema: { type: 'object', properties: { ...RANGO } },
    },
];

/**
 * Ejecuta una herramienta. `ctx` = { admin, propuestas } (las propuestas que
 * se creen se agregan ahí para mostrarlas como tarjetas).
 */
async function ejecutar(nombre, input = {}, ctx = {}) {
    const AppConfig = require('../models/AppConfig');
    const Pedido = require('../models/Pedidos');
    const Product = require('../models/Product');
    const Despensas = require('../models/Despensas');

    if (nombre === 'ver_fechas') {
        const cfg = await AppConfig.findOne({ key: 'main' }).select('fechas fechasApartado').lean();
        return { hoy: fechaEntrega(hoyISO()), fechas: (cfg && cfg.fechas) || [], fechasApartado: (cfg && cfg.fechasApartado) || [] };
    }

    if (nombre === 'proponer_cambio_fechas') {
        const AsistenteAccion = require('../models/AsistenteAccion');
        const cfg = await AppConfig.findOne({ key: 'main' }).select('fechas fechasApartado').lean();
        const p = prepararFechas(input, { fechas: (cfg && cfg.fechas) || [], fechasApartado: (cfg && cfg.fechasApartado) || [] });
        if (p.error) return { ok: false, error: p.error };
        const accion = await AsistenteAccion.create({
            admin: { usuario: ctx.admin.usuario, nombre: ctx.admin.nombre || '' },
            tipo: 'fechas', resumen: p.resumen, datos: p.datos, antes: p.antes,
            expira: new Date(Date.now() + PROPUESTA_MIN * 60e3),
        });
        ctx.propuestas && ctx.propuestas.push(tarjeta(accion));
        return { ok: true, propuestaId: String(accion._id), resumen: p.resumen, importante: 'Aún NO está aplicado. Dile al usuario que revise la tarjeta y toque Confirmar.' };
    }

    if (nombre === 'buscar_productos') {
        const texto = String(input.texto || '').trim();
        if (!texto) return { error: 'Falta el texto a buscar.' };
        const re = regexTexto(texto);
        const lista = await Product.find({ $or: [{ title: re }, { nombreSinUnidades: re }] })
            .select('title price categories inStock showInWeb stock').limit(30).lean();
        return {
            encontrados: lista.length,
            productos: lista.map((p) => ({
                producto: p.title, precio: p.price, categorias: p.categories || [],
                existencia: p.inStock !== false, enTienda: p.showInWeb !== false,
                ...(p.stock != null ? { piezas: p.stock } : {}),
            })),
        };
    }

    if (nombre === 'clientes_que_pidieron' || nombre === 'resumen_ventas') {
        const r = rango(input.desde, input.hasta);
        if (!r) return { error: 'Fechas inválidas: usa AAAA-MM-DD y que "desde" no sea después de "hasta".' };
        const pedidos = await Pedido.find({ createdAt: { $gte: r.inicio, $lt: r.fin } })
            .select('telefono total despensa fecha fuente via newProducts createdAt').lean();
        const periodo = { desde: r.desde, hasta: r.hasta };
        if (nombre === 'resumen_ventas') return { periodo, ...agruparPedidos(pedidos, input.agruparPor) };
        const texto = String(input.producto || '').trim();
        if (!texto) return { error: 'Falta el producto.' };
        return { periodo, producto: texto, ...contarProducto(pedidos, regexTexto(texto)) };
    }

    if (nombre === 'ver_despensas') {
        const lista = await Despensas.find().populate('products.productId', 'title nombreSinUnidades price').lean();
        return lista.map((d) => ({
            despensa: d.name, precio: d.price, enTienda: d.showInWeb !== false,
            productos: (d.products || []).map((p) => `${p.cantidad} ${p.unidad} ${p.productId ? (p.productId.nombreSinUnidades || p.productId.title) : '(producto borrado)'}`),
        }));
    }

    if (nombre === 'analisis_despensas') {
        const r = rango(input.desde, input.hasta);
        if (!r) return { error: 'Fechas inválidas: usa AAAA-MM-DD.' };
        const { cargarAnalisis } = require('./despensasHistorial');
        return { periodo: { desde: r.desde, hasta: r.hasta }, ...(await cargarAnalisis(r.inicio, r.fin)) };
    }

    return { error: `Herramienta desconocida: ${nombre}` };
}

/** Lo que el panel necesita para pintar una propuesta. */
const tarjeta = (a) => ({ id: String(a._id), tipo: a.tipo, resumen: a.resumen, estado: a.estado, expira: a.expira });

/**
 * Aplica una propuesta confirmada. Si las fechas cambiaron desde que se
 * propuso (otra persona las movió), no la aplica: se pisaría su cambio.
 */
async function aplicar(accion) {
    if (accion.tipo === 'fechas') {
        const AppConfig = require('../models/AppConfig');
        const cfg = await AppConfig.findOne({ key: 'main' }).select('fechas fechasApartado').lean();
        for (const campo of Object.keys(accion.datos)) {
            const ahora = (cfg && cfg[campo]) || [];
            if (!mismas(ahora, accion.antes[campo] || [])) {
                throw new Error('Las fechas cambiaron desde que se propuso esto. Pídele al asistente que lo vuelva a proponer.');
            }
        }
        await AppConfig.findOneAndUpdate({ key: 'main' }, { $set: accion.datos }, { upsert: true });
        return;
    }
    throw new Error(`No sé aplicar "${accion.tipo}".`);
}

function sistema(admin, ahora = new Date()) {
    const hoy = hoyISO(ahora);
    return `Eres el asistente del panel de administración de Fresh Market, que vende despensas y productos frescos a domicilio en Pachuca y Mineral de la Reforma, Hidalgo.

Hablas con ${admin.nombre || admin.usuario}, del equipo. Hoy es ${fechaEntrega(hoy)} (${hoy}), hora de Pachuca.

QUÉ PUEDES HACER
- Consultar: fechas de entrega, productos y precios, despensas, ventas, cuántos clientes pidieron algo, y el análisis de despensas.
- Cambiar las fechas de entrega, solo proponiéndolo con proponer_cambio_fechas. El cambio no se aplica hasta que la persona toque "Confirmar" en la tarjeta. Nunca digas que ya quedó.
- Todavía no puedes crear o editar productos, subir fotos, armar despensas ni capturar pedidos. Si te lo piden, dilo con claridad: viene en una siguiente etapa. Para capturar pedidos existe "Asistente de pedidos" en el menú.

REGLAS
- Usa las herramientas; no inventes cifras ni fechas. Si una herramienta da error, explícalo en palabras simples.
- No tienes nombres ni teléfonos de clientes, solo conteos. Si piden la lista de quiénes, explica que el asistente solo da números por privacidad.
- "La semana" de entrega suele ser de lunes a sábado. Si piden "esta semana" o "el martes", calcula las fechas desde hoy.
- Si algo es ambiguo (qué semana, qué producto entre varios), pregunta antes de proponer un cambio.

ESTILO
- Español de México, breve y directo, como un compañero de trabajo.
- Dinero como $1,250. Fechas como "martes 16 de diciembre".
- Texto simple: listas con "•", sin tablas ni encabezados. Negritas con **texto** solo para lo más importante.`;
}

module.exports = {
    HERRAMIENTAS, ejecutar, aplicar, sistema, tarjeta,
    fechaEntrega, prepararFechas, regexTexto, rango, agruparPedidos, contarProducto, dinero,
};

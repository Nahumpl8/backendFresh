/**
 * Asistente del panel: consultas y cambios de fechas, productos y despensas
 * (estos dos últimos en utils/asistenteCatalogo.js).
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
const C = require('./asistenteCatalogo');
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
        description: 'Busca productos del catálogo por nombre (ignora acentos), incluidos los ocultos. Regresa su id (para proponer cambios), precio, presentación, categoría, existencia, si se ve en la tienda, costo y proveedor.',
        input_schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
    },
    {
        name: 'listar_categorias',
        description: 'Categorías de productos que existen, con cuántos productos tiene cada una.',
        input_schema: { type: 'object', properties: {} },
    },
    {
        name: 'proponer_cambios_productos',
        description: 'Propone cambiar uno o varios productos existentes en UNA tarjeta (por ejemplo una lista de precios nuevos). NO aplica nada: la persona debe tocar Confirmar. Usa los id de buscar_productos. Manda solo los campos que cambian. Al cambiar el precio, el nombre se actualiza solo (los nombres terminan con el precio).',
        input_schema: {
            type: 'object',
            properties: {
                cambios: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            productoId: { type: 'string' },
                            precio: { type: 'number' },
                            titulo: { type: 'string', description: 'Nombre nuevo con presentación, sin precio. Ej. "500g de Jícama".' },
                            existencia: { type: 'boolean', description: 'false = agotado.' },
                            enTienda: { type: 'boolean', description: 'false = oculto en la tienda (sigue en el panel).' },
                            categoria: { type: 'string', description: 'Exactamente como en listar_categorias.' },
                            costo: { type: 'number' },
                            foto: { type: 'string', description: 'URL de una foto que la persona subió en el chat.' },
                        },
                        required: ['productoId'],
                    },
                },
            },
            required: ['cambios'],
        },
    },
    {
        name: 'proponer_producto_nuevo',
        description: 'Propone crear un producto. NO lo crea: la persona debe tocar Confirmar. Busca antes si ya existe (aunque esté oculto: en ese caso conviene reactivarlo con proponer_cambios_productos). Con basadoEn copia categoría, presentación, descripción, proveedor y foto de otro producto (útil para otra presentación del mismo producto).',
        input_schema: {
            type: 'object',
            properties: {
                titulo: { type: 'string', description: 'Presentación y nombre, sin precio. Ej. "500g de Uva roja", "1 pza de Piña miel".' },
                precio: { type: 'number' },
                categoria: { type: 'string', description: 'Exactamente como en listar_categorias.' },
                cantidad: { type: 'number', description: 'Cantidad de la presentación. 500 g = 0.5 con unidad kg; 1 pieza = 1 con unidad pza. La tienda la usa para calcular el precio si piden más.' },
                unidad: { type: 'string', enum: C.UNIDADES },
                descripcion: { type: 'string' },
                costo: { type: 'number' },
                proveedor: { type: 'string' },
                foto: { type: 'string', description: 'URL de una foto que la persona subió en el chat.' },
                enTienda: { type: 'boolean', description: 'false = solo en el panel. Por defecto se ve en la tienda.' },
                basadoEn: { type: 'string', description: 'id de un producto parecido para copiar sus datos.' },
            },
            required: ['titulo', 'precio'],
        },
    },
    {
        name: 'proponer_cambio_despensa',
        description: 'Propone cambiar una despensa: agregar o quitar productos, cambiar cantidades (agregar un producto que ya trae cambia su cantidad), precio, si se ve en la tienda o si permite cambios. NO aplica nada: la persona debe tocar Confirmar. Usa los id de ver_despensas y buscar_productos.',
        input_schema: {
            type: 'object',
            properties: {
                despensaId: { type: 'string' },
                agregar: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: { productoId: { type: 'string' }, cantidad: { type: 'number' }, unidad: { type: 'string', description: 'Como las demás de la despensa: kg, g, pza…' } },
                        required: ['productoId', 'cantidad', 'unidad'],
                    },
                },
                quitar: { type: 'array', items: { type: 'string' }, description: 'id de productos que salen.' },
                precio: { type: 'number' },
                enTienda: { type: 'boolean' },
                permiteCambios: { type: 'boolean' },
            },
            required: ['despensaId'],
        },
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
        description: 'Despensas actuales con su id, precio, si se ven en la tienda, si permiten cambios y sus productos (con id).',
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
        return proponer(ctx, 'fechas', prepararFechas(input, { fechas: (cfg && cfg.fechas) || [], fechasApartado: (cfg && cfg.fechasApartado) || [] }));
    }

    if (nombre === 'listar_categorias') {
        const filas = await Product.aggregate([{ $unwind: '$categories' }, { $group: { _id: '$categories', productos: { $sum: 1 } } }, { $sort: { productos: -1 } }]);
        return filas.filter((f) => f._id).map((f) => ({ categoria: f._id, productos: f.productos }));
    }

    if (nombre === 'proponer_cambios_productos') {
        const cambios = Array.isArray(input.cambios) ? input.cambios : [];
        const ids = cambios.map((c) => String(c.productoId || '')).filter((id) => /^[a-f0-9]{24}$/.test(id));
        const actuales = new Map((await Product.find({ _id: { $in: ids } }).lean()).map((p) => [String(p._id), p]));
        return proponer(ctx, 'productos', C.prepararCambiosProductos(cambios, actuales, await categorias()));
    }

    if (nombre === 'proponer_producto_nuevo') {
        const base = /^[a-f0-9]{24}$/.test(String(input.basadoEn || '')) ? await Product.findById(input.basadoEn).lean() : null;
        if (input.basadoEn && !base) return { ok: false, error: 'No encontré el producto base.' };
        const titulos = new Set((await Product.find().select('title').lean()).map((p) => normalizar(p.title)));
        return proponer(ctx, 'producto_nuevo', C.prepararProductoNuevo(input, { titulos, categorias: await categorias(), base }));
    }

    if (nombre === 'proponer_cambio_despensa') {
        const id = String(input.despensaId || '');
        const despensa = /^[a-f0-9]{24}$/.test(id) ? await Despensas.findById(id).populate('products.productId', 'title nombreSinUnidades').lean() : null;
        const ids = (input.agregar || []).map((a) => String(a.productoId || '')).filter((x) => /^[a-f0-9]{24}$/.test(x));
        const productos = new Map((await Product.find({ _id: { $in: ids } }).select('title nombreSinUnidades inStock').lean()).map((p) => [String(p._id), p]));
        return proponer(ctx, 'despensa', C.prepararCambioDespensa(input, despensa, productos));
    }

    if (nombre === 'buscar_productos') {
        const texto = String(input.texto || '').trim();
        if (!texto) return { error: 'Falta el texto a buscar.' };
        const re = regexTexto(texto);
        const lista = await Product.find({ $or: [{ title: re }, { nombreSinUnidades: re }] })
            .select('title price minUnit unit categories inStock showInWeb stock cost proveedor img').limit(30).lean();
        return {
            encontrados: lista.length,
            productos: lista.map((p) => ({
                id: String(p._id), producto: p.title, precio: p.price, presentacion: `${p.minUnit} ${p.unit}`,
                categorias: p.categories || [], existencia: p.inStock !== false, enTienda: p.showInWeb !== false,
                ...(p.cost != null ? { costo: p.cost } : {}), ...(p.proveedor ? { proveedor: p.proveedor } : {}),
                foto: Boolean(p.img), ...(p.stock != null ? { piezas: p.stock } : {}),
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
            id: String(d._id), despensa: d.name, precio: d.price, enTienda: d.showInWeb !== false, permiteCambios: d.allowChanges !== false,
            productos: (d.products || []).map((p) => ({
                id: p.productId ? String(p.productId._id) : null,
                producto: `${p.cantidad} ${p.unidad} ${p.productId ? (p.productId.nombreSinUnidades || p.productId.title) : '(producto borrado)'}`,
                ...(p.productId ? { precioSuelto: p.productId.price } : {}),
            })),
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
const tarjeta = (a) => ({ id: String(a._id), tipo: a.tipo, resumen: a.resumen, estado: a.estado, expira: a.expira, fotos: a.fotos || [] });

const categorias = async () => (await require('../models/Product').distinct('categories')).filter((c) => typeof c === 'string' && c.trim());

/** Guarda la propuesta (sin aplicarla) y la deja lista para la tarjeta. */
async function proponer(ctx, tipo, p) {
    if (p.error) return { ok: false, error: p.error };
    const AsistenteAccion = require('../models/AsistenteAccion');
    const accion = await AsistenteAccion.create({
        admin: { usuario: ctx.admin.usuario, nombre: ctx.admin.nombre || '' },
        tipo, resumen: p.resumen, datos: p.datos, antes: p.antes, fotos: p.fotos || [],
        expira: new Date(Date.now() + PROPUESTA_MIN * 60e3),
    });
    ctx.propuestas && ctx.propuestas.push(tarjeta(accion));
    return { ok: true, propuestaId: String(accion._id), resumen: p.resumen, importante: 'Aún NO está aplicado. Dile al usuario que revise la tarjeta y toque Confirmar.' };
}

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
        return null;
    }
    if (accion.tipo === 'productos') return C.aplicarProductos(accion);
    if (accion.tipo === 'producto_nuevo') return C.aplicarProductoNuevo(accion);
    if (accion.tipo === 'despensa') return C.aplicarDespensa(accion, accion.admin.usuario);
    throw new Error(`No sé aplicar "${accion.tipo}".`);
}

function sistema(admin, ahora = new Date()) {
    const hoy = hoyISO(ahora);
    return `Eres el asistente del panel de administración de Fresh Market, que vende despensas y productos frescos a domicilio en Pachuca y Mineral de la Reforma, Hidalgo.

Hablas con ${admin.nombre || admin.usuario}, del equipo. Hoy es ${fechaEntrega(hoy)} (${hoy}), hora de Pachuca.

QUÉ PUEDES HACER
- Consultar: fechas de entrega, productos y precios, despensas, ventas, cuántos clientes pidieron algo, y el análisis de despensas.
- Proponer cambios: fechas de entrega; precios, nombres, existencia, visibilidad, categoría, costo y foto de productos (varios en una sola tarjeta); productos nuevos; y el contenido, precio y visibilidad de las despensas.
- Ningún cambio se aplica hasta que la persona toque "Confirmar" en la tarjeta. Nunca digas que ya quedó.
- Todavía no puedes capturar pedidos ni borrar productos. Para capturar pedidos existe "Pedido IA" en el menú. Para borrar, que usen la página de Productos.

PRODUCTOS Y DESPENSAS
- Siempre busca el producto antes de cambiarlo o crearlo. Si hay varias presentaciones (500 g, 1 kg), cambia solo las que pidieron; si conviene ajustar las otras al mismo precio por kilo, pregúntalo.
- Si un producto "nuevo" ya existe oculto o agotado, propón reactivarlo en vez de crear otro.
- Cuando la persona sube una foto, el mensaje trae su URL entre corchetes: [foto: https://…]. Úsala tal cual en el campo foto.
- Al cambiar el precio de un producto que viene en despensas, recuerda que si un cliente lo quita de su despensa se le descuenta ese precio.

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

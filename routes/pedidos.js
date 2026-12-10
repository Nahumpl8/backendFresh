const router = require('express').Router();
const Pedido = require('../models/Pedidos');
const Clientes = require('../models/Clientes');
const RifaGanadores = require('../models/RifaGanadores');
const { requireAdmin } = require('../utils/adminMiddleware');
// Si no usas verifyToken en estas rutas, puedes comentar la línea siguiente, 
// pero es buena práctica tenerla importada por si acaso.
const { verifyToken, verifyTokenAndAuthorization } = require('./verifyToken');
const notifyPassUpdate = require('../utils/pushApple');
// 👇 IMPORTANTE: Importamos la lógica de notificación de Google
const { notifyGoogleWalletUpdate } = require('../utils/pushGoogle');
const { sendOrderConfirmationEmail } = require('../utils/emailService');
const { reclamarPromociones } = require('../utils/promociones');
const referidos = require('../utils/referidosServicio');
const inventario = require('../utils/inventario');
const medicionTienda = require('../utils/medicionTienda');
const SesionTienda = require('../models/SesionTienda');
const { reclamarRegalo: reclamarRegaloEncuesta, confirmarRegalo: confirmarRegaloEncuesta, devolverRegalo: devolverRegaloEncuesta, avisarRegaloAplicado } = require('../utils/encuestas');
const { envioPorColonia } = require('./coloniasEnvio');
const { inferEnvioPrincipal, inferEnvioDireccion } = require('../utils/envioZonas');

const BASE_URL = process.env.BASE_URL || 'https://backendfresh-production.up.railway.app';

// Alta de cliente a partir de un pedido.
//
// El checkout de freshmarket.mx deja pedir sin crear cuenta, y /pedidos/new solo
// buscaba al cliente: si no existía, el pedido se guardaba pero la persona nunca
// aparecía en /clientes, no acumulaba puntos ni sellos y sus compras no contaban
// para las estadísticas. Ahora, si no existe, se da de alta con los datos del
// propio pedido y sigue el flujo normal (puntos, sellos, racha).
//
// La zona de envío se resuelve igual que en POST /clientes/new: primero lo que
// mandó el front (colonia + CP del selector), si no por inferencia del texto de
// la dirección.
async function crearClienteDesdePedido(body) {
    const telefono = String(body.telefono || '').replace(/\D/g, '').slice(-10);
    const nombre = String(body.cliente || '').trim();
    const direccion = String(body.direccion || '').trim();

    // Sin estos tres el documento no es válido (el modelo los exige) y un
    // registro a medias estorba más de lo que ayuda.
    if (telefono.length !== 10 || !nombre || !direccion) return null;

    let costoEnvio = Number(body.costoEnvio) || 0;
    let gratisJueves = body.gratisJueves === true;
    if (!costoEnvio && body.colonia) {
        try {
            const envio = await envioPorColonia(body.cp, body.colonia);
            if (envio) { costoEnvio = envio.costoEnvio; gratisJueves = envio.gratisJueves; }
        } catch (e) { console.warn('envioPorColonia (pedido):', e.message); }
    }
    if (!costoEnvio) {
        const inferido = inferEnvioPrincipal({ nombre, direccion });
        if (inferido) { costoEnvio = inferido.costoEnvio; gratisJueves = inferido.gratisJueves; }
    }

    const datos = {
        nombre,
        telefono,
        direccion,
        gpsLink: body.gpsLink || '',
        colonia: body.colonia || '',
        cp: body.cp || '',
        costoEnvio,
        gratisJueves,
        misDirecciones: [{
            alias: 'Dirección Principal',
            direccion,
            gpsLink: body.gpsLink || '',
            colonia: body.colonia || '',
            cp: body.cp || '',
            costoEnvio,
            gratisJueves,
        }],
    };
    if (body.email) datos.email = String(body.email).trim().toLowerCase();

    try {
        const creado = await new Clientes(datos).save();
        console.log('🆕 Cliente dado de alta desde su primer pedido:', creado.nombre, creado.telefono);
        return creado;
    } catch (err) {
        if (err.code === 11000) {
            // Dos pedidos del mismo checkout entran casi a la vez: si el otro ganó
            // la carrera, el índice único salta y basta con releer el que quedó.
            const yaExiste = await Clientes.findOne({ telefono });
            if (yaExiste) return yaExiste;
            // El choque fue con el índice único de email (otra persona ya lo usa):
            // se da de alta sin correo antes que perder al cliente otra vez.
            if (datos.email) {
                delete datos.email;
                try {
                    return await new Clientes(datos).save();
                } catch (e2) {
                    console.error('❌ Alta sin email tampoco pudo:', e2.message);
                    return null;
                }
            }
            return null;
        }
        console.error('❌ No se pudo dar de alta al cliente desde el pedido:', err.message);
        return null;
    }
}

// ==========================================
// 📅 HELPER FUNCTIONS (FECHAS Y SEMANAS)
// ==========================================

// 🟢 NUEVO: Función para detectar Año-Semana de forma estándar (ISO)
function getWeekString(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const year = d.getUTCFullYear();
    const weekNo = Math.ceil((((d - new Date(Date.UTC(year, 0, 1))) / 86400000) + 1) / 7);
    return `${year}-${weekNo}`;
}

// (Legacy) Función de streak vieja
function getWeekNumber(date) {
    const firstDay = new Date(date.getFullYear(), 0, 1);
    const pastDays = Math.floor((date - firstDay) / 86400000);
    return Math.ceil((pastDays + firstDay.getDay() + 1) / 7);
}

function esSemanaAnterior(anterior, actual) {
    if (!anterior || !actual) return false;
    const [anio1, semana1] = anterior.split('-').map(Number);
    const [anio2, semana2] = actual.split('-').map(Number);
    return (
        (anio1 === anio2 && semana2 === semana1 + 1) ||
        (anio2 === anio1 + 1 && semana1 >= 52 && semana2 === 1)
    );
}

// ==========================================
// 📊 DASHBOARD: Pedidos por rango de fechas
// ==========================================
router.get('/stats/rango', async (req, res) => {
    try {
        const { desde, hasta } = req.query;
        if (!desde || !hasta) {
            return res.status(400).json({ error: 'Se requieren parámetros desde y hasta (YYYY-MM-DD)' });
        }
        const fechaDesde = new Date(desde);
        fechaDesde.setHours(0, 0, 0, 0);
        const fechaHasta = new Date(hasta);
        fechaHasta.setHours(23, 59, 59, 999);

        const pedidos = await Pedido.find({
            createdAt: { $gte: fechaDesde, $lte: fechaHasta }
        }).sort({ createdAt: -1 });

        res.json(pedidos);
    } catch (err) {
        console.error('Error en /stats/rango:', err);
        res.status(500).json(err);
    }
});

// ==========================================
// 📊 DASHBOARD: Resumen semanal (para gráfica)
// ==========================================
router.get('/stats/semanal', async (req, res) => {
    try {
        const semanas = parseInt(req.query.semanas) || 8;
        const resultado = [];

        for (let i = semanas - 1; i >= 0; i--) {
            const now = new Date();
            // Calcular lunes de la semana i semanas atrás
            const dayOfWeek = now.getDay() || 7; // Domingo = 7
            const lunes = new Date(now);
            lunes.setDate(now.getDate() - dayOfWeek + 1 - (i * 7));
            lunes.setHours(0, 0, 0, 0);

            const domingo = new Date(lunes);
            domingo.setDate(lunes.getDate() + 6);
            domingo.setHours(23, 59, 59, 999);

            const pedidos = await Pedido.find({
                createdAt: { $gte: lunes, $lte: domingo }
            });

            const totalVentas = pedidos.reduce((acc, p) => acc + (p.total || 0), 0);
            const totalPedidos = pedidos.length;

            // Formato de nombre: "24 Feb - 2 Mar"
            const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
            const nombre = `${lunes.getDate()} ${meses[lunes.getMonth()]} - ${domingo.getDate()} ${meses[domingo.getMonth()]}`;

            resultado.push({
                name: nombre,
                total: totalVentas,
                pedidos: totalPedidos
            });
        }

        res.json(resultado);
    } catch (err) {
        console.error('Error en /stats/semanal:', err);
        res.status(500).json(err);
    }
});

// ==========================================
// 📊 1. REPORTE DE PROMOTORES (Analytics)
// ==========================================
router.get('/stats/promotores', async (req, res) => {
    try {
        const { mes, anio } = req.query;
        const now = new Date();
        const year = anio || now.getFullYear();
        const month = mes || (now.getMonth() + 1);

        const fechaInicio = new Date(year, month - 1, 1);
        const fechaFin = new Date(year, month, 0, 23, 59, 59);

        const reporte = await Pedido.aggregate([
            {
                $match: {
                    createdAt: { $gte: fechaInicio, $lte: fechaFin },
                    vendedor: { $ne: 'Fresh Market' },
                    vendedor: { $exists: true, $ne: null }
                }
            },
            {
                $group: {
                    _id: "$vendedor",
                    ventasTotales: { $sum: 1 },
                    dineroGenerado: { $sum: "$total" },
                    comisionesA_Pagar: { $sum: "$comision" },
                    clientesNuevos: { $sum: { $cond: ["$esClienteNuevo", 1, 0] } }
                }
            }
        ]);
        res.json(reporte);
    } catch (err) {
        res.status(500).json(err);
    }
});

// ==========================================
// 🎂 RIFA DE ANIVERSARIO 2026 — ranking público
// ==========================================
// Cada $500 gastados (total pagado) del 5 al 27 de agosto 2026 = 1 boleto.
// Ranking por consumo; solo se expone primer nombre + últimos 3 dígitos + boletos (nada sensible).
// Con ?telefono=<10díg> devuelve además la posición de ese cliente (lugar/boletos/faltante), sin montos.
const RIFA = {
    // Rango en UTC que cubre 5–29 ago hora de México (UTC-6): 5 ago 06:00Z -> 30 ago 05:59:59Z
    // (incluye a todos los que hicieron pedido hasta el cierre del sábado 29 ago, día de premiación).
    desde: new Date('2026-08-05T06:00:00.000Z'),
    hasta: new Date('2026-08-30T05:59:59.999Z'),
    metaBoleto: 500,
    // Teléfonos internos / de mostrador que NO participan (además del filtro de 10 dígitos).
    blocklist: new Set(['0', '00', '011']),
};

const soloDigitos = (s) => String(s || '').replace(/\D/g, '');
const primerNombre = (s) => {
    const limpio = String(s || '').split(/[-–(]/)[0].trim(); // corta sufijos "- Tec", "(ref)"...
    const tok = limpio.split(/\s+/).filter(Boolean)[0] || 'Cliente';
    return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
};

// Agrega los pedidos del rango de la rifa por teléfono y devuelve la lista COMPLETA de
// participantes válidos (10 dígitos, no en blocklist, ≥1 boleto), ordenada por gasto desc.
// Reutilizada por rifa-ranking (público), rifa-participantes y rifa-sortear (admin).
async function calcularParticipantes() {
    const filas = await Pedido.aggregate([
        { $match: { createdAt: { $gte: RIFA.desde, $lte: RIFA.hasta } } },
        { $group: { _id: '$telefono', gastado: { $sum: '$total' }, nombre: { $first: '$cliente' }, pedidos: { $sum: 1 } } },
        { $sort: { gastado: -1 } },
    ]);

    const participantes = filas
        .filter(f => {
            const dig = soloDigitos(f._id);
            return dig.length === 10 && !RIFA.blocklist.has(String(f._id).trim());
        })
        .map(f => ({
            telefono: soloDigitos(f._id),
            nombre: f.nombre,
            gastado: f.gastado || 0,
            pedidos: f.pedidos || 0,
            boletos: Math.floor((f.gastado || 0) / RIFA.metaBoleto),
        }))
        .filter(f => f.boletos >= 1);
    // Reordenar por gastado desc (ya viene ordenado, pero por seguridad tras el map/filter)
    participantes.sort((a, b) => b.gastado - a.gastado);
    return participantes;
}

router.get('/rifa-ranking', async (req, res) => {
    try {
        const participantes = await calcularParticipantes();

        const top = participantes.slice(0, 30).map((f, i) => ({
            lugar: i + 1,
            nombre: primerNombre(f.nombre),
            tel3: f.telefono.slice(-3),
            boletos: f.boletos,
        }));

        let yo = null;
        const telQuery = soloDigitos(req.query.telefono);
        if (telQuery.length === 10) {
            const idx = participantes.findIndex(p => p.telefono === telQuery);
            if (idx === -1) {
                yo = { participa: false, lugar: null, boletos: 0, pedidos: 0, faltante: RIFA.metaBoleto };
            } else {
                const p = participantes[idx];
                const resto = p.gastado % RIFA.metaBoleto;
                yo = {
                    participa: true,
                    lugar: idx + 1,
                    boletos: p.boletos,
                    pedidos: p.pedidos,
                    faltante: resto === 0 ? RIFA.metaBoleto : RIFA.metaBoleto - resto,
                };
            }
        }

        res.status(200).json({
            top,
            meta: {
                totalParticipantes: participantes.length,
                actualizado: new Date().toISOString(),
                premios: { kits: 6, descuentos: 10, ganadores: 16 },
                rango: '5–29 ago',
                metaBoleto: RIFA.metaBoleto,
                premiacion: '29 ago',
            },
            yo,
        });
    } catch (err) {
        console.error('❌ rifa-ranking error:', err);
        res.status(500).json({ error: 'Error al calcular el ranking.' });
    }
});

// ==========================================
// 🎰 SORTEO DE GANADORES (admin) — tómbola online
// ==========================================
// El sorteo se hace y persiste UNA sola vez en el backend (aleatorio ponderado por
// boletos, sin repetir ganador). El frontend solo revela a los ganadores ya decididos.
const RIFA_SORTEO_ID = 'aniversario-2026';
const RIFA_PREMIOS = { descuentos: 10, kits: 6 }; // se revelan primero los 10 descuentos, luego los 6 kits

// Lista COMPLETA de participantes, segura (sin teléfono completo ni montos).
router.get('/rifa-participantes', requireAdmin, async (req, res) => {
    try {
        const participantes = await calcularParticipantes();
        res.status(200).json({
            total: participantes.length,
            participantes: participantes.map(p => ({
                nombre: primerNombre(p.nombre),
                tel3: p.telefono.slice(-3),
                boletos: p.boletos,
            })),
        });
    } catch (err) {
        console.error('❌ rifa-participantes error:', err);
        res.status(500).json({ error: 'Error al obtener participantes.' });
    }
});

// Devuelve el sorteo guardado (o null si aún no se corre) — para reanudar el revelado.
router.get('/rifa-ganadores', requireAdmin, async (req, res) => {
    try {
        const doc = await RifaGanadores.findOne({ sorteo: RIFA_SORTEO_ID });
        res.status(200).json(doc || null);
    } catch (err) {
        console.error('❌ rifa-ganadores error:', err);
        res.status(500).json({ error: 'Error al obtener ganadores.' });
    }
});

// Corre el sorteo ponderado y persiste. Idempotente: si ya existe, devuelve el guardado
// salvo que venga ?force=true (re-sortear).
router.post('/rifa-sortear', requireAdmin, async (req, res) => {
    try {
        const force = String(req.query.force) === 'true';
        const existente = await RifaGanadores.findOne({ sorteo: RIFA_SORTEO_ID });
        if (existente && !force) {
            return res.status(200).json(existente);
        }

        const participantes = await calcularParticipantes();
        const totalGanadores = RIFA_PREMIOS.descuentos + RIFA_PREMIOS.kits; // 16
        if (participantes.length < totalGanadores) {
            return res.status(400).json({
                error: `Se necesitan al menos ${totalGanadores} participantes para el sorteo (hay ${participantes.length}).`,
            });
        }

        // Muestreo ponderado sin reemplazo: cada boleto es una entrada.
        const pool = participantes.map(p => ({ ...p })); // copia mutable
        const seleccionados = [];
        for (let i = 0; i < totalGanadores; i++) {
            const sumaPesos = pool.reduce((acc, p) => acc + p.boletos, 0);
            let r = Math.random() * sumaPesos;
            let idx = 0;
            for (let j = 0; j < pool.length; j++) {
                r -= pool[j].boletos;
                if (r <= 0) { idx = j; break; }
            }
            seleccionados.push(pool[idx]);
            pool.splice(idx, 1); // sin reemplazo
        }

        // Orden de revelado: primero los 10 descuentos, luego los 6 kits.
        const ganadores = seleccionados.map((p, i) => ({
            orden: i + 1,
            premio: i < RIFA_PREMIOS.descuentos ? 'descuento' : 'kit',
            telefono: p.telefono,
            nombre: primerNombre(p.nombre),
            tel3: p.telefono.slice(-3),
            boletos: p.boletos,
        }));

        const doc = await RifaGanadores.findOneAndUpdate(
            { sorteo: RIFA_SORTEO_ID },
            { sorteo: RIFA_SORTEO_ID, ganadores, totalParticipantes: participantes.length },
            { new: true, upsert: true, setDefaultsOnInsert: true },
        );
        res.status(200).json(doc);
    } catch (err) {
        console.error('❌ rifa-sortear error:', err);
        res.status(500).json({ error: 'Error al realizar el sorteo.' });
    }
});

// ==========================================
// 📝 2. CREAR NUEVO PEDIDO (Logica Completa)
// ==========================================
// Si el cliente pidió con una dirección que no está en su ficha (la escribió
// nueva en la tienda o el bot), se agrega a sus direcciones guardadas. Si no,
// la ficha se queda con la vieja y la siguiente captura sale con esa.
const normDir = (d) => String(d || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
async function guardarDireccionNueva(cliente, body) {
    const direccion = String(body.direccion || '').trim();
    if (!direccion || /^(pasa a local|recoge|local)\b/i.test(direccion)) return;
    const conocidas = [cliente.direccion, ...(cliente.misDirecciones || []).map((d) => d.direccion)].map(normDir);
    if (conocidas.includes(normDir(direccion))) return;

    const nueva = {
        alias: `Nueva (${body.via || 'pedido'} ${new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' })})`,
        direccion,
        gpsLink: body.gpsLink || '',
        colonia: body.colonia || '',
        cp: body.cp || '',
        costoEnvio: Number(body.costoEnvio) || 0,
        gratisJueves: body.gratisJueves === true,
    };
    if (!nueva.costoEnvio) {
        let envio = null;
        if (nueva.colonia) { try { envio = await envioPorColonia(nueva.cp, nueva.colonia); } catch (_) { /* sin tabla de colonias */ } }
        if (!envio) envio = inferEnvioDireccion({ alias: '', direccion });
        if (envio) { nueva.costoEnvio = envio.costoEnvio; nueva.gratisJueves = envio.gratisJueves; }
    }
    // Condición en la misma escritura: dos pedidos del mismo checkout no la agregan dos veces.
    const r = await Clientes.updateOne({ _id: cliente._id, 'misDirecciones.direccion': { $ne: direccion } }, { $push: { misDirecciones: nueva } });
    if (r.modifiedCount) console.log(`📍 Dirección nueva guardada en la ficha ${cliente._id}`);
}

router.post('/new', async (req, res) => {
    console.log("📝 Recibiendo nuevo pedido...");

    // Inventario (ropa y artículos con piezas contadas): se aparta antes que
    // nada para no reclamar promos ni regalos de un pedido que no se puede
    // surtir. Si algo falla después, se devuelve en el catch.
    let stockReservado = [];
    let pedidoGuardado = false;
    try {
        stockReservado = await inventario.paraPedidoNuevo(req.body.newProducts);
    } catch (e) {
        if (e instanceof inventario.SinStockError) {
            console.log(`📦 Pedido rechazado por inventario: ${e.message}`);
            return res.status(409).json({ error: 'sin_stock', mensaje: e.message, productId: e.productId, variante: e.variante, quedan: e.quedan });
        }
        console.error('❌ Inventario al crear pedido:', e);
        return res.status(500).json({ error: 'No se pudo revisar el inventario' });
    }

    try {
        const { telefono, puntosUsados, total } = req.body;

        // Buscar al cliente para ver su vendedor. Si es su primer pedido y pidió
        // sin cuenta, se da de alta aquí mismo: si no, se perdería (ver
        // crearClienteDesdePedido arriba).
        let cliente = await Clientes.findOne({ telefono: telefono });
        // En Clientes conviven telefonos guardados con lada, espacios o guiones.
        // Si la busqueda exacta falla se reintenta por los ultimos 10 digitos:
        // sin esto, el alta de abajo crearia una ficha duplicada de alguien que
        // ya existe (el panel manda el telefono tal como lo escribio el operador).
        const tel10 = String(telefono || '').replace(/\D/g, '').slice(-10);
        if (!cliente && tel10.length === 10) {
            cliente = await Clientes.findOne({ telefono: { $regex: tel10 + '$' } });
        }
        if (!cliente) cliente = await crearClienteDesdePedido(req.body);
        else guardarDireccionNueva(cliente, req.body).catch((e) => console.warn('⚠️ No se guardó la dirección nueva en la ficha:', e.message));

        // --- LÓGICA DE PROMOTORES ---
        let vendedor = 'Fresh Market';
        let comision = 0;
        let esClienteNuevo = false;

        if (cliente && cliente.vendedor) {
            vendedor = cliente.vendedor;
        }

        // Si es venta de un promotor, calculamos comisión
        if (vendedor !== 'Fresh Market') {
            const pedidosAnteriores = await Pedido.countDocuments({ telefono: telefono });
            if (pedidosAnteriores === 0) {
                comision = 20; // Comisión Cliente Nuevo
                esClienteNuevo = true;
            } else {
                comision = 10; // Comisión Recurrente
                esClienteNuevo = false;
            }
        }

        // --- PROMOCIONES ---
        // El front marca aplicarPromo:true en UN solo pedido por checkout (evita
        // reclamar cupo de más cuando la web parte el pedido en varios).
        let regaloPromo = '';
        let descuentoPromo = 0;
        let puntosDobles = false;
        let promosAplicadas = [];
        if (req.body.aplicarPromo === true) {
            try {
                promosAplicadas = await reclamarPromociones({
                    via: req.body.via,
                    fecha: req.body.fecha,
                    telefono,
                });
                for (const p of promosAplicadas) {
                    if (p.tipo === 'regalo' && p.regalo) regaloPromo = regaloPromo ? `${regaloPromo}, ${p.regalo}` : p.regalo;
                    if (p.tipo === 'descuento') descuentoPromo += (p.descuento || 0);
                    if (p.tipo === 'puntosDobles') puntosDobles = true;
                }
            } catch (e) {
                console.error('⚠️ Error aplicando promociones:', e);
            }
        }

        // --- REGALO DE ENCUESTA ---
        // Si contestó la encuesta y tiene regalo esperando, va en este pedido
        // (el primero que entre, por cualquier canal). Se anota junto al de promo.
        let regaloEncuesta = null;
        if (!/^reposicion$/i.test(String(req.body.despensa || '').trim())) {
            try {
                regaloEncuesta = await reclamarRegaloEncuesta(telefono);
            } catch (e) {
                console.error('⚠️ Error revisando regalo de encuesta:', e.message);
            }
        }
        if (regaloEncuesta) {
            const texto = `${regaloEncuesta.regalo.texto} (encuesta)`;
            regaloPromo = regaloPromo ? `${regaloPromo}, ${texto}` : texto;
        }

        const totalBase = Number(req.body.total) || 0;
        const totalFinal = Math.max(0, totalBase - descuentoPromo);

        // --- VECINO FRESH (referidos) ---
        // Regalo del invitado (si trae el teléfono de quien lo invitó) y regalos
        // pendientes de quien pide por haber invitado. Un error aquí nunca impide
        // guardar el pedido: se guarda sin regalos de referidos y se avisa.
        let planReferidos = null;
        try {
            planReferidos = await referidos.prepararParaPedido({ body: req.body, cliente, telefono });
        } catch (e) {
            console.error('⚠️ Vecino Fresh: error al preparar referidos:', e.message);
            referidos.avisarError('Error al revisar referidos; el pedido se guardó sin regalos de Vecino Fresh', e).catch(() => {});
        }

        // Crear objeto del pedido. El regalo de promo va en su propio campo `regaloPromo`
        // (NO se mezcla con `regalo`, que es el regalo por despensas / manual).
        // Recetario y carritos (solo tienda web): se limpian aquí, no se guarda lo que mande el cliente tal cual.
        const medicion = req.body.via === 'web' ? medicionTienda.datosPedido(req.body) : { recetas: [], sesionTienda: '' };
        const crearPedido = (textosReferidos) => new Pedido({
            ...req.body,
            recetas: medicion.recetas.length ? medicion.recetas : undefined,
            sesionTienda: medicion.sesionTienda || undefined,
            // Quién lo capturó: del token de admin, nunca de lo que mande el cliente.
            ingresadoPor: req.admin && req.admin.sub
                ? { usuario: req.admin.usuario, nombre: req.admin.nombre }
                : { usuario: null, nombre: null },
            total: totalFinal,
            stockReservado,
            regaloPromo: [regaloPromo, ...textosReferidos].filter(Boolean).join(', '),
            vendedor,
            comision,
            esClienteNuevo
        });

        let savedPedido;
        let resultadoReferidos = null;
        try {
            ({ pedido: savedPedido, resultado: resultadoReferidos } = await referidos.guardarPedido(planReferidos, crearPedido));
        } catch (e) {
            if (regaloEncuesta) await devolverRegaloEncuesta(regaloEncuesta._id).catch(() => {});
            throw e;
        }
        pedidoGuardado = true;
        console.log("✅ Pedido guardado ID:", savedPedido._id);
        if (medicion.sesionTienda) {
            SesionTienda.updateOne(
                { sid: medicion.sesionTienda },
                { $set: { etapa: 'pedido', etapaNum: medicionTienda.NUM_ETAPA.pedido, pedidoId: savedPedido._id, recetas: medicion.recetas } },
                { upsert: true },
            ).catch((e) => console.warn('⚠️ No se cerró el carrito en la medición:', e.message));
        }
        if (regaloEncuesta) {
            await confirmarRegaloEncuesta(regaloEncuesta._id, savedPedido._id).catch(() => {});
            avisarRegaloAplicado(regaloEncuesta, savedPedido).catch(() => {});
            console.log(`🎁 Regalo de encuesta en el pedido ${savedPedido._id}: ${regaloEncuesta.regalo.texto}`);
        }

        if (resultadoReferidos) referidos.avisarDespues(planReferidos, savedPedido, resultadoReferidos).catch(() => {});

        let responsePayload = {
            pedido: savedPedido,
            walletLinks: null,
            promociones: promosAplicadas.map(p => ({
                nombre: p.nombre, tipo: p.tipo, regalo: p.regalo, descuento: p.descuento,
            })),
        };
        if (resultadoReferidos) responsePayload.referidos = resultadoReferidos;

        // --- ACTUALIZACIÓN DE CLIENTE (Puntos y Sellos) ---
        if (cliente) {
            console.log("👤 Actualizando cliente:", cliente.nombre);

            const totalGastado = (cliente.totalGastado || 0) + totalFinal;
            const totalPedidos = (cliente.totalPedidos || 0) + 1;

            // 1. CASHBACK: 1.2% (x2 si aplica una promo de puntos dobles)
            const efectivoGastado = totalFinal - (puntosUsados || 0);
            const nuevosPuntos = Math.round(efectivoGastado * 0.012 * (puntosDobles ? 2 : 1));
            const puntos = (cliente.puntos || 0) - puntosUsados + nuevosPuntos;

            // 2. LÓGICA DE RACHA (Semanas seguidas)
            const now = new Date();
            const semanaActualRacha = `${now.getFullYear()}-${getWeekNumber(now)}`;
            let semanasSeguidas = cliente.semanasSeguidas || 0;

            if (cliente.ultimaSemanaRegistrada === semanaActualRacha) {
                // Misma semana, no aumenta racha
            } else if (esSemanaAnterior(cliente.ultimaSemanaRegistrada, semanaActualRacha)) {
                semanasSeguidas += 1;
            } else {
                semanasSeguidas = 1; // Rompió racha
            }
            const regaloDisponible = semanasSeguidas >= 4;

            // 3. LÓGICA DE SELLOS (Wallet)
            const semanaSelloActual = getWeekString(new Date());
            let sellos = cliente.sellos || 0;
            let sellosSemestrales = cliente.sellosSemestrales || 0; 
            let tarjetasCompletadas = cliente.tarjetasCompletadas || 0;
            let premioDisponibleWallet = cliente.premioDisponible || false;
            let ultimaSemanaSello = cliente.ultimaSemanaSello || '';

            // Solo damos sello si es una semana DIFERENTE a la última registrada
            if (ultimaSemanaSello !== semanaSelloActual) {
                // Si ya tenía 8 y premio disponible, asumimos que este pedido es el canje o el inicio de una nueva tarjeta
                if (sellos >= 8) {
                    sellos = 1; // Reinicia la tarjeta
                    premioDisponibleWallet = false; // Se consume el premio anterior
                    tarjetasCompletadas += 1;
                } else {
                    sellos += 1; // Aumenta sello
                }

                sellosSemestrales += 1; // Acumulador histórico (para niveles)

                // Si llega a 8 exactos, activamos el premio
                if (sellos === 8) {
                    premioDisponibleWallet = true;
                }

                ultimaSemanaSello = semanaSelloActual;
                console.log(`✅ Sello otorgado. Tarjeta actual: ${sellos}/8.`);
            } else {
                console.log(`⏳ Mismo pedido en semana ${semanaSelloActual}. No se otorga sello.`);
            }

            // Guardar cambios en Cliente
            await cliente.updateOne({
                $set: {
                    totalGastado,
                    totalPedidos,
                    puntos,
                    semanasSeguidas,
                    regaloDisponible,
                    ultimaSemanaRegistrada: semanaActualRacha,
                    // Wallet fields
                    sellos,
                    sellosSemestrales,
                    premioDisponible: premioDisponibleWallet,
                    ultimaSemanaSello,
                    tarjetasCompletadas
                }
            });

            // ---------------------------------------------
            // 🚀 AUTOMATIZACIÓN DE WALLETS (EL TRIGGER)
            // ---------------------------------------------
            
            // 1. Notificar a Apple (Ya lo tenías)
            notifyPassUpdate(cliente._id).catch(err => console.error("❌ Error push apple:", err));

            // 2. Notificar a Google (NUEVO) — await para capturar resultado
            if (cliente.hasWallet && (cliente.walletPlatform === 'google' || cliente.walletPlatform === 'both')) {
                console.log(`🤖 Trigger: Actualizando Google Wallet para ${cliente.nombre}...`);
                try {
                    const ok = await notifyGoogleWalletUpdate(cliente._id);
                    if (!ok) console.warn(`⚠️ notifyGoogleWalletUpdate devolvió false para cliente ${cliente._id}`);
                } catch (err) {
                    console.error("❌ Error push google:", err);
                }
            }
            // ---------------------------------------------

            responsePayload.walletLinks = {
                apple: `${BASE_URL}/api/wallet/download/apple/${cliente._id}`,
                google: `${BASE_URL}/api/wallet/google/${cliente._id}`
            };
        }

        res.status(200).json(responsePayload);

    } catch (err) {
        console.error("❌ Error al crear pedido:", err);
        if (!pedidoGuardado) await inventario.devolver(stockReservado).catch((e) => console.error('⚠️ No se devolvió el inventario:', e.message));
        res.status(500).json(err);
    }
});

// ==========================================
// 📧 CONFIRMACIÓN DE PEDIDO POR CORREO
// Se llama UNA vez por orden (después de guardar todos los pedidos).
// Envía la confirmación al cliente (si tiene email) + copia a pedidos@freshmarket.mx.
// ==========================================
router.post('/confirmacion', async (req, res) => {
    try {
        const { telefono, nombre, refId, fecha, total, pedidos = [], email } = req.body;

        // Resolver el email: el que venga en el body, o el del cliente (match por sufijo de teléfono)
        let emailCliente = (email || '').trim();
        let nombreCliente = nombre;
        if (!emailCliente && telefono) {
            const cliente = await Clientes.findOne({ telefono: { $regex: telefono + '$' } });
            if (cliente) {
                emailCliente = (cliente.email || '').trim();
                if (!nombreCliente) nombreCliente = cliente.nombre;
            }
        }

        // Fire-and-forget: nunca bloquea la respuesta ni el flujo del cliente
        sendOrderConfirmationEmail({ email: emailCliente, nombre: nombreCliente, refId, fecha, total, pedidos })
            .catch(err => console.error('Error enviando confirmación de pedido:', err));

        res.status(200).json({ ok: true, tieneEmail: !!emailCliente });
    } catch (err) {
        console.error("❌ Error en /confirmacion:", err);
        res.status(500).json({ ok: false });
    }
});

// ==========================================
// RUTAS CRUD ESTÁNDAR
// ==========================================

// EDITAR PEDIDO
const CAMPOS_HISTORIAL = ['cliente', 'direccion', 'telefono', 'fecha', 'despensa', 'despensaQuantity', 'total', 'envio', 'nota', 'regalo', 'regaloPromo', 'reposicion', 'gpsLink'];
const textoCampo = (v) => (v == null ? '' : String(v)).slice(0, 300);

router.put('/:id', async (req, res) => {
    try {
        const antes = await Pedido.findById(req.params.id).lean();
        if (!antes) return res.status(404).json('Pedido no encontrado');
        const cambios = [];
        for (const campo of CAMPOS_HISTORIAL) {
            if (!(campo in req.body)) continue;
            if (textoCampo(antes[campo]).trim() !== textoCampo(req.body[campo]).trim()) {
                cambios.push({ campo, antes: textoCampo(antes[campo]), despues: textoCampo(req.body[campo]) });
            }
        }
        for (const campo of ['newProducts', 'deletedProducts']) {
            if (Array.isArray(req.body[campo]) && req.body[campo].length !== (antes[campo] || []).length) {
                cambios.push({ campo, antes: `${(antes[campo] || []).length} productos`, despues: `${req.body[campo].length} productos` });
            }
        }
        const { historial, _id, createdAt, updatedAt, stockReservado: _sr, ...set } = req.body;   // el historial y el inventario no se tocan desde fuera
        // Si cambian los productos, el inventario sigue al pedido: aparta lo que
        // se agregó y devuelve lo que se quitó.
        if (Array.isArray(req.body.newProducts)) {
            try {
                set.stockReservado = await inventario.ajustarPedido(antes.stockReservado || [], req.body.newProducts);
            } catch (e) {
                if (e instanceof inventario.SinStockError) return res.status(409).json({ error: 'sin_stock', mensaje: e.message, productId: e.productId, variante: e.variante, quedan: e.quedan });
                throw e;
            }
        }
        const update = { $set: set };
        if (cambios.length) {
            const por = (req.admin && (req.admin.nombre || req.admin.usuario)) || 'sin sesión';
            update.$push = { historial: { $each: [{ at: new Date(), por, cambios }], $slice: -30 } };
            console.log(`✏️ Pedido ${req.params.id} editado por ${por}: ${cambios.map((c) => c.campo).join(', ')}`);
        }
        const updatedPedido = await Pedido.findByIdAndUpdate(req.params.id, update, { new: true });
        res.status(200).json(updatedPedido);
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

// ELIMINAR PEDIDO (Reversión de puntos/sellos)
router.delete('/:id', async (req, res) => {
    try {
        const pedido = await Pedido.findById(req.params.id);
        if (!pedido) return res.status(404).json('Pedido no encontrado');

        const cliente = await Clientes.findOne({ telefono: pedido.telefono });

        if (cliente) {
            // Revertir Puntos (1.2%)
            const puntosGanados = Math.round((pedido.total - (pedido.puntosUsados || 0)) * 0.012); 
            const puntosDevueltos = pedido.puntosUsados || 0;
            const nuevosPuntos = (cliente.puntos || 0) - puntosGanados + puntosDevueltos;
            const puntosFinal = nuevosPuntos >= 0 ? nuevosPuntos : 0;

            // Revertir Sellos (Aproximación simple: resta 1)
            const nuevosSellos = (cliente.sellos || 0) - 1;
            const sellosFinal = nuevosSellos >= 0 ? nuevosSellos : 0;
            const nuevosSemestrales = (cliente.sellosSemestrales || 0) - 1;

            await cliente.updateOne({
                $set: {
                    puntos: puntosFinal,
                    sellos: sellosFinal,
                    sellosSemestrales: nuevosSemestrales >= 0 ? nuevosSemestrales : 0,
                    totalGastado: (cliente.totalGastado || 0) - pedido.total,
                    totalPedidos: (cliente.totalPedidos || 0) - 1
                }
            });
            
            // Notificar reversión a Apple
            notifyPassUpdate(cliente._id).catch(err => console.error("❌ Error push apple delete:", err));

            // Notificar reversión a Google (NUEVO) — await para capturar resultado
            if (cliente.hasWallet && (cliente.walletPlatform === 'google' || cliente.walletPlatform === 'both')) {
                console.log(`🤖 Trigger Delete: Actualizando Google Wallet para ${cliente.nombre}...`);
                try {
                    const ok = await notifyGoogleWalletUpdate(cliente._id);
                    if (!ok) console.warn(`⚠️ notifyGoogleWalletUpdate (delete) devolvió false para cliente ${cliente._id}`);
                } catch (err) {
                    console.error("❌ Error push google delete:", err);
                }
            }
        }

        // Las piezas apartadas regresan al inventario.
        await inventario.devolver(pedido.stockReservado || []).catch((e) => console.error('⚠️ Inventario al borrar pedido:', e.message));

        // Vecino Fresh: si era el primer pedido de un invitado se cancela la
        // invitación; si llevaba regalos por invitar, vuelven a pendientes.
        await referidos.alBorrarPedido(pedido._id).catch((e) => console.error('⚠️ Vecino Fresh al borrar pedido:', e.message));

        await Pedido.findByIdAndDelete(req.params.id);
        res.status(200).json('Pedido eliminado.');
    } catch (err) {
        res.status(500).json({ error: 'Error interno al eliminar pedido' });
    }
});

// OBTENER UN PEDIDO POR ID
router.get('/find/:id', async (req, res) => {
    try {
        const pedido = await Pedido.findById(req.params.id);
        res.status(200).json(pedido);
    } catch (err) {
        res.status(500).json(err);
    }
});

// OBTENER PEDIDOS POR CLIENTE
// Sin ?page  -> array completo (comportamiento legacy, lo usan BuenoPedidos/PedidosNuevo/tienda).
// Con ?page  -> paginado { data, total, hasMore }, emparejando por últimos 10 dígitos del teléfono.
router.get('/cliente/:telefono', async (req, res) => {
    try {
        const { page, limit } = req.query;

        if (!page) {
            const pedidos = await Pedido.find({ telefono: req.params.telefono }).sort({ createdAt: -1 });
            return res.status(200).json(pedidos);
        }

        const tel10 = String(req.params.telefono).replace(/\D/g, '').slice(-10);
        const query = tel10.length === 10
            ? { telefono: { $regex: tel10 + '$' } }
            : { telefono: req.params.telefono };
        const lim = Math.min(parseInt(limit) || 5, 50);
        const pg = Math.max(parseInt(page) || 1, 1);

        const total = await Pedido.countDocuments(query);
        const data = await Pedido.find(query)
            .sort({ createdAt: -1 })
            .skip((pg - 1) * lim)
            .limit(lim);

        res.status(200).json({ data, total, hasMore: pg * lim < total });
    } catch (err) {
        res.status(500).json({ error: 'Error al obtener los pedidos.' });
    }
});

// ==========================================
// 🚀 RUTAS DE BÚSQUEDA Y FILTRADO (SOLUCIÓN PDF)
// ==========================================

// GET /api/pedidos (TODOS o FILTRADOS POR FECHA)
router.get('/', async (req, res) => {
    try {
        const { fecha, limit } = req.query;
        let query = {};
        let options = { sort: { createdAt: -1 } };

        // 1. Si hay límite, lo aplicamos
        if (limit) {
            options.limit = parseInt(limit);
        }

        // 2. Si hay FECHA (para el PDF), filtramos aquí en el servidor
        if (fecha) {
            query.fecha = { $regex: fecha.trim(), $options: 'i' };
            delete options.limit; 
        }

        const pedidos = await Pedido.find(query, null, options);
        res.status(200).json(pedidos);

    } catch (err) {
        console.error("Error al obtener pedidos:", err);
        res.status(500).json({ error: 'Error interno del servidor.' });
    }
});

// OBTENER PEDIDOS DE ESTA SEMANA
router.get('/semana', async (req, res) => {
    try {
        const today = new Date();
        const monday = new Date(today.setDate(today.getDate() - today.getDay() + 1));
        monday.setHours(0, 0, 0, 0);
        const sunday = new Date(today.setDate(today.getDate() - today.getDay() + 7));
        sunday.setHours(23, 59, 59, 999);
        const pedidosThisWeek = await Pedido.find({ createdAt: { $gte: monday, $lte: sunday } }).sort({ createdAt: -1 });
        res.json(pedidosThisWeek);
    } catch (err) {
        res.status(500).json(err);
    }
});

// OBTENER PEDIDOS DE LA SEMANA PASADA
router.get('/semanaPasada', async (req, res) => {
    try {
        const today = new Date();
        const mondayThisWeek = new Date(today.setDate(today.getDate() - today.getDay() + 1));
        const lastSunday = new Date(mondayThisWeek);
        lastSunday.setDate(lastSunday.getDate() - 1);
        lastSunday.setHours(23, 59, 59, 999);
        const lastMonday = new Date(mondayThisWeek);
        lastMonday.setDate(lastMonday.getDate() - 7);
        lastMonday.setHours(0, 0, 0, 0);
        const pedidosLastWeek = await Pedido.find({ createdAt: { $gte: lastMonday, $lte: lastSunday } }).sort({ createdAt: -1 });
        res.json(pedidosLastWeek);
    } catch (err) {
        res.status(500).json(err);
    }
});

// RUTA DE BÚSQUEDA ESPECÍFICA (LEGACY O ALIAS)
router.get('/buscar-fecha', async (req, res) => {
    try {
        const fechaBusqueda = req.query.fecha;
        if (!fechaBusqueda) return res.status(400).json([]);
        
        const pedidos = await Pedido.find({ 
            fecha: { $regex: fechaBusqueda, $options: 'i' } 
        }).sort({ cliente: 1 }).lean();

        // El correo vive en la ficha del cliente: se añade para el buscador de /pedidos.
        const tels = [...new Set(pedidos.map((p) => String(p.telefono || '').replace(/\D/g, '').slice(-10)).filter((t) => t.length === 10))];
        const fichas = tels.length
            ? await Clientes.find({ telefono: { $in: tels } }).select('telefono email').lean()
            : [];
        const emailDe = new Map(fichas.map((c) => [String(c.telefono).slice(-10), c.email || '']));
        for (const p of pedidos) p.emailCliente = emailDe.get(String(p.telefono || '').replace(/\D/g, '').slice(-10)) || '';

        res.json(pedidos);
    } catch (err) {
        console.error("Error buscando por fecha:", err);
        res.status(500).json({ error: 'Error al buscar pedidos' });
    }
});

module.exports = router;
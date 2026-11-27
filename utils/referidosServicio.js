/**
 * Vecino Fresh: la parte que lee y escribe en la base. Las reglas están en
 * utils/referidos.js (puras, con pruebas).
 *
 * Regla de oro: un error de aquí NUNCA impide que se guarde un pedido. Si algo
 * falla, el pedido se guarda sin regalos de referidos, se registra y se avisa al
 * equipo por Telegram.
 */

const mongoose = require('mongoose');
const Referido = require('../models/Referido');
const Pedido = require('../models/Pedidos');
const Clientes = require('../models/Clientes');
const Config = require('../models/Config');
const tg = require('./telegram');
const { esStaging } = require('./entorno');
const R = require('./referidos');
const { normalizarTelefono, clasificarDocumento } = require('./metricas');

const CLAVE_CONFIG = 'vecinoFresh';

// ---------------------------------------------------------------------------
// Configuración (un JSON en Config, como las encuestas guardan sus ajustes)
// ---------------------------------------------------------------------------
// Se guarda en memoria unos segundos: se lee en cada validación. Guardar desde
// el panel la renueva al instante (hay una sola instancia del backend).
const CACHE_MS = 10 * 1000;
let cache = null;
async function leerConfig() {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.cfg;
    const c = await Config.findOne({ key: CLAVE_CONFIG }).lean();
    let raw = {};
    try { raw = c ? JSON.parse(c.value) : {}; } catch (_) { raw = {}; }
    cache = { cfg: R.normalizarConfig(raw), at: Date.now() };
    return cache.cfg;
}
async function guardarConfig(datos) {
    cache = null;
    const cfg = R.normalizarConfig({ ...(await leerConfig()), ...datos });
    if (cfg.fechaInicio > cfg.fechaFin) throw new Error('La fecha de inicio es posterior a la de fin');
    await Config.updateOne({ key: CLAVE_CONFIG }, { $set: { value: JSON.stringify(cfg), updatedAt: new Date() } }, { upsert: true });
    cache = { cfg, at: Date.now() };
    return cfg;
}

// ---------------------------------------------------------------------------
// Búsquedas por teléfono
// ---------------------------------------------------------------------------
// En la BD conviven "7711234567", "+52 771 123 4567" y "771-123-4567": el regex
// admite cualquier cosa que no sea dígito entre los 10 dígitos.
const regexTel = (t10) => new RegExp(`${t10.split('').join('\\D*')}\\D*$`);

const CAMPOS_FICHA = 'nombre telefono telefonoSecundario direccion gpsLink misDirecciones.direccion misDirecciones.gpsLink createdAt';

/** Fichas cuyo teléfono principal o secundario es ese número. */
async function fichasPorTelefono(t10) {
    if (!t10) return [];
    const re = regexTel(t10);
    const fichas = await Clientes.find({ $or: [{ telefono: re }, { telefonoSecundario: re }] }, CAMPOS_FICHA).lean();
    // El regex es generoso; se confirma con la normalización de siempre.
    return fichas.filter((f) => R.telefonosDe(f).includes(t10));
}

/** Documentos de pedido (despensa, createdAt) de una lista de teléfonos. */
async function pedidosDeTelefonos(tels) {
    const lista = [...new Set(tels.filter(Boolean))];
    if (!lista.length) return [];
    const docs = await Pedido.find({ $or: lista.map((t) => ({ telefono: regexTel(t) })) }, { telefono: 1, despensa: 1, createdAt: 1 }).lean();
    return docs.filter((d) => lista.includes(normalizarTelefono(d.telefono)));
}

const tieneVentas = (docs) => docs.some((d) => clasificarDocumento(d.despensa) !== 'reposicion');

/**
 * Quien invita: la ficha con ese teléfono que tenga al menos una venta. Si no
 * hay ninguna, null (y no se dice nada de esa persona).
 */
async function buscarQuienInvita(telefono) {
    const t10 = normalizarTelefono(telefono);
    const fichas = await fichasPorTelefono(t10);
    for (const f of fichas.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))) {
        if (tieneVentas(await pedidosDeTelefonos(R.telefonosDe(f)))) return f;
    }
    return null;
}

/** Ficha del invitado (si existe) y sus pedidos por cualquiera de sus teléfonos. */
async function datosDelInvitado(telefono) {
    const t10 = normalizarTelefono(telefono);
    const fichas = await fichasPorTelefono(t10);
    const ficha = fichas.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))[0] || null;
    const tels = [t10, ...fichas.flatMap((f) => R.telefonosDe(f))];
    return { t10, ficha, pedidos: await pedidosDeTelefonos(tels) };
}

const yaInvitado = (t10) => Referido.exists({ invitadoTelefono: t10, vigente: true });

/** Validación sin crear nada (tienda y panel, en vivo). */
async function validar({ telefonoInvita, telefonoInvitado, total, tieneDespensa, ahora = new Date() }) {
    const cfg = await leerConfig();
    const base = { regalosDisponibles: cfg.regalosInvitado };
    if (!R.campanaVigente(cfg, ahora)) return { aplica: false, activa: false, nombreInvita: '', motivo: 'La campaña no está activa', ...base };
    const t10 = normalizarTelefono(telefonoInvitado);
    const [invita, inv, ya] = await Promise.all([buscarQuienInvita(telefonoInvita), datosDelInvitado(telefonoInvitado), t10 ? yaInvitado(t10) : false]);
    if (!invita) return { aplica: false, activa: true, nombreInvita: '', motivo: 'No encontramos a nadie con ese número', ...base };
    const pedido = total != null || tieneDespensa != null ? { total: Number(total) || 0, tieneDespensa: tieneDespensa === true } : null;
    const r = R.evaluarInvitacion({
        cfg, ahora, invita, telefonoInvitado, invitado: inv.ficha, ventasInvitado: inv.pedidos,
        yaInvitado: Boolean(ya), pedido,
    });
    return { aplica: r.aplica, activa: true, nombreInvita: R.primerNombre(invita.nombre), motivo: r.motivo, ...base };
}

// ---------------------------------------------------------------------------
// Regalos pendientes de quien invita
// ---------------------------------------------------------------------------
/** Marca como vencidos los pendientes que ya pasaron su fecha (se llama al vuelo). */
const marcarVencidos = (filtro = {}) => Referido.updateMany(
    { ...filtro, 'regaloInvita.estado': 'pendiente', 'regaloInvita.venceAt': { $lte: new Date() } },
    { $set: { 'regaloInvita.estado': 'vencido' } },
);

/**
 * Pendientes vigentes de un cliente (por id de ficha o por cualquiera de sus
 * teléfonos). Una sola consulta: corre en cada pedido. Los vencidos se filtran
 * por fecha aquí y se marcan como tales al consultarlos desde el panel.
 */
async function pendientesDe({ clienteIds = [], telefonos = [] }) {
    const or = [];
    if (clienteIds.length) or.push({ invitaClienteId: { $in: clienteIds } });
    const tels = telefonos.map(normalizarTelefono).filter(Boolean);
    if (tels.length) or.push({ invitaTelefono: { $in: tels } });
    if (!or.length) return [];
    return Referido.find({ $or: or, 'regaloInvita.estado': 'pendiente', 'regaloInvita.venceAt': { $gt: new Date() } }).sort({ createdAt: 1 }).lean();
}

/** Para la tienda y el panel al capturar: cuántos regalos tiene por canjear y qué opciones. */
async function pendientesPorTelefono(telefono) {
    const t10 = normalizarTelefono(telefono);
    if (!t10) return { cantidad: 0, opciones: [] };
    const fichas = await fichasPorTelefono(t10);
    const lista = await pendientesDe({ clienteIds: fichas.map((f) => f._id), telefonos: [t10, ...fichas.flatMap(R.telefonosDe)] });
    if (!lista.length) return { cantidad: 0, opciones: [] };
    return { cantidad: lista.length, opciones: (await leerConfig()).regalosInvita };
}

// ---------------------------------------------------------------------------
// Al crear un pedido
// ---------------------------------------------------------------------------
/**
 * Prepara lo que este pedido lleva de referidos, sin escribir nada.
 * @returns null si no hay nada que hacer; si no, { textos, invitacion, aplicar, noAplica }
 *   - invitacion: datos del Referido a crear (el invitado es quien pide)
 *   - aplicar: regalos pendientes de quien pide (él invitó a otros)
 */
async function prepararParaPedido({ body, cliente, telefono, ahora = new Date() }) {
    if (/^reposicion$/i.test(String(body.despensa || '').trim())) return null;
    const telInvita = normalizarTelefono(body.telefonoInvita);
    // Lo común: sin invitación y sin regalos pendientes. Una sola consulta y fuera.
    const pendientes = cliente ? await pendientesDe({ clienteIds: [cliente._id], telefonos: R.telefonosDe(cliente) }) : [];
    if (!telInvita && !pendientes.length) return null;

    const cfg = await leerConfig();
    const plan = { textos: [], invitacion: null, aplicar: [], noAplica: null, cfg };

    // 1) ¿Quien pide trae una invitación?
    if (telInvita && R.campanaVigente(cfg, ahora)) {
        const t10 = normalizarTelefono(telefono);
        const [invita, inv, ya] = await Promise.all([buscarQuienInvita(telInvita), datosDelInvitado(telefono), t10 ? yaInvitado(t10) : false]);
        const r = R.evaluarInvitacion({
            cfg, ahora, invita, telefonoInvitado: telefono,
            invitado: inv.ficha || cliente, ventasInvitado: inv.pedidos,
            yaInvitado: Boolean(ya),
            pedido: { despensa: body.despensa, total: body.total, envio: body.envio },
            direccionPedido: body.direccion,
        });
        if (!r.aplica) {
            plan.noAplica = r.motivo;
        } else {
            const nombreInvita = R.primerNombre(invita.nombre);
            const regalo = R.elegirOpcion(body.regaloElegido, cfg.regalosInvitado);
            const semana = await Referido.countDocuments({
                invitaClienteId: invita._id,
                estado: 'activo',
                createdAt: { $gte: R.inicioSemanaTope(ahora) },
            });
            const excede = R.excedeTope(semana, cfg.topeSemanal);
            plan.invitacion = {
                invitaClienteId: invita._id,
                invitaTelefono: normalizarTelefono(invita.telefono) || telInvita,
                invitaNombre: nombreInvita,
                invitadoTelefono: inv.t10,
                invitadoClienteId: (inv.ficha || cliente || {})._id || null,
                invitadoNombre: R.primerNombre(body.cliente || (cliente && cliente.nombre)),
                canal: body.via === 'web' ? 'web' : 'panel',
                regaloInvitado: regalo,
                regaloInvita: { estado: excede ? 'excede_tope' : 'pendiente', venceAt: R.venceEn(ahora, cfg.diasVencimiento) },
                estado: excede ? 'excede_tope' : 'activo',
                vigente: true,
                motivo: excede ? `Tope de ${cfg.topeSemanal} por semana` : '',
            };
            plan.textos.push(R.textoRegaloInvitado(regalo, nombreInvita));
        }
    }

    // 2) ¿Quien pide tiene regalos por haber invitado? (aunque la campaña ya terminó)
    plan.aplicar = R.asignarRegalosInvita(pendientes, body.regalosInvitaElegidos, cfg.regalosInvita, ahora);
    for (const a of plan.aplicar) plan.textos.push(R.textoRegaloInvita(a.elegido, a.invitadoNombre));

    return plan.invitacion || plan.aplicar.length || plan.noAplica ? plan : null;
}

/**
 * Guarda el pedido con lo de referidos en UNA transacción: o queda todo (pedido
 * con su regalo, Referido y regalos marcados como aplicados) o no queda nada de
 * referidos. Si la transacción falla, el pedido se guarda igual, sin regalos de
 * referidos, y se avisa al equipo.
 *
 * @param crearPedido (textosExtra[]) => documento Pedido nuevo (sin guardar)
 */
async function guardarPedido(plan, crearPedido) {
    if (!plan || (!plan.invitacion && !plan.aplicar.length)) {
        const p = crearPedido([]);
        return { pedido: await p.save(), resultado: plan && plan.noAplica ? { noAplica: plan.noAplica } : null };
    }
    const pedido = crearPedido(plan.textos);
    const ahora = new Date();
    try {
        await mongoose.connection.transaction(async (session) => {
            await pedido.save({ session });
            if (plan.invitacion) await Referido.create([{ ...plan.invitacion, pedidoId: pedido._id }], { session });
            for (const a of plan.aplicar) {
                const r = await Referido.updateOne(
                    { _id: a.id, 'regaloInvita.estado': 'pendiente', 'regaloInvita.venceAt': { $gt: ahora } },
                    { $set: { 'regaloInvita.estado': 'aplicado', 'regaloInvita.elegido': a.elegido, 'regaloInvita.aplicadoAt': ahora, 'regaloInvita.aplicadoEnPedidoId': pedido._id } },
                    { session },
                );
                if (r.modifiedCount !== 1) throw Object.assign(new Error('El regalo ya se aplicó en otro pedido'), { esperado: true });
            }
        });
        return {
            pedido,
            resultado: {
                invitado: plan.invitacion ? { regalo: plan.invitacion.regaloInvitado, nombreInvita: plan.invitacion.invitaNombre, excedeTope: plan.invitacion.estado === 'excede_tope' } : null,
                aplicados: plan.aplicar.map((a) => a.elegido),
            },
        };
    } catch (e) {
        const repetido = e && (e.code === 11000 || e.esperado);
        console.error(`⚠️ Vecino Fresh: el pedido se guarda sin regalos de referidos (${e.message})`);
        if (!repetido) avisarError('No se pudieron aplicar los regalos de Vecino Fresh; el pedido se guardó sin ellos', e).catch(() => {});
        const p = crearPedido([]);
        p._id = pedido._id; // la transacción se deshizo: el id sigue libre
        return { pedido: await p.save(), resultado: { noAplica: repetido ? 'Ya usó una invitación' : 'Error al aplicar el regalo' } };
    }
}

/** Avisos por Telegram después de guardar (nunca bloquean). */
async function avisarDespues(plan, pedido, resultado) {
    if (!plan || !resultado) return;
    const E = tg.escaparHTML;
    if (resultado.invitado) {
        const i = plan.invitacion;
        await mandarAlEquipo([
            `🎁 <b>Nuevo vecino: ${E(i.invitadoNombre || pedido.cliente || '')}</b> invitado por <b>${E(i.invitaNombre)}</b>`,
            `📦 Pedido para el ${E(pedido.fecha || '')} · lleva ${E(i.regaloInvitado)}`,
            i.estado === 'excede_tope'
                ? `⚠️ ${E(i.invitaNombre)} ya llegó al tope de ${plan.cfg.topeSemanal} por semana: esta vez no gana regalo`
                : `🕓 ${E(i.invitaNombre)} gana su regalo en su siguiente pedido`,
        ].join('\n'));
    }
    if (resultado.aplicados && resultado.aplicados.length) {
        await mandarAlEquipo(`🎁 Regalo por invitar en el pedido de ${E(pedido.cliente || '')} (${E(pedido.fecha || '')}): ${E(resultado.aplicados.join(', '))}`, true);
    }
}

// ---------------------------------------------------------------------------
// Al borrar un pedido
// ---------------------------------------------------------------------------
async function alBorrarPedido(pedidoId) {
    const ahora = new Date();
    // a) Era el primer pedido de un invitado: se cancela la invitación.
    const comoInvitado = await Referido.find({ pedidoId, vigente: true }).lean();
    for (const ref of comoInvitado) await Referido.updateOne({ _id: ref._id }, { $set: R.alCancelarInvitacion(ref) });
    // b) Llevaba regalos de quien invita: vuelven a pendientes (o vencidos).
    const comoRegalo = await Referido.find({ 'regaloInvita.aplicadoEnPedidoId': pedidoId }).lean();
    for (const ref of comoRegalo) await Referido.updateOne({ _id: ref._id }, { $set: R.alBorrarPedidoConRegalo(ref, ahora) });
    if (comoInvitado.length || comoRegalo.length) console.log(`🧹 Vecino Fresh: pedido ${pedidoId} borrado → ${comoInvitado.length} invitación(es) cancelada(s), ${comoRegalo.length} regalo(s) devuelto(s)`);
}

// ---------------------------------------------------------------------------
// Consultas para el panel y el perfil de la tienda
// ---------------------------------------------------------------------------
const resumenRef = (r, ahora) => ({
    id: r._id,
    invitadoNombre: r.invitadoNombre,
    invitaNombre: r.invitaNombre,
    fecha: r.createdAt,
    estado: r.estado,
    regaloInvitado: r.regaloInvitado,
    regaloInvita: { estado: R.estadoVisible(r, ahora), elegido: r.regaloInvita.elegido, venceAt: r.regaloInvita.venceAt, aplicadoAt: r.regaloInvita.aplicadoAt },
});

/** Invitados y regalos de un cliente (por id de ficha), y quién lo invitó a él. */
async function deCliente(clienteId) {
    const ahora = new Date();
    await marcarVencidos({ invitaClienteId: clienteId });
    const [invito, loInvito] = await Promise.all([
        Referido.find({ invitaClienteId: clienteId }).sort({ createdAt: -1 }).lean(),
        Referido.findOne({ invitadoClienteId: clienteId, vigente: true }).lean(),
    ]);
    return {
        invitados: invito.map((r) => resumenRef(r, ahora)),
        pendientes: invito.filter((r) => R.estadoVisible(r, ahora) === 'pendiente').length,
        invitadoPor: loInvito ? { nombre: loInvito.invitaNombre, fecha: loInvito.createdAt, regalo: loInvito.regaloInvitado } : null,
    };
}

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------
const destinosEquipo = () => {
    const g = String(process.env.TELEGRAM_GRUPO_EQUIPO || '').trim();
    return g ? [g] : String(process.env.TELEGRAM_ADMIN_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
};
async function mandarAlEquipo(texto, silencioso = false) {
    // En staging no se escribe al grupo del equipo: se deja en el log.
    if (esStaging()) { console.log(`[staging] Telegram Vecino Fresh: ${texto.replace(/<[^>]+>/g, '')}`); return; }
    if (!tg.hayToken()) return;
    for (const d of destinosEquipo()) {
        const r = await tg.enviarMensaje({ chatId: d, texto, disableNotification: silencioso });
        if (!r.ok) console.log(`Vecino Fresh: no pude avisar a ${d}: ${r.desc || r.tipo}`);
    }
}
const avisarError = (que, e) => mandarAlEquipo(`⚠️ <b>Vecino Fresh</b>: ${tg.escaparHTML(que)}\n<code>${tg.escaparHTML(String(e && e.message || e).slice(0, 300))}</code>`);

module.exports = {
    leerConfig, guardarConfig, validar, pendientesPorTelefono, prepararParaPedido, guardarPedido,
    avisarDespues, alBorrarPedido, deCliente, avisarError, marcarVencidos, buscarQuienInvita,
    _pruebas: { regexTel },
};

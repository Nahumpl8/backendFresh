/**
 * Vecino Fresh (referidos): lógica PURA, sin base de datos, para poder probarla.
 * La parte que lee y escribe está en utils/referidosServicio.js.
 *
 * Reglas:
 *   - El "código" es el celular de quien invita (cualquiera de los dos de su ficha).
 *   - El invitado aplica si no tiene ventas en los últimos `diasInactividad` días
 *     (reposiciones no cuentan), nunca fue invitado con éxito, no es quien invita,
 *     no comparte dirección ni gpsLink con quien invita, y su pedido lleva una
 *     despensa o es un "Pedido" de `minimoPedido` o más (sin contar el envío).
 *   - El invitado elige su regalo y va en ese mismo pedido. El de quien invita
 *     queda pendiente, vence a los `diasVencimiento` días y se aplica (todos los
 *     que tenga) en su siguiente pedido; si no eligió, va la primera opción.
 *   - Tope: `topeSemanal` regalos por semana (lunes a domingo, hora de México)
 *     para quien invita. Desde el siguiente, el invitado sí recibe y quien
 *     invita no (queda "excede_tope").
 */

const { normalizarTelefono, clasificarDocumento, inicioSemanaMX, civilMX } = require('./metricas');
const { normalize } = require('./envioZonas');

const dos = (n) => String(n).padStart(2, '0');
/** 'AAAA-MM-DD' del día civil en México de un instante. */
const diaMX = (date) => { const c = civilMX(date); return `${c.y}-${dos(c.m)}-${dos(c.d)}`; };
/** Días de calendario (hora de México) entre dos instantes. */
function diasEntre(desde, hasta) {
    const a = diaMX(desde).split('-').map(Number);
    const b = diaMX(hasta).split('-').map(Number);
    return Math.max(0, Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000));
}

const CONFIG_DEFAULT = Object.freeze({
    activa: false,
    fechaInicio: '2026-11-27',
    fechaFin: '2026-12-31',
    regalosInvitado: ['1 penca de plátano', '1 kg de aguacate'],
    regalosInvita: ['500 g de milanesa de cerdo empanizada', '1/2 pechuga de pollo aplanada'],
    minimoPedido: 320,
    diasInactividad: 180,
    topeSemanal: 5,
    diasVencimiento: 30,
});

const DIA = 86400000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const lista = (v, def) => {
    const l = (Array.isArray(v) ? v : []).map((s) => String(s || '').trim().slice(0, 80)).filter(Boolean);
    return l.length ? [...new Set(l)] : [...def];
};
const entero = (v, def, min, max) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : def;
};

/** Config guardada (JSON en Config) + valores por defecto, validada. */
function normalizarConfig(raw = {}) {
    const d = CONFIG_DEFAULT;
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        activa: r.activa === true,
        fechaInicio: ISO.test(r.fechaInicio) ? r.fechaInicio : d.fechaInicio,
        fechaFin: ISO.test(r.fechaFin) ? r.fechaFin : d.fechaFin,
        regalosInvitado: lista(r.regalosInvitado, d.regalosInvitado),
        regalosInvita: lista(r.regalosInvita, d.regalosInvita),
        minimoPedido: entero(r.minimoPedido, d.minimoPedido, 0, 100000),
        diasInactividad: entero(r.diasInactividad, d.diasInactividad, 1, 3650),
        topeSemanal: entero(r.topeSemanal, d.topeSemanal, 0, 1000),
        diasVencimiento: entero(r.diasVencimiento, d.diasVencimiento, 1, 365),
    };
}

/** ¿Se pueden ganar invitaciones ahora? (los regalos ya ganados se canjean aunque no) */
function campanaVigente(cfg, ahora = new Date()) {
    if (!cfg || !cfg.activa) return false;
    const hoy = diaMX(ahora);
    return hoy >= cfg.fechaInicio && hoy <= cfg.fechaFin;
}

/** "Ana María López - Tizayuca" -> "Ana". Nunca más que eso de quien invita. */
function primerNombre(nombre) {
    const p = String(nombre || '').split(' - ')[0].trim().split(/\s+/)[0] || '';
    return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
}

/** Teléfonos normalizados de una ficha (principal y secundario), sin repetir. */
function telefonosDe(ficha) {
    if (!ficha) return [];
    return [...new Set([normalizarTelefono(ficha.telefono), normalizarTelefono(ficha.telefonoSecundario)].filter(Boolean))];
}

/** Días desde la última venta (reposiciones no cuentan); null si nunca compró. */
function diasDesdeUltimaVenta(pedidos, ahora = new Date()) {
    let ultima = null;
    for (const p of pedidos || []) {
        if (clasificarDocumento(p.despensa) === 'reposicion') continue;
        const c = new Date(p.createdAt);
        if (isNaN(c)) continue;
        if (!ultima || c > ultima) ultima = c;
    }
    return ultima ? diasEntre(ultima, ahora) : null;
}

const textoDias = (d) => (d === 0 ? 'Ya pidió hoy' : d === 1 ? 'Ya pidió ayer' : `Ya pidió hace ${d} días`);

/** Direcciones y gpsLinks de una ficha, normalizados, para comparar. */
function lugaresDe(ficha) {
    if (!ficha) return { direcciones: new Set(), gps: new Set() };
    const dirs = [ficha.direccion, ...(ficha.misDirecciones || []).map((d) => d && d.direccion)];
    const gps = [ficha.gpsLink, ...(ficha.misDirecciones || []).map((d) => d && d.gpsLink)];
    const limpiar = (xs) => new Set(xs.map((x) => normalize(x)).filter((x) => x.length >= 8));
    return { direcciones: limpiar(dirs), gps: limpiar(gps) };
}

/** ¿El pedido cumple el mínimo? Despensa: sí. "Pedido": total sin envío >= mínimo. */
function cumpleMinimo(pedido, minimo) {
    if (!pedido) return true;
    if (pedido.tieneDespensa === true) return true;
    if (pedido.despensa != null && clasificarDocumento(pedido.despensa) === 'despensa') return true;
    const total = (Number(pedido.total) || 0) - (Number(pedido.envio) || 0);
    return total >= minimo;
}

/**
 * ¿Aplica la invitación?
 * @param o.invita   ficha de quien invita con al menos una venta, o null
 * @param o.telefonoInvitado  teléfono del invitado (cualquier formato)
 * @param o.invitado ficha del invitado o null (si es nuevo de verdad)
 * @param o.ventasInvitado documentos de pedido de sus teléfonos { despensa, createdAt }
 * @param o.yaInvitado ¿ya tiene un Referido vigente?
 * @param o.pedido   { despensa, total, envio } o { tieneDespensa, total }; null = no revisar mínimo
 * @param o.direccionPedido dirección del pedido que se está creando
 * @returns { aplica, motivo }
 */
function evaluarInvitacion(o) {
    const { cfg, ahora = new Date() } = o;
    const no = (motivo) => ({ aplica: false, motivo });
    if (!campanaVigente(cfg, ahora)) return no('La campaña no está activa');
    if (!o.invita) return no('No encontramos a nadie con ese número');

    const telInvitado = normalizarTelefono(o.telefonoInvitado);
    if (!telInvitado) return no('Falta el número del cliente nuevo');
    const telsInvita = new Set(telefonosDe(o.invita));
    const telsInvitado = new Set([telInvitado, ...telefonosDe(o.invitado)]);
    if ([...telsInvitado].some((t) => telsInvita.has(t))) return no('Es tu propio número');
    if (o.invitado && o.invita._id && o.invitado._id && String(o.invitado._id) === String(o.invita._id)) return no('Es tu propio número');

    if (o.yaInvitado) return no('Ya usó una invitación');

    const dias = diasDesdeUltimaVenta(o.ventasInvitado, ahora);
    if (dias !== null && dias <= cfg.diasInactividad) return no(textoDias(dias));

    const lugar = lugaresDe(o.invita);
    const delInvitado = lugaresDe(o.invitado);
    const dirPedido = normalize(o.direccionPedido);
    if (dirPedido.length >= 8) delInvitado.direcciones.add(dirPedido);
    const choca = (a, b) => [...a].some((x) => b.has(x));
    if (choca(delInvitado.direcciones, lugar.direcciones) || choca(delInvitado.gps, lugar.gps)) return no('Misma dirección');

    if (!cumpleMinimo(o.pedido, cfg.minimoPedido)) return no(`Falta llegar a $${cfg.minimoPedido}`);
    return { aplica: true, motivo: '' };
}

/** La opción elegida si está en la lista; si no, la primera. */
const elegirOpcion = (elegido, opciones) => {
    const e = String(elegido || '').trim();
    return opciones.includes(e) ? e : opciones[0];
};

/** ¿Este nuevo referido excede el tope semanal de quien invita? */
function excedeTope(referidosSemana, tope) {
    return referidosSemana >= tope;
}

/** Lunes 00:00 (hora MX) de la semana de `ahora`: desde ahí se cuenta el tope. */
const inicioSemanaTope = (ahora = new Date()) => inicioSemanaMX(ahora);

/** El regalo pendiente ya venció. */
const vencido = (regalo, ahora = new Date()) => !!regalo && new Date(regalo.venceAt) <= ahora;

/**
 * Regalos de quien invita que entran en un pedido nuevo.
 * @param pendientes Referidos con regaloInvita.estado 'pendiente', en cualquier orden
 * @param elegidos   lista de textos elegidos, uno por regalo (puede faltar o sobrar)
 * @param opciones   cfg.regalosInvita
 * @param creadoAt   cuándo se crea el pedido: solo cuentan los regalos ganados antes
 * @returns [{ id, elegido, invitadoNombre }]
 */
function asignarRegalosInvita(pendientes, elegidos, opciones, creadoAt = new Date()) {
    const vigentes = (pendientes || [])
        .filter((r) => r.regaloInvita && r.regaloInvita.estado === 'pendiente')
        .filter((r) => !vencido(r.regaloInvita, creadoAt))
        .filter((r) => new Date(r.createdAt) < creadoAt)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    const el = Array.isArray(elegidos) ? elegidos : [];
    return vigentes.map((r, i) => ({ id: r._id, elegido: elegirOpcion(el[i], opciones), invitadoNombre: r.invitadoNombre || '' }));
}

const textoRegaloInvitado = (regalo, nombreInvita) => `${regalo} (invitado por ${nombreInvita || 'un vecino'})`;
const textoRegaloInvita = (regalo, nombreInvitado) => `${regalo} (por invitar a ${nombreInvitado || 'un vecino'})`;
const sumarTextos = (base, textos) => [base, ...textos].map((s) => String(s || '').trim()).filter(Boolean).join(', ');

/**
 * Qué hacer con un Referido cuando se borra su primer pedido (el del invitado):
 * se cancela y, si el regalo de quien invita todavía no se aplicó, también.
 */
function alCancelarInvitacion(ref) {
    const regalo = ref.regaloInvita.estado === 'aplicado' ? 'aplicado' : 'cancelado';
    return { estado: 'cancelado', vigente: false, 'regaloInvita.estado': regalo, motivo: 'Se borró el primer pedido del invitado' };
}

/** Si se borra el pedido donde se aplicó el regalo de quien invita, vuelve a pendiente (o vencido). */
function alBorrarPedidoConRegalo(ref, ahora = new Date()) {
    if (ref.estado === 'cancelado') return { 'regaloInvita.estado': 'cancelado', 'regaloInvita.elegido': '', 'regaloInvita.aplicadoAt': null, 'regaloInvita.aplicadoEnPedidoId': null };
    return {
        'regaloInvita.estado': vencido(ref.regaloInvita, ahora) ? 'vencido' : 'pendiente',
        'regaloInvita.elegido': '',
        'regaloInvita.aplicadoAt': null,
        'regaloInvita.aplicadoEnPedidoId': null,
    };
}

/** Estado que se muestra (un pendiente vencido se ve como vencido aunque no se haya marcado). */
const estadoVisible = (ref, ahora = new Date()) =>
    ref.regaloInvita.estado === 'pendiente' && vencido(ref.regaloInvita, ahora) ? 'vencido' : ref.regaloInvita.estado;

const venceEn = (desde, dias) => new Date(new Date(desde).getTime() + dias * DIA);

module.exports = {
    CONFIG_DEFAULT,
    normalizarConfig, campanaVigente, primerNombre, telefonosDe, diasDesdeUltimaVenta, lugaresDe,
    cumpleMinimo, evaluarInvitacion, elegirOpcion, excedeTope, inicioSemanaTope, vencido,
    asignarRegalosInvita, textoRegaloInvitado, textoRegaloInvita, sumarTextos,
    alCancelarInvitacion, alBorrarPedidoConRegalo, estadoVisible, venceEn,
};

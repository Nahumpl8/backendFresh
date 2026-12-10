/**
 * Medición anónima de la tienda: embudo del carrito (carritos abandonados) y
 * uso del recetario. Sin nombres ni teléfonos: cada carrito es un id al azar
 * que genera el navegador (`sid`) y se olvida al hacer el pedido o vaciarlo.
 *
 * Aquí solo van funciones puras; la base la tocan routes/tienda.js y
 * routes/pedidos.js (al guardar un pedido web marca su carrito como "pedido").
 */

const TZ = 'America/Mexico_City';

// Hasta dónde llegó el carrito. Solo avanza: volver al inicio no lo regresa.
const ETAPAS = ['carrito', 'resumen', 'checkout', 'pedido'];
const NUM_ETAPA = Object.fromEntries(ETAPAS.map((e, i) => [e, i + 1]));

// Sin movimiento en este tiempo y sin pedido = abandonado. Antes, "en curso".
const HORAS_ABANDONO = 3;

const SID = /^[A-Za-z0-9-]{8,64}$/;
const SLUG = /^[a-z0-9-]{1,70}$/;

const numero = (v, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0;
};
const slugs = (arr) => [...new Set((Array.isArray(arr) ? arr : []).filter((s) => typeof s === 'string' && SLUG.test(s)))].slice(0, 20);

/** Día de CDMX ("2026-12-09") de una fecha. */
const diaMX = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });

/** Rango [inicio, fin) en fechas reales para dos días de CDMX (México ya no cambia de horario). */
function rangoDias(desde, hasta) {
    const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    if (!ok(desde) || !ok(hasta) || desde > hasta) return null;
    const inicio = new Date(`${desde}T00:00:00-06:00`);
    const fin = new Date(new Date(`${hasta}T00:00:00-06:00`).getTime() + 864e5);
    return { inicio, fin };
}

/**
 * Valida lo que manda la tienda. Regresa null si no sirve (se ignora sin error:
 * es medición, no debe estorbarle al cliente).
 */
function limpiarEvento(body = {}) {
    const tipo = String(body.tipo || '');
    if (tipo === 'receta_vista' || tipo === 'receta_agregada') {
        const receta = String(body.receta || '');
        return SLUG.test(receta) ? { tipo, receta } : null;
    }
    if (tipo === 'carrito') {
        const sid = String(body.sid || '');
        const etapa = ETAPAS.includes(body.etapa) && body.etapa !== 'pedido' ? body.etapa : 'carrito';
        if (!SID.test(sid)) return null;
        return { tipo, sid, etapa, total: Math.round(numero(body.total, 100000)), piezas: Math.round(numero(body.piezas, 500)), recetas: slugs(body.recetas) };
    }
    return null;
}

/** Lo que el pedido web guarda para el recetario: slugs válidos y el id del carrito. */
const datosPedido = (body = {}) => ({
    recetas: slugs(body.recetas),
    sesionTienda: SID.test(String(body.sesionTienda || '')) ? String(body.sesionTienda) : '',
});

/**
 * Embudo de carritos a partir de las sesiones del periodo.
 * Un carrito que se vació (total 0) sin pedido no cuenta: el cliente lo deshizo.
 */
function resumenEmbudo(sesiones, ahora = new Date()) {
    const corte = ahora.getTime() - HORAS_ABANDONO * 3600e3;
    const r = {
        carritos: 0, resumen: 0, checkout: 0, pedidos: 0,
        enCurso: 0, abandonados: 0, montoAbandonado: 0,
        abandonoPorEtapa: { carrito: 0, resumen: 0, checkout: 0 },
        montoPorEtapa: { carrito: 0, resumen: 0, checkout: 0 },
        vaciados: 0,
    };
    for (const s of sesiones) {
        const n = s.etapaNum || NUM_ETAPA[s.etapa] || 1;
        if (n < NUM_ETAPA.pedido && !(s.total > 0)) { r.vaciados++; continue; }
        r.carritos++;
        if (n >= 2) r.resumen++;
        if (n >= 3) r.checkout++;
        if (n >= 4) { r.pedidos++; continue; }
        if (new Date(s.updatedAt).getTime() > corte) { r.enCurso++; continue; }
        const etapa = ETAPAS[n - 1];
        r.abandonados++;
        r.montoAbandonado += s.total;
        r.abandonoPorEtapa[etapa]++;
        r.montoPorEtapa[etapa] += s.total;
    }
    const cerrados = r.carritos - r.enCurso;
    r.tasaAbandono = cerrados ? Math.round((r.abandonados / cerrados) * 100) : null;
    return r;
}

/**
 * Tabla del recetario: vistas y "agregar" por día (metricas) + pedidos y
 * ventas de los pedidos que traían productos de la receta.
 */
function resumenRecetas(recetas, metricas, pedidos) {
    const filas = new Map(recetas.map((r) => [r.slug, { slug: r.slug, titulo: r.titulo, activa: r.activa, vistas: 0, agregadas: 0, pedidos: 0, ventas: 0 }]));
    const fila = (slug) => filas.get(slug) || filas.set(slug, { slug, titulo: slug, activa: false, vistas: 0, agregadas: 0, pedidos: 0, ventas: 0 }).get(slug);
    for (const m of metricas) {
        const f = fila(m.receta);
        f.vistas += m.vistas || 0;
        f.agregadas += m.agregadas || 0;
    }
    let conReceta = 0, ventasConReceta = 0;
    for (const p of pedidos) {
        const rs = slugs(p.recetas);
        if (!rs.length) continue;
        conReceta++;
        ventasConReceta += p.total || 0;
        for (const s of rs) { const f = fila(s); f.pedidos++; f.ventas += p.total || 0; }
    }
    const lista = [...filas.values()]
        .filter((f) => f.activa || f.vistas || f.pedidos)
        .sort((a, b) => b.pedidos - a.pedidos || b.agregadas - a.agregadas || b.vistas - a.vistas);
    return {
        recetas: lista,
        vistas: lista.reduce((a, f) => a + f.vistas, 0),
        agregadas: lista.reduce((a, f) => a + f.agregadas, 0),
        pedidos: conReceta,
        ventas: ventasConReceta,
    };
}

module.exports = { ETAPAS, NUM_ETAPA, HORAS_ABANDONO, diaMX, rangoDias, limpiarEvento, datosPedido, resumenEmbudo, resumenRecetas };

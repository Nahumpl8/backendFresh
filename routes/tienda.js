const router = require('express').Router();
const Receta = require('../models/Receta');
const RecetaMetrica = require('../models/RecetaMetrica');
const SesionTienda = require('../models/SesionTienda');
const Pedido = require('../models/Pedidos');
const M = require('../utils/medicionTienda');

// ---------------------------------------------------------------------------
// Límite por IP para que /evento no sirva para inflar los números. En memoria.
// ---------------------------------------------------------------------------
const VENTANA_MS = 10 * 60 * 1000;
const MAX_POR_VENTANA = 150;
const hits = new Map();
function limite(req, res, next) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const ahora = Date.now();
    const h = (hits.get(ip) || []).filter((t) => ahora - t < VENTANA_MS);
    if (h.length >= MAX_POR_VENTANA) return res.status(204).end();   // se ignora en silencio
    h.push(ahora);
    hits.set(ip, h);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => ahora - t < VENTANA_MS)) hits.delete(k);
    next();
}

// ---------------------------------------------------------------------------
// Tienda: eventos anónimos (receta abierta / agregada, cómo va el carrito)
// ---------------------------------------------------------------------------
router.post('/evento', limite, async (req, res) => {
    const ev = M.limpiarEvento(req.body);
    if (!ev) return res.status(204).end();
    try {
        if (ev.tipo === 'carrito') {
            const num = M.NUM_ETAPA[ev.etapa];
            // Un carrito que ya se volvió pedido no se toca.
            const actual = await SesionTienda.findOne({ sid: ev.sid }, { etapaNum: 1 }).lean();
            if (actual && actual.etapaNum >= M.NUM_ETAPA.pedido) return res.status(204).end();
            const set = { total: ev.total, piezas: ev.piezas, recetas: ev.recetas };
            if (!actual || num > actual.etapaNum) Object.assign(set, { etapa: ev.etapa, etapaNum: num });
            await SesionTienda.updateOne({ sid: ev.sid }, { $set: set }, { upsert: true });
        } else if (await Receta.exists({ slug: ev.receta })) {
            const campo = ev.tipo === 'receta_vista' ? 'vistas' : 'agregadas';
            await RecetaMetrica.updateOne({ receta: ev.receta, dia: M.diaMX(new Date()) }, { $inc: { [campo]: 1 } }, { upsert: true });
        }
    } catch (e) {
        if (e.code !== 11000) console.error('❌ tienda/evento:', e.message);   // 11000: dos eventos del mismo carrito a la vez
    }
    res.status(204).end();
});

// ---------------------------------------------------------------------------
// Panel: embudo de carritos y recetario en un rango de días (protegido por accesoApi)
// ---------------------------------------------------------------------------
router.get('/metricas', async (req, res) => {
    const rango = M.rangoDias(req.query.desde, req.query.hasta);
    if (!rango) return res.status(400).json({ error: 'Rango de fechas inválido' });
    try {
        const enRango = { createdAt: { $gte: rango.inicio, $lt: rango.fin } };
        const [sesiones, recetas, metricas, pedidosWeb] = await Promise.all([
            SesionTienda.find(enRango, { etapa: 1, etapaNum: 1, total: 1, updatedAt: 1 }).lean(),
            Receta.find({}, { slug: 1, titulo: 1, activa: 1 }).lean(),
            RecetaMetrica.find({ dia: { $gte: req.query.desde, $lte: req.query.hasta } }).lean(),
            Pedido.find({ ...enRango, via: 'web' }, { recetas: 1, total: 1 }).lean(),
        ]);
        const recetario = M.resumenRecetas(recetas, metricas, pedidosWeb);
        res.json({
            desde: req.query.desde,
            hasta: req.query.hasta,
            horasAbandono: M.HORAS_ABANDONO,
            embudo: M.resumenEmbudo(sesiones),
            pedidosWeb: pedidosWeb.length,
            ventasWeb: pedidosWeb.reduce((a, p) => a + (p.total || 0), 0),
            ...recetario,
        });
    } catch (e) {
        console.error('❌ tienda/metricas:', e.message);
        res.status(500).json({ error: 'No se pudieron calcular las métricas' });
    }
});

module.exports = router;

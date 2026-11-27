/**
 * Vecino Fresh (referidos). Ver utils/referidos.js y utils/referidosServicio.js.
 *
 * Públicas (tienda y panel): /estado, /validar, /pendientes, /mios (JWT de cliente).
 * Admin: /admin/config, /admin/cliente/:id.
 */
const router = require('express').Router();
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Clientes = require('../models/Clientes');
const { requireAdmin } = require('../utils/adminMiddleware');
const svc = require('../utils/referidosServicio');
const R = require('../utils/referidos');

// ---------------------------------------------------------------------------
// Límite básico por IP: que /validar y /pendientes no sirvan para recorrer
// números y averiguar quién es cliente. En memoria: se reinicia con el servidor.
// ---------------------------------------------------------------------------
const VENTANA_MS = 10 * 60 * 1000;
const MAX_POR_VENTANA = 40;
const hits = new Map();
function limite(req, res, next) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const ahora = Date.now();
    const h = (hits.get(ip) || []).filter((t) => ahora - t < VENTANA_MS);
    if (h.length >= MAX_POR_VENTANA) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
    h.push(ahora);
    hits.set(ip, h);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => ahora - t < VENTANA_MS)) hits.delete(k);
    next();
}

const booleano = (v) => (v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : undefined);

/** ¿Está la campaña al aire? Qué regalos hay. La tienda decide qué mostrar con esto. */
router.get('/estado', async (req, res) => {
    try {
        const cfg = await svc.leerConfig();
        res.json({
            activa: R.campanaVigente(cfg),
            regalosInvitado: cfg.regalosInvitado,
            regalosInvita: cfg.regalosInvita,
            minimoPedido: cfg.minimoPedido,
        });
    } catch (e) {
        console.error('❌ referidos/estado:', e.message);
        res.json({ activa: false, regalosInvitado: [], regalosInvita: [], minimoPedido: 0 });
    }
});

/** Validación en vivo: solo informativa, la buena se hace al crear el pedido. */
router.get('/validar', limite, async (req, res) => {
    try {
        const { telefonoInvita, telefonoInvitado, total } = req.query;
        res.json(await svc.validar({
            telefonoInvita, telefonoInvitado,
            total: total != null && total !== '' ? Number(total) : null,
            tieneDespensa: booleano(req.query.tieneDespensa),
        }));
    } catch (e) {
        console.error('❌ referidos/validar:', e.message);
        res.status(500).json({ aplica: false, motivo: 'No se pudo revisar ahora. Intenta de nuevo.' });
    }
});

/** Regalos por invitar que tiene un número (sin nombres). */
router.get('/pendientes', limite, async (req, res) => {
    try {
        res.json(await svc.pendientesPorTelefono(req.query.telefono));
    } catch (e) {
        console.error('❌ referidos/pendientes:', e.message);
        res.json({ cantidad: 0, opciones: [] });
    }
});

/** Perfil de la tienda: sus invitados y regalos. Requiere el JWT del cliente. */
router.get('/mios', async (req, res) => {
    const auth = req.headers.authorization || '';
    let payload;
    try { payload = jwt.verify(auth.replace(/^Bearer /, ''), process.env.JWT_SEC); } catch (_) { return res.status(401).json({ error: 'Sesión expirada' }); }
    if (!payload || payload.tipo !== 'cliente' || !mongoose.isValidObjectId(payload.id)) return res.status(403).json({ error: 'No autorizado' });
    try {
        const cliente = await Clientes.findById(payload.id, 'telefono').lean();
        if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
        const [cfg, datos] = await Promise.all([svc.leerConfig(), svc.deCliente(cliente._id)]);
        res.json({
            activa: R.campanaVigente(cfg),
            telefono: cliente.telefono,
            regalosInvitado: cfg.regalosInvitado,
            regalosInvita: cfg.regalosInvita,
            invitados: datos.invitados.map((i) => ({ nombre: i.invitadoNombre, fecha: i.fecha, estado: i.estado, regalo: i.regaloInvita })),
            pendientes: datos.pendientes,
        });
    } catch (e) {
        console.error('❌ referidos/mios:', e.message);
        res.status(500).json({ error: 'No se pudo cargar' });
    }
});

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
router.get('/admin/config', requireAdmin, async (req, res) => {
    res.json({ ...(await svc.leerConfig()), vigente: R.campanaVigente(await svc.leerConfig()) });
});

router.put('/admin/config', requireAdmin, async (req, res) => {
    try {
        const cfg = await svc.guardarConfig(req.body || {});
        console.log(`⚙️ Vecino Fresh: configuración guardada por ${req.admin && req.admin.usuario} (activa=${cfg.activa})`);
        res.json({ ...cfg, vigente: R.campanaVigente(cfg) });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

router.get('/admin/cliente/:id', requireAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Id inválido' });
    try {
        res.json(await svc.deCliente(new mongoose.Types.ObjectId(req.params.id)));
    } catch (e) {
        console.error('❌ referidos/admin/cliente:', e.message);
        res.status(500).json({ error: 'No se pudo cargar' });
    }
});

module.exports = router;

const router = require('express').Router();
const AppConfig = require('../models/AppConfig');
const { pausaVigente } = require('../utils/telegramPedidos');

// GET config (fechas + regalos)
router.get('/', async (req, res) => {
    try {
        const config = await AppConfig.findOne({ key: 'main' });
        if (!config) {
            return res.json({ fechas: [], fechasApartado: [], regalos: [], despensasListasAt: null, pausa: null });
        }
        res.json({
            fechas: config.fechas, fechasApartado: config.fechasApartado || [], regalos: config.regalos,
            despensasListasAt: config.despensasListasAt || null, pausa: pausaVigente(config),
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUT actualizar fechas
router.put('/fechas', async (req, res) => {
    try {
        const config = await AppConfig.findOneAndUpdate(
            { key: 'main' },
            { key: 'main', fechas: req.body.fechas || [] },
            { upsert: true, new: true }
        );
        res.json({ fechas: config.fechas, regalos: config.regalos });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUT fechas para apartar pedidos desde el panel (solo admin; la tienda no las usa)
router.put('/fechas-apartado', async (req, res) => {
    try {
        const fechasApartado = [...new Set((req.body.fechasApartado || []).map((f) => String(f).trim()).filter(Boolean))];
        const config = await AppConfig.findOneAndUpdate(
            { key: 'main' },
            { key: 'main', fechasApartado },
            { upsert: true, new: true }
        );
        res.json({ fechasApartado: config.fechasApartado });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUT actualizar regalos
router.put('/regalos', async (req, res) => {
    try {
        const config = await AppConfig.findOneAndUpdate(
            { key: 'main' },
            { key: 'main', regalos: req.body.regalos || [] },
            { upsert: true, new: true }
        );
        res.json({ fechas: config.fechas, regalos: config.regalos });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUT marcar/desmarcar despensas como listas (oculta el aviso de la tienda antes de tiempo)
router.put('/despensas-listas', async (req, res) => {
    try {
        const listas = req.body.listas === true || req.body.listas === 'true';
        const config = await AppConfig.findOneAndUpdate(
            { key: 'main' },
            { key: 'main', despensasListasAt: listas ? new Date() : null },
            { upsert: true, new: true }
        );
        res.json({ despensasListasAt: config.despensasListasAt || null });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUT pausa de pedidos (vacaciones): { hasta, mensaje }. hasta: null la quita.
router.put('/pausa', async (req, res) => {
    const hasta = req.body.hasta ? new Date(req.body.hasta) : null;
    const mensaje = String(req.body.mensaje || '').trim();
    if (hasta && Number.isNaN(hasta.getTime())) return res.status(400).json({ error: 'La fecha de regreso no es válida.' });
    if (hasta && !mensaje) return res.status(400).json({ error: 'Falta el aviso para los clientes.' });
    try {
        const config = await AppConfig.findOneAndUpdate(
            { key: 'main' },
            { key: 'main', pausa: { hasta, mensaje: hasta ? mensaje : '' } },
            { upsert: true, new: true }
        );
        res.json({ pausa: pausaVigente(config) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;

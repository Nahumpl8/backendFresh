const router = require('express').Router();
const Receta = require('../models/Receta');
const { requireAdmin } = require('../utils/adminMiddleware');

const slugDe = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'receta';

// Solo URLs reales: un "blob:" solo existe en la computadora de quien eligió la foto.
const imgValida = (s) => /^https:\/\//.test(String(s || '')) ? String(s) : '';

const texto = (s, max) => String(s ?? '').trim().slice(0, max);
const lista = (arr, max, largo) => (Array.isArray(arr) ? arr : [])
    .map((x) => texto(x, largo)).filter(Boolean).slice(0, max);

function limpiar(body = {}) {
    const ingredientes = (Array.isArray(body.ingredientes) ? body.ingredientes : [])
        .filter((i) => i && /^[a-f0-9]{24}$/i.test(String(i.productId)) && texto(i.nombre, 80))
        .slice(0, 25)
        .map((i) => ({
            productId: String(i.productId),
            nombre: texto(i.nombre, 80),
            cantidad: texto(i.cantidad, 40),
            veces: Math.min(10, Math.max(1, Math.round(Number(i.veces) || 1))),
        }));
    return {
        titulo: texto(body.titulo, 120),
        categoria: texto(body.categoria, 40),
        emoji: texto(body.emoji, 8) || '🍽️',
        color: /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#dcfce7',
        img: imgValida(body.img),
        tiempo: texto(body.tiempo, 30),
        porciones: Math.min(50, Math.max(1, Math.round(Number(body.porciones) || 4))),
        ingredientes,
        enCasa: lista(body.enCasa, 15, 60),
        pasos: lista(body.pasos, 15, 400),
        tip: texto(body.tip, 200),
        activa: Boolean(body.activa),
        orden: Math.round(Number(body.orden) || 0),
    };
}

// ---------------------------------------------------------------------------
// Tienda: recetas activas
// ---------------------------------------------------------------------------
router.get('/', async (req, res) => {
    try {
        const recetas = await Receta.find({ activa: true }, { por: 0 }).sort({ orden: 1, createdAt: 1 }).lean();
        res.json(recetas);
    } catch (err) {
        res.status(500).json({ error: 'No se pudieron cargar las recetas' });
    }
});

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
router.get('/admin', requireAdmin, async (req, res) => {
    res.json(await Receta.find().sort({ orden: 1, createdAt: 1 }).lean());
});

router.get('/admin/:id', requireAdmin, async (req, res) => {
    const r = await Receta.findById(req.params.id).lean().catch(() => null);
    if (!r) return res.status(404).json({ error: 'No encontrada' });
    res.json(r);
});

router.post('/admin', requireAdmin, async (req, res) => {
    const datos = limpiar(req.body);
    if (!datos.titulo) return res.status(400).json({ error: 'Escribe el nombre de la receta' });
    let slug = slugDe(datos.titulo);
    if (await Receta.exists({ slug })) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    const r = await Receta.create({ ...datos, slug, por: req.admin?.usuario });
    res.json(r);
});

router.put('/admin/:id', requireAdmin, async (req, res) => {
    const datos = limpiar(req.body);
    if (!datos.titulo) return res.status(400).json({ error: 'Escribe el nombre de la receta' });
    if (datos.activa && !datos.ingredientes.length) return res.status(400).json({ error: 'Agrega al menos un ingrediente antes de activarla' });
    const r = await Receta.findByIdAndUpdate(req.params.id, { $set: { ...datos, por: req.admin?.usuario } }, { new: true }).catch(() => null);
    if (!r) return res.status(404).json({ error: 'No encontrada' });
    res.json(r);
});

router.delete('/admin/:id', requireAdmin, async (req, res) => {
    const r = await Receta.findByIdAndDelete(req.params.id).catch(() => null);
    if (!r) return res.status(404).json({ error: 'No encontrada' });
    res.json({ ok: true });
});

module.exports = router;

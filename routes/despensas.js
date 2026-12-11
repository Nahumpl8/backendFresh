const router = require('express').Router();
const Despensas = require('../models/Despensas');
const historial = require('../utils/despensasHistorial');
const { rangoDias } = require('../utils/medicionTienda');

const quien = (req) => (req.admin && req.admin.usuario) || null;

// CREATE despensa
router.post('/', async (req, res) => {
    const newDespensa = new Despensas(req.body);

    try {
        const savedDespensa = await newDespensa.save();
        historial.guardarVersion(savedDespensa._id, quien(req));
        res.status(200).json(savedDespensa);
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

// UPDATE despensa
router.put('/:id', async (req, res) => {
    try {
        const updatedDespensa = await Despensas.findByIdAndUpdate(
            req.params.id,
            { $set: req.body },
            { new: true }
        );
        if (updatedDespensa) historial.guardarVersion(updatedDespensa._id, quien(req));
        res.status(200).json(updatedDespensa);
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

// DELETE despensa
router.delete('/:id', async (req, res) => {
    try {
        await Despensas.findByIdAndDelete(req.params.id);
        res.status(200).json('Despensa has been deleted...');
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

// GET análisis: cuáles se venden más, qué les cambian y qué productos rotan
// ?desde=2026-11-01&hasta=2026-12-10 (días de CDMX)
router.get('/analisis', async (req, res) => {
    const r = rangoDias(req.query.desde, req.query.hasta);
    if (!r) return res.status(400).json({ error: 'Fechas inválidas (usa desde y hasta como AAAA-MM-DD)' });
    try {
        res.status(200).json(await historial.cargarAnalisis(r.inicio, r.fin));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// GET despensa by ID
router.get('/find/:id', async (req, res) => {
    try {
        const despensa = await Despensas.findById(req.params.id).populate('products.productId');
        res.status(200).json(despensa);
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

// GET ALL despensas
router.get('/', async (req, res) => {
    try {
        const despensas = await Despensas.find().populate('products.productId');
        res.status(200).json(despensas);
    } catch (err) {
        console.error(err);
        res.status(500).json(err);
    }
});

module.exports = router;

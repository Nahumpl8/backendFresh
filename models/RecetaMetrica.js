const mongoose = require('mongoose');

/** Cuántas veces se abrió cada receta y cuántas se tocó "Agregar al carrito", por día de CDMX. */
const RecetaMetricaSchema = new mongoose.Schema({
    receta: { type: String, required: true },   // slug
    dia: { type: String, required: true },      // "2026-12-09"
    vistas: { type: Number, default: 0 },
    agregadas: { type: Number, default: 0 },
});

RecetaMetricaSchema.index({ receta: 1, dia: 1 }, { unique: true });
RecetaMetricaSchema.index({ dia: 1 });

module.exports = mongoose.model('RecetaMetrica', RecetaMetricaSchema);

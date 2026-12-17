const mongoose = require('mongoose');

/**
 * Cambios que propone el asistente del panel (routes/asistente.js) y su bitácora.
 *
 * La IA nunca escribe en la base: solo crea una propuesta. Se aplica cuando la
 * misma persona toca "Confirmar" en el panel, y queda aquí quién, qué y cuándo.
 */
const AsistenteAccionSchema = new mongoose.Schema({
    admin: {
        usuario: { type: String, required: true },
        nombre: { type: String, default: '' },
    },
    tipo: { type: String, required: true },                 // 'fechas' | 'productos' | 'producto_nuevo' | 'despensa'
    estado: { type: String, enum: ['propuesta', 'hecha', 'cancelada', 'error'], default: 'propuesta' },
    resumen: { type: String, required: true },               // lo que ve la persona en la tarjeta
    datos: { type: mongoose.Schema.Types.Mixed, required: true },   // lo que se aplicará
    antes: { type: mongoose.Schema.Types.Mixed, default: null },    // cómo estaba al proponerlo
    fotos: [{ type: String }],                                    // para mostrarlas en la tarjeta
    resultado: { type: mongoose.Schema.Types.Mixed, default: null }, // p. ej. el id del producto creado
    error: { type: String, default: null },
    expira: { type: Date, required: true },
    resueltaAt: { type: Date, default: null },
}, { timestamps: true });

AsistenteAccionSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AsistenteAccion', AsistenteAccionSchema);

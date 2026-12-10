const mongoose = require('mongoose');

/**
 * Un carrito de la tienda web, anónimo (ver utils/medicionTienda.js). Sirve para
 * medir carritos abandonados: hasta qué paso llegó y cuánto traía. No guarda
 * quién es el cliente.
 */
const SesionTiendaSchema = new mongoose.Schema({
    sid: { type: String, required: true, unique: true },
    etapa: { type: String, enum: ['carrito', 'resumen', 'checkout', 'pedido'], default: 'carrito' },
    etapaNum: { type: Number, default: 1 },        // 1 carrito … 4 pedido; solo sube
    total: { type: Number, default: 0 },           // lo último que traía el carrito
    piezas: { type: Number, default: 0 },          // líneas del carrito
    recetas: [String],                             // slugs de recetas usadas en este carrito
    pedidoId: { type: mongoose.Schema.Types.ObjectId, default: null },
}, { timestamps: true });

SesionTiendaSchema.index({ createdAt: -1 });
// Medición, no historial: se borran solas a los 180 días.
SesionTiendaSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 180 * 86400 });

module.exports = mongoose.model('SesionTienda', SesionTiendaSchema);

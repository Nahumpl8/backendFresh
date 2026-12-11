const mongoose = require('mongoose');

/**
 * Historial del contenido de las despensas: una versión cada vez que cambia su
 * nombre, precio o productos (utils/despensasHistorial.js). Solo se agrega,
 * nunca se edita, así se sabe qué traía cada despensa en cualquier semana.
 */
const DespensaVersionSchema = new mongoose.Schema({
    despensa: { type: mongoose.Schema.Types.ObjectId, ref: 'Despensas', required: true },
    nombre: { type: String, required: true },
    precio: { type: Number, default: 0 },
    showInWeb: { type: Boolean, default: true },
    productos: [{
        _id: false,
        productId: { type: mongoose.Schema.Types.ObjectId },
        nombre: String,
        cantidad: Number,
        unidad: String,
        precio: Number,
    }],
    firma: { type: String, required: true },   // para no guardar dos veces lo mismo
    por: { type: String, default: null },      // usuario del panel que la cambió
}, { timestamps: true });

DespensaVersionSchema.index({ despensa: 1, createdAt: -1 });
DespensaVersionSchema.index({ createdAt: -1 });

module.exports = mongoose.model('DespensaVersion', DespensaVersionSchema);

const mongoose = require('mongoose');

/**
 * Vecino Fresh: un cliente ("invita") recomienda a otro ("invitado"). El código
 * es el celular de quien invita. Lógica en utils/referidos.js (pura) y
 * utils/referidosServicio.js (BD).
 *
 * El invitado se lleva su regalo en ese mismo pedido (va en Pedido.regaloPromo);
 * el de quien invita queda pendiente y entra en su siguiente pedido.
 */
const ReferidoSchema = new mongoose.Schema({
    invitaClienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Clientes', required: true },
    invitaTelefono: { type: String, required: true },        // 10 dígitos
    invitaNombre: { type: String, default: '' },             // primer nombre, para los textos
    invitadoTelefono: { type: String, required: true },      // 10 dígitos
    invitadoClienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Clientes', default: null },
    invitadoNombre: { type: String, default: '' },
    pedidoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pedido', required: true }, // primer pedido del invitado
    canal: { type: String, default: '' },                    // 'web' | 'panel'
    regaloInvitado: { type: String, required: true },
    regaloInvita: {
        estado: { type: String, enum: ['pendiente', 'aplicado', 'vencido', 'cancelado', 'excede_tope'], required: true },
        elegido: { type: String, default: '' },              // opción elegida al aplicarlo
        venceAt: { type: Date, required: true },
        aplicadoAt: { type: Date, default: null },
        aplicadoEnPedidoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pedido', default: null },
    },
    estado: { type: String, enum: ['activo', 'excede_tope', 'cancelado'], required: true },
    // true mientras no esté cancelado. El índice único parcial usa este campo
    // para que un teléfono solo pueda ser invitado con éxito una vez, pero pueda
    // volver a serlo si su primer pedido se borró.
    vigente: { type: Boolean, default: true },
    motivo: { type: String, default: '' },
}, { timestamps: true });

ReferidoSchema.index({ invitadoTelefono: 1 }, { unique: true, partialFilterExpression: { vigente: true } });
ReferidoSchema.index({ invitaClienteId: 1, 'regaloInvita.estado': 1 });
ReferidoSchema.index({ invitaTelefono: 1, 'regaloInvita.estado': 1 });
ReferidoSchema.index({ pedidoId: 1 });
ReferidoSchema.index({ 'regaloInvita.aplicadoEnPedidoId': 1 });

module.exports = mongoose.model('Referido', ReferidoSchema);

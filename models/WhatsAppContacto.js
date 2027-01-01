const mongoose = require('mongoose');

/**
 * Contactos guardados en la app WhatsApp Business del número conectado en
 * coexistencia (webhook smb_app_state_sync). Sirven para saber cómo tiene
 * el equipo guardado a cada cliente ("Ana Tizayuca").
 */
const WhatsAppContactoSchema = new mongoose.Schema({
    phoneNumberId: { type: String, required: true },
    telefono: { type: String, required: true },          // como lo manda Meta (con lada)
    nombre: { type: String, default: '' },
    actualizadoAt: { type: Date, default: null },
}, { timestamps: true });

WhatsAppContactoSchema.index({ phoneNumberId: 1, telefono: 1 }, { unique: true });

module.exports = mongoose.models.WhatsAppContacto || mongoose.model('WhatsAppContacto', WhatsAppContactoSchema);

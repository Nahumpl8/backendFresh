const mongoose = require('mongoose');

/**
 * Mensajes de los chats de un número conectado por la Cloud API en
 * coexistencia (utils/whatsappCloud.js): los de los clientes, lo que el equipo
 * manda desde la app del celular (ecos) y el historial que Meta sincroniza al
 * conectar el número (hasta ~6 meses). Las respuestas del agente viven aparte,
 * en TelegramConversacion.
 */
const WhatsAppHistorialSchema = new mongoose.Schema({
    phoneNumberId: { type: String, required: true },     // nuestro número en Meta
    waId: { type: String, required: true },              // el cliente, tal como lo manda Meta
    mensajeId: { type: String, required: true },         // wamid: evita duplicados
    de: { type: String, enum: ['cliente', 'negocio'], required: true },
    tipo: { type: String, default: 'text' },
    texto: { type: String, default: '' },
    at: { type: Date, required: true },
    origen: { type: String, enum: ['webhook', 'eco', 'historial'], default: 'webhook' },
}, { timestamps: true });

WhatsAppHistorialSchema.index({ mensajeId: 1 }, { unique: true });
WhatsAppHistorialSchema.index({ phoneNumberId: 1, waId: 1, at: -1 });

module.exports = mongoose.models.WhatsAppHistorial || mongoose.model('WhatsAppHistorial', WhatsAppHistorialSchema);

const mongoose = require('mongoose');

/**
 * Un contacto de WhatsApp que le escribió al agente (utils/whatsappAgente.js).
 * La conversación con la IA vive en TelegramConversacion (canal 'whatsapp');
 * aquí va lo que dura más que una conversación: la pausa cuando una persona
 * del equipo toma el chat.
 */
const WhatsAppChatSchema = new mongoose.Schema({
    subscriberId: { type: String, required: true, unique: true },     // id de ManyChat
    telefono: { type: String, default: '' },                          // 10 dígitos
    clienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Clientes', default: null },

    // Mientras esté en el futuro, el agente no contesta: el chat lo lleva el equipo.
    pausadoHasta: { type: Date, default: null },
    motivoPausa: { type: String, default: '' },
    pausadoPor: { type: String, default: '' },                        // 'agente' o el usuario del panel

    ultimoMensajeAt: { type: Date, default: null },
    ultimoTexto: { type: String, default: '' },                       // para descartar duplicados
    mensajesHoy: { dia: { type: String, default: '' }, n: { type: Number, default: 0 } },
    pedidos: { type: Number, default: 0 },
}, { timestamps: true });

WhatsAppChatSchema.index({ ultimoMensajeAt: -1 });

module.exports = mongoose.models.WhatsAppChat || mongoose.model('WhatsAppChat', WhatsAppChatSchema);

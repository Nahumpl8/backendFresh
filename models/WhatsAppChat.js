const mongoose = require('mongoose');

/**
 * Un contacto de WhatsApp que le escribió al agente (utils/whatsappAgente.js).
 * La conversación con la IA vive en TelegramConversacion (canal 'whatsapp');
 * aquí va lo que dura más que una conversación: la pausa cuando una persona
 * del equipo toma el chat.
 */
const WhatsAppChatSchema = new mongoose.Schema({
    subscriberId: { type: String, required: true, unique: true },     // id de ManyChat, o "cloud:<phone_number_id>:<wa_id>"
    telefono: { type: String, default: '' },                          // 10 dígitos
    // Por dónde llega y se contesta: ManyChat (Pachuca) o la Cloud API de Meta directo.
    canal: { type: String, enum: ['manychat', 'cloud'], default: 'manychat' },
    phoneNumberId: { type: String, default: '' },                     // cloud: nuestro número en Meta
    waId: { type: String, default: '' },                              // cloud: el número del cliente tal como lo manda Meta
    ultimoMensajeId: { type: String, default: '' },                   // cloud: para descartar reintentos del webhook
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

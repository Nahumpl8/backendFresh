const mongoose = require('mongoose');

const AppConfigSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    fechas: [{ type: String }],
    // Fechas futuras para apartar pedidos desde el panel (p. ej. 23 y 24 de diciembre).
    // La tienda no las usa: solo ve `fechas` (la semana en curso).
    fechasApartado: [{ type: String }],
    regalos: [{
        nombre: { type: String, required: true },
        cantidad: { type: Number, required: true },
        unidad: { type: String, required: true },
        precio: { type: Number, default: 0 },
        tier: { type: Number, default: 1 }
    }],
    // Cuándo el admin marcó las despensas de la semana como LISTAS (para ocultar el aviso
    // "en preparación" de la tienda antes de tiempo). null = no marcadas.
    despensasListasAt: { type: Date, default: null },
    // Pausa de pedidos (vacaciones): hasta `hasta` la tienda y el bot de Telegram no
    // toman pedidos y muestran `mensaje`. Se quita sola al llegar `hasta`.
    pausa: {
        hasta: { type: Date, default: null },
        mensaje: { type: String, default: '' },
    }
}, { timestamps: true });

module.exports = mongoose.model('AppConfig', AppConfigSchema);

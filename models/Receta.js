const mongoose = require('mongoose');

/**
 * Recetario de la tienda. Cada ingrediente apunta a un producto del catálogo;
 * el precio se toma siempre del producto, nunca se guarda aquí.
 * "veces" = cuántas veces se agrega ese producto al carrito (1 = la
 * presentación tal cual: 1 kg, 500 g, 10 pzas…).
 */
const IngredienteSchema = new mongoose.Schema({
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    nombre: { type: String, required: true },     // como se ve en la receta: "Arrachera de res"
    cantidad: { type: String, default: '' },      // "1 kg", "1 manojo"
    veces: { type: Number, default: 1, min: 1, max: 10 },
}, { _id: false });

const RecetaSchema = new mongoose.Schema({
    slug: { type: String, required: true, unique: true },
    titulo: { type: String, required: true },
    categoria: { type: String, default: '' },
    emoji: { type: String, default: '🍽️' },
    color: { type: String, default: '#dcfce7' },
    img: { type: String, default: '' },
    tiempo: { type: String, default: '' },
    porciones: { type: Number, default: 4 },
    ingredientes: [IngredienteSchema],
    enCasa: [String],                              // lo que pone el cliente: tortillas, sal…
    pasos: [String],
    tip: { type: String, default: '' },
    activa: { type: Boolean, default: false },
    orden: { type: Number, default: 0 },
    por: String,
}, { timestamps: true });

module.exports = mongoose.model('Receta', RecetaSchema);

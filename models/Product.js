const mongoose = require('mongoose');

const ProductSchema = new mongoose.Schema({
    title:{type: String, required:true, unique:true},
    nombreSinUnidades:{type: String, required:false},
    desc:{type: String, required:true},
    img:{type: String, required:false},
    categories:{type: Array},
    tags:{type: Array},
    price:{type: Number, required:true},
    minUnit:{type: Number, required:true},
    unit:{type: String, required:true},
    inStock:{type: Boolean, default:true},
    showInWeb:{type: Boolean, default:true},
    cost:{type: Number, required:false},
    proveedor:{type: String, required:false},
    // Descomposición de combos/promos para la lista de compras por proveedor.
    // Ej: "PROMO de 1 kg naranja y 1 piña" -> [{nombre:'Naranja',cantidad:1,unidad:'kg',proveedor:'Central'}, ...]
    // Se genera con IA la 1a vez y se cachea aquí para no volver a llamarla.
    componentes:{type: Array, required:false},
    // Inventario por piezas (ropa y artículos de temporada). null = no se lleva
    // conteo (lo de siempre: solo inStock). Con `variantes` (tallas/colores) el
    // conteo va en cada variante y `stock` no se usa. Ver utils/inventario.js.
    stock:{type: Number, default: null, min: 0},
    variantes:[{
        _id: false,
        nombre: { type: String, required: true, trim: true },
        stock: { type: Number, required: true, min: 0 },
    }],
    // Entra en el precio por volumen (1 pza $250, 2 $430...). Ver utils/promoVolumen.js.
    promoVolumen:{type: Boolean, default: false},
    },
    {timestamps:true}
);

//timestamp is used to store the time when the Product is created or updated
module.exports = mongoose.model('Product', ProductSchema);
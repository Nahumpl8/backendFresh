/**
 * Primera versión del historial de despensas (utils/despensasHistorial.js).
 *
 *   node scripts/fotoDespensas.js
 *
 * Guarda el contenido actual de cada despensa. Después se guarda solo cada vez
 * que se crea o edita una desde el panel. Si ya hay una versión igual no hace
 * nada, así que se puede correr de nuevo sin duplicar.
 */
require('dns').setServers(['8.8.8.8', '1.1.1.1']);
require('dotenv').config();
const mongoose = require('mongoose');
const Despensas = require('../models/Despensas');
const { guardarVersion } = require('../utils/despensasHistorial');

(async () => {
    await mongoose.connect(process.env.MONGO_URL);
    console.log(`Base: ${mongoose.connection.db.databaseName}`);
    const despensas = await Despensas.find().select('name').lean();
    let nuevas = 0;
    for (const d of despensas) {
        const v = await guardarVersion(d._id, 'inicial');
        if (v) nuevas++;
        console.log(`${v ? '✅' : '·'} ${d.name}${v ? ` (${v.productos.length} productos)` : ' (sin cambios)'}`);
    }
    console.log(`Listo: ${nuevas} versiones nuevas de ${despensas.length} despensas.`);
    await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });

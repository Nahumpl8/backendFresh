const express = require('express');
const app = express();
const mongoose = require('mongoose');
const path = require('path');
const dotenv = require('dotenv');
const cors = require('cors');

// Configuración básica
dotenv.config();
app.use(cors());
app.options('*', cors());

// --- TELEGRAM (opcional, apagado por defecto) ---
// Todo el bloque vive detrás de TELEGRAM_ENABLED. Con el flag apagado no se
// carga el módulo, no se monta ninguna ruta y no arranca ningún worker: el
// servidor se comporta exactamente igual que antes de que esto existiera.
//
// Va ANTES del express.json global a propósito: necesita su propio límite de
// 64 kb. Montado después, el parser de 25 MB ya habría leído el cuerpo y
// dejaríamos un endpoint público aceptando 25 MB por petición.
const TELEGRAM_ON = String(process.env.TELEGRAM_ENABLED || '').toLowerCase() === 'true';
if (TELEGRAM_ON) {
  const telegramRoute = require('./routes/telegram');
  app.use('/api/telegram', express.json({ limit: '64kb' }), telegramRoute);
  console.log('🤖 Telegram ACTIVADO (/api/telegram)');
}

// Agente de WhatsApp: el webhook que llama ManyChat se autentica con su propia
// clave (routes/whatsapp.js) y, como el de Telegram, va antes del parser de 25 MB.
const whatsappRoute = require('./routes/whatsapp');
// La Cloud API de Meta firma el cuerpo crudo; la sincronización de historial
// manda lotes grandes, de ahí el límite mayor.
app.use('/api/whatsapp/meta', express.json({ limit: '5mb', verify: (req, _res, buf) => { req.rawBody = buf; } }), whatsappRoute.meta);
app.use('/api/whatsapp', express.json({ limit: '16kb' }), whatsappRoute.webhook);

app.use(express.json({ limit: '25mb' })); // 25mb: las capturas en base64 (IA) superan el default de 100kb

// 🔒 Protegido por defecto: toda /api/* exige admin salvo la lista pública
// (utils/accesoApi.js). AUTH_MODO=observar solo registra; 'bloquear' corta.
app.use('/api', require('./utils/accesoApi').accesoApi);

// Archivos estáticos
app.use('/public', express.static(path.join(__dirname, 'assets')));

// --- IMPORTACIÓN DE RUTAS ---
const userRoute = require('./routes/users');
const authRoute = require('./routes/auth');
const productRoute = require('./routes/product');
const cartRoute = require('./routes/cart');
const orderRoute = require('./routes/order');
const clientesRoute = require('./routes/clientes');
const pedidosRoute = require('./routes/pedidos');
const despensasRoute = require('./routes/despensas');
const rouletteRoutes = require('./routes/roulette');
const clientesAuthRoute = require('./routes/clientesAuth');
const marketingRoute = require('./routes/marketing');
const vendedoresRoute = require('./routes/vendedores');

// 🟢 Aquí unificamos todo: Apple + Google + Redirecciones en un solo servicio
const walletServiceRoute = require('./routes/walletService'); 
const emailMarketingRoute = require('./routes/emailMarketing');
const inventarioStockRoute = require('./routes/inventarioStock');
const appConfigRoute = require('./routes/appConfig');
const adminAuthRoute = require('./routes/adminAuth');
const repartidoresRoute = require('./routes/repartidores');
const rutasRoute = require('./routes/rutas');
const promocionesRoute = require('./routes/promociones');
const reactivacionRoute = require('./routes/reactivacion');
const aiRoute = require('./routes/ai');
const coloniasEnvioRoute = require('./routes/coloniasEnvio');
const metricasRoute = require('./routes/metricas');
const encuestasRoute = require('./routes/encuestas');
const referidosRoute = require('./routes/referidos');
const recetasRoute = require('./routes/recetas');
const tiendaRoute = require('./routes/tienda');
const asistenteRoute = require('./routes/asistente');

// --- CONEXIÓN A MONGODB ---
mongoose.connect(process.env.MONGO_URL)
    .then(() => {
        console.log('Connected to MongoDB');
        // Encuestas: cada día a partir de las 10:00 salen las de las entregas de ayer.
        require('./utils/encuestas').programarEnvioDiario();
        // Correos masivos: cola que sobrevive reinicios y respeta el límite del proveedor.
        require('./utils/colaCorreo').iniciar().catch((e) => console.error('❌ Cola de correos:', e.message));
    })
    .catch((err) => { console.log('Error: ', err) });

// --- DEFINICIÓN DE ENDPOINTS ---
app.get('/', (req, res) => {
  res.send('Welcome to the backend server!');
});

app.use("/api/auth", authRoute);
app.use("/api/users", userRoute);
app.use("/api/products", productRoute);
app.use("/api/carts", cartRoute);
app.use("/api/orders", orderRoute);
app.use("/api/clientes", clientesRoute);
app.use("/api/pedidos", pedidosRoute);
app.use("/api/despensas", despensasRoute);
app.use('/api/roulette', rouletteRoutes);
app.use('/api/clientes-auth', clientesAuthRoute);
app.use('/api/marketing', marketingRoute);
app.use('/api/vendedores', vendedoresRoute);
app.use('/api/wallet', walletServiceRoute);
app.use('/api/marketing', emailMarketingRoute);
app.use('/api/inventario-stock', inventarioStockRoute);
app.use('/api/app-config', appConfigRoute);
app.use('/api/admin', adminAuthRoute);
app.use('/api/repartidores', repartidoresRoute);
app.use('/api/rutas', rutasRoute);
app.use('/api/promociones', promocionesRoute);
app.use('/api/reactivacion', reactivacionRoute);
app.use('/api/ai', aiRoute);
app.use('/api/colonias-envio', coloniasEnvioRoute);
app.use('/api/metricas', metricasRoute);
app.use('/api/encuestas', encuestasRoute);
app.use('/api/referidos', referidosRoute);
app.use('/api/recetas', recetasRoute);
app.use('/api/tienda', tiendaRoute);
app.use('/api/asistente', asistenteRoute);
app.use('/api/whatsapp-agente', whatsappRoute.panel);


// --- SERVIDOR ---
app.listen(process.env.PORT || 3000, () => {
  console.log('Backend server is running on port 3000!');
});
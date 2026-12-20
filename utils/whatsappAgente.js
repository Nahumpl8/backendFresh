/**
 * Agente de WhatsApp: el mismo agente de pedidos de Telegram
 * (utils/telegramAgente.js, canal 'whatsapp'), conectado por ManyChat.
 *
 *   ManyChat (respuesta por defecto) → POST /api/whatsapp/manychat → atender()
 *   → responderCliente() → utils/manychat.js manda la respuesta.
 *
 * Al agente solo le llega la conversación y la ficha de quien escribe (nombre
 * de pila y direcciones, para cotizar); nunca el historial de pedidos.
 *
 * Cuando el agente pasa algo al equipo (o el cliente pide una persona), el chat
 * se PAUSA: el agente deja de contestar ahí y Shade lo sigue desde su celular.
 * La pausa también se pone y se quita desde el panel.
 */
const Clientes = require('../models/Clientes');
const WhatsAppChat = require('../models/WhatsAppChat');
const Conversacion = require('../models/TelegramConversacion');
const agente = require('./telegramAgente');
const manychat = require('./manychat');

const PAUSA_H = 12;                // tras pasarle el chat al equipo
const MENSAJES_DIA = 60;           // por contacto: más que eso huele a abuso o a un bucle
const DUPLICADO_SEG = 20;          // mismo texto otra vez en este lapso = reintento de ManyChat
const URL_LISTA = 'https://www.freshmarket.mx/lista.pdf';   // redirige a /api/whatsapp/lista.pdf

const limpiarTelefono = (t) => String(t || '').replace(/\D/g, '').slice(-10);
const diaMX = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

/** Mismo criterio de sufijo que el bot de Telegram (tolera espacios y guiones). */
async function buscarCliente(telefono) {
    const t = limpiarTelefono(telefono);
    if (t.length !== 10) return null;
    return Clientes.findOne({ telefono: { $regex: t.split('').join('\\D*') + '\\D*$' } }).select('_id nombre telefono').lean();
}

/** Lista de números de prueba (WHATSAPP_AGENTE_SOLO="7711234567,7717654321"). Vacía = todos. */
function soloPrueba() {
    return String(process.env.WHATSAPP_AGENTE_SOLO || '').split(',').map(limpiarTelefono).filter((t) => t.length === 10);
}

/** ¿Este número lo atiende el agente? Apagado por defecto. */
function atiende(telefono) {
    if (String(process.env.WHATSAPP_AGENTE_ACTIVO).toLowerCase() !== 'true') return false;
    const lista = soloPrueba();
    return !lista.length || lista.includes(limpiarTelefono(telefono));
}

const pausado = (chat, ahora = new Date()) => Boolean(chat && chat.pausadoHasta && new Date(chat.pausadoHasta) > ahora);

async function pausar(subscriberId, { horas = PAUSA_H, motivo = '', por = 'agente' } = {}) {
    return WhatsAppChat.findOneAndUpdate(
        { subscriberId: String(subscriberId) },
        { $set: { pausadoHasta: new Date(Date.now() + horas * 3600000), motivoPausa: motivo.slice(0, 500), pausadoPor: por } },
        { new: true },
    );
}

async function reanudar(subscriberId) {
    // La conversación con la IA se cierra: lo que pasó mientras atendía el equipo no lo vio.
    await agente.cerrarConversacion(`wa:${subscriberId}`);
    return WhatsAppChat.findOneAndUpdate(
        { subscriberId: String(subscriberId) },
        { $set: { pausadoHasta: null, motivoPausa: '', pausadoPor: '' } },
        { new: true },
    );
}

/** Le pasa el chat al equipo: aviso en el grupo de Telegram y pausa. */
async function pasarAlEquipo(chat, cliente, pregunta) {
    await pausar(chat.subscriberId, { motivo: pregunta });
    let avisado = false;
    try {
        avisado = await require('./telegramEquipo').preguntarAlEquipo({
            clienteChatId: `wa:${chat.subscriberId}`, motivo: 'whatsapp',
            nombre: cliente ? cliente.nombre : '', telefono: chat.telefono,
            contexto: 'WhatsApp: contéstale desde el celular. El agente ya no le escribe en este chat.',
            pregunta,
        });
    } catch (e) {
        console.error('❌ WhatsApp → equipo:', e.message);
    }
    // Aunque no llegue el aviso de Telegram, el chat queda pausado y Shade lo ve en su WhatsApp.
    return true;
}

/** Primer pedido de un cliente nuevo: aviso al grupo del equipo para que lo conozcan. */
async function avisarClienteNuevo(p) {
    const tg = require('./telegram');
    const E = tg.escaparHTML;
    const c = p.cotizacion || {};
    return require('./telegramEquipo').avisarEquipo([
        '🆕 <b>Cliente nuevo por WhatsApp</b>',
        '',
        `👤 ${E(p.nombre)} · ${E(p.telefono)}`,
        `📍 ${E(p.direccion)}`,
        '',
        E(c.resumen || ''),
        '',
        '<i>Ya quedó su ficha y su pedido. Si algo no cuadra, escríbele desde el celular.</i>',
    ].join('\n'));
}

/**
 * Registra el mensaje y decide si el agente lo atiende. No llama a la IA.
 * Devuelve { atender: bool, motivo, chat }.
 */
async function recibir({ subscriberId, telefono, texto }, ahora = new Date()) {
    const id = String(subscriberId || '').trim();
    const tel = limpiarTelefono(telefono);
    const limpio = String(texto || '').trim().slice(0, 2000);
    if (!id) return { atender: false, motivo: 'sin_id' };
    if (!atiende(tel)) return { atender: false, motivo: 'apagado' };

    const previo = await WhatsAppChat.findOne({ subscriberId: id }).lean();
    if (previo && previo.ultimoTexto === limpio && previo.ultimoMensajeAt &&
        (ahora - new Date(previo.ultimoMensajeAt)) / 1000 < DUPLICADO_SEG) {
        return { atender: false, motivo: 'duplicado' };
    }

    const dia = diaMX(ahora);
    const n = previo && previo.mensajesHoy && previo.mensajesHoy.dia === dia ? previo.mensajesHoy.n + 1 : 1;
    const chat = await WhatsAppChat.findOneAndUpdate(
        { subscriberId: id },
        { $set: { telefono: tel, ultimoMensajeAt: ahora, ultimoTexto: limpio, mensajesHoy: { dia, n } } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    if (pausado(chat, ahora)) return { atender: false, motivo: 'pausado', chat };
    if (n > MENSAJES_DIA) return { atender: false, motivo: 'limite', chat };
    return { atender: true, chat, texto: limpio || '(mandó algo que no es texto: foto, audio, sticker o ubicación)' };
}

/** Un mensaje del cliente → respuesta por ManyChat. Nunca lanza. */
async function atender({ subscriberId, telefono, texto }) {
    try {
        const r = await recibir({ subscriberId, telefono, texto });
        if (r.motivo === 'limite' && r.chat.mensajesHoy.n === MENSAJES_DIA + 1) {
            await pasarAlEquipo(r.chat, null, `El contacto llegó a ${MENSAJES_DIA} mensajes hoy con el agente. Revisa el chat.`);
        }
        if (!r.atender) return r;

        const { chat } = r;
        const cliente = await buscarCliente(chat.telefono);
        if (cliente && String(chat.clienteId || '') !== String(cliente._id)) {
            await WhatsAppChat.updateOne({ _id: chat._id }, { $set: { clienteId: cliente._id } });
        }

        const chatId = `wa:${chat.subscriberId}`;
        const respuesta = await agente.responderCliente({
            chatId,
            canal: 'whatsapp',
            clienteId: cliente ? cliente._id : null,
            telefono: chat.telefono,
            contenido: [{ type: 'text', text: r.texto }],
            enviarFotos: async (fotos) => {
                const urls = [...new Set(fotos.map((f) => String(f.foto || '')).filter((u) => /^https:\/\//.test(u)))];
                return urls.length ? (await manychat.enviar(chat.subscriberId, urls.map((u) => ({ imagen: u })))).enviados : 0;
            },
            // La API de ManyChat no manda archivos por WhatsApp: el PDF va en una
            // automatización (MANYCHAT_FLUJO_LISTA) y, si no hay o falla, el enlace.
            enviarLista: async () => {
                const flujo = process.env.MANYCHAT_FLUJO_LISTA;
                if (flujo && (await manychat.enviarFlujo(chat.subscriberId, flujo)).ok) {
                    return { ok: true, nota: 'El PDF de la lista ya está en el chat.' };
                }
                const r = await manychat.enviar(chat.subscriberId, [{ texto: `📄 Lista de precios de la semana:\n${URL_LISTA}` }]);
                return { ok: r.ok, nota: 'El enlace a la lista ya está en el chat.' };
            },
            preguntarEquipo: (pregunta) => pasarAlEquipo(chat, cliente, pregunta),
            avisarClienteNuevo: (p) => avisarClienteNuevo(p),
        });
        const envio = await manychat.enviar(chat.subscriberId, [{ texto: respuesta }]);

        const convs = await Conversacion.find({ chatId }).select('pedidosCreados').lean();
        const pedidos = convs.reduce((n, c) => n + (c.pedidosCreados || []).length, 0);
        if (pedidos !== chat.pedidos) await WhatsAppChat.updateOne({ _id: chat._id }, { $set: { pedidos } });
        return { atender: true, respuesta, enviado: envio.ok };
    } catch (e) {
        console.error('❌ agente WhatsApp:', e.message);
        return { atender: false, motivo: 'error', error: e.message };
    }
}

module.exports = { atender, recibir, atiende, pausado, pausar, reanudar, buscarCliente, limpiarTelefono, PAUSA_H, MENSAJES_DIA };

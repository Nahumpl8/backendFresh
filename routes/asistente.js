/**
 * Asistente del panel: consultas, fechas de entrega, productos y despensas.
 *
 *   POST /api/asistente/chat        { messages }  -> { messages, reply, propuestas }
 *   POST /api/asistente/confirmar   { id }        aplica una propuesta
 *   POST /api/asistente/cancelar    { id }
 *   GET  /api/asistente/acciones                  bitácora (últimas 50)
 *
 * Todas requieren admin (utils/accesoApi.js). La conversación la guarda el
 * panel y la manda completa en cada mensaje, como en /api/ai/chat-pedido.
 * La IA no escribe en la base: ver utils/asistente.js.
 */
const router = require('express').Router();
const Anthropic = require('@anthropic-ai/sdk');
const AsistenteAccion = require('../models/AsistenteAccion');
const A = require('../utils/asistente');
const { esStaging, bloqueado } = require('../utils/entorno');

const MODELO = 'claude-sonnet-5-5';
const MAX_VUELTAS = 8;              // herramientas por mensaje
const MAX_MENSAJES = 80;            // conversación más larga: que empiecen otra
const MENSAJES_DIA = 150;           // por persona, para acotar el gasto

/**
 * En staging la IA está bloqueada (utils/entorno.js). Para probar en local hay
 * un permiso propio de este módulo: ASISTENTE_IA_EN_STAGING=true.
 */
const iaPermitida = () => !esStaging() || String(process.env.ASISTENTE_IA_EN_STAGING).toLowerCase() === 'true';

let _cliente = null;
const anthropic = () => (_cliente = _cliente || new Anthropic());

// Mensajes por persona y día (en memoria: basta con una instancia en Railway).
const uso = new Map();
function contarMensaje(usuario) {
    const dia = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const k = `${dia}:${usuario}`;
    const n = (uso.get(k) || 0) + 1;
    if (uso.size > 500) uso.clear();
    uso.set(k, n);
    return n <= MENSAJES_DIA;
}

/** Solo con usuario propio: la bitácora tiene que decir quién fue. */
function adminDe(req, res) {
    const a = req.admin;
    if (!a || !a.sub || !a.usuario) {
        res.status(403).json({ error: 'Entra con tu usuario del panel para usar el asistente.' });
        return null;
    }
    return { usuario: a.usuario, nombre: a.nombre || a.usuario };
}

router.post('/chat', async (req, res) => {
    const admin = adminDe(req, res);
    if (!admin) return;
    const messages = Array.isArray(req.body && req.body.messages) ? [...req.body.messages] : [];
    if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'Sin mensaje.' });
    if (messages.length > MAX_MENSAJES) return res.status(400).json({ error: 'La conversación ya es muy larga. Empieza una nueva.' });
    if (!iaPermitida()) {
        bloqueado('asistente del panel', MODELO);
        return res.status(503).json({ error: 'El asistente está apagado en staging.' });
    }
    if (!contarMensaje(admin.usuario)) return res.status(429).json({ error: 'Llegaste al límite de mensajes de hoy. Mañana se reinicia.' });

    const ctx = { admin, propuestas: [] };
    try {
        for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
            const resp = await anthropic().messages.create({
                model: MODELO,
                max_tokens: 3000,
                system: A.sistema(admin),
                tools: A.HERRAMIENTAS,
                messages,
            });
            console.log(`🤖 asistente ${admin.usuario}:`, JSON.stringify(resp.usage));
            messages.push({ role: 'assistant', content: resp.content });
            if (resp.stop_reason !== 'tool_use') break;

            const resultados = [];
            for (const b of resp.content) {
                if (b.type !== 'tool_use') continue;
                let r;
                try {
                    r = await A.ejecutar(b.name, b.input, ctx);
                } catch (e) {
                    console.error(`❌ asistente ${b.name}:`, e.message);
                    r = { error: 'No se pudo consultar. Intenta de nuevo.' };
                }
                resultados.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(r) });
            }
            messages.push({ role: 'user', content: resultados });
        }

        const ultimo = messages[messages.length - 1];
        const reply = ultimo.role === 'assistant'
            ? (ultimo.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
            : 'Me tardé demasiado con esa consulta. ¿Puedes pedirla más concreta?';
        // Si se cortó a media herramienta, cerramos el turno para que la conversación siga siendo válida.
        if (ultimo.role !== 'assistant') messages.push({ role: 'assistant', content: [{ type: 'text', text: reply }] });
        res.json({ messages, reply, propuestas: ctx.propuestas });
    } catch (e) {
        console.error('❌ asistente:', e.message);
        res.status(502).json({ error: 'El asistente no respondió. Intenta de nuevo en un momento.' });
    }
});

/** Busca la propuesta pendiente de esta persona. */
async function propuestaDe(req, res, admin) {
    const id = String((req.body && req.body.id) || '');
    if (!/^[a-f0-9]{24}$/.test(id)) { res.status(400).json({ error: 'Propuesta inválida.' }); return null; }
    const accion = await AsistenteAccion.findById(id);
    if (!accion || accion.admin.usuario !== admin.usuario) { res.status(404).json({ error: 'No encontré esa propuesta.' }); return null; }
    if (accion.estado !== 'propuesta') { res.status(409).json({ error: `Esa propuesta ya está ${accion.estado}.`, accion: A.tarjeta(accion) }); return null; }
    return accion;
}

router.post('/confirmar', async (req, res) => {
    const admin = adminDe(req, res);
    if (!admin) return;
    try {
        const accion = await propuestaDe(req, res, admin);
        if (!accion) return;
        if (accion.expira < new Date()) {
            accion.estado = 'cancelada'; accion.error = 'Caducó'; accion.resueltaAt = new Date();
            await accion.save();
            return res.status(410).json({ error: 'La propuesta caducó. Pídesela de nuevo al asistente.', accion: A.tarjeta(accion) });
        }
        try {
            accion.resultado = (await A.aplicar(accion)) || null;
            accion.estado = 'hecha';
            console.log(`✅ asistente: ${admin.usuario} aplicó ${accion.tipo} (${accion._id})`);
        } catch (e) {
            accion.estado = 'error';
            accion.error = e.message;
        }
        accion.resueltaAt = new Date();
        await accion.save();
        if (accion.estado === 'error') return res.status(409).json({ error: accion.error, accion: A.tarjeta(accion) });
        res.json({ ok: true, accion: A.tarjeta(accion) });
    } catch (e) {
        console.error('❌ asistente/confirmar:', e.message);
        res.status(500).json({ error: 'No se pudo aplicar. Intenta de nuevo.' });
    }
});

router.post('/cancelar', async (req, res) => {
    const admin = adminDe(req, res);
    if (!admin) return;
    try {
        const accion = await propuestaDe(req, res, admin);
        if (!accion) return;
        accion.estado = 'cancelada';
        accion.resueltaAt = new Date();
        await accion.save();
        res.json({ ok: true, accion: A.tarjeta(accion) });
    } catch (e) {
        res.status(500).json({ error: 'No se pudo cancelar.' });
    }
});

router.get('/acciones', async (req, res) => {
    try {
        const lista = await AsistenteAccion.find({ estado: { $ne: 'propuesta' } }).sort({ createdAt: -1 }).limit(50)
            .select('admin tipo estado resumen error createdAt resueltaAt').lean();
        res.json(lista);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

module.exports = router;

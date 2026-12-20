/**
 * Agente de WhatsApp (utils/whatsappAgente.js).
 *
 * `webhook`: lo llama ManyChat (External Request en la respuesta por defecto).
 *   POST /api/whatsapp/manychat
 *     cabecera  X-Fresh-Clave: <WHATSAPP_AGENTE_CLAVE>
 *     cuerpo    { subscriber_id, telefono, texto }
 *   Contesta de inmediato y el agente responde después por la API de ManyChat
 *   (ManyChat solo espera ~10 s y una respuesta con herramientas tarda más).
 *   Se monta antes de utils/accesoApi.js con su propio límite de cuerpo (ver
 *   index.js), como el webhook de Telegram.
 *   GET /api/whatsapp/foto/<url en base64url>.jpg: fotos del catálogo en JPEG.
 *   GET /api/whatsapp/lista.pdf: la lista de precios, para mandarla como enlace.
 *
 * `panel`: con admin, para ver los chats y pausar o reanudar el agente.
 *   GET  /api/whatsapp-agente/chats
 *   POST /api/whatsapp-agente/pausar    { subscriberId, horas? }
 *   POST /api/whatsapp-agente/reanudar  { subscriberId }
 */
const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const sharp = require('sharp');
const W = require('../utils/whatsappAgente');
const WhatsAppChat = require('../models/WhatsAppChat');

/** Comparación en tiempo constante (mismo criterio que routes/telegram.js). */
function igualSeguro(a, b) {
    const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
    const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
    return crypto.timingSafeEqual(ha, hb);
}

const webhook = express.Router();

webhook.post('/manychat', (req, res) => {
    const clave = process.env.WHATSAPP_AGENTE_CLAVE || '';
    if (!clave) return res.status(503).json({ error: 'Agente sin configurar.' });
    if (!igualSeguro(req.get('x-fresh-clave'), clave)) return res.status(401).json({ error: 'No autorizado.' });

    const b = req.body || {};
    const datos = { subscriberId: b.subscriber_id, telefono: b.telefono, texto: b.texto };
    const atiende = W.atiende(datos.telefono);
    // ManyChat no hace nada con la respuesta: el mensaje llega aparte, por su API.
    res.json({ ok: true, atiende });
    if (atiende) W.atender(datos).catch(() => {});
});

/**
 * GET /api/whatsapp/lista.pdf — la lista de precios vigente (utils/telegramLista.js).
 * WhatsApp por ManyChat no manda archivos: el agente manda este enlace.
 */
webhook.get('/lista.pdf', async (req, res) => {
    try {
        const pdf = await require('../utils/telegramLista').pdfLista();
        if (!pdf) return res.status(503).end();
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="${pdf.nombre.replace(/[^\w .-]/g, '')}"`,
            'Cache-Control': 'public, max-age=600',
        }).send(pdf.buffer);
    } catch (e) {
        console.error('❌ lista WhatsApp:', e.message);
        res.status(502).end();
    }
});

/**
 * GET /api/whatsapp/foto/<url en base64url>.jpg — la foto en JPEG para
 * WhatsApp, que no acepta WebP (ver utils/manychat.js). Sin clave porque la
 * descarga ManyChat; solo convierte fotos de los hosts del catálogo.
 */
const HOSTS_FOTOS = ['i.ibb.co', 'www.freshmarket.mx', 'freshmarket.mx'];
const fotosJpg = new Map();          // url -> Buffer, las últimas 60
webhook.get('/foto/:clave.jpg', async (req, res) => {
    let url;
    try {
        url = new URL(Buffer.from(req.params.clave, 'base64url').toString());
    } catch {
        return res.status(400).end();
    }
    if (url.protocol !== 'https:' || !HOSTS_FOTOS.includes(url.hostname)) return res.status(404).end();
    try {
        let jpg = fotosJpg.get(url.href);
        if (!jpg) {
            const r = await axios.get(url.href, { responseType: 'arraybuffer', timeout: 15000, maxContentLength: 8 * 1024 * 1024 });
            jpg = await sharp(Buffer.from(r.data))
                .rotate()
                .resize(1080, 1080, { fit: 'inside', withoutEnlargement: true })
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: 82, mozjpeg: true })
                .toBuffer();
            fotosJpg.set(url.href, jpg);
            if (fotosJpg.size > 60) fotosJpg.delete(fotosJpg.keys().next().value);
        }
        res.set('Cache-Control', 'public, max-age=86400').type('image/jpeg').send(jpg);
    } catch (e) {
        console.error('❌ foto WhatsApp:', e.message);
        res.status(502).end();
    }
});

const panel = express.Router();

const quien = (req) => (req.admin && (req.admin.usuario || req.admin.nombre)) || 'panel';

panel.get('/chats', async (req, res) => {
    try {
        const chats = await WhatsAppChat.find().sort({ ultimoMensajeAt: -1 }).limit(100)
            .populate('clienteId', 'nombre').lean();
        const ahora = new Date();
        res.json({
            activo: String(process.env.WHATSAPP_AGENTE_ACTIVO).toLowerCase() === 'true',
            soloPrueba: Boolean(String(process.env.WHATSAPP_AGENTE_SOLO || '').trim()),
            chats: chats.map((c) => ({
                subscriberId: c.subscriberId,
                telefono: c.telefono,
                cliente: c.clienteId ? String(c.clienteId.nombre || '').split('-')[0].trim() : '',
                ultimoMensajeAt: c.ultimoMensajeAt,
                ultimoTexto: c.ultimoTexto,
                pausado: W.pausado(c, ahora),
                pausadoHasta: c.pausadoHasta,
                motivoPausa: c.motivoPausa,
                pausadoPor: c.pausadoPor,
                pedidos: c.pedidos || 0,
            })),
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

panel.post('/pausar', async (req, res) => {
    const id = String((req.body && req.body.subscriberId) || '');
    const horas = Math.min(Math.max(Number(req.body && req.body.horas) || W.PAUSA_H, 1), 24 * 14);
    const chat = await W.pausar(id, { horas, motivo: 'Pausado desde el panel', por: quien(req) });
    if (!chat) return res.status(404).json({ error: 'No encontré ese chat.' });
    res.json({ ok: true, pausadoHasta: chat.pausadoHasta });
});

panel.post('/reanudar', async (req, res) => {
    const chat = await W.reanudar(String((req.body && req.body.subscriberId) || ''));
    if (!chat) return res.status(404).json({ error: 'No encontré ese chat.' });
    res.json({ ok: true });
});

module.exports = { webhook, panel };

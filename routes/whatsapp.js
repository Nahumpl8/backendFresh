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
 * `meta`: la Cloud API de Meta directo (utils/whatsappCloud.js).
 *   GET  /api/whatsapp/meta   verificación del webhook (hub.verify_token)
 *   POST /api/whatsapp/meta   mensajes, ecos, historial y contactos; firmado con META_APP_SECRET.
 *   Se contesta 200 de inmediato: Meta reintenta si tardamos.
 *   GET  /api/whatsapp/meta/conectar   página para conectar un número (Embedded Signup)
 *   POST /api/whatsapp/meta/conectado  { clave, code, wabaId, phoneNumberId }
 *   POST /api/whatsapp/meta/historial  { clave, phoneNumberId }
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

const meta = express.Router();

meta.get('/', (req, res) => {
    const token = process.env.WHATSAPP_VERIFY_TOKEN || '';
    if (token && req.query['hub.mode'] === 'subscribe' && igualSeguro(req.query['hub.verify_token'], token)) {
        return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
    }
    res.status(403).end();
});

meta.post('/', (req, res) => {
    const cloud = require('../utils/whatsappCloud');
    if (!cloud.firmaValida(req.rawBody, req.get('x-hub-signature-256'))) return res.status(401).end();
    res.sendStatus(200);
    const leido = cloud.leerWebhook(req.body);
    const { mensajes, ecos } = leido;
    // Sin números: solo para saber que Meta sí entrega (la app sigue sin publicar).
    const n = { mensajes: mensajes.length, ecos: ecos.length, historial: leido.historial.length, contactos: leido.contactos.length };
    if (n.mensajes || n.ecos || n.historial || n.contactos) console.log('📨 WhatsApp Cloud webhook:', JSON.stringify(n));
    (async () => {
        await cloud.guardarWebhook(leido);
        // Primero los ecos: si el equipo ya contestó, el agente no debe hablar encima.
        for (const e of ecos) await W.registrarEco(e).catch((err) => console.error('❌ eco WhatsApp:', err.message));
        for (const m of mensajes) {
            await W.atender({ canal: 'cloud', phoneNumberId: m.phoneNumberId, waId: m.waId, mensajeId: m.id, texto: m.texto });
        }
    })().catch(() => {});
});

/**
 * GET /api/whatsapp/meta/conectar — página para conectar un número en
 * coexistencia con el registro de Meta (Embedded Signup): se escanea un QR
 * desde la app WhatsApp Business del celular. Al terminar manda el código a
 * /conectado, que suscribe la app; el historial se pide aparte (/historial).
 * Pide la palabra de WHATSAPP_VERIFY_TOKEN para que nadie más la use.
 */
meta.get('/conectar', (req, res) => {
    const cloud = require('../utils/whatsappCloud');
    const configId = process.env.META_CONFIG_ID || '';
    res.type('html').send(paginaConectar({ appId: cloud.APP_ID(), configId, version: process.env.META_GRAPH_VERSION || 'v23.0' }));
});

meta.post('/conectado', async (req, res) => {
    const token = process.env.WHATSAPP_VERIFY_TOKEN || '';
    const b = req.body || {};
    if (!token || !igualSeguro(b.clave, token)) return res.status(401).json({ error: 'Palabra incorrecta.' });
    const ids = [b.code, b.wabaId, b.phoneNumberId].map((x) => String(x || ''));
    if (!ids[0] || !/^\d+$/.test(ids[1]) || !/^\d+$/.test(ids[2])) return res.status(400).json({ error: 'Faltan datos del registro.' });
    try {
        const resumen = await require('../utils/whatsappCloud').terminarConexion({ code: ids[0], wabaId: ids[1], phoneNumberId: ids[2] });
        res.json({ ok: true, wabaId: ids[1], phoneNumberId: ids[2], pasos: resumen });
    } catch (e) {
        console.error('❌ conectar WhatsApp Cloud:', e.message);
        res.status(502).json({ error: e.message });
    }
});

/** POST /api/whatsapp/meta/historial { clave, phoneNumberId } — pide contactos e historial (24 h tras conectar). */
meta.post('/historial', async (req, res) => {
    const token = process.env.WHATSAPP_VERIFY_TOKEN || '';
    const b = req.body || {};
    if (!token || !igualSeguro(b.clave, token)) return res.status(401).json({ error: 'Palabra incorrecta.' });
    const id = String(b.phoneNumberId || '');
    if (!/^\d+$/.test(id)) return res.status(400).json({ error: 'Falta el número.' });
    try {
        res.json({ ok: true, pasos: await require('../utils/whatsappCloud').pedirHistorial(id) });
    } catch (e) {
        console.error('❌ historial WhatsApp Cloud:', e.message);
        res.status(502).json({ error: e.message });
    }
});

function paginaConectar({ appId, configId, version }) {
    const j = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conectar WhatsApp · Fresh Market</title>
<style>
  body{font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;color:#1d2a1f}
  h1{font-size:22px} input,button{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid #b9c7bb;width:100%;box-sizing:border-box}
  button{background:#1f7a3a;color:#fff;border:0;margin-top:12px;cursor:pointer} button:disabled{opacity:.5}
  pre{background:#f1f5f1;padding:12px;border-radius:8px;white-space:pre-wrap;font-size:13px}
</style></head><body>
<h1>Conectar un número de WhatsApp Business</h1>
<p>Se abre la ventana de Meta. Elige la cuenta, escribe el número y escanea el código QR desde la app <b>WhatsApp Business</b> del celular de ese número. Comparte el historial cuando te lo pregunte.</p>
<label>Palabra de verificación<input id="clave" type="password" autocomplete="off"></label>
<button id="btn" disabled>Conectar número</button>
<p>Después de conectar, y solo cuando ya se vio que llegan los mensajes (hay 24 horas):</p>
<label>Identificador del número<input id="numero" inputmode="numeric" autocomplete="off"></label>
<button id="btnHistorial">Pedir historial y contactos</button>
<pre id="log">Cargando Meta…</pre>
<script>
  const APP_ID = ${j(appId)}, CONFIG_ID = ${j(configId)}, VERSION = ${j(version)};
  const log = (t) => { document.getElementById('log').textContent += '\\n' + t; };
  let sesion = null, codigo = null;
  window.fbAsyncInit = () => {
    FB.init({ appId: APP_ID, autoLogAppEvents: true, xfbml: false, version: VERSION });
    document.getElementById('log').textContent = CONFIG_ID ? 'Listo.' : 'Falta META_CONFIG_ID en el servidor.';
    document.getElementById('btn').disabled = !CONFIG_ID;
  };
  window.addEventListener('message', (ev) => {
    if (!/(^|\\.)facebook\\.com$/.test(new URL(ev.origin).hostname)) return;
    let d; try { d = JSON.parse(ev.data); } catch { return; }
    if (d.type !== 'WA_EMBEDDED_SIGNUP') return;
    log('Meta: ' + d.event);
    if (/^FINISH/.test(d.event)) { sesion = d.data; terminar(); }
    if (d.event === 'CANCEL' || d.event === 'ERROR') log(JSON.stringify(d.data));
  });
  document.getElementById('btn').onclick = () => {
    if (!document.getElementById('clave').value) return log('Escribe la palabra de verificación.');
    FB.login((r) => {
      if (r.authResponse && r.authResponse.code) { codigo = r.authResponse.code; terminar(); }
      else log('No se completó el registro.');
    }, { config_id: CONFIG_ID, response_type: 'code', override_default_response_type: true,
         extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } });
  };
  document.getElementById('btnHistorial').onclick = async () => {
    const r = await fetch('historial', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: document.getElementById('clave').value, phoneNumberId: document.getElementById('numero').value.trim() }) });
    log(JSON.stringify(await r.json(), null, 2));
  };
  async function terminar() {
    if (!sesion || !codigo) return;
    log('Guardando la conexión…');
    const r = await fetch('conectado', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: document.getElementById('clave').value, code: codigo, wabaId: sesion.waba_id, phoneNumberId: sesion.phone_number_id }) });
    log(JSON.stringify(await r.json(), null, 2));
    if (r.ok) document.getElementById('numero').value = sesion.phone_number_id;
    codigo = null;
  }
</script>
<script async defer crossorigin="anonymous" src="https://connect.facebook.net/es_LA/sdk.js"></script>
</body></html>`;
}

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
                canal: c.canal || 'manychat',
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

module.exports = { webhook, meta, panel };

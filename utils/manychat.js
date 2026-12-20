/**
 * Envío de mensajes de WhatsApp por la API de ManyChat.
 *
 *   POST https://api.manychat.com/fb/sending/sendContent
 *   { subscriber_id, data: { version: 'v2', content: { type: 'whatsapp', messages } } }
 *
 * Solo sirve dentro de las 24 h después del último mensaje del cliente (es una
 * respuesta, no un envío masivo). Sin `message_tag`: con él ManyChat rechaza
 * los envíos de WhatsApp.
 *
 * En staging, o sin MANYCHAT_API_KEY, no se manda nada: los mensajes quedan en
 * `bandeja` (memoria) y en el log, para las pruebas. MANYCHAT_EN_STAGING=true
 * permite mandar desde staging a propósito.
 */
const axios = require('axios');
const { esStaging } = require('./entorno');

const URL = 'https://api.manychat.com/fb/sending/sendContent';
const MAX_TEXTO = 4000;            // WhatsApp corta en 4096
const BASE_URL = process.env.BASE_URL || 'https://backendfresh-production.up.railway.app';

/**
 * WhatsApp solo acepta JPEG y PNG, y las fotos del catálogo son WebP: esas se
 * mandan por /api/whatsapp/foto/<url en base64url>.jpg (routes/whatsapp.js),
 * que las convierte.
 */
function urlImagen(u) {
    if (/\.(jpe?g|png)(\?|$)/i.test(u)) return u;
    return `${BASE_URL}/api/whatsapp/foto/${Buffer.from(u).toString('base64url')}.jpg`;
}

const bandeja = [];                // lo que se habría mandado (pruebas)

const puedeEnviar = () => Boolean(process.env.MANYCHAT_API_KEY) &&
    (!esStaging() || String(process.env.MANYCHAT_EN_STAGING).toLowerCase() === 'true');

/** Parte un texto largo en mensajes, cortando en saltos de línea. */
function partirTexto(texto) {
    const partes = [];
    let resto = String(texto || '').trim();
    while (resto.length > MAX_TEXTO) {
        let corte = resto.lastIndexOf('\n', MAX_TEXTO);
        if (corte < MAX_TEXTO / 2) corte = MAX_TEXTO;
        partes.push(resto.slice(0, corte).trim());
        resto = resto.slice(corte).trim();
    }
    if (resto) partes.push(resto);
    return partes;
}

/**
 * Manda mensajes a un suscriptor. `mensajes`: [{ texto } | { imagen: url }].
 * Devuelve { ok, enviados } y nunca lanza.
 */
async function enviar(subscriberId, mensajes) {
    const messages = [];
    for (const m of mensajes) {
        if (m.imagen) messages.push({ type: 'image', url: urlImagen(m.imagen) });
        else for (const t of partirTexto(m.texto)) messages.push({ type: 'text', text: t });
    }
    if (!messages.length) return { ok: true, enviados: 0 };

    if (!puedeEnviar()) {
        bandeja.push({ subscriberId: String(subscriberId), messages, at: new Date() });
        if (bandeja.length > 200) bandeja.shift();
        console.log(`📭 ManyChat (sin enviar) → ${subscriberId}: ${messages.map((x) => x.text || `[imagen]`).join(' | ').slice(0, 300)}`);
        return { ok: true, enviados: messages.length, simulado: true };
    }

    // ManyChat acepta hasta 10 mensajes por envío.
    let enviados = 0;
    for (let i = 0; i < messages.length; i += 10) {
        try {
            const r = await axios.post(URL, {
                subscriber_id: String(subscriberId),
                data: { version: 'v2', content: { type: 'whatsapp', messages: messages.slice(i, i + 10) } },
            }, {
                headers: { Authorization: `Bearer ${process.env.MANYCHAT_API_KEY}` },
                timeout: 40000,            // con imágenes ManyChat espera a descargarlas
                validateStatus: () => true,
            });
            if (r.status >= 300 || (r.data && r.data.status !== 'success')) {
                console.error('❌ ManyChat sendContent:', r.status, JSON.stringify(r.data).slice(0, 300));
                return { ok: false, enviados };
            }
            enviados += Math.min(10, messages.length - i);
        } catch (e) {
            console.error('❌ ManyChat sendContent:', e.message);
            return { ok: false, enviados };
        }
    }
    return { ok: true, enviados };
}

/**
 * Dispara una automatización de ManyChat (sendFlow). Sirve para lo que la API
 * no manda por WhatsApp, como archivos: la lista de precios en PDF vive en una
 * automatización. Devuelve { ok } y nunca lanza.
 */
async function enviarFlujo(subscriberId, flowNs) {
    if (!puedeEnviar()) {
        bandeja.push({ subscriberId: String(subscriberId), flujo: flowNs, at: new Date() });
        console.log(`📭 ManyChat (sin enviar) → ${subscriberId}: [automatización ${flowNs}]`);
        return { ok: true, simulado: true };
    }
    try {
        const r = await axios.post('https://api.manychat.com/fb/sending/sendFlow',
            { subscriber_id: String(subscriberId), flow_ns: flowNs },
            { headers: { Authorization: `Bearer ${process.env.MANYCHAT_API_KEY}` }, timeout: 15000, validateStatus: () => true });
        if (r.status >= 300 || (r.data && r.data.status !== 'success')) {
            console.error('❌ ManyChat sendFlow:', r.status, JSON.stringify(r.data).slice(0, 300));
            return { ok: false };
        }
        return { ok: true };
    } catch (e) {
        console.error('❌ ManyChat sendFlow:', e.message);
        return { ok: false };
    }
}

module.exports = { enviar, enviarFlujo, partirTexto, puedeEnviar, urlImagen, bandeja };

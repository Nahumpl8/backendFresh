/**
 * WhatsApp Cloud API de Meta, directo (sin ManyChat). Pensado para el número de
 * Tizayuca/pueblos en coexistencia con la app WhatsApp Business.
 *
 *   POST https://graph.facebook.com/<versión>/<phone_number_id>/messages
 *   { messaging_product: 'whatsapp', to, type, ... }
 *
 * Nunca marca mensajes como leídos: en coexistencia eso los marcaría también en
 * el celular, y el equipo se guía por los no leídos.
 *
 * Variables (en Railway):
 *   WHATSAPP_CLOUD_TOKEN      token con whatsapp_business_messaging
 *   META_APP_SECRET           firma de los webhooks (X-Hub-Signature-256)
 *   WHATSAPP_VERIFY_TOKEN     palabra para verificar el webhook
 *   META_GRAPH_VERSION        opcional, v23.0 por defecto
 *
 * En staging, o sin token, no se manda nada: queda en `bandeja` y en el log,
 * como en utils/manychat.js. WHATSAPP_CLOUD_EN_STAGING=true lo permite.
 */
const crypto = require('crypto');
const axios = require('axios');
const { esStaging } = require('./entorno');
const { partirTexto, urlImagen } = require('./manychat');

const graph = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
const bandeja = [];

const puedeEnviar = () => Boolean(process.env.WHATSAPP_CLOUD_TOKEN) &&
    (!esStaging() || String(process.env.WHATSAPP_CLOUD_EN_STAGING).toLowerCase() === 'true');

const cabeceras = () => ({ Authorization: `Bearer ${process.env.WHATSAPP_CLOUD_TOKEN}` });

/** ¿La firma del webhook corresponde al cuerpo crudo? */
function firmaValida(cuerpoCrudo, firma) {
    const secreto = process.env.META_APP_SECRET || '';
    if (!secreto || !cuerpoCrudo || !/^sha256=[0-9a-f]{64}$/.test(String(firma || ''))) return false;
    const esperada = Buffer.from('sha256=' + crypto.createHmac('sha256', secreto).update(cuerpoCrudo).digest('hex'));
    const recibida = Buffer.from(String(firma));
    return esperada.length === recibida.length && crypto.timingSafeEqual(esperada, recibida);
}

async function post(phoneNumberId, cuerpo) {
    try {
        const r = await axios.post(`${graph()}/${phoneNumberId}/messages`,
            { messaging_product: 'whatsapp', recipient_type: 'individual', ...cuerpo },
            { headers: cabeceras(), timeout: 30000, validateStatus: () => true });
        if (r.status >= 300) {
            console.error('❌ WhatsApp Cloud:', r.status, JSON.stringify(r.data).slice(0, 300));
            return false;
        }
        return true;
    } catch (e) {
        console.error('❌ WhatsApp Cloud:', e.message);
        return false;
    }
}

/**
 * Manda mensajes a un número. `mensajes`: [{ texto } | { imagen: url } | { documento: { id, nombre, pie } }].
 * Devuelve { ok, enviados } y nunca lanza.
 */
async function enviar(phoneNumberId, to, mensajes) {
    const cuerpos = [];
    for (const m of mensajes) {
        if (m.imagen) cuerpos.push({ type: 'image', image: { link: urlImagen(m.imagen) } });
        else if (m.documento) cuerpos.push({ type: 'document', document: { id: m.documento.id, filename: m.documento.nombre, caption: m.documento.pie || undefined } });
        else for (const t of partirTexto(m.texto)) cuerpos.push({ type: 'text', text: { body: t, preview_url: true } });
    }
    if (!cuerpos.length) return { ok: true, enviados: 0 };

    if (!puedeEnviar()) {
        bandeja.push({ phoneNumberId: String(phoneNumberId), to: String(to), cuerpos, at: new Date() });
        if (bandeja.length > 200) bandeja.shift();
        console.log(`📭 WhatsApp Cloud (sin enviar) → …${String(to).slice(-4)}: ${cuerpos.map((c) => (c.text && c.text.body) || `[${c.type}]`).join(' | ').slice(0, 300)}`);
        return { ok: true, enviados: cuerpos.length, simulado: true };
    }

    // Uno por uno y en orden: WhatsApp no garantiza el orden de envíos en paralelo.
    let enviados = 0;
    for (const c of cuerpos) {
        if (!(await post(phoneNumberId, { to: String(to), ...c }))) return { ok: false, enviados };
        enviados += 1;
    }
    return { ok: true, enviados };
}

/**
 * Sube un archivo a Meta y devuelve su id de media (vale 30 días), o null.
 * Se guarda en memoria por `clave` para no subir el mismo PDF en cada envío.
 */
const subidos = new Map();          // `${phoneNumberId}:${clave}` -> { id, at }
const VIDA_MEDIA_MS = 25 * 24 * 3600 * 1000;
async function subirArchivo(phoneNumberId, { clave, buffer, nombre, tipo = 'application/pdf' }) {
    const k = `${phoneNumberId}:${clave}`;
    const previo = subidos.get(k);
    if (previo && Date.now() - previo.at < VIDA_MEDIA_MS) return previo.id;
    if (!puedeEnviar()) return `simulado-${clave}`;
    try {
        const form = new FormData();
        form.append('messaging_product', 'whatsapp');
        form.append('type', tipo);
        form.append('file', new Blob([buffer], { type: tipo }), nombre);
        const r = await fetch(`${graph()}/${phoneNumberId}/media`, { method: 'POST', headers: cabeceras(), body: form });
        const datos = await r.json().catch(() => ({}));
        if (!r.ok || !datos.id) {
            console.error('❌ WhatsApp Cloud media:', r.status, JSON.stringify(datos).slice(0, 300));
            return null;
        }
        subidos.set(k, { id: datos.id, at: Date.now() });
        return datos.id;
    } catch (e) {
        console.error('❌ WhatsApp Cloud media:', e.message);
        return null;
    }
}

/**
 * Traduce un mensaje entrante a texto para el agente (hoy solo lee texto).
 * Los botones y listas se leen por su título; la ubicación, como enlace.
 */
function textoDeMensaje(m) {
    switch (m && m.type) {
        case 'text': return m.text && m.text.body;
        case 'button': return m.button && m.button.text;
        case 'interactive': {
            const i = m.interactive || {};
            return (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '';
        }
        case 'location': {
            const l = m.location || {};
            return `📍 (mandó su ubicación: https://www.google.com/maps?q=${l.latitude},${l.longitude}${l.name ? ` — ${l.name}` : ''})`;
        }
        default: return '';          // foto, audio, sticker…: recibir() pone el aviso
    }
}

/**
 * Saca de un webhook de Meta lo que le importa al agente:
 *   mensajes: de clientes al número ({ phoneNumberId, waId, id, nombre, texto, tipo })
 *   ecos:     lo que el equipo mandó desde la app del celular ({ phoneNumberId, waId })
 * Los estados de entrega y la sincronización de historial se ignoran aquí.
 */
function leerWebhook(cuerpo) {
    const mensajes = [];
    const ecos = [];
    if (!cuerpo || cuerpo.object !== 'whatsapp_business_account') return { mensajes, ecos };
    for (const entrada of cuerpo.entry || []) {
        for (const cambio of entrada.changes || []) {
            const v = cambio.value || {};
            const phoneNumberId = v.metadata && v.metadata.phone_number_id;
            if (!phoneNumberId) continue;
            if (cambio.field === 'messages') {
                const nombres = new Map((v.contacts || []).map((c) => [c.wa_id, c.profile && c.profile.name]));
                for (const m of v.messages || []) {
                    if (!m.from) continue;
                    mensajes.push({
                        phoneNumberId, waId: m.from, id: m.id, tipo: m.type,
                        nombre: nombres.get(m.from) || '', texto: textoDeMensaje(m) || '',
                    });
                }
            } else if (cambio.field === 'smb_message_echoes') {
                for (const e of v.message_echoes || []) if (e.to) ecos.push({ phoneNumberId, waId: e.to });
            }
        }
    }
    return { mensajes, ecos };
}

module.exports = { enviar, subirArchivo, firmaValida, leerWebhook, textoDeMensaje, puedeEnviar, bandeja };

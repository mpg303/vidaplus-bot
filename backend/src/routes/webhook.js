// ============================================================
// Webhook de WhatsApp (Meta Cloud API).
//
// GET  /webhook  → verificación inicial de Meta
//                  (hub.mode, hub.verify_token, hub.challenge)
// POST /webhook  → mensajes entrantes y estados de entrega.
//
// Flujo de un mensaje entrante:
//  1. Se guarda como CLIENTE.
//  2. Se marca como leído en Meta.
//  3. Si el bot puede responder (no pausado, sin humano activo),
//     se envía la respuesta automática y se programa el seguimiento 24h.
//  4. Si hay humano activo, el seguimiento se cancela (ya hay atención).
// ============================================================
const express = require('express');
const crypto = require('crypto');
const { cfg, NUMEROS_BLOQUEADOS } = require('../config');
const db = require('../db');
const { sendText, markAsRead, bloquearUsuarioMeta } = require('../services/send');
const { decidirRespuesta, detectarIdioma } = require('../services/autoReply');
const iaPrompts = require('../services/iaPrompts');
const { enviarFormaTarjeta, mensajeInstruccionesForma } = require('../services/formaTarjeta');
const { enviarFormaProyecto, mensajeInstruccionesFormaProyecto } = require('../services/formaProyecto');
const followup = require('../services/followup');

const router = express.Router();

// ---- Verificación del webhook (la hace Meta una sola vez al configurar) ----
router.get('/', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === cfg.metaVerifyToken && cfg.metaVerifyToken) {
    console.log('[webhook] verificación OK');
    return res.status(200).send(challenge);
  }
  console.warn('[webhook] verificación FALLIDA');
  return res.sendStatus(403);
});

// ---- Verificación opcional de firma (si se define META_APP_SECRET) ----
function firmaValida(req) {
  if (!cfg.metaAppSecret) return true; // sin secreto, se acepta (modo scaffold)
  const firma = req.headers['x-hub-signature-256'] || '';
  const esperada =
    'sha256=' +
    crypto.createHmac('sha256', cfg.metaAppSecret).update(req.rawBody || '').digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada));
  } catch {
    return false;
  }
}

// ---- Recepción de eventos ----
router.post('/', async (req, res) => {
  // Responder 200 de inmediato: Meta reintenta si tardamos.
  res.sendStatus(200);

  if (!firmaValida(req)) {
    console.warn('[webhook] firma inválida, se ignora el evento');
    return;
  }

  try {
    const body = req.body;
    if (body.object !== 'whatsapp_business_account') return;

    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        if (value.messaging_product !== 'whatsapp') continue;

        // --- Estados de entrega (sent/delivered/read/failed) ---
        for (const st of value.statuses || []) {
          if (st.id && st.status) {
            db.updateMessageStatus(st.id, st.status, st.errors);
            if (st.status === 'failed' && st.errors?.length) {
              console.error('[webhook] entrega FALLIDA:', JSON.stringify(st.errors));
            }
          }
        }

        // --- Mensajes entrantes ---
        const contactos = {};
        for (const c of value.contacts || []) contactos[c.wa_id] = c.profile?.name;

        for (const msg of value.messages || []) {
          await procesarMensajeEntrante(msg, contactos[msg.from]);
        }
      }
    }
  } catch (e) {
    console.error('[webhook] error procesando evento:', e);
  }
});

/** Extrae el texto legible según el tipo de mensaje de Meta. */
function extraerTexto(msg) {
  switch (msg.type) {
    case 'text':
      return msg.text?.body || '';
    case 'button':
      return msg.button?.text || '[botón]';
    case 'interactive': {
      const r = msg.interactive || {};
      return r.button_reply?.title || r.list_reply?.title || '[interactivo]';
    }
    case 'image':
      return '[imagen recibida]';
    case 'audio':
      return '[nota de voz recibida]';
    case 'video':
      return '[video recibido]';
    case 'document':
      return '[documento recibido]';
    case 'location':
      return '[ubicación recibida]';
    default:
      return `[mensaje tipo ${msg.type}]`;
  }
}

async function procesarMensajeEntrante(msg, nombrePerfil) {
  const waId = msg.from;

  // 0. NÚMEROS BLOQUEADOS (orden de Jesus, 2026-11-29): silencio
  //    total. No se responde, no se crea conversación, no se guarda
  //    el mensaje como parte de ninguna conversación y no se marca
  //    needsHuman. Va ANTES de upsertConversation y de cualquier
  //    respuesta. Lo ÚNICO que queda es el registro del intento en
  //    el estado (data.intentosBloqueados en Supabase, ver db.js)
  //    para que la vigilancia externa avise a Jesus una vez por
  //    mensaje. Además se intenta el bloqueo a nivel de Meta
  //    (best effort, sin await: nunca frena ni rompe el webhook;
  //    si Meta ya lo bloqueó, sus mensajes ni siquiera llegarán).
  if (NUMEROS_BLOQUEADOS.includes(waId)) {
    console.log(`[webhook] mensaje IGNORADO de número bloqueado — ${waId}`);
    try {
      db.registrarIntentoBloqueado(waId, extraerTexto(msg));
    } catch (e) {
      console.error('[webhook] no se pudo registrar el intento bloqueado:', e.message);
    }
    bloquearUsuarioMeta(waId).catch(() => {});
    return;
  }

  const texto = extraerTexto(msg);
  const conv = db.upsertConversation(waId, nombrePerfil);

  // 1. Guardar como CLIENTE
  db.addMessage({
    conversationId: conv.id,
    waId,
    sender: 'CLIENTE',
    type: msg.type || 'text',
    text: texto,
    metaId: msg.id || null,
  });
  markAsRead(msg.id).catch(() => {});

  // 2. Decidir respuesta automática. Se pasa también el TIPO de
  //    mensaje de Meta (text, audio, location, image…): un mensaje
  //    que no es texto jamás debe guardarse como dato del flujo;
  //    el bot pide el dato en texto.
  const decision = decidirRespuesta(conv, texto, msg.type || 'text');

  // 2b. CAPA DE PROMPTS IA (sección «🧩 Prompts» del panel):
  //     SOLO si la decisión es «otro» (ningún flujo fijo cubrió
  //     el mensaje) y es un texto real, se consulta el prompt
  //     ACTIVO del dueño. Si la capa devuelve texto, sustituye
  //     SOLO el texto de la decisión; intent, seguimiento y
  //     demás comportamiento quedan como siempre. Sin clave IA
  //     o sin prompt activo devuelve null y nada cambia.
  if (iaPrompts.debeConsultarIA(decision, msg.type || 'text')) {
    const r = await iaPrompts.responderConPromptActivo({
      texto,
      idioma: detectarIdioma(texto),
    });
    if (r && r.texto) decision.texto = r.texto;
  }

  if (!decision.responder) {
    // Hay humano activo o bot pausado: no interrumpir.
    // Si hay humano activo, se cancela cualquier seguimiento pendiente.
    if (decision.motivo === 'especialista activo recientemente') {
      followup.cancelar(conv.id, 'especialista atendiendo');
    }
    console.log(`[webhook] sin autorespuesta (${decision.motivo}) — ${waId}`);
    return;
  }

  // Si el cliente pide humano, se marca para que un especialista lo tome.
  if (decision.intent === 'humano' || decision.intent === 'emergencia') {
    db.setNeedsHuman(conv.id, true);
  }

  // 3. Enviar la respuesta del BOT
  try {
    const metaId = await sendText(waId, decision.texto);
    db.addMessage({
      conversationId: conv.id,
      waId,
      sender: 'BOT',
      type: 'text',
      text: decision.texto,
      metaId,
      status: 'sent',
      flags: { intent: decision.intent, auto: true },
    });
  } catch (e) {
    console.error('[webhook] no se pudo enviar autorespuesta:', e.message);
    db.addMessage({
      conversationId: conv.id,
      waId,
      sender: 'BOT',
      type: 'text',
      text: decision.texto,
      status: 'failed',
      flags: { intent: decision.intent, auto: true, error: e.message },
    });
    return; // sin respuesta enviada no se programa seguimiento
  }

  // 3b. Si el flujo de cotización/pedido se completó, se deja ARMADA en
  //     la conversación la confirmación para el cliente con el formato
  //     del dueño (ver armarConfirmacion en autoReply.js). NO se envía
  //     al cliente: Jesus completa a mano el número de orden (la planta
  //     no se incluye nunca) y la manda él desde el panel. Se guarda
  //     como mensaje BOT sin metaId ni estado de envío (no salió a Meta)
  //     y se marca la conversación para atención humana.
  if (decision.confirmacionArmada) {
    db.addMessage({
      conversationId: conv.id,
      waId,
      sender: 'BOT',
      type: 'text',
      text: decision.confirmacionArmada,
      status: null,
      flags: {
        tipo: 'confirmacion_armada',
        pendienteCompletar: ['orderNumber'],
        auto: true,
      },
    });
    db.setNeedsHuman(conv.id, true);
    console.log(`[webhook] confirmación armada en panel (pendiente número de orden) — ${waId}`);
  }

  // 3c. TARJETA DE CRÉDITO (orden de Jesus, 2026-10-21): si el
  //     cliente eligió pagar con tarjeta de crédito, se le envía
  //     AUTOMÁTICAMENTE la forma de autorización como documento
  //     de WhatsApp, seguida del mensaje con las instrucciones
  //     (llenarla en digital, firmarla y devolverla + las 4 fotos:
  //     tarjeta e ID por ambos lados). Se abre la espera de
  //     documentos en la conversación (docsTarjeta 'pendiente'):
  //     autoReply registra lo que vaya llegando y avisa lo que
  //     falte; al completarse marca needsHuman con el estado
  //     'completo' para que la vigilancia avise a Jesus.
  if (decision.formaTarjeta) {
    const idiomaForma = decision.idiomaForma || 'es';
    db.setDocsTarjeta(conv.id, {
      estado: 'pendiente',
      forma: false,
      fotos: 0,
      idioma: idiomaForma,
      // Monto que salió pre-llenado en la forma (null si la orden
      // no tenía un único total de crédito calculable).
      monto: decision.montoForma || null,
      enviadoAt: new Date().toISOString(),
      completadoAt: null,
    });
    try {
      const metaIdDoc = await enviarFormaTarjeta(waId, decision.montoForma);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'document',
        text: '[forma de autorización de tarjeta de crédito enviada]',
        metaId: metaIdDoc,
        status: 'sent',
        flags: { tipo: 'forma_tarjeta', auto: true },
      });
      const instrucciones = mensajeInstruccionesForma(idiomaForma);
      const metaIdTxt = await sendText(waId, instrucciones);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'text',
        text: instrucciones,
        metaId: metaIdTxt,
        status: 'sent',
        flags: { intent: 'docs_tarjeta', auto: true },
      });
      console.log(`[webhook] forma de autorización de tarjeta enviada — ${waId}`);
    } catch (e) {
      console.error('[webhook] no se pudo enviar la forma de tarjeta:', e.message);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'document',
        text: '[forma de autorización de tarjeta de crédito enviada]',
        status: 'failed',
        flags: { tipo: 'forma_tarjeta', auto: true, error: e.message },
      });
    }
  }

  // 3d. PAGAR DESPUÉS DE LA TIRADA (orden de Jesus, 2026-11-04):
  //     si el cliente pidió pagar después de la entrega, se le
  //     envía AUTOMÁTICAMENTE la forma de información del
  //     proyecto como documento de WhatsApp, seguida del mensaje
  //     con las instrucciones (llenarla con los datos de la
  //     propiedad, del contratista y del dueño, y devolverla por
  //     aquí). Se abre la espera de la forma en la conversación
  //     (formaProyecto 'pendiente'): cuando el cliente la
  //     devuelve, autoReply confirma la recepción y el caso
  //     queda con el equipo (la conversación ya quedó marcada
  //     needsHuman por autoReply: la aprobación de esa forma de
  //     pago la decide Jesus, y la orden NO se cerró).
  if (decision.formaProyecto) {
    const idiomaForma = decision.idiomaForma || 'es';
    db.setFormaProyecto(conv.id, {
      estado: 'pendiente',
      idioma: idiomaForma,
      enviadoAt: new Date().toISOString(),
      recibidaAt: null,
    });
    db.setNeedsHuman(conv.id, true);
    try {
      const metaIdDoc = await enviarFormaProyecto(waId);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'document',
        text: '[forma de información del proyecto enviada]',
        metaId: metaIdDoc,
        status: 'sent',
        flags: { tipo: 'forma_proyecto', auto: true },
      });
      const instrucciones = mensajeInstruccionesFormaProyecto(idiomaForma);
      const metaIdTxt = await sendText(waId, instrucciones);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'text',
        text: instrucciones,
        metaId: metaIdTxt,
        status: 'sent',
        flags: { intent: 'forma_proyecto', auto: true },
      });
      console.log(`[webhook] forma de información del proyecto enviada — ${waId}`);
    } catch (e) {
      console.error('[webhook] no se pudo enviar la forma de información del proyecto:', e.message);
      db.addMessage({
        conversationId: conv.id,
        waId,
        sender: 'BOT',
        type: 'document',
        text: '[forma de información del proyecto enviada]',
        status: 'failed',
        flags: { tipo: 'forma_proyecto', auto: true, error: e.message },
      });
    }
  }

  // 4. Programar el seguimiento 24h (insistencia si no contestan).
  //    Se cancela/reinicia solo con cada mensaje nuevo del cliente.
  followup.programar(conv.id, {
    intent: decision.intent,
    topic: decision.topic,
    questionText: texto,
  });
  console.log(`[webhook] autorespuesta (${decision.intent}) + seguimiento 24h — ${waId}`);
}

module.exports = router;
// Exportado solo para las pruebas de regresión
// (tests/numero-bloqueado.test.js); el router sigue siendo lo que
// monta server.js.
module.exports.procesarMensajeEntrante = procesarMensajeEntrante;

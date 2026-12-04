// ============================================================
// REGLA DEL DUEÑO (2026-12-04 11:24–11:25 CST) — «SIN PRECIO»:
// «Sin precio» / «El precio lo doy yo» / «Después que el
// especialista dé el precio ya puede culminar la orden».
//
// El bot de JMP ya NO cotiza ni muestra NINGÚN precio ni total
// al cliente: ni el precio por yarda de la tabla, ni subtotal/
// total en el resumen o el cierre, ni el recargo del 4% por
// tarjeta expresado en dinero, ni un monto pre-llenado en la
// forma de tarjeta. El precio lo da Jesus personalmente:
//  (a) orden completa en EFECTIVO y en CRÉDITO: ningún texto
//      al cliente contiene «$»; la orden igual queda
//      registrada y con needsHuman;
//  (b) orden sin precio (Fort Worth) sigue completando, con
//      su aviso interno en la armada;
//  (c) pregunta directa de precio (ES y EN): sin cotización,
//      línea breve del especialista y needsHuman; el flujo
//      abre/continúa sin mostrar precios;
//  (d) docsTarjeta completo: needsHuman con su texto fijo
//      intacto (la semántica no se tocó);
//  (e) el número bloqueado sigue en silencio total;
//  (f) CULMINACIÓN TRAS EL ESPECIALISTA: orden escalada por
//      una pregunta de precio → el ESPECIALISTA da el precio
//      en la conversación → el cliente completa lo que falta
//      → la orden CULMINA (registrada/cerrada) y el bot no
//      escribió ningún precio en ningún momento.
// Los totales de la tabla quedan SOLO en la confirmación
// armada interna y en el registro de órdenes.
//
// El arnés replica el de orden-especialista (turnos con
// mensajes CLIENTE/BOT guardados, SIN el paso 3b del webhook)
// y fija AUTOREPLY_HUMAN_PAUSE_MIN=0 ANTES de cargar los
// módulos: en (f) la pausa tras la intervención del
// especialista no debe frenar la culminación que Jesus pidió
// (en producción la pausa es de 2 min: el cliente que responde
// después culmina igual; dentro de la pausa el bot calla,
// como siempre).
// Correr: node tests/sin-precios.test.js
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jmp-sin-precios-test-'));
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.META_ACCESS_TOKEN;
delete process.env.META_PHONE_NUMBER_ID;
delete process.env.LINK_RESENA;
process.env.AUTOREPLY_HUMAN_PAUSE_MIN = '0';

const db = require('../src/db');
const bot = require('../src/services/autoReply');
const webhook = require('../src/routes/webhook');

let ok = 0;
let total = 0;
const fallos = [];
function check(nombre, cond, extra = '') {
  total++;
  if (cond) ok++;
  else fallos.push(`${nombre}${extra ? ` — ${extra}` : ''}`);
}

function turno(conv, texto, tipo = 'text') {
  db.addMessage({ conversationId: conv.id, waId: conv.waId, sender: 'CLIENTE', text: texto });
  const fresca = db.getConversation(conv.id) || conv;
  const d = bot.decidirRespuesta(fresca, texto, tipo);
  if (d.responder && d.texto) {
    db.addMessage({
      conversationId: conv.id,
      waId: conv.waId,
      sender: 'BOT',
      text: d.texto,
      flags: { intent: d.intent, auto: true },
    });
  }
  // SIN réplica del paso 3b del webhook (ver orden-especialista).
  return { d, conv: db.getConversation(conv.id) || conv };
}

let n = 0;
function correr(script, nombre = 'Cliente Sin Precios') {
  const waId = '15551900' + String(++n).padStart(3, '0');
  let conv = db.upsertConversation(waId, nombre);
  const turnos = [];
  for (const paso of script) {
    const r = turno(conv, paso);
    conv = r.conv;
    turnos.push(r);
  }
  return { turnos, conv };
}

const GUION_DALLAS = [
  'Hola, necesito concreto', '10 yardas', '3000 psi', 'Sin aire', 'No pompa',
  '1234 Main St, Dallas TX', 'Mañana', '10:00', 'Am', 'Carlos Ruiz', 'No tengo',
];
const sinDolares = (textos) => textos.every((t) => !/\$/.test(t));

// ---------- (a1) Orden completa en EFECTIVO: sin $ al cliente ----------
{
  const { turnos, conv } = correr([...GUION_DALLAS, 'Efectivo'], 'Efectivo SP');
  const textos = turnos.map((t) => t.d.texto || '');
  const cierre = turnos[turnos.length - 1];
  check('A1-efectivo: NINGÚN mensaje al cliente contiene «$» en todo el flujo',
    sinDolares(textos), textos.find((t) => /\$/.test(t)) || '');
  check('A1-efectivo: la orden se completó (confirmación armada interna)',
    !!cierre.d.confirmacionArmada);
  check('A1-efectivo: la orden quedó registrada en Orders',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1);
  check('A1-efectivo: la conversación quedó needsHuman=true (el precio lo da Jesus)',
    cierre.conv.needsHuman === true);
  check('A1-efectivo: el cierre dice que un especialista confirmará el precio final',
    (cierre.d.texto || '').includes('confirmará el precio final'));
  check('A1-efectivo: el total de la tabla queda SOLO en la armada interna ($1,732.00)',
    (cierre.d.confirmacionArmada || '').includes('Total: $1,732.00'),
    cierre.d.confirmacionArmada || '');
}

// ---------- (a2) Orden completa en CRÉDITO: sin $ y forma sin monto ----------
{
  const { turnos, conv } = correr([...GUION_DALLAS, 'Tarjeta de crédito'], 'Credito SP');
  const textos = turnos.map((t) => t.d.texto || '');
  const cierre = turnos[turnos.length - 1];
  const textoCierre = cierre.d.texto || '';
  check('A2-crédito: NINGÚN mensaje al cliente contiene «$» en todo el flujo',
    sinDolares(textos), textos.find((t) => /\$/.test(t)) || '');
  check('A2-crédito: el cierre trae la nota del recargo SOLO como porcentaje (4%), sin dinero',
    textoCierre.includes('cargo por procesamiento del 4%') && !textoCierre.includes('Total con tarjeta'),
    textoCierre.slice(0, 240));
  check('A2-crédito: la forma de tarjeta sigue saliendo al cerrar con crédito',
    cierre.d.formaTarjeta === true);
  check('A2-crédito: la forma sale SIN monto del bot (montoForma vacío: el precio lo da el especialista)',
    !cierre.d.montoForma, JSON.stringify(cierre.d.montoForma));
  check('A2-crédito: la orden quedó registrada y needsHuman=true',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1 &&
      cierre.conv.needsHuman === true);
}

// ---------- (b) Orden sin precio (Fort Worth) sigue funcionando ----------
{
  const { turnos, conv } = correr([
    'Hola, necesito concreto', '10 yardas', '3000 psi', 'Sin aire', 'No pompa',
    '100 Houston St, Fort Worth TX', 'Mañana', '10:00', 'Am', 'Raúl Díaz', 'No tengo', 'Efectivo',
  ], 'Fort Worth SP');
  const textos = turnos.map((t) => t.d.texto || '');
  const cierre = turnos[turnos.length - 1];
  check('B: NINGÚN mensaje al cliente contiene «$» (Fort Worth)',
    sinDolares(textos), textos.find((t) => /\$/.test(t)) || '');
  check('B: la orden se completó y la armada interna avisa que el precio lo confirma Jesus',
    !!cierre.d.confirmacionArmada &&
      (cierre.d.confirmacionArmada || '').includes('Fuera de Dallas: el precio lo confirma Jesus'),
    cierre.d.confirmacionArmada || '');
  check('B: la orden quedó registrada y needsHuman=true',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1 &&
      cierre.conv.needsHuman === true);
}

// ---------- (c1) Pregunta directa de precio (ES), sin flujo previo ----------
{
  const waId = '15551900' + String(++n).padStart(3, '0');
  const conv = db.upsertConversation(waId, 'Pregunta Precio ES');
  const r = turno(conv, '¿Cuánto cuesta el concreto?');
  const texto = r.d.texto || '';
  check('C1-ES: sin cotización — la respuesta NO contiene «$» ni cifras de la tabla',
    !/\$/.test(texto) && !texto.includes('160'), texto);
  check('C1-ES: responde la línea breve del especialista',
    texto.includes('Un especialista le confirmará el precio'), texto);
  check('C1-ES: el caso quedó escalado (needsHuman) para que Jesus dé el precio',
    r.conv.needsHuman === true);
  check('C1-ES: el flujo de orden abrió (sigue pidiendo los datos)',
    !!r.conv.flow, JSON.stringify(r.conv.flow && r.conv.flow.datos));
}

// ---------- (c2) Pregunta directa de precio (EN) en el paso del pago ----------
{
  const { turnos, conv } = correr([
    'Hi, I need concrete', '8 yards', '5000 psi', 'No air', 'No pump',
    '500 Elm St, Dallas TX', 'Tomorrow', '10:00', 'Am', 'John Smith', "I don't have one",
  ], 'Price Question EN');
  const r = turno(conv, "What's the price per yard?");
  const texto = r.d.texto || '';
  check('C2-EN: sin cotización — la respuesta NO contiene «$»',
    !/\$/.test(texto), texto);
  check('C2-EN: responde la línea del especialista en inglés',
    texto.includes('A specialist will confirm the price'), texto);
  check('C2-EN: el caso quedó escalado (needsHuman) y el flujo sigue en el pago',
    r.conv.needsHuman === true && !!r.conv.flow && !r.conv.flow.datos.pago,
    JSON.stringify(r.conv.flow && r.conv.flow.datos));
  check('C2-EN: ningún mensaje de todo el flujo en inglés contiene «$»',
    sinDolares([...turnos.map((t) => t.d.texto || ''), texto]));
}

// ---------- (d) docsTarjeta completo: semántica intacta ----------
{
  const { turnos, conv } = correr([...GUION_DALLAS, 'Tarjeta de crédito'], 'Docs SP');
  const cierre = turnos[turnos.length - 1];
  // Se abre la espera de documentos igual que el webhook (3c)
  // y se LIMPIA la marca para aislar la del propio camino de
  // documentos: al completarse, manejarDocsTarjeta la pone.
  db.setDocsTarjeta(conv.id, {
    estado: 'pendiente', forma: false, fotos: 0, idioma: 'es',
    monto: cierre.d.montoForma || null,
    enviadoAt: new Date().toISOString(), completadoAt: null,
  });
  db.setNeedsHuman(conv.id, false);
  let r = turno(db.getConversation(conv.id), '', 'document');
  for (let i = 0; i < 4; i++) r = turno(db.getConversation(conv.id), '', 'image');
  const convFin = db.getConversation(conv.id);
  const docsFin = convFin.docsTarjeta || {};
  check('D: al completar forma + 4 fotos, docsTarjeta queda «completo»',
    docsFin.estado === 'completo' && !!docsFin.completadoAt, JSON.stringify(docsFin));
  check('D: el aviso de documentos completos es el texto fijo de siempre (sin precios)',
    (r.d.texto || '').includes('está todo completo') &&
      (r.d.texto || '').includes('Comenzaremos a procesar el pago') &&
      !/\$/.test(r.d.texto || ''),
    (r.d.texto || '').slice(0, 200));
  check('D: documentos completos: la conversación queda needsHuman=true',
    convFin.needsHuman === true);
}

// ---------- (f) Culminación tras que el especialista da el precio ----------
{
  // La orden llega al paso del pago; el cliente pregunta el
  // precio AHÍ (escala), el ESPECIALISTA lo da en la
  // conversación, y el cliente elige el método: la orden
  // CULMINA sin que el bot escriba ningún precio.
  const { turnos, conv } = correr([...GUION_DALLAS], 'Culmina SP');
  const rPrecio = turno(conv, '¿Cuánto sale por la yarda?');
  check('F1: la pregunta de precio en el pago escaló el caso (needsHuman) sin cotizar',
    rPrecio.conv.needsHuman === true && !/\$/.test(rPrecio.d.texto || ''),
    rPrecio.d.texto || '');
  check('F2: el flujo siguió abierto en el paso del pago tras la escalación',
    !!rPrecio.conv.flow && !rPrecio.conv.flow.datos.pago);

  // El especialista (Jesus) da el precio EN la conversación,
  // como haría desde el panel: su mensaje limpia la marca.
  db.addMessage({
    conversationId: conv.id,
    waId: conv.waId,
    sender: 'ESPECIALISTA',
    text: 'Buenas, le confirmo el precio de su orden: $1,732.00 ya con taxes incluidos.',
  });
  const trasEspecialista = db.getConversation(conv.id);
  check('F3: el mensaje del especialista limpió la marca needsHuman',
    trasEspecialista.needsHuman === false, JSON.stringify(trasEspecialista.needsHuman));

  // El cliente completa lo que falta (el método de pago):
  const rFin = turno(trasEspecialista, 'Efectivo');
  const textoFin = rFin.d.texto || '';
  check('F4: la orden CULMINÓ tras el precio del especialista (confirmación armada)',
    !!rFin.d.confirmacionArmada, textoFin.slice(0, 200));
  check('F5: la orden culminada quedó registrada en Orders',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1);
  check('F6: al culminar, la conversación queda con el especialista (needsHuman, punto de completado)',
    rFin.conv.needsHuman === true);
  check('F7: el cierre del bot NO trae la frase de despertar ni ningún precio',
    !textoFin.includes('El especialista no le contestó') && !/\$/.test(textoFin), textoFin.slice(0, 200));
  // Ningún mensaje del BOT en TODA la conversación trae «$»:
  // el único monto que el cliente vio lo escribió el especialista.
  const mensajesBot = db.getMessages(conv.id).filter((m) => m.sender === 'BOT');
  check('F8: ningún mensaje del BOT en toda la conversación contiene «$»',
    mensajesBot.every((m) => !/\$/.test(m.text || '')),
    (mensajesBot.find((m) => /\$/.test(m.text || '')) || {}).text || '');
  const mensajesEsp = db.getMessages(conv.id).filter((m) => m.sender === 'ESPECIALISTA');
  check('F9: el precio que vio el cliente lo escribió el ESPECIALISTA, no el bot',
    mensajesEsp.length === 1 && /\$1,732\.00/.test(mensajesEsp[0].text || ''));
}

// ---------- (e) El número bloqueado sigue en silencio total ----------
(async () => {
  const BLOQUEADO = '19565457156';
  const antes = db.listConversations().length;
  const intentosAntes = db.listIntentosBloqueados().length;
  await webhook.procesarMensajeEntrante(
    { from: BLOQUEADO, id: 'wamid.sinprecios1', type: 'text', text: { body: '¿Cuánto cuesta el concreto?' } },
    'Numero Bloqueado'
  );
  check('E: el número bloqueado NO creó conversación ni pidiendo precio',
    db.getConversationByWaId(BLOQUEADO) === null &&
      db.listConversations().length === antes);
  const intentos = db.listIntentosBloqueados();
  check('E: el intento quedó registrado en intentosBloqueados',
    intentos.length === intentosAntes + 1 &&
      intentos[intentos.length - 1].waId === BLOQUEADO,
    JSON.stringify(intentos[intentos.length - 1] || null));

  console.log(`\nsin-precios: ${ok}/${total}`);
  if (fallos.length) {
    console.log('FALLOS:');
    for (const f of fallos) console.log(' -', f);
    process.exit(1);
  }
})();

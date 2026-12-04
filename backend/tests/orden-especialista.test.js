// ============================================================
// REGLA DEL DUEÑO (2026-12-04): TODA ORDEN COMPLETA PASA AL
// ESPECIALISTA y EL PRECIO LO DA JESUS PERSONALMENTE.
// Contexto: Jesus vio en el panel la orden de un cliente al
// que el bot le cotizó $165/yd (3500 PSI, su tabla) y reclamó
// «diste precio sin consultar conmigo». Primero decidió que
// el bot podía cotizar la tabla pasando la orden al
// especialista (así salió en vivo en f29282e8), y MINUTOS
// DESPUÉS lo endureció a la corrección FINAL (11:24): «Sin
// precio» / «El precio lo doy yo» — el bot ya NO cotiza ni
// muestra NINGÚN precio ni total al cliente, en ningún paso.
// La regla, aplicada:
//  (1) Al completarse una orden (el punto único de
//      completado de manejarFlujo, donde se registra la
//      orden), la conversación queda needsHuman=true SIN
//      excepción. La marca se pone en autoReply, en el
//      punto de completado (el webhook la repite en su
//      paso 3b). Al completarse los documentos de tarjeta
//      ya la ponía manejarDocsTarjeta: aquí se verifica que
//      esa semántica sigue intacta.
//  (2) NINGÚN mensaje al cliente trae montos: ni el resumen
//      (resumenCliente), ni el cierre (textoCierreTrasOrden),
//      ni el total con tarjeta de crédito — los totales de
//      la tabla quedan SOLO en la confirmación armada
//      interna y en el registro de órdenes. El cierre dice
//      que un especialista confirmará el precio final.
// El arnés de turnos NO replica el paso 3b del webhook a
// propósito: así las marcas needsHuman de (1) solo pueden
// venir del propio punto de completado.
// Correr: node tests/orden-especialista.test.js
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jmp-orden-esp-test-'));
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.META_ACCESS_TOKEN;
delete process.env.META_PHONE_NUMBER_ID;
delete process.env.LINK_RESENA;

const db = require('../src/db');
const bot = require('../src/services/autoReply');
const { NUMEROS_BLOQUEADOS } = require('../src/config');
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
  // SIN réplica del paso 3b del webhook (ver cabecera).
  return { d, conv: db.getConversation(conv.id) || conv };
}

let n = 0;
function correr(script, nombre = 'Cliente Orden') {
  const waId = '15551800' + String(++n).padStart(3, '0');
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

// ---------- (a) Orden completada (Dallas) → especialista, SIN precios al cliente ----------
{
  const { turnos, conv } = correr([...GUION_DALLAS, 'Efectivo'], 'Con Precio');
  const resumen = turnos[turnos.length - 2].d.texto || '';
  const cierre = turnos[turnos.length - 1];
  check('A1 el resumen NO muestra ningún precio (sin $: el total de la tabla ya no va al cliente)',
    !resumen.includes('$'), resumen.slice(0, 160));
  check('A2 el cierre trae la confirmación armada (la orden se completó)',
    !!cierre.d.confirmacionArmada);
  check('A3 la orden quedó en el registro de Orders',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1);
  check('A4 la conversación quedó needsHuman=true',
    cierre.conv.needsHuman === true, JSON.stringify(cierre.conv.needsHuman));
  check('A5 el cierre dice que un especialista confirmará el precio final',
    (cierre.d.texto || '').includes('confirmará el precio final'), (cierre.d.texto || '').slice(0, 200));
  check('A6 el resumen también lo aclara (un especialista confirmará el precio final)',
    resumen.includes('confirmará el precio final'), resumen.slice(0, 200));
}

// ---------- (b) Orden completada SIN precio (fuera de Dallas) → especialista ----------
{
  const { turnos, conv } = correr([
    'Hola, necesito concreto', '10 yardas', '3000 psi', 'Sin aire', 'No pompa',
    '100 Houston St, Fort Worth TX', 'Mañana', '10:00', 'Am', 'Raúl Díaz', 'No tengo', 'Efectivo',
  ], 'Sin Precio');
  const cierre = turnos[turnos.length - 1];
  const textoCierre = cierre.d.texto || '';
  check('B1 la orden sin precio también se completó (confirmación armada)',
    !!cierre.d.confirmacionArmada);
  check('B2 la armada avisa al dueño: fuera de Dallas, el precio lo confirma Jesus',
    (cierre.d.confirmacionArmada || '').includes('Fuera de Dallas: el precio lo confirma Jesus'),
    cierre.d.confirmacionArmada || '');
  check('B3 el cierre al cliente NO trae total ni cifras',
    !textoCierre.includes('Total:') && !textoCierre.includes('$'), textoCierre.slice(0, 200));
  check('B4 el cierre aclara que un especialista confirmará el precio final',
    textoCierre.includes('confirmará el precio final'), textoCierre.slice(0, 200));
  check('B5 orden SIN precio: la conversación quedó needsHuman=true',
    cierre.conv.needsHuman === true, JSON.stringify(cierre.conv.needsHuman));
  check('B6 la orden sin precio también quedó registrada',
    db.listOrders().filter((o) => o.conversationId === conv.id).length === 1);
}

// ---------- (c) Cierre corto con CRÉDITO: sin totales al cliente + confirmación del especialista ----------
{
  const { turnos, conv } = correr([...GUION_DALLAS, 'Tarjeta de crédito'], 'Credito');
  const resumen = turnos[turnos.length - 2].d.texto || '';
  const cierre = turnos[turnos.length - 1];
  const textoCierre = cierre.d.texto || '';
  check('C1 el resumen (orden mostrada en el paso del pago) NO trae ningún precio (sin $)',
    !resumen.includes('$'), resumen.slice(0, 200));
  check('C2 el cierre corto NO trae el total con tarjeta de crédito ni ningún $ (solo la nota del 4% sin dinero)',
    !textoCierre.includes('Total con tarjeta de crédito') && !textoCierre.includes('$') &&
      textoCierre.includes('cargo por procesamiento del 4%'),
    textoCierre.slice(0, 240));
  check('C3 el cierre corto NO presenta el precio como firme: el especialista confirmará el precio final',
    textoCierre.includes('confirmará el precio final'), textoCierre.slice(0, 240));
  check('C4 la forma de tarjeta sigue saliendo al cerrar con crédito',
    cierre.d.formaTarjeta === true, JSON.stringify(cierre.d.formaTarjeta));
  check('C5 orden de crédito completada: needsHuman=true',
    cierre.conv.needsHuman === true);

  // ---------- (d-docs) docsTarjeta: la semántica no se tocó ----------
  // Se abre la espera de documentos igual que el webhook (3c)
  // y se LIMPIA la marca para aislar la del propio camino de
  // documentos: al completarse, manejarDocsTarjeta la pone.
  db.setDocsTarjeta(conv.id, {
    estado: 'pendiente', forma: false, fotos: 0, idioma: 'es',
    monto: cierre.d.montoForma || null,
    enviadoAt: new Date().toISOString(), completadoAt: null,
  });
  db.setNeedsHuman(conv.id, false);
  let convD = db.getConversation(conv.id);
  let r = turno(convD, '', 'document');
  check('D1 con la forma sola, la espera sigue pendiente y se dice qué falta',
    (db.getConversation(conv.id).docsTarjeta || {}).estado === 'pendiente' &&
      /foto/i.test(r.d.texto || ''),
    r.d.texto || '');
  check('D2 con documentos parciales NO se marca needsHuman todavía',
    db.getConversation(conv.id).needsHuman === false);
  for (let i = 0; i < 3; i++) r = turno(db.getConversation(conv.id), '', 'image');
  check('D3 con 3 de 4 fotos la espera sigue pendiente',
    (db.getConversation(conv.id).docsTarjeta || {}).estado === 'pendiente' &&
      (db.getConversation(conv.id).docsTarjeta || {}).fotos === 3);
  r = turno(db.getConversation(conv.id), '', 'image');
  const docsFin = db.getConversation(conv.id).docsTarjeta || {};
  check('D4 al completar forma + 4 fotos: docsTarjeta queda «completo»',
    docsFin.estado === 'completo' && !!docsFin.completadoAt, JSON.stringify(docsFin));
  check('D5 el aviso de documentos completos es el texto fijo de siempre',
    (r.d.texto || '').includes('está todo completo') &&
      (r.d.texto || '').includes('Comenzaremos a procesar el pago'),
    (r.d.texto || '').slice(0, 200));
  check('D6 documentos completos: la conversación queda needsHuman=true',
    db.getConversation(conv.id).needsHuman === true);
}

// ---------- (a/c-EN) EN: order with price → specialist + final-price line ----------
{
  const { turnos, conv } = correr([
    'Hi, I need concrete', '8 yards', '5000 psi', 'No air', 'No pump',
    '500 Elm St, Dallas TX', 'Tomorrow', '10:00', 'Am', 'John Smith', "I don't have one", 'Cash',
  ], 'English Order');
  const cierre = turnos[turnos.length - 1];
  const textos = turnos.map((t) => t.d.texto || '');
  check('E1 EN: NINGÚN mensaje trae precios (sin $ en todo el flujo en inglés)',
    textos.every((t) => !t.includes('$')));
  check('E2 EN: el cierre dice que un especialista confirmará el precio final',
    (cierre.d.texto || '').includes('will confirm the final price'), (cierre.d.texto || '').slice(0, 200));
  check('E3 EN: orden completada queda needsHuman=true',
    cierre.conv.needsHuman === true);
}

// ---------- (d-bloqueo) El número bloqueado sigue en silencio total ----------
(async () => {
  check('F1 NUMEROS_BLOQUEADOS sigue incluyendo 19565457156',
    NUMEROS_BLOQUEADOS.includes('19565457156'), JSON.stringify(NUMEROS_BLOQUEADOS));
  const antes = db.listConversations().length;
  await webhook.procesarMensajeEntrante(
    { from: '19565457156', id: 'wamid.orden-esp-1', type: 'text', text: { body: 'Hola, quiero una orden' } },
    'Numero Bloqueado'
  );
  check('F2 el número bloqueado NO crea conversación ni marca needsHuman',
    db.getConversationByWaId('19565457156') === null &&
      db.listConversations().length === antes);
  check('F3 el intento bloqueado quedó registrado en intentosBloqueados',
    db.listIntentosBloqueados().some((i) => i.waId === '19565457156'));

  console.log(`\norden-especialista: ${ok}/${total}`);
  if (fallos.length) {
    console.log('FALLOS:');
    for (const f of fallos) console.log(' -', f);
    process.exit(1);
  }
})();

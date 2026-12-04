// ============================================================
// Preguntas de PRECIO en el flujo y en el paso del PAGO.
//
// HISTORIA: esta batería nació con la falla real 2026-11-03
// 21:19 («Cuánto sale por la yarda?» evadido) y la ronda
// «Dame precio» con pompa del 2026-11-04, cuando la regla del
// dueño era COTIZAR la tabla: precio por yarda concreto en
// Dallas, totales en el resumen y en el cierre, desglose del
// pompa mix (base + $5), etc.
//
// REGLA ACTUAL (corrección FINAL del dueño, 2026-12-04 11:24:
// «Sin precio» / «El precio lo doy yo») — SUSTITUYE todo lo
// anterior: el bot NO cotiza ni muestra NINGÚN precio ni total
// al cliente, en ningún paso y con ningún dato capturado. Ante
// CUALQUIER pregunta de precio responde la línea breve de que
// un especialista le confirmará el precio, ESCALA el caso
// (needsHuman) y el flujo continúa donde iba (la pregunta del
// paso se retoma una sola vez); la orden se completa igual y
// queda con el especialista. Los totales de la tabla quedan
// SOLO en la confirmación armada interna y en el registro de
// órdenes (eso se sigue verificando aquí: la orden con pompa
// cierra con su total EN LA ARMADA, no en el chat). Los
// detectores y la captura (mixBase del trailer, corrección de
// psi…) no cambian. La batería gemela de la regla, con la
// culminación tras el especialista, es sin-precios.test.js.
// Correr: node tests/precio-yarda-pago.test.js
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jmp-precio-test-'));
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
delete process.env.SUPABASE_ANON_KEY;

const db = require('../src/db');
const bot = require('../src/services/autoReply');

let ok = 0;
let total = 0;
const fallos = [];
function check(nombre, cond, extra = '') {
  total++;
  if (cond) ok++;
  else fallos.push(`${nombre}${extra ? ` — ${extra}` : ''}`);
}
function turno(conv, texto) {
  const d = bot.decidirRespuesta(conv, texto);
  return { d, conv: db.getConversation(conv.id) || conv };
}
function nuevaConv(waId, name) {
  return db.upsertConversation(waId, name);
}
const PREFIJOS = ['Continuamos con su pedido', 'Sigamos con su pedido', 'Seguimos con su pedido', 'Vamos con su pedido'];
const sinPrefijo = (t) => !PREFIJOS.some((p) => (t || '').includes(p));
const veces = (t, s) => ((t || '').split(s).length - 1);

// Orden completa de Dallas hasta el paso del pago (el guion
// exacto de la captura de Jesus del 2026-11-03 21:16–21:19).
function hastaPagoDallas(waId) {
  let conv = nuevaConv(waId, 'Cliente Precio Pago');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '3000 psi', 'Aire', 'No',
    '3069 forest ln Dallas tx', 'Mañana', '10:00', 'Am', 'Jesús Morillo', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  return { conv, ultimo: r.d.texto || '' };
}

{
  const { conv, ultimo } = hastaPagoDallas('40000000001');
  check('Guion captura: la orden se mostró SIN total ni ningún $ (sin precios al cliente)',
    !ultimo.includes('$') && ultimo.includes('¿Cómo va a pagar'), ultimo);
  check('Guion captura: el flujo quedó en el paso del pago (ordenMostrada)',
    !!conv.flow && conv.flow.ordenMostrada === true && !conv.flow.datos.pago,
    JSON.stringify(conv.flow && conv.flow.datos));
  const r = turno(conv, 'Cuánto sale por la yarda ?');
  const texto = r.d.texto || '';
  check('Precio en pago: responde la línea del especialista, SIN ningún $ ni cifra de la tabla',
    texto.includes('Un especialista le confirmará el precio') && !/\$/.test(texto), texto);
  check('Precio en pago: el caso quedó escalado al especialista (needsHuman)',
    r.conv.needsHuman === true, JSON.stringify(r.conv.needsHuman));
  check('Precio en pago: ni la línea evasiva vieja ni el precio de la tabla',
    !texto.includes('El precio depende') && !texto.includes('se lo confirmamos enseguida') && !texto.includes('160'), texto);
  check('Precio en pago: retoma la pregunta de pago UNA sola vez',
    veces(texto, '¿Cómo va a pagar') === 1, texto);
  check('Precio en pago: el flujo sigue en el pago (no se cerró ni se perdió)',
    !!r.conv.flow && !r.conv.flow.datos.pago, JSON.stringify(r.conv.flow && r.conv.flow.datos));
  // Y el pago sigue funcionando después de la pregunta:
  const r2 = turno(r.conv, 'Efectivo');
  check('Precio en pago: tras responder, el cliente paga y la orden cierra con número',
    (r2.d.texto || '').includes('número de orden') && !r2.conv.flow, r2.d.texto);
}
{
  // Variantes ES de la misma pregunta en el paso del pago.
  for (const [i, pregunta] of ['cuánto sale la yarda', '¿Cuánto cuesta por yarda?', '¿cuánto vale la yarda?'].entries()) {
    const { conv } = hastaPagoDallas(`4000000001${i}`);
    const r = turno(conv, pregunta);
    check(`Variante ES «${pregunta}»: línea del especialista, SIN $ y caso escalado`,
      (r.d.texto || '').includes('Un especialista le confirmará el precio') && !/\$/.test(r.d.texto || '') &&
        r.conv.needsHuman === true,
      r.d.texto);
  }
}
{
  // Pregunta genérica de precio YA en el paso del pago: la
  // misma línea del especialista (la orden está completa; el
  // precio lo da Jesus, no el bot).
  const { conv } = hastaPagoDallas('40000000020');
  const r = turno(conv, '¿Cuánto sale?');
  check('Precio genérico en pago: línea del especialista, SIN $ y caso escalado',
    (r.d.texto || '').includes('Un especialista le confirmará el precio') && !/\$/.test(r.d.texto || '') &&
      r.conv.needsHuman === true, r.d.texto);
}
{
  // EN: flujo completo en inglés, «What's the price per yard?»
  let conv = nuevaConv('40000000021', 'Price Client');
  let r;
  for (const paso of ['Hello, I need concrete', '7 yards', '3000 psi', 'with air', 'no',
    '3069 Forest Ln Dallas TX', 'tomorrow', '10:00', 'am', 'John Smith', 'no company']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, "What's the price per yard?");
  const texto = r.d.texto || '';
  check('EN per yard: specialist line in English, NO $ amount at all',
    texto.includes('A specialist will confirm the price') && !/\$/.test(texto), texto);
  check('EN per yard: payment question retaken once, case escalated',
    veces(texto, 'How will you pay') === 1 && r.conv.needsHuman === true, texto);
}
{
  // A mitad del flujo, YA con mix y dirección de Dallas (paso
  // de la fecha): la pregunta por yarda tampoco cotiza — línea
  // del especialista y el flujo retoma el paso.
  let conv = nuevaConv('40000000022', 'Cliente Precio Mitad');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '3000 psi', 'Aire', 'No', '3069 forest ln Dallas tx']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'cuánto cuesta la yarda');
  const texto = r.d.texto || '';
  check('Precio a mitad (con dirección): línea del especialista, SIN $ y retoma el paso (el día)',
    texto.includes('Un especialista le confirmará el precio') && !/\$/.test(texto) && texto.includes('¿Para qué día'), texto);
}
{
  // A mitad del flujo SIN dirección todavía: la misma línea
  // del especialista (ya no hay «línea genérica» distinta).
  let conv = nuevaConv('40000000023', 'Cliente Precio Sin Datos');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '3000 psi']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Cuánto sale por la yarda ?');
  const texto = r.d.texto || '';
  check('Precio sin dirección: línea del especialista, SIN cifra inventada',
    texto.includes('Un especialista le confirmará el precio') && !/\$\d/.test(texto), texto);
}
{
  // Fuera de Dallas: la misma línea del especialista.
  let conv = nuevaConv('40000000024', 'Cliente Precio Fort Worth');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '3000 psi', 'Aire', 'No',
    '100 Main St Fort Worth Tx', 'Mañana', '10:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Cuánto sale por la yarda ?');
  const texto = r.d.texto || '';
  check('Precio fuera de Dallas: línea del especialista, SIN $160 inventado',
    texto.includes('Un especialista le confirmará el precio') && !texto.includes('$160'), texto);
}
{
  // Pompa mix 50-50: la misma línea del especialista — no se
  // inventa el +$5 ni otra cifra.
  let conv = nuevaConv('40000000025', 'Cliente Precio Pompa Mix');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', 'pompa mix 50-50', 'Aire', 'No',
    '3069 forest ln Dallas tx', 'Mañana', '10:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Cuánto sale por la yarda ?');
  const texto = r.d.texto || '';
  check('Precio Pompa mix 50-50: línea del especialista, SIN cifra inventada',
    texto.includes('Un especialista le confirmará el precio') && !/\$1[5-9]\d/.test(texto), texto);
}
{
  // Cotizaciones en par (2 mixes) en Dallas, en el paso del
  // pago: tampoco se cotiza ninguno de los dos mixes.
  let conv = nuevaConv('40000000026', 'Cliente Precio Par');
  let r;
  for (const paso of ['Hola, necesito concreto', '10 yardas', 'Ocupo precio de 3,000 psi y otro de 3,500 psi',
    'con aire', 'no', '4215 N Beltwood Dallas Tx', 'Mañana', '10:00', 'Am', 'Juan Escalante', 'Vince Construction LLC']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Cuánto sale por la yarda ?');
  const texto = r.d.texto || '';
  check('Precio en par: NINGÚN precio por yarda (ni $160.00 ni $165.00) — línea del especialista',
    !texto.includes('$160.00') && !texto.includes('$165.00') &&
      texto.includes('Un especialista le confirmará el precio'), texto);
  check('Precio en par: retoma la pregunta de pago una sola vez',
    veces(texto, '¿Cómo va a pagar') === 1, texto);
}
{
  // Detectores exportados.
  check('Detector: «Cuánto sale por la yarda ?» es pregunta de precio por yarda',
    bot.esPreguntaPrecioPorYarda('Cuánto sale por la yarda ?') === true);
  check('Detector: «what\'s the price per yard» es pregunta de precio por yarda',
    bot.esPreguntaPrecioPorYarda("what's the price per yard") === true);
  check('Detector: «¿cuánto sale?» genérico NO es «por yarda»',
    bot.esPreguntaPrecioPorYarda('¿cuánto sale?') === false);
  check('Detector: «¿en cuánto llega el camión?» NO es precio por yarda',
    bot.esPreguntaPrecioPorYarda('¿en cuánto llega el camión?') === false);
}

// ============================================================
// RONDA «DAME PRECIO» CON POMPA (falla real 2026-11-04 01:16)
// ============================================================

// Orden completa de Dallas con TRAILER PUMP hasta el paso del
// pago (el guion de la captura de Jesus: 5000 psi convertido a
// «Trailer pump mix 50-50», pregunta de pago pendiente).
function hastaPagoTrailer(waId, psi = 5000) {
  let conv = nuevaConv(waId, 'Cliente Precio Trailer');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', `${psi} psi`, 'No aire', 'Sí', 'Tráiler',
    '3069 forest ln Dallas tx', '20 de noviembre', '7:00', 'Am', 'Jesús Morillo', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  return { conv, ultimo: r.d.texto || '' };
}
const PREGUNTA_PAGO = '¿Cómo va a pagar: efectivo, tarjeta de débito, tarjeta de crédito, Zelle o cheque?';

{
  const { conv } = hastaPagoTrailer('40000000030');
  check('Trailer captura: la conversión guardó el psi base en mixBase («5000 psi»)',
    conv.flow.datos.mix === 'Trailer pump mix 50-50' && conv.flow.datos.mixBase === '5000 psi',
    JSON.stringify(conv.flow.datos));
  const r = turno(conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('Trailer captura: «Dame precio» responde la línea del especialista, SIN ningún $ (antes: $185 con desglose)',
    texto.includes('Un especialista le confirmará el precio por aquí mismo.') && !/\$/.test(texto) &&
      texto.includes(PREGUNTA_PAGO), texto);
  check('Trailer captura: el caso quedó escalado y el flujo sigue intacto en el paso del pago',
    r.conv.needsHuman === true && !!r.conv.flow && !r.conv.flow.datos.pago && r.conv.flow.ordenMostrada === true,
    JSON.stringify(r.conv.flow && r.conv.flow.datos));
  const r2 = turno(r.conv, 'Efectivo');
  check('Trailer captura: tras «Efectivo» la orden cierra con número y CON total SOLO en la armada interna ((180+5)×7×1.0825 = $1,401.84)',
    (r2.d.texto || '').includes('número de orden') && !r2.conv.flow && !/\$/.test(r2.d.texto || '') &&
    (r2.d.confirmacionArmada || '').includes('Total: $1,401.84'), r2.d.confirmacionArmada);
}
{
  // Trailer con cada psi restante: la captura (mixBase) no
  // cambia y la pregunta «por la yarda» NUNCA cotiza (antes:
  // base + $5 con desglose por psi).
  for (const psi of [3000, 3500, 3600, 4000, 4500]) {
    const { conv } = hastaPagoTrailer(`4000000004${psi / 100}`, psi);
    const r = turno(conv, 'Cuánto sale por la yarda ?');
    const texto = r.d.texto || '';
    check(`Trailer ${psi} psi: «Cuánto sale por la yarda» sin cotización (línea del especialista, SIN $)`,
      texto.includes('Un especialista le confirmará el precio') && !/\$/.test(texto), texto);
  }
}
{
  // BOOM pump (4000 psi): tampoco se cotiza (antes: el psi tal
  // cual, $170.00); la orden cierra CON total solo en la
  // armada interna.
  let conv = nuevaConv('40000000050', 'Cliente Precio Boom');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '4000 psi', 'No aire', 'Sí', 'Boom',
    '3069 forest ln Dallas tx', '20 de noviembre', '7:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('Boom: «Dame precio» sin cotización (línea del especialista, SIN $170.00)',
    texto.includes('Un especialista le confirmará el precio') && !texto.includes('$170.00') && !/\$/.test(texto), texto);
  const r2 = turno(r.conv, 'Efectivo');
  check('Boom: la orden cierra con número y CON total tras el pago SOLO en la armada (170×7×1.0825 = $1,288.18)',
    !r2.conv.flow && (r2.d.confirmacionArmada || '').includes('Total: $1,288.18'), r2.d.confirmacionArmada);
}
{
  // «Pompa mix 50-50» pedida COMO MIX y trailer elegido
  // después: no hay psi base (mixBase null) — sin cifra.
  let conv = nuevaConv('40000000051', 'Cliente Pompa Mix Trailer');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', 'pompa mix 50-50', 'Aire', 'Sí', 'Tráiler',
    '3069 forest ln Dallas tx', 'Mañana', '10:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('Trailer sin psi base («Pompa mix 50-50» como mix): línea del especialista, SIN cifra inventada',
    texto.includes('Un especialista le confirmará el precio') && !/\$\d/.test(texto), texto);
}
{
  // Trailer FUERA de Dallas: la misma línea del especialista.
  let conv = nuevaConv('40000000052', 'Cliente Trailer Fort Worth');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '5000 psi', 'No aire', 'Sí', 'Tráiler',
    '100 Main St Fort Worth Tx', 'Mañana', '10:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('Trailer fuera de Dallas: línea del especialista, SIN $185 inventado',
    texto.includes('Un especialista le confirmará el precio') && !texto.includes('$185'), texto);
}
{
  // CORRECCIÓN del psi tras la conversión: mixBase se
  // actualiza igual; la pregunta de precio sigue sin cotizar.
  const { conv } = hastaPagoTrailer('40000000053');
  let r = turno(conv, 'Mejor 4000 psi');
  check('Corrección de psi: mixBase se actualiza a «4000 psi» (el mix sigue trailer)',
    r.conv.flow.datos.mixBase === '4000 psi' && r.conv.flow.datos.mix === 'Trailer pump mix 50-50',
    JSON.stringify(r.conv.flow.datos));
  r = turno(r.conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('Corrección de psi: «Dame precio» sigue sin cotizar (línea del especialista, SIN $)',
    texto.includes('Un especialista le confirmará el precio') && !/\$/.test(texto), texto);
}
{
  // Pregunta GENÉRICA a mitad del flujo con mix + Dallas ya
  // de turnos anteriores (paso de la fecha, sin pompa):
  // también va concreta y retoma el paso.
  let conv = nuevaConv('40000000054', 'Cliente Precio Mitad Generico');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '3000 psi', 'Aire', 'No', '3069 forest ln Dallas tx']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'Dame precio');
  const texto = r.d.texto || '';
  check('«Dame precio» a mitad (mix + Dallas ya dados): línea del especialista, SIN $ y retoma el paso (el día)',
    texto.includes('Un especialista le confirmará el precio') && !/\$/.test(texto) && texto.includes('¿Para qué día'), texto);
}
{
  // El turno que TRAE el volcado de datos (mix + dirección +
  // pregunta de precio en el mismo mensaje): también línea
  // del especialista, SIN cifra.
  let conv = nuevaConv('40000000055', 'Cliente Volcado Precio');
  let r = turno(conv, 'Hola, necesito concreto'); conv = r.conv;
  r = turno(conv, '7 yds'); conv = r.conv;
  r = turno(conv, '3000 psi con aire, no ocupo pompa, en 3069 forest ln Dallas tx, cuánto cuesta?');
  const texto = r.d.texto || '';
  check('Volcado de datos + precio en el mismo turno: línea del especialista, SIN cifra',
    texto.includes('Un especialista le confirmará el precio') && !texto.includes('$160'), texto);
}
{
  // EN con trailer: «give me the price» en el paso del pago.
  let conv = nuevaConv('40000000056', 'Trailer Price Client');
  let r;
  for (const paso of ['Hello, I need concrete', '7 yards', '5000 psi', 'no air', 'yes', 'trailer',
    '3069 Forest Ln Dallas TX', 'tomorrow', '7:00', 'am', 'John Smith', 'no company']) {
    r = turno(conv, paso); conv = r.conv;
  }
  r = turno(conv, 'give me the price');
  const texto = r.d.texto || '';
  check('EN trailer: «give me the price» responde la línea del especialista en inglés, SIN $',
    texto.includes('A specialist will confirm the price with you right here.') && !/\$/.test(texto), texto);
  check('EN trailer: la pregunta de pago se retoma UNA sola vez y el caso quedó escalado',
    veces(texto, 'How will you pay') === 1 && r.conv.needsHuman === true, texto);
}

{
  // (8) FIX DE POMPA (aclaración del dueño, 2026-11-04) CON LA
  // REGLA «SIN PRECIO» (2026-12-04): el RESUMEN al cliente de
  // la orden con TRAILER ya NO trae total — el total
  // ($1,401.84) queda solo en la armada interna (verificado en
  // el bloque «Trailer captura» al cerrar con «Efectivo»).
  const { ultimo } = hastaPagoTrailer('40000000060');
  check('Fix pompa: el resumen al cliente de la orden con TRAILER NO trae total (sin precios al cliente)',
    !ultimo.includes('Total:') && !/\$/.test(ultimo), ultimo);
}
{
  // (8) BOOM: el resumen al cliente tampoco trae total.
  let conv = nuevaConv('40000000061', 'Cliente Boom Total');
  let r;
  for (const paso of ['Hola, necesito concreto', '7 yds', '4000 psi', 'No aire', 'Sí', 'Boom',
    '3069 forest ln Dallas tx', '20 de noviembre', '7:00', 'Am', 'Juan Perez', 'No tengo']) {
    r = turno(conv, paso); conv = r.conv;
  }
  check('Fix pompa: el resumen al cliente de la orden con BOOM NO trae total (sin precios al cliente)',
    !(r.d.texto || '').includes('Total: $1,288.18') && !/\$/.test(r.d.texto || ''), r.d.texto);
}
{
  // (8) Pedido EXPRESO de que JMP consiga la pompa, sin
  // flujo: pasa a un humano (needsHuman), sin prometer nada
  // y sin cotizar ese servicio (que no existe en JMP).
  let conv = nuevaConv('40000000062', 'Cliente Pide Pompa');
  const r = turno(conv, '¿Me consiguen una pompa para mi obra?');
  check('Fix pompa: «¿Me consiguen una pompa?» pasa a un humano (intent pompa_servicio, needsHuman)',
    r.d.intent === 'pompa_servicio' && r.conv.needsHuman === true, JSON.stringify(r.d));
  check('Fix pompa: la respuesta NO promete ni cotiza el servicio (sin $ y sin prometer confirmación)',
    (r.d.texto || '').includes('nuestro equipo') && !/\$/.test(r.d.texto || '') &&
    !(r.d.texto || '').includes('confirmamos'), r.d.texto);
}
{
  // (8) Lo mismo en inglés, sin flujo.
  let conv = nuevaConv('40000000063', 'Client Asks Pump');
  const r = turno(conv, 'Can you get me a pump for my job?');
  check('Fix pompa EN: «Can you get me a pump?» pasa a un humano con el texto en inglés',
    r.d.intent === 'pompa_servicio' && r.conv.needsHuman === true &&
    (r.d.texto || '').includes('our team'), r.d.texto);
}
{
  // (8) La petición DENTRO del flujo: no se captura como
  // dato de pompa, marca al humano, el flujo SIGUE abierto
  // en el paso del pago y la orden puede cerrar CON total.
  const { conv } = hastaPagoTrailer('40000000064');
  let r = turno(conv, '¿Ustedes me consiguen la pompa?');
  check('Fix pompa en flujo: la petición pasa a un humano y el flujo sigue en el paso del pago',
    r.d.intent === 'pompa_servicio' && r.conv.needsHuman === true &&
    !!r.conv.flow && !r.conv.flow.datos.pago, JSON.stringify(r.d));
  const r2 = turno(r.conv, 'Efectivo');
  check('Fix pompa en flujo: tras la petición, el cliente paga y la orden cierra CON total',
    (r2.d.confirmacionArmada || '').includes('Total: $1,401.84'), r2.d.confirmacionArmada);
}
{
  // (8) El detector distingue la petición de servicio de
  // las respuestas-dato del paso de la pompa (que solo
  // definen el mix) y del mix como producto.
  const D = bot.esPidePompaServicio;
  check('Detector pompa-servicio: las peticiones expresas (ES/EN) dan true',
    ['¿Tienen pompa?', '¿me consiguen una bomba?', 'quiero el servicio de pompa',
      '¿ustedes rentan pompas?', 'do you have a pump?', 'can you get me a pump?']
      .every((s) => D(s) === true));
  check('Detector pompa-servicio: los datos del mix y el mix-producto dan false',
    ['sí ocupo pompa', 'boom', 'tráiler', 'sin pompa', 'necesito la pompa mix 50-50',
      '¿venden pompa mix?', 'la pompa la pone mi contratista']
      .every((s) => D(s) === false));
}

console.log(`\nprecio-yarda-pago: ${ok}/${total}`);
if (fallos.length) {
  console.log('FALLOS:');
  for (const f of fallos) console.log(' -', f);
  process.exit(1);
}

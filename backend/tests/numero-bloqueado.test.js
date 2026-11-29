// ============================================================
// Pruebas de regresión — NÚMERO BLOQUEADO (orden de Jesus,
// 2026-11-29): +1 (956) 545-7156 (waId 19565457156) NO debe
// recibir ninguna respuesta del asistente de JMP. Si escribe,
// se le ignora por completo: sin respuesta, sin conversación,
// sin mensajes guardados y sin needsHuman. Lo único que queda
// es el registro del intento en el estado (intentosBloqueados)
// para que la vigilancia externa avise a Jesus. Además se
// intenta el bloqueo a nivel de Meta/WhatsApp (best effort).
// El bloqueo es preventivo: ese número nunca ha escrito.
// Correr: node tests/numero-bloqueado.test.js
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jmp-bloqueo-test-'));
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
delete process.env.SUPABASE_ANON_KEY;
// Sin credenciales de Meta: ningún envío real puede salir, y el
// bloqueo en Meta debe devolver false SIN lanzar (best effort).
delete process.env.META_ACCESS_TOKEN;
delete process.env.META_PHONE_NUMBER_ID;

const { NUMEROS_BLOQUEADOS } = require('../src/config');
const db = require('../src/db');
const { bloquearUsuarioMeta } = require('../src/services/send');
const webhook = require('../src/routes/webhook');

const BLOQUEADO = '19565457156';

let ok = 0;
let total = 0;
const fallos = [];
function check(nombre, cond, extra = '') {
  total++;
  if (cond) ok++;
  else fallos.push(`${nombre}${extra ? ` — ${extra}` : ''}`);
}

function msgTexto(from, id, body) {
  return { from, id, type: 'text', text: { body } };
}

(async () => {
  // -------------------------------------------------------------
  // (1) La lista de bloqueados contiene el número que ordenó Jesus.
  // -------------------------------------------------------------
  check('B1: NUMEROS_BLOQUEADOS incluye 19565457156',
    NUMEROS_BLOQUEADOS.includes(BLOQUEADO),
    JSON.stringify(NUMEROS_BLOQUEADOS));

  // -------------------------------------------------------------
  // (2) Un mensaje del número bloqueado: SILENCIO TOTAL.
  //     Ni siquiera pidiendo un humano se crea la conversación.
  // -------------------------------------------------------------
  const conversacionesAntes = db.listConversations().length;
  await webhook.procesarMensajeEntrante(
    msgTexto(BLOQUEADO, 'wamid.bloqueo1', 'Hola, quiero cotizar concreto'),
    'Numero Bloqueado'
  );
  await webhook.procesarMensajeEntrante(
    msgTexto(BLOQUEADO, 'wamid.bloqueo2', 'necesito ayuda, quiero hablar con una persona'),
    'Numero Bloqueado'
  );
  check('B2-a: no se creó conversación para el número bloqueado',
    db.getConversationByWaId(BLOQUEADO) === null);
  check('B2-b: el total de conversaciones no cambió',
    db.listConversations().length === conversacionesAntes,
    `antes=${conversacionesAntes} ahora=${db.listConversations().length}`);
  const intentos = db.listIntentosBloqueados();
  check('B2-c: cada intento quedó registrado en el estado (intentosBloqueados)',
    intentos.length === 2 && intentos.every((i) => i.waId === BLOQUEADO),
    JSON.stringify(intentos));
  check('B2-d: el registro trae el texto y un timestamp ISO válido por mensaje',
    intentos.length === 2 &&
      intentos[0].text === 'Hola, quiero cotizar concreto' &&
      intentos[1].text === 'necesito ayuda, quiero hablar con una persona' &&
      intentos.every((i) => i.at && !Number.isNaN(Date.parse(i.at))),
    JSON.stringify(intentos));

  // -------------------------------------------------------------
  // (3) El bloqueo en Meta sin credenciales NUNCA lanza: devuelve
  //     false y el procesamiento sigue (best effort).
  // -------------------------------------------------------------
  let lanzo = false;
  let resultado = null;
  try {
    resultado = await bloquearUsuarioMeta(BLOQUEADO);
  } catch {
    lanzo = true;
  }
  check('B3: bloquearUsuarioMeta sin credenciales no lanza y devuelve false',
    !lanzo && resultado === false,
    `lanzo=${lanzo} resultado=${resultado}`);

  // -------------------------------------------------------------
  // (4) CONTROL: un número normal SÍ crea su conversación y su
  //     mensaje queda guardado (el flujo de los demás no se tocó).
  //     Sin credenciales de Meta la respuesta no sale, pero eso ya
  //     pasaba antes de este cambio y no es lo que se prueba aquí.
  // -------------------------------------------------------------
  await webhook.procesarMensajeEntrante(
    msgTexto('15550001122', 'wamid.control1', 'Hola'),
    'Cliente Control'
  );
  const convControl = db.getConversationByWaId('15550001122');
  check('B4-a: el número normal sí crea conversación', !!convControl);
  check('B4-b: el mensaje del cliente normal quedó guardado',
    !!convControl &&
      db.getMessages(convControl.id).some((m) => m.sender === 'CLIENTE'));

  console.log(`\nnumero-bloqueado: ${ok}/${total}`);
  if (fallos.length) {
    console.log('FALLOS:');
    for (const f of fallos) console.log(' -', f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

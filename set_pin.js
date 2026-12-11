#!/usr/bin/env node
/**
 * Crea o cambia el PIN de acceso al mapa.
 *
 * Uso (en la carpeta del proyecto):   node set_pin.js
 *
 * Pide el PIN dos veces sin mostrarlo en pantalla y escribe auth_config.js
 * con una huella PBKDF2-SHA256 (sal aleatoria + hash). El PIN en claro no se
 * guarda en ningún sitio. Después hay que subir auth_config.js a GitHub.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ITERATIONS = 310000;
const SESSION_HOURS = 12;
const MIN_LENGTH = 4;

let pipedLines = null;

function readPipedLines() {
  if (!pipedLines) {
    pipedLines = new Promise((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => { data += chunk; });
      process.stdin.on('end', () => resolve(data.split(/\r?\n/)));
    });
  }
  return pipedLines;
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      // Entrada por tubería (sin teclado): se leen las líneas en orden
      readPipedLines().then(lines => {
        process.stdout.write('\n');
        resolve(lines.shift() || '');
      });
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        process.stdout.write('\nCancelado.\n');
        process.exit(1);
      } else if (ch === '\u0008' || ch === '\u007f') {
        if (value.length > 0) {
          value = value.slice(0, -1);
          process.stdout.write('\b \b');
        }
      } else {
        value += ch;
        process.stdout.write('*'.repeat(ch.length));
      }
    };
    stdin.on('data', onData);
  });
}

(async () => {
  console.log('=== PIN de acceso al mapa de Control Delivery ===');
  console.log(`Mínimo ${MIN_LENGTH} caracteres. Se recomiendan 8 o más (letras y números).\n`);

  const pin = (await askHidden('Nuevo PIN: ')).trim();
  if (pin.length < MIN_LENGTH) {
    console.error(`El PIN debe tener al menos ${MIN_LENGTH} caracteres. No se ha cambiado nada.`);
    process.exit(1);
  }
  const again = (await askHidden('Repite el PIN: ')).trim();
  if (pin !== again) {
    console.error('Los PIN no coinciden. No se ha cambiado nada.');
    process.exit(1);
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pin, Buffer.from(salt, 'hex'), ITERATIONS, 32, 'sha256').toString('hex');

  const content = `// Generado por set_pin.js — NO contiene el PIN, solo su huella.
// Para cambiar el PIN ejecuta:  node set_pin.js
window.MAP_AUTH = {
  salt: '${salt}',
  hash: '${hash}',
  iterations: ${ITERATIONS},
  sessionHours: ${SESSION_HOURS}
};
`;
  fs.writeFileSync(path.join(__dirname, 'auth_config.js'), content, 'utf8');
  console.log('\nListo: auth_config.js actualizado.');
  console.log('Sube el cambio a GitHub para que se aplique en la web publicada.');
  if (pin.length < 8) {
    console.log('Aviso: un PIN corto es fácil de adivinar probando combinaciones. Mejor 8 o más caracteres.');
  }
})();

import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chdir } from 'node:process';
chdir(fileURLToPath(new URL('.',import.meta.url)));
const target = '../loraphone/qr.js';
const licenses = ['jsqr', 'qrcode-generator'].map(name =>
  name + '\n' + readFileSync('LICENSE-' + name, 'utf8')).join('\n\n');
const bundle = await build({
  entryPoints: ['qr.js'], platform:'browser', format:'esm', bundle:true, target:'es2020',
  minify:true, legalComments:'inline', write:false,
  banner:{js:'/*! Generated offline by qr-src/build.mjs. Dependencies bundled and minified.\n'+licenses+'\n*/'}
});
const content = bundle.outputFiles[0].text;
if (process.argv.includes('--check')) {
  if (content !== readFileSync(target,'utf8')) throw new Error('Run npm run build in qr-src.');
} else writeFileSync(target,content);
console.log('LoRaPhone offline QR',content.length,'characters');

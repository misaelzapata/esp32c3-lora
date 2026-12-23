// Produce two local documents. The WebView never fetches a script, image or stylesheet.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = realpathSync(resolve(root, '../loraphone'));
const dest = resolve(root, 'Generated');
const read = name => {
  const path = realpathSync(resolve(src, name));
  assert.equal(path, resolve(src, name));
  return readFileSync(path, 'utf8');
};
const logo = 'data:image/svg+xml;base64,' + Buffer.from(read('mark.svg')).toString('base64');

async function bundle(html, stylesheet, modules, otherPage) {
  const entry = modules[0];
  const result = await build({
    absWorkingDir: src,
    entryPoints: [entry],
    bundle: true, platform: 'browser', format: 'iife', target: 'safari16', write: false,
    metafile: true, legalComments: 'inline', charset: 'utf8',
  });
  assert.deepEqual(Object.keys(result.metafile.inputs).sort(), [...modules].sort());
  for (const file of modules) {
    assert.equal(realpathSync(resolve(src, file)), resolve(src, basename(file)));
  }
  assert.equal(result.outputFiles.length, 1);
  const js = result.outputFiles[0].text;
  assert.ok(!/<\/script/i.test(js));
  const sha = createHash('sha256').update(js).digest('base64');
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; "
    + "connect-src 'none'; worker-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + sha + "'";
  const css = read(stylesheet);
  assert.ok(!/<\/style|@import|url\s*\(/i.test(css));
  const page = read(html)
    .replace('<meta charset="utf-8">', value => value + '\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace(/<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*>/g, '')
    .replace(/<a href="\.\/flash\.html"[^>]*>[\s\S]*?<\/a>/g, '')
    .replace(' href="./flash.html?next=devices"', '')
    .replace('<link rel="stylesheet" href="./' + stylesheet + '">', () => '<style>' + css + '</style>')
    .replace('src="./mark.svg"', 'src="' + logo + '"')
    .replace('<script type="module" src="./' + entry + '"></script>', '')
    .replace('</body>', () => '<script>' + js + '</script>\n</body>');
  assert.ok(page.includes(policy) && page.includes('<script>' + js + '</script>'));
  assert.ok(page.includes('src="' + logo + '"') && page.includes('<style>' + css + '</style>'));
  assert.ok(page.includes('href="./' + otherPage + '"'), 'Missing local link to ' + otherPage);
  assert.ok(!/<(?:link|iframe)\b|<script[^>]*\bsrc\s*=|flash\.html|manifest\.webmanifest/i.test(page));
  return page;
}

const chat = await bundle('index.html', 'style.css',
  ['app.js', 'setup.js', 'history.js', 'qr.js', 'link.js', 'room.js', 'wire.js', 'direct.js', 'serial.js', 'portable.js'], 'devices.html');
const devices = await bundle('devices.html', 'devices.css',
  ['devices.js', 'device-api.js', 'device-crypto.js', 'serial.js'], 'index.html');
mkdirSync(dest, { recursive: true });
writeFileSync(resolve(dest, 'LoRaPhone.html'), chat);
writeFileSync(resolve(dest, 'Devices.html'), devices);
console.log('Bundled LoRaPhone messaging and devices as two self-contained, local HTML documents.');

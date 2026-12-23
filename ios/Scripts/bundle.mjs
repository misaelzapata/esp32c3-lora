// Produce one local document. The native WebView never fetches a script, image or stylesheet.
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
const modules = ['app.js', 'setup.js', 'link.js', 'room.js', 'wire.js', 'direct.js', 'serial.js', 'portable.js'];
const result = await build({
  absWorkingDir: src,
  entryPoints: ['app.js'],
  bundle: true, platform: 'browser', format: 'iife', target: 'safari16', write: false,
  metafile: true, legalComments: 'inline', charset: 'utf8',
});
assert.deepEqual(Object.keys(result.metafile.inputs).sort(), modules.sort());
for (const file of modules) {
  assert.equal(realpathSync(resolve(src, file)), resolve(src, basename(file)));
}
assert.equal(result.outputFiles.length, 1);
const js = result.outputFiles[0].text;
assert.ok(!/<\/script/i.test(js));
const sha = createHash('sha256').update(js).digest('base64');
const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; "
  + "connect-src 'none'; worker-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + sha + "'";
const css = read('style.css');
assert.ok(!/<\/style|@import|url\s*\(/i.test(css));
const logo = 'data:image/svg+xml;base64,' + Buffer.from(read('mark.svg')).toString('base64');
const page = read('index.html')
  .replace('<meta charset="utf-8">', value => value + '\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace(/<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*>/g, '')
  .replace(/<a href="\.\/flash\.html"[^>]*>[\s\S]*?<\/a>/g, '')
  .replace('<link rel="stylesheet" href="./style.css">', () => '<style>' + css + '</style>')
  .replace('src="./mark.svg"', 'src="' + logo + '"')
  .replace('<script type="module" src="./app.js"></script>', '')
  .replace('</body>', () => '<script>' + js + '</script>\n</body>');
assert.ok(page.includes(policy) && page.includes('<script>' + js + '</script>'));
assert.ok(page.includes('src="' + logo + '"') && page.includes('<style>' + css + '</style>'));
assert.ok(!/<(?:link|iframe)\b|<script[^>]*\bsrc\s*=|flash\.html|manifest\.webmanifest/i.test(page));
mkdirSync(dest, { recursive: true });
writeFileSync(resolve(dest, 'LoRaPhone.html'), page);
console.log('Bundled LoRaPhone from ' + modules.length + ' local JavaScript modules.');

// Tests unitaires : node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const D = require('../js/detector.js');
const Zip = require('../js/zip.js');
const Pdf = require('../js/pdf.js');

// Petite image JPEG 16x8 valide.
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD56raoor9H8Yf+YD/uL/7jPtPBH/mY/wDcL/3If//Z',
  'base64'
);

function concat(parts) { return Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))); }
function hasCommand(cmd, args) { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } }

// --- Signatures synthétiques : diapo blanche W x H, rectangles sombres = texte.
const W = 256, H = 144;
function slide(rects, bg = 250, ink = 30) {
  const g = new Uint8Array(W * H).fill(bg);
  for (const [x, y, w, h, v = ink] of rects) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) g[j * W + i] = v;
  }
  return g;
}
const title = [20, 10, 160, 12];
const bullet1 = [30, 40, 150, 6];
const bullet2 = [30, 55, 120, 6];
const bullet3 = [30, 70, 170, 6];

test('signatureSize garde le ratio et une largeur de 256 px max', () => {
  assert.deepEqual(D.signatureSize(1920, 1080), { w: 256, h: 144 });
  assert.deepEqual(D.signatureSize(100, 50), { w: 100, h: 50 });
  assert.equal(D.signatureSize(1000, 100000).h, 512);
});

test('rgbaToGray', () => {
  const g = D.rgbaToGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]));
  assert.deepEqual(Array.from(g), [255, 0, 76]);
});

test('diffRatio : identique, différent, tailles incompatibles', () => {
  const a = slide([title]);
  assert.equal(D.diffRatio(a, a), 0);
  const b = slide([title, bullet1]);
  const r = D.diffRatio(a, b);
  assert.ok(Math.abs(r - (150 * 6) / (W * H)) < 1e-9);
  assert.equal(D.diffRatio(a, new Uint8Array(10)), 1);
  // Petite variation de bruit sous le seuil de pixel : ignorée.
  const noisy = a.map((v) => Math.max(0, v - 10));
  assert.equal(D.diffRatio(a, noisy), 0);
});

test('isBlank : écran noir oui, diapo avec texte non', () => {
  assert.equal(D.isBlank(new Uint8Array(W * H).fill(0)), true);
  assert.equal(D.isBlank(slide([title, bullet1])), false);
});

test('backgroundLevel trouve le fond, clair ou sombre', () => {
  assert.ok(Math.abs(D.backgroundLevel(slide([title, bullet1])) - 250) < 1);
  assert.ok(Math.abs(D.backgroundLevel(slide([title], 20, 230)) - 20) < 1);
});

test('compareBuild : une puce qui apparaît = animation', () => {
  const step1 = slide([title, bullet1]);
  const step2 = slide([title, bullet1, bullet2]);
  const step3 = slide([title, bullet1, bullet2, bullet3]);
  assert.equal(D.compareBuild(step1, step2).additive, true);
  assert.equal(D.compareBuild(step2, step3).additive, true);
  // Sur fond sombre aussi.
  assert.equal(D.compareBuild(slide([title], 20, 230), slide([title, bullet1], 20, 230)).additive, true);
});

test('compareBuild : nouvelle diapo ou contenu effacé = pas une animation', () => {
  const a = slide([title, bullet1, bullet2]);
  // Titre différent (décalé) + autre contenu.
  const b = slide([[20, 10, 100, 12], [30, 40, 60, 6], [30, 90, 180, 30]]);
  assert.equal(D.compareBuild(a, b).additive, false);
  // Puces précédentes grisées quand la suivante apparaît.
  const dimmed = slide([title, [30, 40, 150, 6, 180], [30, 55, 120, 6, 180], bullet3]);
  assert.equal(D.compareBuild(a, dimmed).additive, false);
  // Un seul petit mot qui disparaît pendant qu'un gros bloc apparaît.
  const word = slide([title, [200, 120, 20, 5]]);
  const other = slide([title, [20, 40, 200, 60]]);
  assert.equal(D.compareBuild(word, other).additive, false);
  // Diapo blanche puis diapo à fond noir.
  assert.equal(D.compareBuild(a, slide([[20, 10, 160, 12, 250]], 10)).additive, false);
});

test('sharpness : une image nette a un score plus élevé qu\'une image floue', () => {
  const sharp = slide([title, bullet1, bullet2]);
  const blurred = new Uint8Array(sharp.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H) { s += sharp[yy * W + xx]; n++; }
      }
      blurred[y * W + x] = s / n;
    }
  }
  assert.ok(D.sharpness(sharp, W, H) > D.sharpness(blurred, W, H) * 1.5);
});

test('sameCoarse : flou vs net = même diapo, nouvelle puce = différente', () => {
  const sharp = slide([title, bullet1, bullet2]);
  const blurred = new Uint8Array(sharp.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H) { s += sharp[yy * W + xx]; n++; }
      }
      blurred[y * W + x] = s / n;
    }
  }
  assert.ok(D.diffRatio(blurred, sharp) > 0.008, 'le flou dépasse le seuil fin');
  assert.equal(D.sameCoarse(blurred, sharp, W, H, 0.008), true);
  assert.equal(D.sameCoarse(sharp, slide([title, bullet1, bullet2, bullet3]), W, H, 0.008), false);
  assert.equal(D.downsample(new Uint8Array(16).fill(8), 4, 4, 2).length, 4);
});

test('crc32 valeur de référence', () => {
  assert.equal(Zip.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('createZip produit une archive valide avec un dossier', (t) => {
  const files = [
    { name: 'Cours_é/', date: new Date(2026, 11, 12, 14, 30) },
    { name: 'Cours_é/diapo_001.png', data: new Uint8Array([1, 2, 3, 4, 5]), date: new Date(2026, 11, 12, 14, 31, 10) },
    { name: 'Cours_é/diapo_002.png', data: new TextEncoder().encode('bonjour'), date: new Date(2026, 11, 12, 14, 32) }
  ];
  const buf = concat(Zip.createZip(files));
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  assert.equal(buf.readUInt16LE(buf.length - 22 + 10), 3);

  if (!hasCommand('python3', ['--version'])) return t.skip('python3 absent');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ass-')), 'test.zip');
  fs.writeFileSync(tmp, buf);
  const out = execFileSync('python3', ['-I', '-c', [
    'import sys, zipfile, json',
    'z = zipfile.ZipFile(sys.argv[1])',
    'assert z.testzip() is None',
    'print(json.dumps({i.filename: [i.file_size, list(i.date_time), i.is_dir()] for i in z.infolist()}))',
    'assert z.read("Cours_é/diapo_002.png") == b"bonjour"'
  ].join('\n'), tmp]).toString();
  const info = JSON.parse(out);
  assert.deepEqual(Object.keys(info), files.map((f) => f.name));
  assert.equal(info['Cours_é/'][2], true);
  assert.deepEqual(info['Cours_é/diapo_001.png'][1], [2026, 12, 12, 14, 31, 10]);
});

test('createPdf : structure et table xref correctes', (t) => {
  const pages = [{ jpeg: new Uint8Array(JPEG), width: 16, height: 8 }, { jpeg: new Uint8Array(JPEG), width: 1920, height: 1080 }];
  const buf = concat(Pdf.createPdf(pages, { title: 'Économie – CM4', date: new Date(2026, 11, 12) }));
  const text = buf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');
  const size = Number(/\/Size (\d+)/.exec(text)[1]);
  assert.equal(size, 4 + 3 * pages.length);
  const lines = text.slice(startxref).split('\n').slice(3, 3 + size - 1);
  lines.forEach((line, i) => {
    const off = Number(line.slice(0, 10));
    assert.equal(text.slice(off, off + String(i + 1).length + 6), (i + 1) + ' 0 obj', 'objet ' + (i + 1));
  });
  assert.match(text, /\/MediaBox \[0 0 1440 810\]/);

  if (!hasCommand('python3', ['-c', 'import pypdf'])) return t.skip('pypdf absent');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ass-')), 'test.pdf');
  fs.writeFileSync(tmp, buf);
  const out = execFileSync('python3', ['-I', '-c', [
    'import sys, json, pypdf',
    'r = pypdf.PdfReader(sys.argv[1], strict=True)',
    'imgs = [len(p.images) for p in r.pages]',
    'print(json.dumps({"n": len(r.pages), "title": r.metadata.title, "imgs": imgs, "w": [float(p.mediabox.width) for p in r.pages]}))'
  ].join('\n'), tmp]).toString();
  const info = JSON.parse(out);
  assert.equal(info.n, 2);
  assert.equal(info.title, 'Économie – CM4');
  assert.deepEqual(info.imgs, [1, 1]);
  assert.deepEqual(info.w, [12, 1440]);
});

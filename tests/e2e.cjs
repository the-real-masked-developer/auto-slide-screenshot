// Test de bout en bout dans Chromium (Playwright) avec un faux partage d'écran.
//   node tests/e2e.cjs
// Variables : APP_URL (défaut : file://…/index.html), OUT_DIR (dossier des fichiers produits).
'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const APP_URL = process.env.APP_URL || 'file://' + path.join(ROOT, 'index.html');
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ass-e2e-'));

// Faux écran 1600x900 : une visio avec la diapo à gauche, des vignettes vidéo
// qui bougent en permanence à droite, une horloge et un curseur de souris.
const MOCK = String.raw`
(() => {
  const W = 1600, H = 900, S = { x: 40, y: 80, w: 960, h: 540 };
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  let current = 'title', blur = 0, cursor = false, t = 0;

  function header(title) {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, S.w, S.h);
    g.fillStyle = '#1e4fa3'; g.fillRect(0, 0, S.w, 90);
    g.fillStyle = '#ffffff'; g.font = 'bold 40px sans-serif'; g.fillText(title, 40, 60);
    g.fillStyle = '#888'; g.font = '16px sans-serif'; g.fillText('L2 Économie · Université', 40, S.h - 20);
  }
  function bullets(n) {
    const items = ['• Les agrégats économiques', '• La croissance et ses facteurs', '• Le chômage et l’inflation'];
    g.fillStyle = '#222'; g.font = '30px sans-serif';
    for (let i = 0; i < n; i++) g.fillText(items[i], 60, 170 + i * 70);
  }
  const slides = {
    title() {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, S.w, S.h);
      g.fillStyle = '#1e4fa3'; g.fillRect(0, S.h - 60, S.w, 60);
      g.fillStyle = '#111'; g.font = 'bold 48px sans-serif'; g.textAlign = 'center';
      g.fillText('Introduction à la macroéconomie', S.w / 2, 230);
      g.fillStyle = '#555'; g.font = '28px sans-serif'; g.fillText('Licence 2 · Semestre 1', S.w / 2, 290);
      g.textAlign = 'left';
    },
    b1() { header('Plan du cours'); bullets(1); },
    b2() { header('Plan du cours'); bullets(2); },
    b3() { header('Plan du cours'); bullets(3); },
    chart() {
      header('Croissance du PIB (%)');
      const vals = [1.2, 2.1, 0.8, -0.4, 1.7, 2.6];
      vals.forEach((v, i) => {
        g.fillStyle = v < 0 ? '#d23c3c' : '#2f9e5a';
        const h = Math.abs(v) * 80;
        g.fillRect(120 + i * 120, v < 0 ? 380 : 380 - h, 70, h);
      });
      g.fillStyle = '#333'; g.fillRect(100, 380, 740, 2);
    },
    black() { g.fillStyle = '#000'; g.fillRect(0, 0, S.w, S.h); },
    final() {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, S.w, S.h);
      g.fillStyle = '#111'; g.font = 'bold 64px sans-serif'; g.textAlign = 'center';
      g.fillText('Questions ?', S.w / 2, 260);
      g.font = '26px sans-serif'; g.fillStyle = '#444';
      g.fillText('Prochain cours : jeudi 14h – amphi B', S.w / 2, 330);
      g.textAlign = 'left';
    }
  };

  function draw() {
    t++;
    g.filter = 'none';
    g.fillStyle = '#1f1f24'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#aaa'; g.font = '20px sans-serif';
    g.fillText('Réunion en cours — ' + new Date().toISOString() + ' — ' + t, 40, 45);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = 'hsl(' + ((t * 13 + i * 9) % 360) + ',55%,50%)';
      g.fillRect(1060 + (i % 8) * 60, 100 + Math.floor(i / 8) * 60, 58, 58);
    }
    g.save();
    g.beginPath(); g.rect(S.x, S.y, S.w, S.h); g.clip();
    g.translate(S.x, S.y);
    if (blur) g.filter = 'blur(' + blur + 'px)';
    slides[current]();
    g.restore();
    if (cursor) {
      const cx = S.x + 400 + Math.sin(t / 3) * 250, cy = S.y + 280 + Math.cos(t / 4) * 150;
      g.fillStyle = '#000'; g.strokeStyle = '#fff'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy + 20); g.lineTo(cx + 5, cy + 15);
      g.lineTo(cx + 9, cy + 23); g.lineTo(cx + 12, cy + 21); g.lineTo(cx + 8, cy + 14); g.lineTo(cx + 14, cy + 14);
      g.closePath(); g.fill(); g.stroke();
    }
  }
  setInterval(draw, 100);
  draw();
  window.__mockScreen = {
    show(name) { current = name; draw(); },
    setBlur(px) { blur = px; draw(); },
    setCursor(on) { cursor = on; },
    resize(w, h) { c.width = w; c.height = h; draw(); },
    region: { x: S.x / W, y: S.y / H, w: S.w / W, h: S.h / H }
  };
  if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {} });
  navigator.mediaDevices.getDisplayMedia = async () => c.captureStream(10);
  // Réglages accélérés pour le test (seulement au premier chargement).
  if (!localStorage.getItem('auto-slide-screenshot.settings.v1')) {
    localStorage.setItem('auto-slide-screenshot.settings.v1', JSON.stringify({ interval: 0.5, stableDelay: 1, course: 'Macro – CM1' }));
  }
})();
`;

function log(...a) { console.log('•', ...a); }

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  await context.addInitScript({ content: MOCK });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  const count = () => page.evaluate(() => AutoSlide.state.slides.length);
  const status = () => page.textContent('#status-text');
  const show = (name) => page.evaluate((n) => window.__mockScreen.show(n), name);
  const wait = (ms) => page.waitForTimeout(ms);
  const waitCount = (n, ms = 6000) => page.waitForFunction((k) => AutoSlide.state.slides.length === k, n, { timeout: ms });

  try {
    await page.goto(APP_URL);
    assert.equal(await count(), 0);

    // 1. Partage d'écran + sélection de la zone à la souris.
    await page.click('#btn-share');
    await page.waitForSelector('#stage:not([hidden])');
    await page.waitForFunction(() => document.getElementById('video').videoWidth > 0);
    await wait(300);
    const box = await page.locator('#overlay').boundingBox();
    const reg = await page.evaluate(() => window.__mockScreen.region);
    await page.mouse.move(box.x + reg.x * box.width, box.y + reg.y * box.height);
    await page.mouse.down();
    await page.mouse.move(box.x + (reg.x + reg.w / 2) * box.width, box.y + (reg.y + reg.h / 2) * box.height, { steps: 5 });
    await page.mouse.move(box.x + (reg.x + reg.w) * box.width, box.y + (reg.y + reg.h) * box.height, { steps: 5 });
    await page.mouse.up();
    const crop = await page.evaluate(() => AutoSlide.crop);
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(crop[k] - reg[k]) < 0.01, 'zone ' + k + ' ' + crop[k] + ' vs ' + reg[k]);
    log('zone sélectionnée :', await page.textContent('#crop-info'));
    await page.screenshot({ path: path.join(OUT, '1-zone.png') });

    // 2. Démarrage : la diapo de titre est capturée.
    await page.click('#btn-start');
    await waitCount(1);
    log('diapo de titre capturée :', await status());

    // 3. La souris bouge sur la diapo : pas de nouvelle capture.
    await page.evaluate(() => window.__mockScreen.setCursor(true));
    await wait(3000);
    assert.equal(await count(), 1, 'le curseur ne doit pas déclencher de capture');
    log('curseur ignoré, meter :', await page.textContent('#meter'));
    await page.evaluate(() => window.__mockScreen.setCursor(false));

    // 4. Diapo avec animation : 3 puces apparaissent une à une -> 1 seule diapo.
    await show('b1');
    await waitCount(2);
    log('nouvelle diapo :', await status());
    await show('b2');
    await page.waitForFunction(() => /Animation ajoutée/.test(document.getElementById('status-text').textContent), null, { timeout: 6000 });
    log('puce 2 :', await status());
    await show('b3');
    await page.waitForFunction(() => /Animation ajoutée/.test(document.getElementById('status-text').textContent) &&
      AutoSlide.state.slides[1].updatedAt > AutoSlide.state.slides[1].createdAt + 2500, null, { timeout: 6000 });
    log('puce 3 :', await status());
    await wait(1500);
    assert.equal(await count(), 2, 'les animations doivent être fusionnées');

    // 5. Nouvelle diapo, puis retours en arrière.
    await show('chart');
    await waitCount(3);
    await show('title');
    await page.waitForFunction(() => /déjà capturée \(#1\)/.test(document.getElementById('status-text').textContent), null, { timeout: 6000 });
    log('retour arrière :', await status());
    await show('chart');
    await page.waitForFunction(() => /déjà capturée \(#3\)/.test(document.getElementById('status-text').textContent), null, { timeout: 6000 });
    await wait(1000);
    assert.equal(await count(), 3, 'les doublons doivent être ignorés');

    // 6. Écran noir ignoré.
    await show('black');
    await wait(3000);
    assert.equal(await count(), 3, 'écran vide ignoré');
    log('écran noir :', await status());

    // 7. Diapo d'abord floue (comme en visio), puis nette.
    await page.evaluate(() => window.__mockScreen.setBlur(1.5));
    await show('final');
    await waitCount(4);
    const blurry = await page.evaluate(() => AutoSlide.state.slides[3].sharpness);
    await page.evaluate(() => window.__mockScreen.setBlur(0));
    await page.waitForFunction((b) => AutoSlide.state.slides[3].sharpness > b * 1.05, blurry, { timeout: 6000 });
    await wait(1500);
    const sharp = await page.evaluate(() => AutoSlide.state.slides[3].sharpness);
    assert.equal(await count(), 4, 'la version nette remplace la version floue');
    log('netteté diapo #4 :', blurry.toFixed(2), '->', sharp.toFixed(2));

    // 8. Capture manuelle au clavier.
    await page.keyboard.press('c');
    await waitCount(5);
    log('capture manuelle :', await status());
    await page.screenshot({ path: path.join(OUT, '2-capture.png'), fullPage: true });

    // 9. Suppression + annulation.
    await page.click('.slide:nth-child(5) .del');
    await waitCount(4);
    await page.click('#toast-action');
    await waitCount(5);
    await page.click('.slide:nth-child(5) .del');
    await waitCount(4);
    log('suppression / annulation OK');

    // 10. Visionneuse.
    await page.click('.slide:nth-child(2) img');
    await page.waitForSelector('#lightbox:not([hidden])');
    assert.match(await page.textContent('#lb-title'), /^Diapo 2 \/ 4/);
    await page.keyboard.press('ArrowRight');
    assert.match(await page.textContent('#lb-title'), /^Diapo 3 \/ 4/);
    // L'image affichée doit être celle de la diapo 3 (le graphique aux barres vertes).
    const greenPixels = await page.evaluate(async () => {
      const img = document.getElementById('lb-img');
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 130 && d[i] < 80 && d[i + 2] < 120) n++;
      return n;
    });
    assert.ok(greenPixels > 1000, 'la visionneuse doit montrer la diapo 3 (' + greenPixels + ' px verts)');
    await page.screenshot({ path: path.join(OUT, '3-visionneuse.png') });
    await page.keyboard.press('Escape');

    // 11. La fenêtre partagée change de taille : alerte « zone à vérifier ».
    await page.click('#btn-pause');
    assert.match(await page.textContent('#crop-info'), /^Source 1600 × 900 px · zone 960 × 540 px$/);
    await page.evaluate(() => window.__mockScreen.resize(1280, 720));
    await page.waitForFunction(() => /changé de taille \(1600 × 900 → 1280 × 720 px\)/.test(document.getElementById('toast-text').textContent), null, { timeout: 5000 });
    assert.match(await page.textContent('#crop-info'), /^⚠ Zone à vérifier/);
    assert.match(await page.title(), /^⚠ /);
    log('alerte taille :', await page.textContent('#toast-text'));
    await page.click('#btn-full');
    assert.doesNotMatch(await page.textContent('#crop-info'), /⚠/);
    assert.doesNotMatch(await page.title(), /⚠/);

    // 12. Rechargement : les diapos sont conservées.
    await page.reload();
    await page.waitForFunction(() => window.AutoSlide && AutoSlide.state.slides.length === 4, null, { timeout: 5000 });
    log('après rechargement :', await count(), 'diapos conservées');

    // 13. Exports.
    const [zipDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-zip')]);
    const zipPath = path.join(OUT, zipDl.suggestedFilename());
    await zipDl.saveAs(zipPath);
    const [pdfDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-pdf')]);
    const pdfPath = path.join(OUT, pdfDl.suggestedFilename());
    await pdfDl.saveAs(pdfPath);
    log('fichiers :', path.basename(zipPath), '/', path.basename(pdfPath));
    assert.match(path.basename(zipPath), /^Macro_-_CM1_\d{4}-\d\d-\d\d_\d\dh\d\d\.zip$/);

    const report = JSON.parse(execFileSync('python3', ['-I', '-c', String.raw`
import sys, io, json, zipfile, pypdf
from PIL import Image
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
names = z.namelist()
imgs = [Image.open(io.BytesIO(z.read(n))) for n in names if n.endswith('.png')]
# Diapo 2 (fusionnée) : la 3e puce doit être présente (zone sombre vers y=310).
s2 = imgs[1].convert('L')
w, h = s2.size
band = s2.crop((60, int(h * 0.52), int(w * 0.6), int(h * 0.60)))
dark = sum(1 for p in band.tobytes() if p < 128)
r = pypdf.PdfReader(sys.argv[2], strict=True)
print(json.dumps({
  'names': names,
  'sizes': [im.size for im in imgs],
  'bullet3_dark_pixels': dark,
  'pdf_pages': len(r.pages),
  'pdf_title': r.metadata.title,
  'pdf_page0_images': len(r.pages[0].images),
}))
`, zipPath, pdfPath]).toString());
    log('contenu ZIP :', report.names.join(', '));
    log('tailles :', JSON.stringify(report.sizes));
    assert.equal(report.names.length, 5); // dossier + 4 images
    assert.ok(report.names[0].endsWith('/'));
    for (const [w, h] of report.sizes) assert.ok(Math.abs(w - 960) <= 3 && Math.abs(h - 540) <= 3, 'taille ' + w + 'x' + h);
    assert.ok(report.bullet3_dark_pixels > 200, 'la diapo fusionnée doit contenir la 3e puce');
    assert.equal(report.pdf_pages, 4);
    assert.equal(report.pdf_title, 'Macro – CM1');
    assert.equal(report.pdf_page0_images, 1);
    execFileSync('pdftoppm', ['-png', '-r', '30', '-f', '2', '-l', '2', pdfPath, path.join(OUT, 'pdf-page')]);

    // 14. Format JPEG pour le ZIP.
    await page.selectOption('#format', 'jpeg');
    const [jpgDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-zip')]);
    const jpgPath = path.join(OUT, 'jpeg-' + jpgDl.suggestedFilename());
    await jpgDl.saveAs(jpgPath);
    const jpgNames = execFileSync('python3', ['-I', '-c', 'import sys,zipfile;print(",".join(zipfile.ZipFile(sys.argv[1]).namelist()))', jpgPath]).toString().trim().split(',');
    assert.ok(jpgNames.slice(1).every((n) => n.endsWith('.jpg')));
    log('ZIP JPEG :', (fs.statSync(jpgPath).size / 1024).toFixed(0), 'Ko vs PNG', (fs.statSync(zipPath).size / 1024).toFixed(0), 'Ko');

    // 15. Tout effacer.
    page.once('dialog', (d) => d.accept());
    await page.click('#btn-clear');
    await waitCount(0);
    await page.reload();
    await page.waitForFunction(() => window.AutoSlide);
    await wait(300);
    assert.equal(await count(), 0, 'les diapos effacées ne reviennent pas');

    const realErrors = errors.filter((e) => !/favicon/i.test(e));
    assert.deepEqual(realErrors, [], 'erreurs dans la console');
    console.log('\n✅ Test de bout en bout réussi. Fichiers dans', OUT);
  } catch (e) {
    await page.screenshot({ path: path.join(OUT, 'echec.png'), fullPage: true }).catch(() => {});
    console.error('\n❌ Échec :', e.message);
    console.error('Statut :', await status().catch(() => '?'), '| meter :', await page.textContent('#meter').catch(() => '?'));
    if (errors.length) console.error('Erreurs console :', errors);
    console.error('Capture d\'écran :', path.join(OUT, 'echec.png'));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();

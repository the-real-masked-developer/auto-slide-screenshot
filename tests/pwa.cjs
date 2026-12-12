// Vérifie que l'app est installable (PWA) et marche hors connexion.
//   node tests/pwa.cjs
// Chromium n'évalue l'installabilité qu'avec une fenêtre (pas en headless) :
// sous Linux sans écran, lancer avec « xvfb-run -a node tests/pwa.cjs ».
'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ass-pwa-'));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json'
};

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__temoin.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><title>Témoin</title><p>Page sans manifeste</p>');
    }
    let file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('introuvable'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function log(...a) { console.log('•', ...a); }

(async () => {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  // Profil normal (pas de navigation privée, où l'installation est impossible).
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ass-profile-'));
  const context = await chromium.launchPersistentContext(profile, { headless: false, viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    window.__installPrompt = false;
    window.addEventListener('beforeinstallprompt', () => { window.__installPrompt = true; });
  });
  const page = context.pages()[0] || await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await page.goto(base);
    const cdp = await context.newCDPSession(page);

    // 1. Manifeste lu sans erreur par Chromium.
    const manifest = await cdp.send('Page.getAppManifest');
    assert.deepEqual(manifest.errors, [], 'erreurs du manifeste');
    const parsed = JSON.parse(manifest.data);
    assert.equal(parsed.display, 'standalone');
    log('manifeste :', parsed.name, '·', parsed.icons.length, 'icônes');

    // 2. Service worker actif, puis le navigateur propose l'installation.
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'la page doit être contrôlée par le service worker');
    await page.mouse.click(5, 5);
    await page.waitForFunction(() => window.__installPrompt, null, { timeout: 10000 });
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    assert.deepEqual(installabilityErrors.map((e) => e.errorId), [], 'erreurs d\'installabilité');
    // Témoin : une page sans manifeste doit être refusée, sinon le contrôle ne prouve rien.
    const control = await context.newPage();
    await control.goto(base + '__temoin.html');
    const controlCdp = await context.newCDPSession(control);
    const controlErrors = (await controlCdp.send('Page.getInstallabilityErrors')).installabilityErrors.map((e) => e.errorId);
    assert.ok(controlErrors.includes('no-manifest'), 'le contrôle témoin doit échouer : ' + JSON.stringify(controlErrors));
    await control.close();
    log('installable selon Chromium : invite d\'installation proposée, aucune erreur (témoin refusé :', controlErrors.join(', ') + ')');

    // 3. Les icônes du manifeste existent.
    for (const icon of parsed.icons) {
      const r = await page.request.get(new URL(icon.src, base).href);
      assert.equal(r.status(), 200, icon.src);
    }

    // 4. Bouton « Installer l'app » visible. (Le clic ouvrirait ici la fenêtre
    // d'installation native du navigateur, impossible à piloter.)
    assert.equal(await page.isVisible('#btn-install'), true);

    // 5. Sans invite du navigateur (navigation privée, Safari, Firefox…), le bouton ouvre l'aide.
    const privateBrowser = await chromium.launch();
    const privatePage = await privateBrowser.newPage();
    await privatePage.goto(base);
    await privatePage.click('#btn-install');
    assert.equal(await privatePage.evaluate(() => document.getElementById('install-dialog').open), true, 'aide affichée');
    await privatePage.screenshot({ path: path.join(OUT, 'aide-installation.png') });
    await privateBrowser.close();
    log('aide à l\'installation affichée quand le navigateur ne propose pas l\'installation');

    // 6. Hors connexion : l'app se recharge depuis le cache.
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.AutoSlide && document.title.includes('Auto Slide Screenshot'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.card')).borderRadius), '14px', 'CSS chargé hors ligne');
    log('rechargement hors connexion OK');
    await context.setOffline(false);

    assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED/.test(e)), [], 'erreurs dans la console');
    console.log('\n✅ App installable et disponible hors connexion.');
  } catch (e) {
    await page.screenshot({ path: path.join(OUT, 'echec-pwa.png'), fullPage: true }).catch(() => {});
    console.error('\n❌ Échec :', e.message);
    if (errors.length) console.error('Erreurs console :', errors);
    process.exitCode = 1;
  } finally {
    await context.close();
    server.close();
  }
})();

/*
 * Auto Slide Screenshot : interface et boucle de capture.
 *
 * Principe : on partage un écran avec getDisplayMedia, l'utilisateur trace la
 * zone des diapos, puis on compare régulièrement une version réduite de cette
 * zone à la dernière diapo enregistrée. Quand l'image a changé ET qu'elle est
 * redevenue stable, on enregistre une capture en pleine résolution.
 */
(function () {
  'use strict';

  var D = SlideSnap.detector;
  var Zip = SlideSnap.zip;
  var Pdf = SlideSnap.pdf;
  var Store = SlideSnap.storage;

  var DEFAULTS = {
    interval: 1,          // secondes entre deux vérifications
    stableDelay: 1.5,     // secondes d'image stable avant capture
    threshold: 0.8,       // % de pixels modifiés pour parler de nouvelle diapo
    skipDuplicates: true,
    mergeBuilds: true,
    skipBlank: true,
    sound: false,
    format: 'png',
    course: ''
  };
  var REFINE_WINDOW_MS = 6000;   // après une capture, on garde la version la plus nette
  var THUMB_WIDTH = 360;
  var SHARP_WIDTH = 640;
  var STICKY_STATUS_MS = 3500;
  var LS_SETTINGS = 'auto-slide-screenshot.settings.v1';
  var LS_CROP = 'auto-slide-screenshot.crop.v1';

  // ------------------------------------------------------------------ état

  var settings = Object.assign({}, DEFAULTS, loadJSON(LS_SETTINGS, {}));
  var crop = validCrop(loadJSON(LS_CROP, null));

  var state = {
    stream: null,
    running: false,
    busy: false,
    exporting: false,
    slides: [],          // enregistrements (voir storeFrame)
    lastTickSig: null,   // signature de la vérification précédente
    stableCount: 0,
    currentRef: null,    // diapo actuellement affichée à l'écran (si connue)
    refineUntil: 0,
    stickyUntil: 0,
    lightbox: -1,
    lastDeleted: null,
    surfaceSize: null,   // taille de l'écran / la fenêtre / l'onglet partagé
    sharedAt: 0,
    sizeWarning: false   // la source a changé de taille : zone à vérifier
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    unsupported: $('unsupported'),
    share: $('btn-share'), stopShare: $('btn-stop-share'),
    placeholder: $('placeholder'), stage: $('stage'), video: $('video'), overlay: $('overlay'),
    cropBar: $('crop-bar'), cropInfo: $('crop-info'), full: $('btn-full'),
    start: $('btn-start'), pause: $('btn-pause'), snap: $('btn-snap'),
    status: $('status'), statusText: $('status-text'), meter: $('meter'),
    last: $('last'), lastImg: $('last-img'), lastInfo: $('last-info'),
    resetSettings: $('btn-reset-settings'),
    count: $('count'), pdf: $('btn-pdf'), zip: $('btn-zip'), clear: $('btn-clear'),
    empty: $('empty'), gallery: $('gallery'),
    lightbox: $('lightbox'), lbImg: $('lb-img'), lbTitle: $('lb-title'), lbPrev: $('lb-prev'),
    lbNext: $('lb-next'), lbClose: $('lb-close'), lbDelete: $('lb-delete'), lbDownload: $('lb-download'),
    toast: $('toast'), toastText: $('toast-text'), toastAction: $('toast-action'),
    install: $('btn-install'), installDialog: $('install-dialog')
  };
  var video = el.video;

  var sigCanvas = document.createElement('canvas');
  var sigCtx = sigCanvas.getContext('2d', { willReadFrequently: true });
  var sharpCanvas = document.createElement('canvas');
  var sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });

  // ------------------------------------------------------------- utilitaires

  function loadJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* stockage indisponible */ }
  }
  function validCrop(c) {
    if (!c || typeof c !== 'object') return null;
    var ok = ['x', 'y', 'w', 'h'].every(function (k) { return typeof c[k] === 'number' && isFinite(c[k]); });
    if (!ok || c.w < 0.01 || c.h < 0.01 || c.x < 0 || c.y < 0 || c.x + c.w > 1.0001 || c.y + c.h > 1.0001) return null;
    return { x: c.x, y: c.y, w: c.w, h: c.h };
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function pad(n, len) { return String(n).padStart(len, '0'); }
  function fmtTime(ts) {
    var d = new Date(ts);
    return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2);
  }
  function fmtPct(v) { return (v * 100).toFixed(v < 0.1 ? 2 : 1).replace('.', ',') + ' %'; }
  function hasVideo() { return !!(state.stream && video.videoWidth && video.videoHeight); }
  function lastSlide() { return state.slides[state.slides.length - 1] || null; }
  function slideIndex(rec) { return state.slides.indexOf(rec); }
  function sameSize(rec, sig) { return rec && sig && rec.sigW === sig.w && rec.sigH === sig.h; }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('Encodage de l\'image impossible')); }, type, quality);
    });
  }
  function blobBytes(blob) {
    return blob.arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }
  function thumbUrl(rec) {
    if (!rec._thumbUrl) rec._thumbUrl = URL.createObjectURL(rec.thumb || rec.blob);
    return rec._thumbUrl;
  }
  function releaseThumb(rec) {
    if (rec._thumbUrl) { URL.revokeObjectURL(rec._thumbUrl); rec._thumbUrl = null; }
  }
  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  // ------------------------------------------------------------ minuterie
  // Un Worker n'est pas ralenti comme setInterval quand l'onglet est en
  // arrière-plan (fenêtre réduite, autre onglet affiché…).

  var ticker = (function () {
    var worker = null, fallbackId = null, period = 0;
    function useFallback() {
      if (worker) { try { worker.terminate(); } catch (e) { /* rien */ } }
      worker = null;
      if (period) { clearInterval(fallbackId); fallbackId = setInterval(tick, period); }
    }
    try {
      var src = 'var t=null;onmessage=function(e){clearInterval(t);t=null;if(e.data>0)t=setInterval(function(){postMessage(0)},e.data)};';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = function () { tick(); };
      worker.onerror = useFallback;
    } catch (e) { worker = null; }
    return {
      start: function (ms) {
        period = ms;
        if (worker) worker.postMessage(ms);
        else { clearInterval(fallbackId); fallbackId = setInterval(tick, ms); }
      },
      stop: function () {
        period = 0;
        if (worker) worker.postMessage(0);
        clearInterval(fallbackId);
        fallbackId = null;
      }
    };
  })();

  // ------------------------------------------------------------ statut

  var STATUS = {
    idle: ['', 'Partage ton écran pour commencer'],
    ready: ['', 'Prêt : sélectionne la zone des diapos puis clique sur Démarrer'],
    paused: ['paused', 'En pause'],
    watching: ['watching', 'Surveillance en cours…'],
    moving: ['moving', 'Changement détecté, attente d\'une image stable…'],
    settling: ['moving', 'Stabilisation…'],
    new: ['captured', 'Diapo #{n} capturée'],
    manual: ['captured', 'Capture manuelle : diapo #{n}'],
    merged: ['merged', 'Animation ajoutée à la diapo #{n}'],
    refined: ['merged', 'Version plus nette de la diapo #{n}'],
    duplicate: ['', 'Diapo déjà capturée (#{n}) : ignorée'],
    blank: ['', 'Écran vide : ignoré'],
    ended: ['error', 'Le partage d\'écran s\'est arrêté. Clique sur « Partager un écran » pour reprendre.'],
    denied: ['error', 'Partage d\'écran refusé ou annulé.'],
    error: ['error', 'Erreur : {msg}']
  };

  function setStatus(key, rec, msg) {
    var now = Date.now();
    var sticky = ['new', 'manual', 'merged', 'refined', 'duplicate', 'ended', 'denied', 'error'];
    var passive = ['watching', 'moving', 'settling', 'blank'];
    if (passive.indexOf(key) >= 0 && now < state.stickyUntil) return;
    state.stickyUntil = sticky.indexOf(key) >= 0 ? now + STICKY_STATUS_MS : 0;
    var def = STATUS[key] || STATUS.idle;
    var n = rec ? slideIndex(rec) + 1 : '';
    el.status.className = 'status ' + def[0];
    el.statusText.textContent = def[1].replace('{n}', n).replace('{msg}', msg || '');
  }

  function updateMeter(motion, change) {
    if (!state.running) { el.meter.textContent = ''; return; }
    el.meter.textContent = 'Mouvement ' + fmtPct(motion) + ' · Écart avec la diapo affichée ' +
      (change >= 1 ? '–' : fmtPct(change)) + ' (seuil ' + String(settings.threshold).replace('.', ',') + ' %)';
  }

  function feedback() {
    el.stage.classList.remove('flash');
    void el.stage.offsetWidth; // relance l'animation
    el.stage.classList.add('flash');
    if (settings.sound) beep();
  }

  var audioCtx = null;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.frequency.value = 1046;
      gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.12);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.13);
    } catch (e) { /* audio indisponible */ }
  }

  var toastTimer = null;
  function toast(text, actionLabel, action) {
    el.toastText.textContent = text;
    el.toastAction.hidden = !actionLabel;
    el.toastAction.textContent = actionLabel || '';
    el.toastAction.onclick = action ? function () { hideToast(); action(); } : null;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, actionLabel ? 7000 : 4000);
  }
  function hideToast() { el.toast.hidden = true; }

  // ------------------------------------------------------- installation
  // Installée depuis Chrome, Edge ou Safari, l'app a sa propre fenêtre et son
  // icône (menu Démarrer sur PC, dossier Applications / Dock sur Mac).

  var installPrompt = null;

  function isStandalone() {
    var mm = window.matchMedia;
    return (mm && (mm('(display-mode: standalone)').matches || mm('(display-mode: window-controls-overlay)').matches)) ||
      navigator.standalone === true;
  }

  function updateInstallButton() {
    // Impossible d'installer une page ouverte depuis un fichier local (file://).
    el.install.hidden = !/^https?:$/.test(location.protocol) || isStandalone();
  }

  function setupInstall() {
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('Service worker non enregistré :', e); });
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      installPrompt = e;
      updateInstallButton();
    });
    window.addEventListener('appinstalled', function () {
      installPrompt = null;
      el.install.hidden = true;
      toast('App installée ! Tu la retrouves dans le menu Démarrer (PC) ou le dossier Applications (Mac).');
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(display-mode: standalone)');
      if (mq.addEventListener) mq.addEventListener('change', updateInstallButton);
    }
    el.install.addEventListener('click', function () {
      if (installPrompt) {
        var p = installPrompt;
        installPrompt = null;
        p.prompt();
        return;
      }
      // Safari, Firefox ou invite déjà utilisée : on explique comment faire.
      if (typeof el.installDialog.showModal === 'function') el.installDialog.showModal();
      else el.installDialog.setAttribute('open', '');
    });
    updateInstallButton();
  }

  // ------------------------------------------------------- partage d'écran

  async function shareScreen() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      el.unsupported.hidden = false;
      return;
    }
    var stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        // Sans limite explicite, Chrome réduit un onglet partagé à 1280 px de large :
        // avec un maximum élevé, on obtient la taille réelle (jamais agrandie).
        video: { displaySurface: 'monitor', frameRate: { ideal: 5, max: 10 }, width: { max: 7680 }, height: { max: 4320 } },
        audio: false,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include'
      });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) setStatus('denied');
      else setStatus('error', null, (e && e.message) || String(e));
      return;
    }
    releaseStream();
    state.stream = stream;
    var track = stream.getVideoTracks()[0];
    if (track) {
      try { if ('contentHint' in track) track.contentHint = 'text'; } catch (e) { /* optionnel */ }
      track.addEventListener('ended', onStreamEnded);
    }
    video.srcObject = stream;
    try { await video.play(); } catch (e) { /* lecture déjà en cours */ }
    await waitForVideoSize();
    state.surfaceSize = { w: video.videoWidth, h: video.videoHeight };
    state.sharedAt = Date.now();
    state.sizeWarning = false;
    state.lastTickSig = null;
    state.stableCount = 0;
    updateUI();
    updateCounts();
    resizeOverlay();
    if (state.running) ticker.start(settings.interval * 1000);
    else setStatus('ready');
  }

  function waitForVideoSize() {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function check() {
        if (video.videoWidth || Date.now() - start > 5000) resolve();
        else setTimeout(check, 50);
      })();
    });
  }

  function releaseStream() {
    if (state.stream) {
      state.stream.getTracks().forEach(function (t) {
        t.removeEventListener('ended', onStreamEnded);
        t.stop();
      });
    }
    state.stream = null;
    video.srcObject = null;
  }

  function onStreamEnded() {
    var wasRunning = state.running;
    releaseStream();
    pause(true);
    updateUI();
    setStatus('ended');
    if (wasRunning) toast('Le partage d\'écran s\'est arrêté : la capture est en pause.');
  }

  function stopSharing() {
    releaseStream();
    pause(true);
    updateUI();
    setStatus('idle');
  }

  // ---------------------------------------------------- zone de capture

  function cropRect() {
    var vw = video.videoWidth, vh = video.videoHeight;
    var c = crop || { x: 0, y: 0, w: 1, h: 1 };
    var sx = clamp(Math.round(c.x * vw), 0, vw - 1);
    var sy = clamp(Math.round(c.y * vh), 0, vh - 1);
    var sw = clamp(Math.round(c.w * vw), 1, vw - sx);
    var sh = clamp(Math.round(c.h * vh), 1, vh - sy);
    return { sx: sx, sy: sy, sw: sw, sh: sh };
  }

  function setCrop(c) {
    crop = validCrop(c);
    saveJSON(LS_CROP, crop);
    // La zone a changé : on repart de zéro pour la comparaison.
    state.lastTickSig = null;
    state.stableCount = 0;
    state.currentRef = null;
    state.sizeWarning = false;
    updateCropInfo();
    drawOverlay();
    updateCounts();
  }

  var SURFACES = {
    monitor: ['Écran', 'L\'écran partagé a'],
    window: ['Fenêtre', 'La fenêtre partagée a'],
    browser: ['Onglet', 'L\'onglet partagé a']
  };
  function surface() {
    var track = state.stream && state.stream.getVideoTracks()[0];
    var kind = track && track.getSettings ? track.getSettings().displaySurface : '';
    return SURFACES[kind] || ['Source', 'La source partagée a'];
  }

  // La fenêtre ou l'onglet partagé a changé de taille : la zone tracée peut
  // être décalée (la mise en page de Teams ne s'agrandit pas proportionnellement).
  function onVideoResize() {
    resizeOverlay();
    var w = video.videoWidth, h = video.videoHeight, prev = state.surfaceSize;
    if (!state.stream || !w || !h) return;
    state.surfaceSize = { w: w, h: h };
    if (!prev || Date.now() - state.sharedAt < 3000) return; // ajustements au démarrage du partage
    if (crop && (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2)) {
      state.sizeWarning = true;
      updateCropInfo();
      updateCounts();
      toast(surface()[1] + ' changé de taille (' + prev.w + ' × ' + prev.h + ' → ' + w + ' × ' + h +
        ' px). Vérifie que la zone des diapos est toujours bien placée.');
    }
  }

  function updateCropInfo(preview) {
    if (!hasVideo()) { el.cropInfo.textContent = ''; return; }
    var c = preview || crop;
    var source = surface()[0] + ' ' + video.videoWidth + ' × ' + video.videoHeight + ' px';
    var zone = c ? 'zone ' + Math.round(c.w * video.videoWidth) + ' × ' + Math.round(c.h * video.videoHeight) + ' px' : 'zone : tout';
    el.cropInfo.textContent = (state.sizeWarning && !preview ? '⚠ Zone à vérifier · ' : '') + source + ' · ' + zone;
  }

  var overlayCtx = el.overlay.getContext('2d');
  var drag = null;      // { mode, start, orig }
  var editRect = null;  // rectangle en cours de modification

  function resizeOverlay() {
    var r = el.overlay.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (el.overlay.width !== w || el.overlay.height !== h) { el.overlay.width = w; el.overlay.height = h; }
    drawOverlay();
    updateCropInfo();
  }

  // Zone réellement occupée par la vidéo dans l'élément (object-fit: contain).
  function videoBox() {
    var cw = el.overlay.width, ch = el.overlay.height;
    var vw = video.videoWidth || 16, vh = video.videoHeight || 9;
    var scale = Math.min(cw / vw, ch / vh);
    var w = vw * scale, h = vh * scale;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w: w, h: h };
  }

  function drawOverlay() {
    var ctx = overlayCtx, cw = el.overlay.width, ch = el.overlay.height;
    ctx.clearRect(0, 0, cw, ch);
    if (!hasVideo()) return;
    var c = editRect || crop;
    if (!c) return;
    var b = videoBox();
    var x = b.x + c.x * b.w, y = b.y + c.y * b.h, w = c.w * b.w, h = c.h * b.h;
    var dpr = window.devicePixelRatio || 1;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#5b87ff';
    ctx.strokeRect(x, y, w, h);
    var s = 9 * dpr;
    ctx.fillStyle = '#ffffff';
    [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].forEach(function (p) {
      ctx.fillRect(p[0] - s / 2, p[1] - s / 2, s, s);
      ctx.strokeRect(p[0] - s / 2, p[1] - s / 2, s, s);
    });
  }

  function pointerPos(e) {
    var r = el.overlay.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var b = videoBox();
    var px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
    return { x: clamp((px - b.x) / b.w, 0, 1), y: clamp((py - b.y) / b.h, 0, 1), px: px, py: py };
  }

  function hitTest(p) {
    if (!crop) return 'new';
    var b = videoBox();
    var dpr = window.devicePixelRatio || 1;
    var tol = 14 * dpr;
    var x1 = b.x + crop.x * b.w, y1 = b.y + crop.y * b.h;
    var x2 = x1 + crop.w * b.w, y2 = y1 + crop.h * b.h;
    var corners = { nw: [x1, y1], ne: [x2, y1], sw: [x1, y2], se: [x2, y2] };
    for (var k in corners) {
      if (Math.abs(p.px - corners[k][0]) <= tol && Math.abs(p.py - corners[k][1]) <= tol) return k;
    }
    if (p.px > x1 && p.px < x2 && p.py > y1 && p.py < y2) return 'move';
    return 'new';
  }

  function rectFrom(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }

  el.overlay.addEventListener('pointerdown', function (e) {
    if (!hasVideo() || e.button !== 0) return;
    var p = pointerPos(e);
    drag = { mode: hitTest(p), start: p, orig: crop ? Object.assign({}, crop) : null };
    el.overlay.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  el.overlay.addEventListener('pointermove', function (e) {
    if (!hasVideo()) return;
    var p = pointerPos(e);
    if (!drag) {
      var mode = hitTest(p);
      el.overlay.style.cursor = mode === 'move' ? 'move' : (mode === 'nw' || mode === 'se') ? 'nwse-resize' :
        (mode === 'ne' || mode === 'sw') ? 'nesw-resize' : 'crosshair';
      return;
    }
    var o = drag.orig;
    if (drag.mode === 'new' || !o) {
      editRect = rectFrom(drag.start, p);
    } else if (drag.mode === 'move') {
      editRect = {
        x: clamp(o.x + p.x - drag.start.x, 0, 1 - o.w),
        y: clamp(o.y + p.y - drag.start.y, 0, 1 - o.h),
        w: o.w, h: o.h
      };
    } else {
      var anchor = {
        x: drag.mode.indexOf('w') >= 0 ? o.x + o.w : o.x,
        y: drag.mode.indexOf('n') >= 0 ? o.y + o.h : o.y
      };
      editRect = rectFrom(anchor, p);
    }
    drawOverlay();
    updateCropInfo(editRect);
  });

  function endDrag() {
    if (!drag) return;
    var r = editRect;
    drag = null;
    editRect = null;
    if (r && r.w >= 0.02 && r.h >= 0.02) setCrop(r);
    else { drawOverlay(); updateCropInfo(); }
  }
  el.overlay.addEventListener('pointerup', endDrag);
  el.overlay.addEventListener('pointercancel', endDrag);

  // ------------------------------------------------------- analyse d'image

  function readSignature(r) {
    var size = D.signatureSize(r.sw, r.sh);
    if (sigCanvas.width !== size.w || sigCanvas.height !== size.h) {
      sigCanvas.width = size.w;
      sigCanvas.height = size.h;
    }
    sigCtx.imageSmoothingEnabled = true;
    sigCtx.imageSmoothingQuality = 'high';
    sigCtx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, size.w, size.h);
    var data = sigCtx.getImageData(0, 0, size.w, size.h).data;
    return { gray: D.rgbaToGray(data), w: size.w, h: size.h };
  }

  function measureSharpness(source, sx, sy, sw, sh) {
    var w = Math.min(SHARP_WIDTH, sw), h = Math.max(1, Math.round(w * sh / sw));
    if (sharpCanvas.width !== w || sharpCanvas.height !== h) { sharpCanvas.width = w; sharpCanvas.height = h; }
    sharpCtx.imageSmoothingEnabled = true;
    sharpCtx.imageSmoothingQuality = 'high';
    sharpCtx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
    var gray = D.rgbaToGray(sharpCtx.getImageData(0, 0, w, h).data);
    return D.sharpness(gray, w, h);
  }

  function tick() {
    if (!state.running || state.busy || !hasVideo()) return;
    state.busy = true;
    analyse().catch(function (e) {
      console.error(e);
      setStatus('error', null, e && e.message);
    }).then(function () { state.busy = false; });
  }

  async function analyse() {
    var r = cropRect();
    var sig = readSignature(r);
    var prev = state.lastTickSig;
    state.lastTickSig = sig;

    var thr = settings.threshold / 100;
    var ref = state.currentRef;
    var motion = prev && prev.w === sig.w && prev.h === sig.h ? D.diffRatio(prev.gray, sig.gray) : 1;
    var change = sameSize(ref, sig) ? D.diffRatio(ref.sig, sig.gray) : 1;
    updateMeter(motion, change);

    // 1. L'image bouge encore (transition, animation…) : on attend.
    if (motion > Math.min(0.004, thr / 2)) {
      state.stableCount = 0;
      return setStatus(change < thr ? 'watching' : 'moving');
    }
    state.stableCount++;

    // 2. Toujours la même diapo : rien à faire, sauf garder la version la plus nette.
    if (change < thr) {
      // (la signature réduite ne voit pas le flou : on mesure la netteté à part)
      if (ref === lastSlide() && Date.now() < state.refineUntil) await maybeRefine(ref, sig, r);
      return setStatus('watching');
    }

    // 3. Nouvelle image : on attend qu'elle soit stable assez longtemps.
    var needed = Math.max(1, Math.round(settings.stableDelay / settings.interval));
    if (state.stableCount < needed) return setStatus('settling');

    if (settings.skipBlank && D.isBlank(sig.gray)) return setStatus('blank');

    // Juste après une capture, la visio affiche souvent d'abord une image floue
    // puis nette : si seul le flou diffère, on garde la plus nette sans créer de doublon.
    var last = lastSlide();
    if (ref && ref === last && Date.now() < state.refineUntil && sameSize(ref, sig) &&
        D.sameCoarse(ref.sig, sig.gray, sig.w, sig.h, thr)) {
      await maybeRefine(ref, sig, r);
      return setStatus('watching');
    }

    if (settings.skipDuplicates) {
      var dup = findDuplicate(sig, thr, ref);
      if (dup) {
        state.currentRef = dup;
        state.refineUntil = 0;
        return setStatus('duplicate', dup);
      }
    }

    if (settings.mergeBuilds && last && ref === last && sameSize(last, sig)) {
      if (D.compareBuild(last.sig, sig.gray).additive) return storeFrame(r, sig, last, 'merged');
    }
    return storeFrame(r, sig, null, 'new');
  }

  function findDuplicate(sig, thr, skip) {
    for (var i = state.slides.length - 1; i >= 0; i--) {
      var s = state.slides[i];
      if (s !== skip && sameSize(s, sig) && D.diffRatio(s.sig, sig.gray) < thr) return s;
    }
    return null;
  }

  async function maybeRefine(ref, sig, r) {
    var sharp = measureSharpness(video, r.sx, r.sy, r.sw, r.sh);
    if (sharp > (ref.sharpness || 0) * 1.05 + 0.05) await storeFrame(r, sig, ref, 'refined');
  }

  /**
   * Enregistre la zone actuelle en pleine résolution.
   * target : diapo existante à remplacer (animation fusionnée, version plus nette) ou null.
   */
  async function storeFrame(r, sig, target, kind) {
    var frame = document.createElement('canvas');
    frame.width = r.sw;
    frame.height = r.sh;
    var fctx = frame.getContext('2d');
    fctx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, r.sw, r.sh);

    var sharp = measureSharpness(frame, 0, 0, r.sw, r.sh);
    var blob = await canvasToBlob(frame, 'image/png');

    var tw = Math.min(THUMB_WIDTH, r.sw), th = Math.max(1, Math.round(tw * r.sh / r.sw));
    var thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = tw;
    thumbCanvas.height = th;
    var tctx = thumbCanvas.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(frame, 0, 0, tw, th);
    var thumb = await canvasToBlob(thumbCanvas, 'image/jpeg', 0.82);

    var now = Date.now();
    var rec = target || { createdAt: now };
    rec.updatedAt = now;
    rec.width = r.sw;
    rec.height = r.sh;
    rec.blob = blob;
    rec.thumb = thumb;
    rec.sig = sig.gray;
    rec.sigW = sig.w;
    rec.sigH = sig.h;
    rec.sharpness = sharp;

    if (target) {
      if (state.slides.indexOf(target) < 0) return; // supprimée entre-temps
      releaseThumb(rec);
      await Store.put(rec);
    } else {
      rec.id = await Store.add(rec);
      state.slides.push(rec);
    }
    state.currentRef = rec;
    if (kind !== 'refined') state.refineUntil = now + REFINE_WINDOW_MS;

    renderGallery(kind === 'refined' ? null : rec);
    setStatus(kind, rec);
    if (kind === 'new' || kind === 'manual') feedback();
  }

  async function manualCapture() {
    if (!hasVideo() || state.busy) return;
    state.busy = true;
    try {
      var r = cropRect();
      var sig = readSignature(r);
      await storeFrame(r, sig, null, 'manual');
      state.lastTickSig = sig;
    } catch (e) {
      console.error(e);
      setStatus('error', null, e && e.message);
    } finally {
      state.busy = false;
    }
  }

  // ---------------------------------------------------- démarrer / pause

  function start() {
    if (!hasVideo()) return;
    state.running = true;
    state.lastTickSig = null;
    state.stableCount = 0;
    ticker.start(settings.interval * 1000);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    updateUI();
    setStatus('watching');
  }

  function pause(silent) {
    state.running = false;
    ticker.stop();
    updateUI();
    if (!silent) setStatus('paused');
  }

  // --------------------------------------------------------- galerie

  function renderGallery(fresh) {
    el.gallery.textContent = '';
    var frag = document.createDocumentFragment();
    state.slides.forEach(function (s, i) {
      var fig = document.createElement('figure');
      fig.className = 'slide' + (s === fresh ? ' fresh' : '');
      var img = document.createElement('img');
      img.src = thumbUrl(s);
      img.alt = 'Diapo ' + (i + 1);
      img.loading = 'lazy';
      img.addEventListener('click', function () { openLightbox(i); });
      var cap = document.createElement('figcaption');
      var num = document.createElement('span');
      num.className = 'num';
      num.textContent = '#' + (i + 1);
      var time = document.createElement('span');
      time.className = 'time';
      time.textContent = fmtTime(s.createdAt);
      var del = document.createElement('button');
      del.className = 'del';
      del.type = 'button';
      del.title = 'Supprimer cette diapo';
      del.setAttribute('aria-label', 'Supprimer la diapo ' + (i + 1));
      del.textContent = '✕';
      del.addEventListener('click', function () { deleteSlide(s); });
      cap.append(num, time, del);
      fig.append(img, cap);
      frag.appendChild(fig);
    });
    el.gallery.appendChild(frag);
    updateCounts();
  }

  function updateCounts() {
    var n = state.slides.length;
    el.count.textContent = n;
    el.empty.hidden = n > 0;
    var last = lastSlide();
    el.last.hidden = !last;
    if (last) {
      el.lastImg.src = thumbUrl(last);
      el.lastInfo.textContent = 'Diapo #' + n + ' · ' + fmtTime(last.updatedAt || last.createdAt);
    }
    document.title = (state.sizeWarning ? '⚠ ' : '') + (n ? '(' + n + ') ' : '') + (state.running ? '● ' : '') + 'Auto Slide Screenshot';
    updateUI();
  }

  async function deleteSlide(rec) {
    if (slideIndex(rec) < 0) return;
    // D'abord le stockage, puis l'affichage : un rechargement juste après ne
    // doit pas faire réapparaître la diapo.
    await Store.remove(rec.id);
    var i = slideIndex(rec);
    if (i < 0) return;
    state.slides.splice(i, 1);
    if (state.currentRef === rec) state.currentRef = null;
    releaseThumb(rec);
    state.lastDeleted = { rec: rec, index: i };
    renderGallery();
    if (state.lightbox >= 0) {
      if (!state.slides.length) closeLightbox();
      else showLightbox(Math.min(i, state.slides.length - 1));
    }
    toast('Diapo #' + (i + 1) + ' supprimée.', 'Annuler', undoDelete);
  }

  async function undoDelete() {
    var d = state.lastDeleted;
    if (!d) return;
    state.lastDeleted = null;
    await Store.put(d.rec);
    var at = state.slides.findIndex(function (s) { return s.id > d.rec.id; });
    if (at < 0) state.slides.push(d.rec); else state.slides.splice(at, 0, d.rec);
    renderGallery(d.rec);
  }

  async function clearAll() {
    if (!state.slides.length) return;
    var ok = window.confirm('Effacer les ' + state.slides.length + ' diapos capturées ?\n\nPense à exporter en PDF ou en ZIP avant si tu veux les garder.');
    if (!ok) return;
    var cleared = state.slides.slice();
    await Store.clear();
    cleared.forEach(releaseThumb);
    // Une capture a pu se terminer pendant l'effacement : on la garde.
    var kept = state.slides.filter(function (s) { return cleared.indexOf(s) < 0; });
    for (var i = 0; i < kept.length; i++) await Store.put(kept[i]);
    state.slides = kept;
    state.currentRef = lastSlide();
    state.lastDeleted = null;
    renderGallery();
    toast('Toutes les diapos ont été effacées.');
  }

  // ------------------------------------------------------- visionneuse

  var lbUrl = null;
  function openLightbox(i) {
    el.lightbox.hidden = false;
    showLightbox(i);
  }
  function showLightbox(i) {
    var s = state.slides[i];
    if (!s) return closeLightbox();
    state.lightbox = i;
    if (lbUrl) URL.revokeObjectURL(lbUrl);
    lbUrl = URL.createObjectURL(s.blob);
    el.lbImg.src = lbUrl;
    el.lbImg.alt = 'Diapo ' + (i + 1);
    el.lbTitle.textContent = 'Diapo ' + (i + 1) + ' / ' + state.slides.length + ' · ' + fmtTime(s.createdAt) + ' · ' + s.width + ' × ' + s.height + ' px';
    el.lbDownload.href = lbUrl;
    el.lbDownload.download = baseName() + '_diapo_' + pad(i + 1, 3) + '.png';
    el.lbPrev.disabled = i === 0;
    el.lbNext.disabled = i === state.slides.length - 1;
  }
  function closeLightbox() {
    el.lightbox.hidden = true;
    state.lightbox = -1;
    el.lbImg.removeAttribute('src');
    if (lbUrl) { URL.revokeObjectURL(lbUrl); lbUrl = null; }
  }

  // ------------------------------------------------------------ export

  function baseName() {
    var first = state.slides[0];
    var d = new Date(first ? first.createdAt : Date.now());
    var date = d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2) +
      '_' + pad(d.getHours(), 2) + 'h' + pad(d.getMinutes(), 2);
    // Noms de fichiers simples (sans accents ni caractères spéciaux) : certains
    // navigateurs et systèmes refusent sinon le nom proposé.
    var course = (settings.course || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[‐-―]/g, '-').replace(/[^A-Za-z0-9 ._-]+/g, ' ')
      .replace(/\s+/g, ' ').trim().replace(/^[.\-]+|[.\-]+$/g, '').slice(0, 60).trim();
    return (course ? course.replace(/ /g, '_') : 'diapos') + '_' + date;
  }

  async function toJpeg(blob, quality) {
    var bitmap = await createImageBitmap(blob);
    var c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bitmap, 0, 0);
    if (bitmap.close) bitmap.close();
    return blobBytes(await canvasToBlob(c, 'image/jpeg', quality));
  }

  async function runExport(button, label, job) {
    if (state.exporting || !state.slides.length) return;
    state.exporting = true;
    updateUI();
    var original = button.textContent;
    try {
      await job(function (done, total) { button.textContent = label + ' ' + done + '/' + total + '…'; });
    } catch (e) {
      console.error(e);
      toast('L\'export a échoué : ' + (e && e.message ? e.message : e));
    } finally {
      button.textContent = original;
      state.exporting = false;
      updateUI();
    }
  }

  function exportZip() {
    return runExport(el.zip, 'ZIP', async function (progress) {
      var slides = state.slides.slice();
      var base = baseName();
      var jpeg = settings.format === 'jpeg';
      var entries = [{ name: base + '/', date: new Date(slides[0].createdAt) }];
      for (var i = 0; i < slides.length; i++) {
        progress(i, slides.length);
        var s = slides[i];
        var data = jpeg ? await toJpeg(s.blob, 0.9) : await blobBytes(s.blob);
        entries.push({
          name: base + '/diapo_' + pad(i + 1, 3) + (jpeg ? '.jpg' : '.png'),
          data: data,
          date: new Date(s.createdAt)
        });
      }
      progress(slides.length, slides.length);
      download(new Blob(Zip.createZip(entries), { type: 'application/zip' }), base + '.zip');
    });
  }

  function exportPdf() {
    return runExport(el.pdf, 'PDF', async function (progress) {
      var slides = state.slides.slice();
      var pages = [];
      for (var i = 0; i < slides.length; i++) {
        progress(i, slides.length);
        var s = slides[i];
        pages.push({ jpeg: await toJpeg(s.blob, 0.92), width: s.width, height: s.height });
      }
      progress(slides.length, slides.length);
      var parts = Pdf.createPdf(pages, { title: settings.course || 'Diapos', date: new Date(slides[0].createdAt) });
      download(new Blob(parts, { type: 'application/pdf' }), baseName() + '.pdf');
    });
  }

  // ---------------------------------------------------------- réglages

  function bindSettings() {
    document.querySelectorAll('[data-setting]').forEach(function (input) {
      var key = input.dataset.setting;
      var apply = function () {
        if (input.type === 'checkbox') settings[key] = input.checked;
        else if (input.dataset.type === 'number') settings[key] = parseFloat(input.value);
        else settings[key] = input.value;
        saveJSON(LS_SETTINGS, settings);
        showSettingValues();
        if (key === 'interval' && state.running) ticker.start(settings.interval * 1000);
      };
      input.addEventListener(input.type === 'text' || input.type === 'range' ? 'input' : 'change', apply);
    });
    fillSettings();
  }

  function fillSettings() {
    document.querySelectorAll('[data-setting]').forEach(function (input) {
      var v = settings[input.dataset.setting];
      if (input.type === 'checkbox') input.checked = !!v;
      else input.value = v;
    });
    showSettingValues();
  }

  function showSettingValues() {
    $('o-stableDelay').textContent = String(settings.stableDelay).replace('.', ',') + ' s';
    $('o-threshold').textContent = String(settings.threshold).replace('.', ',') + ' %';
  }

  // ------------------------------------------------------------- UI

  function updateUI() {
    var live = hasVideo();
    el.placeholder.hidden = live;
    el.stage.hidden = !live;
    el.cropBar.hidden = !live;
    el.stopShare.hidden = !state.stream;
    el.share.textContent = state.stream ? '🔁 Changer d\'écran' : '🖥️ Partager un écran';
    el.start.hidden = state.running;
    el.pause.hidden = !state.running;
    el.start.disabled = !live;
    el.snap.disabled = !live;
    var none = !state.slides.length;
    el.pdf.disabled = none || state.exporting;
    el.zip.disabled = none || state.exporting;
    el.clear.disabled = none || state.exporting;
    if (!state.running) el.meter.textContent = '';
  }

  function bindUI() {
    el.share.addEventListener('click', shareScreen);
    el.stopShare.addEventListener('click', stopSharing);
    el.full.addEventListener('click', function () { setCrop(null); });
    el.start.addEventListener('click', start);
    el.pause.addEventListener('click', function () { pause(false); });
    el.snap.addEventListener('click', manualCapture);
    el.pdf.addEventListener('click', exportPdf);
    el.zip.addEventListener('click', exportZip);
    el.clear.addEventListener('click', clearAll);
    el.resetSettings.addEventListener('click', function () {
      var course = settings.course, format = settings.format;
      settings = Object.assign({}, DEFAULTS, { course: course, format: format });
      saveJSON(LS_SETTINGS, settings);
      fillSettings();
      if (state.running) ticker.start(settings.interval * 1000);
    });

    el.lbClose.addEventListener('click', closeLightbox);
    el.lbPrev.addEventListener('click', function () { showLightbox(state.lightbox - 1); });
    el.lbNext.addEventListener('click', function () { showLightbox(state.lightbox + 1); });
    el.lbDelete.addEventListener('click', function () {
      var s = state.slides[state.lightbox];
      if (s) deleteSlide(s);
    });
    el.lightbox.addEventListener('click', function (e) { if (e.target === el.lightbox) closeLightbox(); });

    document.addEventListener('keydown', function (e) {
      if (!el.lightbox.hidden) {
        if (e.key === 'Escape') closeLightbox();
        else if (e.key === 'ArrowLeft' && state.lightbox > 0) showLightbox(state.lightbox - 1);
        else if (e.key === 'ArrowRight' && state.lightbox < state.slides.length - 1) showLightbox(state.lightbox + 1);
        else if (e.key === 'Delete') { var s = state.slides[state.lightbox]; if (s) deleteSlide(s); }
        return;
      }
      if (el.installDialog.open) return;
      var t = e.target;
      if (e.ctrlKey || e.metaKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)))) return;
      var k = e.key.toLowerCase();
      if (k === 'c') { e.preventDefault(); manualCapture(); }
      else if (k === 'p') { e.preventDefault(); if (state.running) pause(false); else start(); }
    });

    if (window.ResizeObserver) new ResizeObserver(resizeOverlay).observe(el.overlay);
    window.addEventListener('resize', resizeOverlay);
    video.addEventListener('resize', onVideoResize); // la taille de la source partagée a changé

    window.addEventListener('beforeunload', function (e) {
      if (state.running || state.exporting) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  async function init() {
    bindSettings();
    bindUI();
    setupInstall();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      el.unsupported.hidden = false;
      el.share.disabled = true;
    }
    try {
      state.slides = await Store.getAll();
    } catch (e) {
      console.error(e);
      state.slides = [];
    }
    state.currentRef = lastSlide();
    renderGallery();
    updateUI();
    setStatus('idle');
    Store.isPersistent().then(function (ok) {
      if (!ok) toast('Stockage local indisponible : les captures seront perdues si tu fermes l\'onglet. Exporte-les avant !');
    });
  }

  // Accès pour le débogage et les tests automatisés.
  window.AutoSlide = {
    state: state,
    get settings() { return settings; },
    get crop() { return crop; },
    setCrop: setCrop,
    baseName: baseName
  };

  init();
})();

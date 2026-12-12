/*
 * Détection des changements de diapo.
 * Fonctions pures qui travaillent sur des « signatures » : des versions
 * réduites (256 px de large) et en niveaux de gris de la zone capturée.
 */
(function (root) {
  'use strict';

  var SIG_WIDTH = 256;        // largeur de la signature en pixels
  var PIXEL_THRESHOLD = 20;   // écart de gris (0-255) à partir duquel un pixel « a changé »

  /** Taille de la signature pour une zone source de srcW x srcH pixels. */
  function signatureSize(srcW, srcH) {
    var w = Math.max(16, Math.min(SIG_WIDTH, Math.round(srcW)));
    var h = Math.round(w * srcH / Math.max(1, srcW));
    h = Math.max(8, Math.min(512, h));
    return { w: w, h: h };
  }

  /** Convertit des pixels RGBA en niveaux de gris (luminance). */
  function rgbaToGray(rgba, out) {
    var n = rgba.length >> 2;
    out = out || new Uint8Array(n);
    for (var i = 0, j = 0; i < n; i++, j += 4) {
      out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    }
    return out;
  }

  /** Part des pixels (0..1) qui diffèrent de plus de `thr` niveaux de gris. */
  function diffRatio(a, b, thr) {
    if (!a || !b || a.length !== b.length || a.length === 0) return 1;
    if (thr == null) thr = PIXEL_THRESHOLD;
    var count = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - b[i];
      if (d > thr || d < -thr) count++;
    }
    return count / a.length;
  }

  function stats(gray) {
    var n = gray.length;
    if (!n) return { mean: 0, std: 0 };
    var sum = 0, sum2 = 0;
    for (var i = 0; i < n; i++) { sum += gray[i]; sum2 += gray[i] * gray[i]; }
    var mean = sum / n;
    return { mean: mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
  }

  /** Vrai si l'image est quasi uniforme (écran noir, blanc, vide…). */
  function isBlank(gray, minStd) {
    return stats(gray).std < (minStd || 4);
  }

  /** Niveau de gris dominant (le fond de la diapo). */
  function backgroundLevel(gray) {
    var hist = new Uint32Array(32);
    for (var i = 0; i < gray.length; i++) hist[gray[i] >> 3]++;
    var best = 0;
    for (var b = 1; b < 32; b++) if (hist[b] > hist[best]) best = b;
    var sum = 0, count = 0;
    for (var k = 0; k < gray.length; k++) {
      if ((gray[k] >> 3) === best) { sum += gray[k]; count++; }
    }
    return count ? sum / count : best * 8 + 4;
  }

  /**
   * Compare deux états d'une diapo pour savoir si `next` ne fait qu'AJOUTER
   * du contenu à `prev` (animation : puces qui apparaissent une à une…).
   * Si c'est le cas, garder seulement `next` ne fait rien perdre.
   */
  function compareBuild(prev, next, thr) {
    var res = { additive: false, retention: 0, lost: 1, added: 0, content: 0 };
    if (!prev || !next || prev.length !== next.length || !prev.length) return res;
    if (thr == null) thr = PIXEL_THRESHOLD;
    var n = prev.length;
    var bg = backgroundLevel(prev);
    var content = 0, lost = 0, added = 0;
    for (var i = 0; i < n; i++) {
      var dp = prev[i] - bg; if (dp < 0) dp = -dp;   // distance au fond avant
      var dn = next[i] - bg; if (dn < 0) dn = -dn;   // distance au fond après
      if (dp > thr) {
        content++;
        if (dn < dp - thr) lost++;                    // du contenu s'est effacé
      }
      if (dn > dp + thr) added++;                     // du contenu est apparu
    }
    res.content = content / n;
    res.retention = content ? 1 - lost / content : 0;
    res.lost = lost / n;
    res.added = added / n;
    res.additive = res.content >= 0.002 &&
      added > 0 &&
      res.added <= 0.45 &&
      res.retention >= 0.97 &&
      res.lost <= 0.0008;
    return res;
  }

  /**
   * Réduit une image d'un facteur `f` (moyenne par blocs). À cette échelle,
   * une version floue et une version nette de la même diapo se ressemblent.
   */
  function downsample(gray, w, h, f) {
    var ow = Math.max(1, Math.floor(w / f)), oh = Math.max(1, Math.floor(h / f));
    var out = new Uint8Array(ow * oh);
    for (var oy = 0; oy < oh; oy++) {
      for (var ox = 0; ox < ow; ox++) {
        var sum = 0, n = 0;
        for (var y = oy * f; y < Math.min(h, (oy + 1) * f); y++) {
          for (var x = ox * f; x < Math.min(w, (ox + 1) * f); x++) { sum += gray[y * w + x]; n++; }
        }
        out[oy * ow + ox] = n ? Math.round(sum / n) : 0;
      }
    }
    return out;
  }

  /** Vrai si deux images ont le même contenu « en gros » (seul le flou diffère). */
  function sameCoarse(a, b, w, h, maxRatio) {
    if (!a || !b || a.length !== b.length || a.length !== w * h) return false;
    return diffRatio(downsample(a, w, h, 4), downsample(b, w, h, 4)) < maxRatio;
  }

  /** Netteté : moyenne de la valeur absolue du laplacien. */
  function sharpness(gray, w, h) {
    if (w < 3 || h < 3) return 0;
    var sum = 0;
    for (var y = 1; y < h - 1; y++) {
      var row = y * w;
      for (var x = 1; x < w - 1; x++) {
        var i = row + x;
        var lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
        sum += lap < 0 ? -lap : lap;
      }
    }
    return sum / ((w - 2) * (h - 2));
  }

  var api = {
    SIG_WIDTH: SIG_WIDTH,
    PIXEL_THRESHOLD: PIXEL_THRESHOLD,
    signatureSize: signatureSize,
    rgbaToGray: rgbaToGray,
    diffRatio: diffRatio,
    stats: stats,
    isBlank: isBlank,
    backgroundLevel: backgroundLevel,
    compareBuild: compareBuild,
    downsample: downsample,
    sameCoarse: sameCoarse,
    sharpness: sharpness
  };

  root.SlideSnap = root.SlideSnap || {};
  root.SlideSnap.detector = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);

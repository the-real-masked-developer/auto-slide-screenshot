/*
 * Création d'un PDF : une page par image JPEG, à la taille de l'image.
 * Aucune dépendance (le JPEG est intégré tel quel avec le filtre DCTDecode).
 */
(function (root) {
  'use strict';

  var PX_TO_PT = 0.75; // 96 px = 1 pouce = 72 pt

  /** Chaîne PDF en UTF-16BE hexadécimal (gère les accents). */
  function pdfText(str) {
    var hex = 'FEFF';
    for (var i = 0; i < str.length; i++) {
      hex += ('0000' + str.charCodeAt(i).toString(16)).slice(-4).toUpperCase();
    }
    return '<' + hex + '>';
  }

  function pdfDate(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return '(D:' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + ')';
  }

  function num(n) { return String(Math.round(n * 100) / 100); }

  /**
   * pages : [{ jpeg: Uint8Array, width: px, height: px }]
   * options : { title?: string, date?: Date }
   * Retourne une liste de Uint8Array à concaténer.
   */
  function createPdf(pages, options) {
    options = options || {};
    var enc = new TextEncoder();
    var parts = [];
    var offsets = [];
    var offset = 0;

    function push(x) {
      var bytes = typeof x === 'string' ? enc.encode(x) : x;
      parts.push(bytes);
      offset += bytes.length;
    }
    function obj(id) {
      offsets[id] = offset;
      push(id + ' 0 obj\n');
    }

    push('%PDF-1.4\n');
    push(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])); // marqueur binaire

    // Objets : 1 catalogue, 2 arbre des pages, 3 infos, puis 3 objets par page.
    var kids = pages.map(function (_, i) { return (4 + 3 * i) + ' 0 R'; });

    obj(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    obj(2); push('<< /Type /Pages /Count ' + pages.length + ' /Kids [' + kids.join(' ') + '] >>\nendobj\n');
    obj(3);
    push('<< /Producer ' + pdfText('Auto Slide Screenshot') +
      (options.title ? ' /Title ' + pdfText(options.title) : '') +
      ' /CreationDate ' + pdfDate(options.date || new Date()) + ' >>\nendobj\n');

    pages.forEach(function (page, i) {
      var pageId = 4 + 3 * i, imgId = pageId + 1, contentId = pageId + 2;
      var w = num(page.width * PX_TO_PT), h = num(page.height * PX_TO_PT);

      obj(pageId);
      push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + ']' +
        ' /Resources << /XObject << /Im0 ' + imgId + ' 0 R >> /ProcSet [/PDF /ImageC] >>' +
        ' /Contents ' + contentId + ' 0 R >>\nendobj\n');

      obj(imgId);
      push('<< /Type /XObject /Subtype /Image /Width ' + page.width + ' /Height ' + page.height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + page.jpeg.length +
        ' >>\nstream\n');
      push(page.jpeg);
      push('\nendstream\nendobj\n');

      var content = 'q ' + w + ' 0 0 ' + h + ' 0 0 cm /Im0 Do Q';
      obj(contentId);
      push('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream\nendobj\n');
    });

    var size = 4 + 3 * pages.length;
    var xref = offset;
    var table = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
    for (var id = 1; id < size; id++) table += ('0000000000' + offsets[id]).slice(-10) + ' 00000 n \n';
    push(table);
    push('trailer\n<< /Size ' + size + ' /Root 1 0 R /Info 3 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return parts;
  }

  var api = { createPdf: createPdf, PX_TO_PT: PX_TO_PT };
  root.SlideSnap = root.SlideSnap || {};
  root.SlideSnap.pdf = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);

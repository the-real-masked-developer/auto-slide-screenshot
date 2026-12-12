/*
 * Création d'archives ZIP (méthode « store », sans compression :
 * les PNG/JPEG sont déjà compressés). Aucune dépendance.
 */
(function (root) {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(date) {
    var d = date instanceof Date && !isNaN(date) ? date : new Date();
    var year = Math.max(1980, d.getFullYear());
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  /**
   * entries : [{ name: 'dossier/fichier.png', data: Uint8Array, date: Date }]
   * Un nom terminé par « / » crée un dossier.
   * Retourne une liste de Uint8Array à concaténer (ex. new Blob(parts)).
   */
  function createZip(entries) {
    var enc = new TextEncoder();
    var parts = [];
    var central = [];
    var offset = 0;

    entries.forEach(function (entry) {
      var name = enc.encode(entry.name);
      var isDir = /\/$/.test(entry.name);
      var data = isDir ? new Uint8Array(0) : (entry.data || new Uint8Array(0));
      var crc = isDir ? 0 : crc32(data);
      var dt = dosDateTime(entry.date);

      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);   // signature
      local.setUint16(4, 20, true);           // version requise
      local.setUint16(6, 0x0800, true);       // drapeau : noms en UTF-8
      local.setUint16(8, 0, true);            // méthode : store
      local.setUint16(10, dt.time, true);
      local.setUint16(12, dt.date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true); // taille compressée
      local.setUint32(22, data.length, true); // taille réelle
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);           // champ extra
      parts.push(new Uint8Array(local.buffer), name, data);

      var cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);              // version créatrice
      cd.setUint16(6, 20, true);              // version requise
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, 0, true);
      cd.setUint16(12, dt.time, true);
      cd.setUint16(14, dt.date, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true);
      cd.setUint16(30, 0, true);              // extra
      cd.setUint16(32, 0, true);              // commentaire
      cd.setUint16(34, 0, true);              // disque
      cd.setUint16(36, 0, true);              // attributs internes
      cd.setUint32(38, isDir ? 0x10 : 0, true); // attributs externes (0x10 = dossier)
      cd.setUint32(42, offset, true);         // position de l'en-tête local
      central.push(new Uint8Array(cd.buffer), name);

      offset += 30 + name.length + data.length;
    });

    var cdSize = 0;
    central.forEach(function (p) { parts.push(p); cdSize += p.length; });

    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);
    parts.push(new Uint8Array(end.buffer));
    return parts;
  }

  var api = { crc32: crc32, createZip: createZip };
  root.SlideSnap = root.SlideSnap || {};
  root.SlideSnap.zip = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);

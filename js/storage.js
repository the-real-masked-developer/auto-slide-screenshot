/*
 * Sauvegarde des captures dans IndexedDB : elles survivent à un rechargement
 * ou à une fermeture accidentelle de l'onglet. Repli en mémoire si
 * IndexedDB n'est pas disponible.
 */
(function (root) {
  'use strict';

  var DB_NAME = 'auto-slide-screenshot';
  var STORE = 'slides';
  var dbPromise = null;
  var memory = null;       // repli : Map id -> enregistrement
  var memoryNextId = 1;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      var req;
      try {
        if (!root.indexedDB) return resolve(null);
        req = root.indexedDB.open(DB_NAME, 1);
      } catch (e) {
        return resolve(null);
      }
      req.onupgradeneeded = function () {
        req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
    }).then(function (db) {
      if (!db) memory = new Map();
      return db;
    });
    return dbPromise;
  }

  /** Copie sans les champs propres à l'affichage (URL d'aperçu…). */
  function clean(rec) {
    var out = {};
    Object.keys(rec).forEach(function (k) { if (k.charAt(0) !== '_') out[k] = rec[k]; });
    return out;
  }

  function request(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, mode);
        var result;
        var req = fn(tx.objectStore(STORE));
        if (req) req.onsuccess = function () { result = req.result; };
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error('Transaction annulée')); };
      });
    });
  }

  function add(rec) {
    return open().then(function (db) {
      if (!db) {
        var id = memoryNextId++;
        memory.set(id, Object.assign(clean(rec), { id: id }));
        return id;
      }
      var data = clean(rec);
      delete data.id;
      return request('readwrite', function (store) { return store.add(data); });
    });
  }

  function put(rec) {
    return open().then(function (db) {
      if (!db) { memory.set(rec.id, clean(rec)); memoryNextId = Math.max(memoryNextId, rec.id + 1); return rec.id; }
      return request('readwrite', function (store) { return store.put(clean(rec)); });
    });
  }

  function remove(id) {
    return open().then(function (db) {
      if (!db) { memory.delete(id); return; }
      return request('readwrite', function (store) { return store.delete(id); });
    });
  }

  function getAll() {
    return open().then(function (db) {
      var list = db ? null : Array.from(memory.values());
      if (list) return list;
      return request('readonly', function (store) { return store.getAll(); });
    }).then(function (list) {
      return (list || []).sort(function (a, b) { return a.id - b.id; });
    });
  }

  function clear() {
    return open().then(function (db) {
      if (!db) { memory.clear(); return; }
      return request('readwrite', function (store) { return store.clear(); });
    });
  }

  function isPersistent() {
    return open().then(function (db) { return !!db; });
  }

  var api = { add: add, put: put, remove: remove, getAll: getAll, clear: clear, isPersistent: isPersistent };
  root.SlideSnap = root.SlideSnap || {};
  root.SlideSnap.storage = api;
})(typeof self !== 'undefined' ? self : globalThis);

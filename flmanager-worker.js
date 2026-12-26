/* FLManager — Web Worker (dedykowany plik)
   ================================================================
   Wersja workera: 1.0.0
   Ten plik musi leżeć w repo obok index.html (ten sam katalog),
   np. na GitHub Pages: /flmanager/index.html + /flmanager/flmanager-worker.js

   Protokół (postMessage):
     Request:  { id, cmd, ...payload }
     Progress: { id, type: 'progress', pct: 0..1, phase }
     Wynik:    { id, type: 'result', ok: true, rows, ms, version }
     Błąd:     { id, type: 'error',  ok: false, error }

   Komendy:
     ping        -> { version, caps }               (test dostępności/capabilities)
     parse-xlsx  -> { buffer: ArrayBuffer } | { file: File }  + transferable
                    parsuje TYLKO pierwszy arkusz (jak dotychczasowy
                    XLSX.read + sheet_to_json(..., { defval: '' }))
     parse-csv   -> { text: string, delimiter } | { file: File }
                    PapaParse z chunk(): wiersze zbierane porcjami,
                    progress z meta.cursor; obsługa pól w cudzysłowach.

   Założenia / bezpieczeństwo:
   - Zadania wykonywane są SZEREGOWO (kolejka): dwa duże pliki naraz
     nie zduplikują pamięci workera.
   - Biblioteki (XLSX, PapaParse) doczytywane są leniwie z tych samych
     CDN co w index.html i ładowane tylko raz na sesję workera
     (wcześniej powstawał nowy worker + importScripts przy KAŻDYM pliku).
   - Brak DOM / localStorage / obiektów strony: worker otrzymuje tylko
     dane pliku. Wynikiem są czyste wiersze (tak jak zwracał stary kod),
     czyszczenie (_prepRows) i dalsze przetwarzanie (processDataAsync,
     MCE) celowo zostają na razie po stronie głównej — patrz README.
   ================================================================ */
'use strict';

var FLM_WORKER_VERSION = '1.0.0';
var XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
var PAPA_URL = 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js';

/* Leniwe, jednokrotne doczytanie biblioteki w workerze. */
var _libCache = {};
function loadLib(key, url, globalName) {
  if (self[globalName]) return Promise.resolve(self[globalName]);
  if (_libCache[key]) return _libCache[key];
  _libCache[key] = Promise.resolve().then(function () {
    importScripts(url);
    if (!self[globalName]) throw new Error('Nie udało się wczytać biblioteki: ' + globalName);
    return self[globalName];
  });
  return _libCache[key];
}

/* ── XLSX: ArrayBuffer/File -> wiersze pierwszego arkusza ─────────────── */
function isBufferLike(v) {
  /* odporne także na bufory z innego realmu (instanceof by nie zadziałał) */
  return !!v && (ArrayBuffer.isView(v) || Object.prototype.toString.call(v) === '[object ArrayBuffer]');
}
function parseXlsx(input) {
  return loadLib('xlsx', XLSX_URL, 'XLSX').then(function (XLSX) {
    var toBuf = isBufferLike(input)
      ? Promise.resolve(input)
      : input.arrayBuffer(); /* File / Blob przekazane z wątku głównego */
    return toBuf.then(function (buf) {
      /* Dokładnie te same opcje co dotychczasowe wywołania na wątku głównym. */
      var wb = XLSX.read(buf, { type: 'array', cellDates: true, dense: true });
      var ws = wb.Sheets[wb.SheetNames[0]];
      return XLSX.utils.sheet_to_json(ws, { defval: '' });
    });
  });
}

/* ── CSV: string/File -> wiersze (PapaParse, porcjami) ────────────────── */
function parseCsv(text, delimiter, onProgress) {
  return loadLib('papa', PAPA_URL, 'Papa').then(function (Papa) {
    return new Promise(function (resolve, reject) {
      var rows = [];
      try {
        Papa.parse(text, {
          header: true,
          skipEmptyLines: 'greedy',
          delimiter: delimiter || undefined, /* brak = auto-wykrywanie PapaParse */
          chunkSize: 1024 * 1024,
          chunk: function (res) {
            var data = res.data || [];
            for (var i = 0; i < data.length; i++) rows.push(data[i]);
            if (onProgress && text.length) {
              var pct = res.meta && res.meta.cursor != null ? res.meta.cursor / text.length : 0;
              onProgress(Math.min(1, Math.max(0, pct)), 'csv-chunk');
            }
          }
        });
        resolve(rows);
      } catch (e) { reject(e); }
    });
  });
}

/* ── Obsługa poleceń: kolejka szeregowa (chroni pamięć przy dużych plikach) */
var _queue = Promise.resolve();
function handle(msg) {
  var id = msg && msg.id;
  var t0 = Date.now();
  function progress(pct, phase) {
    self.postMessage({ id: id, type: 'progress', pct: pct, phase: phase || '' });
  }
  function done(extra) {
    var m = { id: id, type: 'result', ok: true, ms: Date.now() - t0, version: FLM_WORKER_VERSION };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) m[k] = extra[k];
    self.postMessage(m);
  }
  try {
    if (!msg || !msg.cmd) throw new Error('Brak pola cmd w wiadomości do workera');
    if (msg.cmd === 'ping') {
      done({ caps: ['parse-xlsx', 'parse-csv'] });
      return Promise.resolve();
    }
    if (msg.cmd === 'parse-xlsx') {
      progress(0.05, 'xlsx-start');
      var input = msg.file != null ? msg.file : msg.buffer;
      if (input == null) throw new Error('parse-xlsx: brak buffer/file');
      return parseXlsx(input).then(function (rows) {
        progress(1, 'xlsx-done');
        done({ rows: rows });
      });
    }
    if (msg.cmd === 'parse-csv') {
      progress(0.02, 'csv-start');
      var textP = (typeof msg.text === 'string')
        ? Promise.resolve(msg.text)
        : msg.file.text();
      return textP.then(function (text) {
        return parseCsv(text, msg.delimiter, progress);
      }).then(function (rows) {
        progress(1, 'csv-done');
        done({ rows: rows });
      });
    }
    throw new Error('Nieznane polecenie workera: ' + msg.cmd);
  } catch (err) {
    self.postMessage({ id: id, type: 'error', ok: false, error: String((err && err.message) || err) });
    return Promise.resolve();
  }
}

self.onmessage = function (e) {
  var msg = e && e.data;
  /* Szeregowo: następne zadanie rusza dopiero po zakończeniu poprzedniego,
     także gdy poprzednie się nie powiedzie (błąd wraca osobną wiadomością). */
  _queue = _queue.then(function () { return handle(msg); }).catch(function (err) {
    try {
      self.postMessage({
        id: msg && msg.id, type: 'error', ok: false,
        error: String((err && err.message) || err)
      });
    } catch (e2) { /* worker i tak zostanie zabity po stronie głównej przy timeoutcie */ }
  });
};

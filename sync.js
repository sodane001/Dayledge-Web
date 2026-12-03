// Dayledge Web: the sync file format and the merge, the same as the desktop app's GoogleSync.cs.
// Every device (each PC, and each browser) uploads only its own file "daybook-sync-<device>.json"
// to the app's hidden Google Drive folder. The newest change to each entry wins; deletions are kept.
(function (root) {
  'use strict';

  var TICKS_AT_1970 = 621355968000000000n;           // DateTime ticks of 1970-01-01 UTC
  var MAX_TICKS = 3155378975999999999n;               // DateTime.MaxValue.Ticks
  var PREFIX = 'daybook-sync-';
  var GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  var DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

  function SyncError(message) {
    var error = new Error(message);
    error.name = 'SyncError';
    return error;
  }

  function nowTicks() { return BigInt(Date.now()) * 10000n + TICKS_AT_1970; }

  // JSON.parse would round the 18-digit stamps, so long integers are read as text first.
  function parse(text) {
    var out = '', i = 0, n = text.length;
    while (i < n) {
      var c = text[i];
      if (c === '"') {
        var j = i + 1;
        while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
        out += text.slice(i, j + 1);
        i = j + 1;
      } else if (c === '-' || (c >= '0' && c <= '9')) {
        var k = i + 1;
        while (k < n && /[0-9.eE+\-]/.test(text[k])) k++;
        var token = text.slice(i, k);
        out += /^-?\d{16,}$/.test(token) ? '"' + token + '"' : token;
        i = k;
      } else { out += c; i++; }
    }
    return JSON.parse(out);
  }

  function guid(value) {
    if (typeof value !== 'string') return null;
    var text = value.trim().toLowerCase().replace(/^[{(]|[})]$/g, '');
    if (/^[0-9a-f]{32}$/.test(text))
      text = text.slice(0, 8) + '-' + text.slice(8, 12) + '-' + text.slice(12, 16) + '-' + text.slice(16, 20) + '-' + text.slice(20);
    return GUID.test(text) ? text : null;
  }

  function validDay(text) {
    var m = DAY.exec(text);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
    return d <= new Date(Date.UTC(2000, mo, 0)).getUTCDate() && (mo !== 2 || d < 29 || (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)));
  }

  function text(value) { return value === undefined || value === null ? null : String(value); }

  /** An entry as the desktop app reads it, or null when the desktop app would reject it. */
  function readEntry(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'object') throw SyncError('bad entry');
    var date = text(raw.Date);
    if (date !== null && !validDay(date)) throw SyncError('bad date');
    var priority = raw.Priority === undefined || raw.Priority === null ? 0 : Number(raw.Priority);
    if (!Number.isInteger(priority)) throw SyncError('bad priority');
    return {
      Id: guid(raw.Id), Title: text(raw.Title), Notes: text(raw.Notes), Date: date,
      Time: text(raw.Time), EndTime: text(raw.EndTime), NotInSchedule: raw.NotInSchedule === true,
      IsEvent: raw.IsEvent === true, Done: raw.Done === true, Priority: priority
    };
  }

  function readRecord(raw) {
    if (raw === null || typeof raw !== 'object') return null;
    var stamp;
    try { stamp = BigInt(raw.Stamp === undefined || raw.Stamp === null ? 0 : String(raw.Stamp)); } catch (e) { stamp = 0n; }
    return { Id: guid(raw.Id), Stamp: stamp, Deleted: raw.Deleted === true, Entry: readEntry(raw.Entry) };
  }

  /** SyncMerge.Valid */
  function valid(records) {
    if (!Array.isArray(records)) return false;
    var ids = new Set();
    return records.every(function (r) {
      if (!r || !r.Id || ids.has(r.Id)) return false;
      ids.add(r.Id);
      if (r.Stamp <= 0n || r.Stamp >= MAX_TICKS) return false;
      if (r.Deleted) return true;
      var e = r.Entry;
      return !!e && e.Id === r.Id && !!e.Title && e.Title.trim().length > 0 && (!e.IsEvent || e.Date !== null);
    });
  }

  /** Reads one device's file. Throws a message the user can read when the desktop app would refuse it too. */
  function readFile(textValue) {
    var data;
    try { data = parse(textValue); } catch (e) { data = null; }
    if (data && typeof data.Version === 'number' && data.Version > 1)
      throw SyncError('別の端末で新しいバージョンの Dayledge が使われています。Dayledge Web の新しい版が出るまでお待ちください。');
    var records = null;
    try { records = data && data.Version === 1 && Array.isArray(data.Records) ? data.Records.map(readRecord) : null; } catch (e) { records = null; }
    if (!records || !valid(records))
      throw SyncError('Google に保存されたデータを読み取れませんでした。データ保護のため、同期を中止しました。');
    return records;
  }

  // The text DataContractJsonSerializer writes: members in ordinal order, "/" and control characters escaped.
  function str(value) {
    if (value === null || value === undefined) return 'null';
    var out = '"';
    for (var i = 0; i < value.length; i++) {
      var c = value[i], code = value.charCodeAt(i);
      if (c === '"') out += '\\"';
      else if (c === '\\') out += '\\\\';
      else if (c === '/') out += '\\/';
      else if (code < 0x20) out += '\\u' + ('000' + code.toString(16)).slice(-4);
      else out += c;
    }
    return out + '"';
  }

  function writeEntry(e) {
    if (!e) return 'null';
    var parts = ['"Date":' + str(e.Date), '"Done":' + e.Done];
    if (e.EndTime !== null) parts.push('"EndTime":' + str(e.EndTime));
    parts.push('"Id":' + str(e.Id), '"IsEvent":' + e.IsEvent);
    if (e.NotInSchedule) parts.push('"NotInSchedule":true');
    parts.push('"Notes":' + str(e.Notes));
    if (e.Priority !== 0) parts.push('"Priority":' + e.Priority);
    parts.push('"Time":' + str(e.Time), '"Title":' + str(e.Title));
    return '{' + parts.join(',') + '}';
  }

  function writeRecord(r) {
    return '{"Deleted":' + r.Deleted + ',"Entry":' + (r.Deleted ? 'null' : writeEntry(r.Entry)) +
      ',"Id":' + str(r.Id) + ',"Stamp":' + r.Stamp.toString() + '}';
  }

  /** SyncMerge.Pack */
  function pack(records) {
    var list = Array.from(records.values()).sort(function (a, b) { return a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0; });
    return '{"Records":[' + list.map(writeRecord).join(',') + '],"Version":1}';
  }

  function sameBefore21(a, b) {
    return a.Title === b.Title && (a.Notes || '') === (b.Notes || '') && a.Date === b.Date
      && (a.Time || '') === (b.Time || '') && a.IsEvent === b.IsEvent && a.Done === b.Done && a.Priority === b.Priority;
  }

  function newer(e) { return (e.EndTime ? 1 : 0) + (e.NotInSchedule ? 1 : 0); }

  /** SyncMerge.Merge: brings the remote records into the map. Returns true when anything changed. */
  function merge(records, remote) {
    var changed = false;
    remote.forEach(function (theirs) {
      var ours = records.get(theirs.Id);
      if (ours && theirs.Stamp === ours.Stamp && !theirs.Deleted && !ours.Deleted
        && sameBefore21(theirs.Entry, ours.Entry) && newer(theirs.Entry) !== newer(ours.Entry)) {
        // An older desktop version sends the same change without the fields it does not know.
        if (newer(theirs.Entry) > newer(ours.Entry)) { records.set(theirs.Id, theirs); changed = true; }
        return;
      }
      if (!ours || theirs.Stamp > ours.Stamp || (theirs.Stamp === ours.Stamp && writeRecord(theirs) > writeRecord(ours))) {
        if (!ours || writeRecord(theirs) !== writeRecord(ours)) changed = true;
        records.set(theirs.Id, theirs);
      }
    });
    return changed;
  }

  /** The stamp for a change made now: newer than every record already known. */
  function nextStamp(records) {
    var stamp = nowTicks();
    records.forEach(function (r) { if (r.Stamp + 1n > stamp) stamp = r.Stamp + 1n; });
    return stamp;
  }

  function newId() {
    var b = new Uint8Array(16);
    root.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.from(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function newDevice() { return newId().replace(/-/g, ''); }

  var api = {
    PREFIX: PREFIX, parse: parse, readFile: readFile, valid: valid, pack: pack, merge: merge,
    writeRecord: writeRecord, nextStamp: nextStamp, nowTicks: nowTicks, newId: newId, newDevice: newDevice,
    fileName: function (device) { return PREFIX + device + '.json'; }
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DayledgeSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

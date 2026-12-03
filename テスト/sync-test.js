// node sync-test.js [desktop-output.json] : checks sync.js against the desktop app's format and merge.
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
if (!globalThis.crypto) globalThis.crypto = require('crypto').webcrypto;
var S = require(path.join(__dirname, '..', 'sync.js'));
var passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }

var A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
function entry(id, title, extra) {
  var e = { Id: id, Title: title, Notes: '', Date: '2026-12-03', Time: '10:00', EndTime: null, NotInSchedule: false, IsEvent: true, Done: false, Priority: 0 };
  Object.keys(extra || {}).forEach(function (k) { e[k] = extra[k]; });
  return e;
}
function rec(id, stamp, e) { return { Id: id, Stamp: BigInt(stamp), Deleted: !e, Entry: e || null }; }
function map(list) { var m = new Map(); list.forEach(function (r) { m.set(r.Id, r); }); return m; }

test('18-digit stamps keep every digit', function () {
  var text = '{"Records":[{"Deleted":false,"Entry":{"Date":"2026-12-03","Done":false,"Id":"' + A + '","IsEvent":true,"Notes":"","Time":"10:00","Title":"a"},"Id":"' + A + '","Stamp":639000000000000001}],"Version":1}';
  var r = S.readFile(text);
  assert.strictEqual(r[0].Stamp, 639000000000000001n);
  assert.strictEqual(S.pack(map(r)), text);
});

test('writes exactly what DataContractJsonSerializer writes', function () {
  var e = entry(A, '会議 "x" </', { Notes: 'a\nb', EndTime: '11:00', NotInSchedule: true, Priority: 1 });
  var t = entry(B, 'task', { Notes: null, Date: null, Time: '', IsEvent: false, Done: true, Priority: -1 });
  var text = S.pack(map([rec(A, '639000000000000001', e), rec(B, 1, t)]));
  assert.strictEqual(text, '{"Records":[{"Deleted":false,"Entry":{"Date":"2026-12-03","Done":false,"EndTime":"11:00","Id":"' + A +
    '","IsEvent":true,"NotInSchedule":true,"Notes":"a\\u000ab","Priority":1,"Time":"10:00","Title":"会議 \\"x\\" <\\/"},"Id":"' + A +
    '","Stamp":639000000000000001},{"Deleted":false,"Entry":{"Date":null,"Done":true,"Id":"' + B +
    '","IsEvent":false,"Notes":null,"Priority":-1,"Time":"","Title":"task"},"Id":"' + B + '","Stamp":1}],"Version":1}');
  assert.deepStrictEqual(S.readFile(text), [rec(A, '639000000000000001', e), rec(B, 1, t)]);
});

test('newest change wins, older is ignored', function () {
  var m = map([rec(A, 10, entry(A, 'old'))]);
  assert.strictEqual(S.merge(m, [rec(A, 11, entry(A, 'new'))]), true);
  assert.strictEqual(m.get(A).Entry.Title, 'new');
  assert.strictEqual(S.merge(m, [rec(A, 9, entry(A, 'older'))]), false);
  assert.strictEqual(m.get(A).Entry.Title, 'new');
});

test('deletions are kept and win when newer', function () {
  var m = map([rec(A, 10, entry(A, 'a'))]);
  S.merge(m, [rec(A, 12)]);
  assert.strictEqual(m.get(A).Deleted, true);
  S.merge(m, [rec(A, 11, entry(A, 'a'))]);
  assert.strictEqual(m.get(A).Deleted, true);
});

test('same change from an older desktop version keeps the newer fields', function () {
  var full = rec(A, 10, entry(A, 'a', { EndTime: '11:00' }));
  var old = rec(A, 10, entry(A, 'a'));
  var m = map([full]);
  S.merge(m, [old]);
  assert.strictEqual(m.get(A).Entry.EndTime, '11:00');
  m = map([old]);
  S.merge(m, [full]);
  assert.strictEqual(m.get(A).Entry.EndTime, '11:00');
});

test('equal stamps are settled the same way on every device', function () {
  var x = rec(A, 10, entry(A, 'x')), y = rec(A, 10, entry(A, 'y'));
  var m1 = map([x]), m2 = map([y]);
  S.merge(m1, [y]); S.merge(m2, [x]);
  assert.strictEqual(m1.get(A).Entry.Title, m2.get(A).Entry.Title);
});

test('a change made now is newer than every known record', function () {
  var m = map([rec(A, '3000000000000000000', entry(A, 'future'))]);
  assert.strictEqual(S.nextStamp(m), 3000000000000000001n);
  assert.ok(S.nextStamp(new Map()) > 638000000000000000n);
});

test('files the desktop app would reject are rejected', function () {
  var bad = [
    '{"Records":[{"Deleted":false,"Entry":{"Date":null,"Done":false,"Id":"' + A + '","IsEvent":true,"Notes":"","Time":"","Title":"event without date"},"Id":"' + A + '","Stamp":5}],"Version":1}',
    '{"Records":[{"Deleted":false,"Entry":{"Date":"2026-12-03","Done":false,"Id":"' + B + '","IsEvent":false,"Notes":"","Time":"","Title":"x"},"Id":"' + A + '","Stamp":5}],"Version":1}',
    '{"Records":[{"Deleted":false,"Entry":{"Date":"2026-02-30","Done":false,"Id":"' + A + '","IsEvent":false,"Notes":"","Time":"","Title":"x"},"Id":"' + A + '","Stamp":5}],"Version":1}',
    '{"Records":[{"Deleted":false,"Entry":{"Date":"2026-12-03","Done":false,"Id":"' + A + '","IsEvent":false,"Notes":"","Time":"","Title":"  "},"Id":"' + A + '","Stamp":5}],"Version":1}',
    '{"Records":[{"Deleted":true,"Entry":null,"Id":"' + A + '","Stamp":0}],"Version":1}',
    'not json'
  ];
  bad.forEach(function (text) { assert.throws(function () { S.readFile(text); }, /読み取れません/); });
  assert.throws(function () { S.readFile('{"Records":[],"Version":2}'); }, /新しいバージョン/);
});

test('ids from the desktop app in any case are the same id', function () {
  var r = S.readFile('{"Records":[{"Deleted":true,"Entry":null,"Id":"' + A.toUpperCase() + '","Stamp":5}],"Version":1}');
  assert.strictEqual(r[0].Id, A);
});

// Optional: a file written by the desktop code (FormatCheck.exe) must read back and write identically.
if (process.argv[2]) test('desktop output round-trips', function () {
  var text = fs.readFileSync(process.argv[2], 'utf8').replace(/^﻿/, '').trim();
  var records = S.readFile(text);
  var sorted = map(records);
  var again = S.readFile(S.pack(sorted));
  assert.deepStrictEqual(map(again), sorted);
  records.forEach(function (r) { assert.ok(text.indexOf(S.writeRecord(r)) >= 0, 'record text differs: ' + S.writeRecord(r)); });
});

// Write a sample for FormatCheck.exe to read with the desktop code.
if (process.argv[3]) {
  var e = entry(A, 'Web で追加 "引用" </', { Notes: '1行目\n2行目\ttab', EndTime: '11:30', NotInSchedule: true });
  var t = entry(B, 'To Do', { Notes: null, Date: null, Time: '', IsEvent: false, Priority: 1 });
  var gone = '33333333-3333-4333-8333-333333333333';
  var m = map([rec(A, S.nextStamp(new Map()), e), rec(B, 1, t), rec(gone, 2)]);
  fs.writeFileSync(process.argv[3], S.pack(m));
  console.log('wrote ' + process.argv[3]);
}
console.log(passed + ' passed');

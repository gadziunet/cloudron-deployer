import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAlerts, daysLeft } from '../src/alerts.js';

const today = new Date('2026-11-22T10:00:00Z');

test('daysLeft liczy pełne dni kalendarzowe', () => {
  assert.equal(daysLeft('2026-11-22', today), 0);
  assert.equal(daysLeft('2026-11-23', today), 1);
  assert.equal(daysLeft('2026-11-21', today), -1);
  assert.equal(daysLeft('2026-12-06', today), 14);
});

test('ostrzeżenia tylko dla tokenów z 14 dniami lub mniej, posortowane od najpilniejszych', () => {
  const alerts = buildAlerts([
    { type: 'account', name: 'GitHub', expires: '2026-12-06' },   // 14 dni - ostrzega
    { type: 'server', name: 'Test', expires: '2026-12-07' },      // 15 dni - cicho
    { type: 'server', name: 'Produkcja', expires: '2026-11-20' }, // wygasł
    { type: 'registry', name: 'Rejestr', expires: '2026-11-25' }, // 3 dni
    { type: 'server', name: 'Bez daty', expires: null },
  ], today);
  assert.deepEqual(alerts.map((a) => a.name), ['Produkcja', 'Rejestr', 'GitHub']);
  assert.equal(alerts[0].expired, true);
  assert.match(alerts[0].message, /Token of server Produkcja expired on 2026-11-20/);
  assert.match(alerts[1].message, /Token of registry Rejestr expires on 2026-11-25 \(in 3 days\)/);
  assert.match(alerts[2].message, /Token of Git account GitHub .*in 14 days/);
});

test('token wygasający dzisiaj ma osobny komunikat', () => {
  const [a] = buildAlerts([{ type: 'account', name: 'GitHub', expires: '2026-11-22' }], today);
  assert.match(a.message, /expires today/);
  assert.equal(a.expired, false);
});

test('brak dat = brak ostrzeżeń', () => {
  assert.deepEqual(buildAlerts([{ type: 'server', name: 'X', expires: null }], today), []);
});

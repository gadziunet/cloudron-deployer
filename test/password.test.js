import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { ensureLocalAdmin, setLocalPassword } from '../src/auth.js';
import { loadConfig, missingConfig } from '../src/config.js';
import { testConfig } from './helpers.js';

// Logowanie loginem i hasłem (Docker Compose, poza Cloudronem)
const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };
const dirs = [];
const servers = [];
const logs = [];
const log = { info: (m) => logs.push(m), warn: (m) => logs.push(m) };

async function start(admin = { username: 'admin', password: 'Haslo-testowe-123' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  dirs.push(dir);
  const created = createApp(testConfig(dir, { authMode: 'password', admin }), log);
  const server = await new Promise((r) => { const s = created.app.listen(0, () => r(s)); });
  servers.push(server);
  return { ...created, dir, base: `http://127.0.0.1:${server.address().port}` };
}

const login = (base, username, password, headers = H) => fetch(`${base}/auth/password`, {
  method: 'POST', headers, body: JSON.stringify({ username, password }),
});
const sid = (res) => (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('wdr_sid='));

let main;
before(async () => { main = await start(); });
after(() => {
  for (const s of servers) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('konfiguracja: poza Cloudronem tryb hasla, bez wymaganych OIDC_* i APP_URL', () => {
  const c = loadConfig({ APP_SECRET: 'x'.repeat(20), ADMIN_USERNAME: 'jan', ADMIN_PASSWORD: 'tajne-haslo-1' });
  assert.equal(c.authMode, 'password');
  assert.deepEqual(c.admin, { username: 'jan', password: 'tajne-haslo-1' });
  assert.deepEqual(missingConfig(c), []);
  assert.equal(loadConfig({}).admin.username, 'admin');
  assert.equal(missingConfig(loadConfig({ APP_SECRET: 'x'.repeat(20), ADMIN_USERNAME: 'zly login' })).length, 1);
});

test('/auth/provider zwraca tryb hasla, trasy OIDC nie istnieja', async () => {
  assert.deepEqual(await (await fetch(`${main.base}/auth/provider`)).json(), { mode: 'password' });
  assert.equal((await fetch(`${main.base}/auth/login`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${main.base}/auth/callback`, { redirect: 'manual' })).status, 404);
});

test('konto zakladane raz, przy pierwszym starcie', () => {
  const users = main.db.prepare('SELECT sub, name, password_hash FROM users').all();
  assert.equal(users.length, 1);
  assert.equal(users[0].name, 'admin');
  assert.match(users[0].password_hash, /^scrypt\$/);
  assert.equal(ensureLocalAdmin(main.db, { username: 'inny', password: 'inne-haslo-123' }, log), false);
  assert.equal(main.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
});

test('puste ADMIN_PASSWORD: haslo wygenerowane i wypisane w logach', async () => {
  logs.length = 0;
  const app = await start({ username: 'admin', password: '' });
  const line = logs.find((m) => m.includes('Generated password'));
  assert.ok(line);
  const password = line.split(': ').pop();
  assert.equal((await login(app.base, 'admin', password)).status, 200);
});

test('udane logowanie: sesja i /api/me z trybem hasla', async () => {
  const res = await login(main.base, 'admin', 'Haslo-testowe-123');
  assert.equal(res.status, 200);
  const cookie = sid(res);
  assert.ok(cookie);
  const me = await (await fetch(`${main.base}/api/me`, { headers: { cookie } })).json();
  assert.equal(me.name, 'admin');
  assert.equal(me.authMode, 'password');
});

test('bledny login lub haslo: 401 bez sesji, bez naglowka CSRF: 403', async () => {
  let res = await login(main.base, 'admin', 'zle-haslo');
  assert.equal(res.status, 401);
  assert.equal(sid(res), undefined);
  res = await login(main.base, 'ktos', 'Haslo-testowe-123');
  assert.equal(res.status, 401);
  res = await login(main.base, 'admin', 'Haslo-testowe-123', { 'Content-Type': 'application/json' });
  assert.equal(res.status, 403);
});

test('limit prob: po 5 blednych 429, nawet z dobrym haslem', async () => {
  const app = await start();
  for (let i = 0; i < 5; i++) assert.equal((await login(app.base, 'admin', `zle-${i}`)).status, 401);
  assert.equal((await login(app.base, 'admin', 'Haslo-testowe-123')).status, 429);
});

test('zmiana hasla: wymaga obecnego, min. 10 znakow, wylogowuje', async () => {
  const app = await start();
  const cookie = sid(await login(app.base, 'admin', 'Haslo-testowe-123'));
  const change = (body) => fetch(`${app.base}/api/password`, { method: 'POST', headers: { ...H, cookie }, body: JSON.stringify(body) });
  assert.equal((await change({ current: 'zle-haslo', next: 'Nowe-haslo-123' })).status, 400);
  assert.equal((await change({ current: 'Haslo-testowe-123', next: 'krotkie' })).status, 400);
  assert.equal((await change({ current: 'Haslo-testowe-123', next: 'Nowe-haslo-123' })).status, 200);
  assert.equal((await fetch(`${app.base}/api/me`, { headers: { cookie } })).status, 401);
  assert.equal((await login(app.base, 'admin', 'Haslo-testowe-123')).status, 401);
  assert.equal((await login(app.base, 'admin', 'Nowe-haslo-123')).status, 200);
});

test('reset hasla (setLocalPassword) i restart nie nadpisuje hasla z ADMIN_PASSWORD', async () => {
  const app = await start();
  const cookie = sid(await login(app.base, 'admin', 'Haslo-testowe-123'));
  assert.equal(setLocalPassword(app.db, 'Po-resecie-123'), true);
  assert.equal((await fetch(`${app.base}/api/me`, { headers: { cookie } })).status, 401);
  // "restart": ta sama baza, ADMIN_PASSWORD dalej stare
  const db = openDb(app.dir);
  assert.equal(ensureLocalAdmin(db, { username: 'admin', password: 'Haslo-testowe-123' }, log), false);
  db.close();
  assert.equal((await login(app.base, 'admin', 'Po-resecie-123')).status, 200);
});

test('w trybie OIDC nie ma logowania haslem ani zmiany hasla', async () => {
  const { createApp: make } = await import('../src/app.js');
  const { fakeOidc } = await import('./helpers.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  dirs.push(dir);
  const created = make(testConfig(dir), log, { oidc: fakeOidc() });
  const server = await new Promise((r) => { const s = created.app.listen(0, () => r(s)); });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await login(base, 'admin', 'Haslo-testowe-123')).status, 404);
  assert.equal(created.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.deepEqual(await (await fetch(`${base}/auth/provider`)).json(), { mode: 'oidc', name: 'Testowy IdP' });
});

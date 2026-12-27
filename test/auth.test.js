import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { makeVault } from '../src/crypto.js';
import { openDb } from '../src/db.js';
import { isAllowed } from '../src/oidc.js';
import { loadConfig, missingConfig } from '../src/config.js';
import { testConfig, fakeOidc, oidcLogin, TEST_URL } from './helpers.js';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };
const quiet = { info() {}, warn() {} };
const dirs = [];
const servers = [];

async function start(configExtra = {}, oidc = fakeOidc()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  dirs.push(dir);
  const created = createApp(testConfig(dir, configExtra), quiet, { oidc });
  const server = await new Promise((r) => { const s = created.app.listen(0, () => r(s)); });
  servers.push(server);
  return { ...created, oidc, base: `http://127.0.0.1:${server.address().port}` };
}

let main;
before(async () => { main = await start(); });
after(() => {
  for (const s of servers) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const me = (base, cookie) => fetch(`${base}/api/me`, { headers: { cookie } });

test('API bez sesji zwraca 401', async () => {
  for (const p of ['/api/me', '/api/servers', '/api/cokolwiek']) {
    const res = await fetch(main.base + p);
    assert.equal(res.status, 401, p);
  }
});

test('stare logowanie haslem nie istnieje', async () => {
  const res = await fetch(`${main.base}/api/login`, { method: 'POST', headers: H, body: '{}' });
  assert.equal(res.status, 401);
});

test('/auth/login przekierowuje do dostawcy i ustawia ciasteczko logowania', async () => {
  const res = await fetch(`${main.base}/auth/login`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^https:\/\/idp\.example\.com\/authorize\?state=/);
  const c = res.headers.getSetCookie().find((x) => x.startsWith('wdr_oidc='));
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/);
  assert.match(c, /Path=\/auth/);
});

test('udane logowanie: sesja HttpOnly, przekierowanie na / i dane w /api/me', async () => {
  const { res, cookie } = await oidcLogin(main.base);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  assert.match(res.headers.getSetCookie().find((x) => x.startsWith('wdr_sid=')), /HttpOnly/);
  const r = await me(main.base, cookie);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.match(body.version, /^\d+\.\d+\.\d+/);
  delete body.version;
  assert.deepEqual(body, { name: 'Admin', email: 'admin@example.com', authMode: 'oidc' });
  // adres powrotu do wymiany kodu to publiczny adres aplikacji
  assert.ok(main.oidc.finished.at(-1).url.startsWith(`${TEST_URL}/auth/callback?`));
});

test('ponowne logowanie tego samego konta nie tworzy duplikatu', async () => {
  await oidcLogin(main.base);
  await oidcLogin(main.base, { code: 'user:drugi' });
  const n = main.db.prepare("SELECT COUNT(*) AS n FROM users WHERE sub = 'u-1'").get().n;
  assert.equal(n, 1);
  assert.equal(main.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
});

test('zly state albo brak ciasteczka logowania = odrzucenie', async () => {
  const { res, cookie } = await oidcLogin(main.base, { tamperState: true });
  assert.equal(res.headers.get('location'), '/?error=state');
  assert.equal(cookie, undefined);

  const start = await fetch(`${main.base}/auth/login`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const noCookie = await fetch(`${main.base}/auth/callback?code=ok&state=${state}`, { redirect: 'manual' });
  assert.equal(noCookie.headers.get('location'), '/?error=state');
});

test('powtorne uzycie tego samego state jest odrzucone', async () => {
  const start = await fetch(`${main.base}/auth/login`, { redirect: 'manual' });
  const lc = start.headers.getSetCookie().find((x) => x.startsWith('wdr_oidc=')).split(';')[0];
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const url = `${main.base}/auth/callback?code=ok&state=${state}`;
  const first = await fetch(url, { redirect: 'manual', headers: { cookie: lc } });
  assert.equal(first.headers.get('location'), '/');
  const second = await fetch(url, { redirect: 'manual', headers: { cookie: lc } });
  assert.equal(second.headers.get('location'), '/?error=state');
});

test('blad wymiany kodu i anulowanie u dostawcy', async () => {
  const bad = await oidcLogin(main.base, { code: 'bad' });
  assert.equal(bad.res.headers.get('location'), '/?error=provider');
  assert.equal(bad.cookie, undefined);

  const start = await fetch(`${main.base}/auth/login`, { redirect: 'manual' });
  const lc = start.headers.getSetCookie().find((x) => x.startsWith('wdr_oidc=')).split(';')[0];
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const denied = await fetch(`${main.base}/auth/callback?error=access_denied&state=${state}`, { redirect: 'manual', headers: { cookie: lc } });
  assert.equal(denied.headers.get('location'), '/?error=denied');
});

test('dostawca niedostepny przy starcie logowania', async () => {
  const down = await start({}, { ...fakeOidc(), async start() { throw new Error('ECONNREFUSED'); } });
  const res = await fetch(`${down.base}/auth/login`, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?error=provider');
});

test('lista dozwolonych e-maili blokuje inne konta', async () => {
  const limited = await start({ oidc: { allowedEmails: ['admin@example.com'], allowedGroups: [] } });
  const ok = await oidcLogin(limited.base);
  assert.ok(ok.cookie);
  const other = await oidcLogin(limited.base, { code: 'user:obcy' });
  assert.equal(other.res.headers.get('location'), '/?error=forbidden');
  assert.equal(other.cookie, undefined);
});

test('isAllowed: e-maile, grupy i niezweryfikowany e-mail', () => {
  const rules = { allowedEmails: ['a@example.com'], allowedGroups: ['deployers'] };
  assert.equal(isAllowed({ email: 'x@example.com' }, { allowedEmails: [], allowedGroups: [] }), true);
  assert.equal(isAllowed({ email: 'A@Example.com' }, rules), true);
  assert.equal(isAllowed({ email: 'a@example.com', email_verified: false }, rules), false);
  assert.equal(isAllowed({ email: 'b@example.com', groups: ['deployers'] }, rules), true);
  assert.equal(isAllowed({ email: 'b@example.com', groups: ['inni'] }, rules), false);
});

test('wylogowanie niszczy sesje', async () => {
  const { cookie } = await oidcLogin(main.base);
  await fetch(`${main.base}/api/logout`, { method: 'POST', headers: { ...H, cookie } });
  assert.equal((await me(main.base, cookie)).status, 401);
});

test('strona glowna bez sesji pokazuje logowanie, a /auth/provider nazwe dostawcy', async () => {
  const html = await (await fetch(`${main.base}/`)).text();
  assert.match(html, /\/auth\/login/);
  assert.deepEqual(await (await fetch(`${main.base}/auth/provider`)).json(), { mode: 'oidc', name: 'Testowy IdP' });
});

test('konfiguracja: zmienne Cloudrona, Secure dla https i brakujace ustawienia', () => {
  const c = loadConfig({
    APP_SECRET: 'x'.repeat(20),
    CLOUDRON_APP_ORIGIN: 'https://deployer.example.com',
    CLOUDRON_OIDC_ISSUER: 'https://my.example.com/openid',
    CLOUDRON_OIDC_CLIENT_ID: 'cid',
    CLOUDRON_OIDC_CLIENT_SECRET: 'csecret',
  });
  assert.equal(c.oidc.redirectUri, 'https://deployer.example.com/auth/callback');
  assert.equal(c.oidc.providerName, 'Cloudron');
  assert.equal(c.secureCookie, true);
  assert.deepEqual(missingConfig(c), []);

  assert.equal(c.authMode, 'oidc');

  const g = loadConfig({ CLOUDRON_APP_ORIGIN: 'https://deployer.example.com', OIDC_ALLOWED_GROUPS: 'deployers', OIDC_ALLOWED_EMAILS: 'A@Example.com, b@example.com' });
  assert.match(g.oidc.scopes, /groups/);
  assert.deepEqual(g.oidc.allowedEmails, ['a@example.com', 'b@example.com']);
  assert.equal(missingConfig(g).length, 4);
});

test('migracja: stara tabela users z haslem jest zastapiona', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  dirs.push(dir);
  const old = new DatabaseSync(path.join(dir, 'wdrazacz.db'));
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
    INSERT INTO users(username, password_hash) VALUES ('admin', 'scrypt$00$00');
    INSERT INTO sessions VALUES ('abc', 1, 9999999999999);`);
  old.close();
  const db = openDb(dir);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(cols.includes('sub') && !cols.includes('username'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  db.close();
});

test('szyfrowanie tokenow: odczyt zwraca oryginal, blob nie zawiera jawnego tekstu', () => {
  const v = makeVault('test-secret-1234567890');
  const blob = v.encrypt('ghp_przykladowytoken');
  assert.ok(!blob.includes('ghp_'));
  assert.equal(v.decrypt(blob), 'ghp_przykladowytoken');
  assert.throws(() => makeVault('inny-sekret-1234567890').decrypt(blob));
});

test('klucz szyfrowania: tworzony raz i potem czytany z pliku', async () => {
  const { loadOrCreateSecret } = await import('../src/secret.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  dirs.push(dir);
  const a = loadOrCreateSecret(dir, quiet);
  const b = loadOrCreateSecret(dir, quiet);
  assert.equal(a, b);
  assert.ok(a.length >= 32);
  assert.equal(fs.statSync(path.join(dir, 'app_secret')).mode & 0o777, 0o600);
});

test('nazwa dostawcy z Cloudrona (CLOUDRON_OIDC_PROVIDER_NAME)', () => {
  assert.equal(loadConfig({ CLOUDRON_OIDC_ISSUER: 'x', CLOUDRON_OIDC_PROVIDER_NAME: 'Moj Cloudron' }).oidc.providerName, 'Moj Cloudron');
  assert.equal(loadConfig({ CLOUDRON_OIDC_PROVIDER_NAME: 'Moj Cloudron', OIDC_PROVIDER_NAME: 'Authentik' }).oidc.providerName, 'Authentik');
});

test('manifest Cloudron: wymagane pola publikacji i dodatki', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../CloudronManifest.json', import.meta.url), 'utf8'));
  for (const k of ['id', 'title', 'tagline', 'website', 'iconUrl', 'packagerName', 'packagerUrl', 'healthCheckPath', 'changelog', 'description']) assert.ok(m[k], k);
  assert.ok(m.mediaLinks.length > 0);
  assert.equal(m.addons.oidc.loginRedirectUri, '/auth/callback');
  assert.deepEqual(m.addons.localstorage.sqlite.paths, ['/app/data/wdrazacz.db']);
  assert.equal(m.healthCheckPath, '/healthz');
});

test('obraz ma sqlite3, bo Cloudron robi nim kopię bazy (dodatek localstorage.sqlite)', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../CloudronManifest.json', import.meta.url), 'utf8'));
  const dockerfile = fs.readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  if (m.addons.localstorage?.sqlite) assert.match(dockerfile, /apt-get install[^\n]*\bsqlite3\b/);
});

test('wersja aplikacji: z package.json, z tagu wydania albo z dopiskiem dla edge', async () => {
  const { appVersion } = await import('../src/app.js');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(appVersion(''), pkg);
  assert.equal(appVersion(pkg), pkg);
  assert.equal(appVersion(`v${pkg}-3`), `${pkg}-3`);
  assert.equal(appVersion('edge'), `${pkg} (edge)`);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, fakeOidc, oidcLogin } from './helpers.js';
import { normalizeAddress } from '../src/integrations.js';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };
const quiet = { info() {}, warn() {} };
let server, base, dir, cookie, db, calls, queryOnly = false;

// Atrapa sieci: GitHub akceptuje "gh-ok", Cloudron akceptuje "cl-ok"
const fakeFetch = async (url, opts = {}) => {
  calls.push({ url: String(url), auth: opts.headers?.Authorization });
  const auth = opts.headers?.Authorization;
  const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
  if (String(url).startsWith('https://api.github.com/user')) {
    return auth === 'Bearer gh-ok' ? json(200, { login: 'przyklad' }) : json(401, {});
  }
  // rejestr: registry.example.com chce Basic (jan:haslo), public.example.com bez logowania
  if (String(url) === 'https://registry.example.com/v2/') {
    const ok = auth === `Basic ${Buffer.from('jan:haslo').toString('base64')}`;
    return ok ? json(200, {}) : { ...json(401, {}), headers: new Headers({ 'www-authenticate': 'Basic realm="Registry"' }) };
  }
  if (String(url) === 'https://public.example.com/v2/') return json(200, {});
  if (String(url).startsWith('https://ghcr.io/')) return json(200, { token: 'x' });
  if (/\/api\/v1\/docker\/registries/.test(String(url))) return json(200, { registries: [] });
  if (/\/api\/v1\/(profile|apps)(\?|$)/.test(String(url))) {
    if (String(url).includes('offline.example.com')) throw new Error('ECONNREFUSED');
    const viaHeader = !queryOnly && auth === 'Bearer cl-ok';
    const viaQuery = String(url).includes('access_token=cl-ok');
    if (!viaHeader && !viaQuery) return json(401, { message: 'Invalid token' });
    return String(url).includes('/profile') ? json(200, { username: 'admin-cloudron' }) : json(200, { apps: [] });
  }
  return json(404, {});
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  const created = createApp(testConfig(dir), quiet, { oidc: fakeOidc(), fetchFn: fakeFetch });
  db = created.db;
  await new Promise((r) => { server = created.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  ({ cookie } = await oidcLogin(base));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (method, p, body) => fetch(base + p, {
  method, headers: { ...H, cookie }, body: body === undefined ? undefined : JSON.stringify(body),
});

test('normalizeAddress czyści adres i odrzuca śmieci', () => {
  assert.equal(normalizeAddress('https://My.Example.com/'), 'my.example.com');
  assert.equal(normalizeAddress('my.example.com:3000'), 'my.example.com:3000');
  assert.throws(() => normalizeAddress('zly adres'));
  assert.throws(() => normalizeAddress('a.com?x=1'));
});

test('konto GitHub: zły token odrzucony, dobry zapisany szyfrowany, rejestr ghcr.io dodany', async () => {
  calls = [];
  let r = await call('POST', '/api/git-accounts', { provider: 'github', token: 'gh-zly' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/git-accounts', { provider: 'nieznany', token: 'gh-ok' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/git-accounts', { provider: 'github', token: 'gh-ok', url: 'ftp://zly' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/git-accounts', { provider: 'github', token: 'gh-ok' });
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(body.login, 'przyklad');
  assert.equal(body.url, 'https://github.com');
  assert.equal(body.name, 'przyklad (github.com)');
  assert.deepEqual(body.registry, { id: body.registry.id, name: 'ghcr.io', host: 'ghcr.io' });
  const stored = db.prepare('SELECT token_enc FROM git_accounts').get().token_enc;
  assert.ok(!stored.includes('gh-ok'));
  const list = await (await call('GET', '/api/git-accounts')).json();
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes('gh-ok'));
  const regs = await (await call('GET', '/api/registries')).json();
  assert.equal(regs[0].account_id, body.id);
  assert.equal(regs[0].effective_username, 'przyklad');
  assert.ok(!JSON.stringify(regs).includes('gh-ok'));
  // ta sama nazwa drugi raz = błąd
  r = await call('POST', '/api/git-accounts', { provider: 'github', token: 'gh-ok' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/git-accounts/' + body.id + '/check');
  assert.equal((await r.json()).login, 'przyklad');
});

test('konto Git: zmiana nazwy, daty i tokenu (zły token nie nadpisuje dobrego)', async () => {
  const { id } = db.prepare('SELECT id FROM git_accounts').get();
  let r = await call('PATCH', `/api/git-accounts/${id}`, { name: 'Moje konto' });
  assert.equal((await r.json()).name, 'Moje konto');
  r = await call('PATCH', `/api/git-accounts/${id}`, { token: 'gh-zly' });
  assert.equal(r.status, 400);
  r = await call('PATCH', `/api/git-accounts/${id}`, { token: 'gh-ok' });
  assert.equal((await r.json()).login, 'przyklad');
  r = await call('PATCH', `/api/git-accounts/${id}`, {});
  assert.equal(r.status, 400);
  r = await call('PATCH', '/api/git-accounts/999', { name: 'x' });
  assert.equal(r.status, 404);
});

test('rejestr: własny z logowaniem Basic, publiczny bez logowania, złe hasło i adres odrzucone', async () => {
  let r = await call('POST', '/api/registries', { host: 'zly adres', username: 'jan', token: 'haslo' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/registries', { host: 'registry.example.com', username: 'jan', token: 'zle' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/registries', { host: 'registry.example.com', token: 'haslo' });
  assert.equal(r.status, 400); // token bez użytkownika
  r = await call('POST', '/api/registries', { host: 'https://registry.example.com/', username: 'jan', token: 'haslo', expires: '2027-01-01' });
  assert.equal(r.status, 201);
  const own = await r.json();
  assert.equal(own.host, 'registry.example.com');
  r = await call('POST', '/api/registries', { host: 'public.example.com', name: 'Publiczny' });
  assert.equal(r.status, 201);
  const regs = await (await call('GET', '/api/registries')).json();
  assert.ok(!JSON.stringify(regs).includes('haslo'));
  assert.equal(regs.find((x) => x.host === 'registry.example.com').has_token, true);
  assert.equal(regs.find((x) => x.host === 'public.example.com').has_token, false);
  r = await call('POST', `/api/registries/${own.id}/check`);
  assert.equal(r.status, 200);
  r = await call('PATCH', `/api/registries/${own.id}`, { token: 'zmienione' });
  assert.equal(r.status, 200);
  r = await call('POST', `/api/registries/${own.id}/check`);
  assert.equal(r.status, 400);
  r = await call('DELETE', `/api/registries/${own.id}`);
  assert.equal(r.status, 200);
});

test('serwery: dodanie z poprawnym tokenem, token nigdy nie wraca w odpowiedzi', async () => {
  const bad = await call('POST', '/api/servers', { name: 'Test', address: 'test.example.com', token: 'cl-zly' });
  assert.equal(bad.status, 400);
  const offline = await call('POST', '/api/servers', { name: 'Off', address: 'offline.example.com', token: 'cl-ok' });
  assert.equal(offline.status, 502);

  const ok = await call('POST', '/api/servers', { name: 'Test', address: 'https://test.example.com/', token: 'cl-ok' });
  assert.equal(ok.status, 201);
  const body = await ok.json();
  assert.equal(body.address, 'test.example.com');
  assert.ok(!JSON.stringify(body).includes('cl-ok'));

  const dup = await call('POST', '/api/servers', { name: 'Test', address: 'test.example.com', token: 'cl-ok' });
  assert.equal(dup.status, 400);

  const list = await (await call('GET', '/api/servers')).json();
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes('cl-ok'));
  const enc = db.prepare('SELECT token_enc FROM servers').get().token_enc;
  assert.ok(!enc.includes('cl-ok'));
});

test('sprawdzenie serwera używa zapisanego tokenu', async () => {
  const id = db.prepare('SELECT id FROM servers').get().id;
  calls = [];
  const r = await call('POST', `/api/servers/${id}/check`);
  assert.equal(r.status, 200);
  assert.equal(calls.at(-1).auth, 'Bearer cl-ok');
});

test('rodzaj serwera: domyślnie testowy, zmiana na produkcyjny, zły rodzaj odrzucony', async () => {
  const id = db.prepare('SELECT id FROM servers').get().id;
  let list = await (await call('GET', '/api/servers')).json();
  assert.equal(list[0].kind, 'testowa');
  let r = await call('PATCH', `/api/servers/${id}`, { kind: 'produkcja' });
  assert.equal((await r.json()).kind, 'produkcja');
  r = await call('PATCH', `/api/servers/${id}`, { kind: 'inny' });
  assert.equal(r.status, 400);
  r = await call('PATCH', `/api/servers/${id}`, {});
  assert.equal(r.status, 400);
  list = await (await call('GET', '/api/servers')).json();
  assert.equal(list[0].kind, 'produkcja');
  r = await call('POST', '/api/servers', { name: 'Zly rodzaj', address: 'x.example.com', token: 'cl-ok', kind: 'xyz' });
  assert.equal(r.status, 400);
});

test('usunięcie serwera usuwa zapamiętane dla niego domeny', async () => {
  const id = db.prepare('SELECT id FROM servers').get().id;
  db.prepare("INSERT INTO server_targets(account_id, repo, server_id, app_domain) VALUES (1, 'a/b', ?, 'app.example.com')").run(id);
  const r = await call('DELETE', `/api/servers/${id}`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM server_targets').get().n, 0);
});

test('endpointy ustawień bez sesji zwracają 401', async () => {
  for (const [m, p] of [['GET', '/api/servers'], ['POST', '/api/git-accounts'], ['GET', '/api/registries'], ['DELETE', '/api/servers/1'], ['GET', '/api/repos']]) {
    const r = await fetch(base + p, { method: m, headers: H });
    assert.equal(r.status, 401, `${m} ${p}`);
  }
});

test('daty ważności: zapis, zmiana bez tokenu, walidacja', async () => {
  const { id: acc } = db.prepare('SELECT id FROM git_accounts').get();
  let r = await call('PATCH', `/api/git-accounts/${acc}`, { expires: '2027-01-15' });
  assert.equal((await r.json()).expires, '2027-01-15');
  assert.equal((await (await call('GET', '/api/git-accounts')).json())[0].expires, '2027-01-15');
  r = await call('PATCH', `/api/git-accounts/${acc}`, { expires: '2027-02-30' });
  assert.equal(r.status, 400);
  r = await call('PATCH', `/api/git-accounts/${acc}`, { expires: 'jutro' });
  assert.equal(r.status, 400);
  r = await call('PATCH', `/api/git-accounts/${acc}`, { expires: '' });
  assert.equal((await r.json()).expires, null);

  r = await call('POST', '/api/servers', { name: 'Prod', address: 'prod.example.com', token: 'cl-ok', expires: '2026-12-01' });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  let list = await (await call('GET', '/api/servers')).json();
  assert.equal(list.find((s) => s.id === id).expires, '2026-12-01');
  r = await call('PATCH', `/api/servers/${id}`, { expires: '2027-03-01' });
  assert.equal(r.status, 200);
  list = await (await call('GET', '/api/servers')).json();
  assert.equal(list.find((s) => s.id === id).expires, '2027-03-01');
  r = await call('PATCH', '/api/servers/9999', { expires: '2027-03-01' });
  assert.equal(r.status, 404);
  r = await call('POST', '/api/servers', { name: 'Zly', address: 'x.example.com', token: 'cl-ok', expires: '31.12.2026' });
  assert.equal(r.status, 400);
});

test('/api/alerts wymaga sesji i zwraca ostrzeżenie dla wygasłej daty', async () => {
  assert.equal((await fetch(`${base}/api/alerts`)).status, 401);
  const { id: acc } = db.prepare('SELECT id FROM git_accounts').get();
  await call('PATCH', `/api/git-accounts/${acc}`, { expires: '2020-01-01' });
  const alerts = await (await call('GET', '/api/alerts')).json();
  const gh = alerts.find((a) => a.type === 'account');
  assert.ok(gh && gh.expired);
  assert.match(gh.message, /Token konta Git/);
});

test('serwer przyjmujący token tylko w adresie (jak CLI) też działa', async () => {
  queryOnly = true;
  try {
    const r = await call('POST', '/api/servers', { name: 'Query', address: 'query.example.com', token: 'cl-ok' });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).username, 'admin-cloudron');
  } finally { queryOnly = false; }
});

test('odrzucony token: komunikat zawiera odpowiedź Cloudrona', async () => {
  const r = await call('POST', '/api/servers', { name: 'Zly', address: 'zly.example.com', token: 'cl-zly' });
  assert.equal(r.status, 400);
  const { error } = await r.json();
  assert.match(error, /401/);
  assert.match(error, /Invalid token/);
});

test('usunięcie konta Git usuwa jego rejestr i zapamiętane domeny', async () => {
  const { id } = db.prepare('SELECT id FROM git_accounts').get();
  const sid = db.prepare('SELECT id FROM servers').get().id;
  db.prepare("INSERT INTO server_targets(account_id, repo, server_id, app_domain) VALUES (?, 'a/b', ?, 'app.example.com')").run(id, sid);
  const r = await call('DELETE', `/api/git-accounts/${id}`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registries WHERE account_id IS NOT NULL').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM server_targets WHERE account_id = ?').get(id).n, 0);
});

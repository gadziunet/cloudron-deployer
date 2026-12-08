import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, fakeOidc, oidcLogin } from './helpers.js';

// Atrapa serwera Forgejo (git.example.com): API /api/v1, token w nagłówku "token ...",
// rejestr obrazów pod tym samym adresem z tokenem JWT (jak w Forgejo/Gitea).
const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };
const quiet = { info() {}, warn() {} };
const API = 'https://git.example.com/api/v1';
const BASIC = `Basic ${Buffer.from('jan:fj-ok').toString('base64')}`;
let server, base, dir, cookie, accountId, serverId;
const cliCalls = [];
const registryPosts = [];
const requests = [];

const res = (status, body, text) => ({
  status, ok: status < 300, json: async () => body, text: async () => text ?? JSON.stringify(body), headers: new Headers(),
});
const repo = (i) => ({ full_name: `jan/repo-${i}`, description: '', private: false, archived: false, updated_at: '2026-01-01T00:00:00Z' });
const MANIFEST = JSON.stringify({ id: 'com.example.app', version: '1.2.0' });

const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  const auth = opts.headers?.Authorization;
  requests.push({ url: u, auth, method: opts.method || 'GET' });
  if (u.startsWith(API)) {
    if (auth !== 'token fj-ok') return res(401, { message: 'token is required' });
    if (u === `${API}/user`) return res(200, { login: 'jan' });
    if (u === `${API}/user/repos?limit=50&page=1`) {
      const list = Array.from({ length: 49 }, (_, i) => repo(i));
      list.push({ ...repo('archiwum'), archived: true });
      return res(200, list);
    }
    if (u === `${API}/user/repos?limit=50&page=2`) {
      return res(200, [{ full_name: 'jan/app', description: 'Aplikacja', private: true, archived: false, updated_at: '2026-12-01T00:00:00Z' }]);
    }
    if (u === `${API}/repos/jan/app/tags?limit=50&page=1`) return res(200, [{ name: 'v1.2.0' }, { name: 'v1.1.0' }]);
    if (u === `${API}/repos/jan/app/raw/CloudronManifest.json?ref=v1.2.0`) return res(200, null, MANIFEST);
    return res(404, {});
  }
  // rejestr: najpierw 401 z adresem tokenu, potem token JWT za login i token API
  if (u.startsWith('https://git.example.com/v2/token')) {
    return auth === BASIC ? res(200, { token: 'jwt-123' }) : res(401, {});
  }
  if (u.startsWith('https://git.example.com/v2/')) {
    if (auth !== 'Bearer jwt-123') {
      return { ...res(401, {}), headers: new Headers({ 'www-authenticate': 'Bearer realm="https://git.example.com/v2/token",service="container_registry",scope="*"' }) };
    }
    if (u === 'https://git.example.com/v2/') return res(200, {});
    if (u.startsWith('https://git.example.com/v2/jan/app/tags/list')) return res(200, { tags: ['v1.2.0', 'v1.1.0'] });
    if (u === 'https://git.example.com/v2/jan/app/manifests/v1.2.0') return res(200, {});
    return res(404, {});
  }
  // serwer Cloudron
  if (u === 'https://my.example.com/api/v1/profile') return res(200, { username: 'admin' });
  if (u === 'https://my.example.com/api/v1/domains') return res(200, { domains: [{ domain: 'example.com' }] });
  if (u === 'https://my.example.com/api/v1/apps') return res(200, { apps: [{ id: 'app-1', fqdn: 'app.example.com' }] });
  if (u === 'https://my.example.com/api/v1/docker/registries') {
    if (opts.method === 'POST') { registryPosts.push(JSON.parse(opts.body)); return res(201, {}); }
    return res(200, { registries: [] });
  }
  return res(404, {});
};

const fakeRunCli = async ({ args, onData }) => {
  cliCalls.push(args);
  onData('App is updated.\n');
  return 0;
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  const created = createApp(testConfig(dir), quiet, { oidc: fakeOidc(), fetchFn: fakeFetch, runCli: fakeRunCli });
  await new Promise((r) => { server = created.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  ({ cookie } = await oidcLogin(base));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (method, p, body) => fetch(base + p, {
  method, headers: { ...H, cookie }, body: body === undefined ? undefined : JSON.stringify(body),
});

test('serwer Cloudron do testów', async () => {
  const r = await call('POST', '/api/servers', { name: 'Dom', address: 'my.example.com', token: 'cl-ok' });
  assert.equal(r.status, 201);
  serverId = (await r.json()).id;
});

test('konto Forgejo: adres jest wymagany, zły token odrzucony', async () => {
  let r = await call('POST', '/api/git-accounts', { provider: 'forgejo', token: 'fj-ok' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /adres serwera/);
  r = await call('POST', '/api/git-accounts', { provider: 'forgejo', url: 'https://git.example.com', token: 'zly' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /git\.example\.com odrzucił token/);
});

test('konto Forgejo: zapisane z rejestrem pod tym samym adresem, rejestr wysłany na serwer Cloudron', async () => {
  registryPosts.length = 0;
  const r = await call('POST', '/api/git-accounts', { provider: 'forgejo', url: 'https://git.example.com/', token: 'fj-ok' });
  assert.equal(r.status, 201);
  const body = await r.json();
  accountId = body.id;
  assert.equal(body.login, 'jan');
  assert.equal(body.url, 'https://git.example.com');
  assert.equal(body.name, 'jan (git.example.com)');
  assert.equal(body.registry.host, 'git.example.com');
  assert.ok(body.sync.every((x) => x.ok));
  assert.deepEqual(registryPosts, [{ provider: 'other', serverAddress: 'git.example.com', username: 'jan', password: 'fj-ok' }]);
  const check = await call('POST', `/api/registries/${body.registry.id}/check`);
  assert.equal(check.status, 200);
});

test('repozytoria: wszystkie strony wyników, bez zarchiwizowanych', async () => {
  const { repos, errors } = await (await call('GET', '/api/repos')).json();
  assert.deepEqual(errors, []);
  assert.equal(repos.length, 50);
  assert.ok(!repos.some((x) => x.full_name === 'jan/repo-archiwum'));
  const app = repos.find((x) => x.full_name === 'jan/app');
  assert.equal(app.provider, 'forgejo');
  assert.equal(app.private, true);
});

test('tagi: obrazy z rejestru Forgejo (token JWT) i tagi git', async () => {
  const data = await (await call('GET', `/api/repo/tags?account=${accountId}&repo=jan/app`)).json();
  assert.equal(data.warning, null);
  assert.equal(data.latest, 'v1.2.0');
  assert.ok(data.tags.every((x) => x.image));
  const info = await (await call('GET', `/api/repo?account=${accountId}&repo=jan/app`)).json();
  assert.equal(info.image.full, 'git.example.com/jan/app');
});

test('wdrożenie z Forgejo: manifest z tagu, obraz z rejestru Forgejo, token nie trafia do logu', async () => {
  await call('PUT', `/api/repo/targets/${serverId}`, { account_id: accountId, repo: 'jan/app', app_domain: 'app.example.com' });
  const r = await call('POST', '/api/deployments', { account_id: accountId, repo: 'jan/app', tag: 'v1.2.0', server_id: serverId });
  assert.equal(r.status, 202);
  const { id } = await r.json();
  let row;
  for (let i = 0; i < 100; i++) {
    row = await (await call('GET', `/api/deployments/${id}`)).json();
    if (row.status !== 'running') break;
    await new Promise((ok) => setTimeout(ok, 30));
  }
  assert.equal(row.status, 'success', row.log);
  assert.equal(cliCalls.at(-1).at(-1), 'git.example.com/jan/app:v1.2.0');
  assert.match(row.log, /Pobrano CloudronManifest\.json \(ref v1\.2\.0\)/);
  assert.ok(!row.log.includes('fj-ok'));
  // zapytania do API Forgejo idą z tokenem w nagłówku "token ..." (nie Bearer)
  assert.ok(requests.filter((x) => x.url.startsWith(API)).every((x) => x.auth?.startsWith('token ')));
});

test('Gitea działa tak samo jak Forgejo', async () => {
  const r = await call('POST', '/api/git-accounts', { provider: 'gitea', url: 'https://git.example.com', token: 'fj-ok', name: 'Gitea' });
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(body.registry.name, 'git.example.com (jan)'); // nazwa rejestru zajęta przez konto Forgejo
  const { repos } = await (await call('GET', '/api/repos')).json();
  assert.equal(repos.filter((x) => x.full_name === 'jan/app').length, 2);
});

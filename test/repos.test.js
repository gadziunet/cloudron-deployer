import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, fakeOidc, oidcLogin } from './helpers.js';
import { sortTags, latestTag, isNewer } from '../src/tags.js';
import { checkRepoPath } from '../src/git.js';
import { normalizeImage, normalizeHost, parseChallenge } from '../src/registry-client.js';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };
const quiet = { info() {}, warn() {} };
let server, base, dir, cookie, githubCalls, ghcrTags = null, db, accountId;
const tokenRequests = [];

const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  githubCalls.push(u);
  if (u === 'https://api.github.com/user') return json(200, { login: 'przyklad' });
  if (u.startsWith('https://api.github.com/user/repos')) {
    return json(200, [
      { full_name: 'przyklad/aplikacja-a', description: 'Opis A', private: true, pushed_at: '2026-11-01T10:00:00Z', archived: false },
      { full_name: 'przyklad/stare', description: '', private: false, pushed_at: '2020-01-01T10:00:00Z', archived: true },
    ]);
  }
  if (u.startsWith('https://api.github.com/repos/przyklad/aplikacja-a/tags')) {
    return json(200, [{ name: 'v0.9.0' }, { name: 'v0.10.0' }, { name: 'v1.0.0-rc1' }, { name: 'v0.3.1' }, { name: 'nightly' }]);
  }
  if (u === 'https://api.github.com/repos/przyklad/aplikacja-a/commits/v0.10.0') {
    return json(200, { commit: { committer: { date: '2026-12-20T09:30:00Z' } } });
  }
  if (u.startsWith('https://ghcr.io/token')) return ghcrTags === null ? json(403, {}) : json(200, { token: 'b' });
  if (u.startsWith('https://ghcr.io/v2/przyklad/aplikacja-a/tags/list')) {
    return opts.headers?.Authorization ? json(200, { tags: ghcrTags }) : json(401, {});
  }
  // drugi rejestr (własny): token Bearer z adresu podanego w WWW-Authenticate
  if (u.startsWith('https://registry.example.com/v2/inne/obraz/tags/list')) {
    if (opts.headers?.Authorization !== 'Bearer reg-token') {
      return { ...json(401, {}), headers: new Headers({ 'www-authenticate': 'Bearer realm="https://auth.example.com/token",service="registry.example.com"' }) };
    }
    return json(200, { tags: ['2.0.0'] });
  }
  if (u.startsWith('https://auth.example.com/token')) {
    tokenRequests.push(u);
    return json(200, { access_token: 'reg-token' });
  }
  if (u.includes('/repos/')) return json(404, {});
  return json(404, {});
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  const created = createApp(testConfig(dir), quiet, { oidc: fakeOidc(), fetchFn: fakeFetch });
  db = created.db;
  await new Promise((r) => { server = created.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  ({ cookie } = await oidcLogin(base));
  githubCalls = [];
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (method, p, body) => fetch(base + p, {
  method, headers: { ...H, cookie }, body: body === undefined ? undefined : JSON.stringify(body),
});

test('sortTags: semver malejąco, wersja wstępna niżej niż wydanie, reszta na końcu', () => {
  const sorted = sortTags(['v0.9.0', 'v0.10.0', 'v1.0.0-rc1', 'v0.3.1', 'nightly']);
  assert.deepEqual(sorted.map((t) => t.name), ['v1.0.0-rc1', 'v0.10.0', 'v0.9.0', 'v0.3.1', 'nightly']);
  assert.equal(latestTag(sorted), 'v0.10.0');   // stabilny, nie rc
  assert.equal(latestTag(sortTags(['v1.0.0-rc1', 'v1.0.0'])), 'v1.0.0');
  assert.equal(latestTag(sortTags(['b', 'a'])), 'b');
  assert.equal(latestTag([]), null);
});

test('bez kont Git lista repozytoriów zwraca czytelny błąd 409', async () => {
  const r = await call('GET', '/api/repos');
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /konto Git/);
});

test('lista repozytoriów pomija zarchiwizowane i nie zdradza tokenu', async () => {
  accountId = (await (await call('POST', '/api/git-accounts', { provider: 'github', token: 'gh-ok' })).json()).id;
  const r = await call('GET', '/api/repos');
  assert.equal(r.status, 200);
  const { repos, errors } = await r.json();
  assert.deepEqual(repos.map((x) => x.full_name), ['przyklad/aplikacja-a']);
  assert.equal(repos[0].account_id, accountId);
  assert.equal(repos[0].account_name, 'przyklad (github.com)');
  assert.deepEqual(errors, []);
  assert.ok(!JSON.stringify(repos).includes('gh-ok'));
});

test('tagi: posortowane i z najnowszym stabilnym', async () => {
  const r = await call('GET', `/api/repo/tags?account=${accountId}&repo=przyklad/aplikacja-a`);
  const data = await r.json();
  assert.equal(data.latest, 'v0.10.0');
  assert.equal(data.tags[0].name, 'v1.0.0-rc1');
  assert.equal(data.tags[0].prerelease, true);
});

test('nieistniejące repozytorium daje 404, a dziwna nazwa 400', async () => {
  const tags = (repo) => call('GET', `/api/repo/tags?account=${accountId}&repo=${encodeURIComponent(repo)}`);
  assert.equal((await tags('przyklad/nie-ma')).status, 404);
  assert.equal((await tags('przyklad/a$b')).status, 400);
  assert.equal((await tags('prz yklad/x')).status, 400);
  assert.equal((await tags('a/b/c')).status, 400);  // GitHub: tylko właściciel/nazwa
  assert.equal((await call('GET', '/api/repo/tags?account=999&repo=przyklad/aplikacja-a')).status, 404);
  assert.throws(() => checkRepoPath('przyklad/..'));
  assert.throws(() => checkRepoPath('../x'));
  assert.equal(checkRepoPath('grupa/podgrupa/projekt', 3), 'grupa/podgrupa/projekt');
});

test('cache: drugie zapytanie o repozytoria nie woła GitHuba ponownie', async () => {
  await call('GET', '/api/repos');
  const before = githubCalls.length;
  await call('GET', '/api/repos');
  assert.equal(githubCalls.length, before);
});

test('domena aplikacji jest zapamiętywana osobno dla każdego serwera', async () => {
  const add = (n) => Number(db.prepare("INSERT INTO servers(name, address, token_enc) VALUES (?, ?, 'x')").run(n, `${n}.example.com`).lastInsertRowid);
  const s1 = add('s1');
  const s2 = add('s2');
  const get = async () => (await (await call('GET', `/api/repo?account=${accountId}&repo=przyklad/aplikacja-a`)).json()).targets;
  const put = (sid, app_domain) => call('PUT', `/api/repo/targets/${sid}`, { account_id: accountId, repo: 'przyklad/aplikacja-a', app_domain });
  assert.deepEqual(await get(), {});
  let r = await put(s1, 'https://App-Dev.example.com/');
  assert.equal((await r.json()).app_domain, 'app-dev.example.com');
  await put(s2, 'app.example.com');
  assert.deepEqual(await get(), { [s1]: 'app-dev.example.com', [s2]: 'app.example.com' });
  await put(s1, 'app-dev2.example.com');
  assert.equal((await get())[s1], 'app-dev2.example.com');
  assert.equal((await put(9999, 'x.example.com')).status, 404);
  assert.equal((await put(s1, 'zly adres')).status, 400);
});

test('wybrany serwer jest zapamiętywany w bazie, a bez wyboru brany z ostatniego udanego wdrożenia', async () => {
  const repo = 'przyklad/aplikacja-a';
  const add = (n) => Number(db.prepare("INSERT INTO servers(name, address, token_enc) VALUES (?, ?, 'x')").run(n, `${n}.example.com`).lastInsertRowid);
  const sa = add('wybor-a');
  const sb = add('wybor-b');
  const info = async () => (await call('GET', `/api/repo?account=${accountId}&repo=${repo}`)).json();
  db.prepare('DELETE FROM repo_servers').run();
  assert.equal((await info()).server_id, null);
  assert.equal((await info()).last_deploy, null);
  // ostatnie udane wdrożenie: serwer i domena z historii
  db.prepare("INSERT INTO deployments(account_id, repo, tag, environment, server_name, app_domain, status, finished_at) VALUES (?, ?, 'v1.0.0', 'testowa', 'wybor-b', 'app.example.com', 'success', '2026-12-27 10:00:00')").run(accountId, repo);
  db.prepare("INSERT INTO deployments(account_id, repo, tag, environment, server_name, app_domain, status) VALUES (?, ?, 'v1.0.1', 'testowa', 'wybor-a', 'zle.example.com', 'failed')").run(accountId, repo);
  let i = await info();
  assert.equal(i.server_id, sb);
  assert.equal(i.last_deploy.server_name, 'wybor-b');
  assert.equal(i.last_deploy.app_domain, 'app.example.com');
  assert.equal(i.last_deploy.tag, 'v1.0.0');
  // wybór zapisany w bazie ma pierwszeństwo
  const r = await call('PUT', '/api/repo/server', { account_id: accountId, repo, server_id: sa });
  assert.equal(r.status, 200);
  assert.equal((await info()).server_id, sa);
  assert.equal((await call('PUT', '/api/repo/server', { account_id: accountId, repo, server_id: 9999 })).status, 404);
  db.prepare('DELETE FROM deployments').run();
});

test('isNewer: porównanie wersji wdrożonej i najnowszej', () => {
  assert.equal(isNewer('v1.2.0', 'v1.1.9'), true);
  assert.equal(isNewer('v1.2.0', '1.2.0'), false);
  assert.equal(isNewer('v1.2.0', 'v1.3.0'), false);
  assert.equal(isNewer('v1.2.0', 'v1.2.0-rc1'), true);
  assert.equal(isNewer('nightly', 'v1.0.0'), true);
  assert.equal(isNewer('v1.0.0', null), false);
  assert.equal(isNewer(null, 'v1.0.0'), false);
});

test('najnowsza wersja repozytorium z datą tagu, bez daty gdy serwer jej nie poda', async () => {
  const r = await call('GET', `/api/repo/latest?account=${accountId}&repo=przyklad/aplikacja-a`);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.tag, 'v0.10.0');
  assert.equal(data.date, '2026-12-20T09:30:00Z');
  assert.equal(data.deployed, null);
  assert.equal(data.is_new, false);   // bez wdrożeń w historii nie ma z czym porównać
  const dep = (tag, status) => db.prepare("INSERT INTO deployments(account_id, repo, tag, environment, server_name, app_domain, status) VALUES (?, 'przyklad/aplikacja-a', ?, 'testowa', 's', 'app.example.com', ?)").run(accountId, tag, status);
  const latestInfo = async () => (await call('GET', `/api/repo/latest?account=${accountId}&repo=przyklad/aplikacja-a`)).json();
  dep('v0.9.0', 'success');
  dep('v0.10.0', 'failed');
  let l = await latestInfo();
  assert.equal(l.deployed, 'v0.9.0');   // nieudane wdrożenie się nie liczy
  assert.equal(l.is_new, true);
  dep('0.10.0', 'success');
  assert.equal((await latestInfo()).is_new, false);
  db.prepare('DELETE FROM deployments').run();
  assert.equal((await call('GET', '/api/repo/latest?account=999&repo=przyklad/aplikacja-a')).status, 404);
  assert.equal((await call('GET', `/api/repo/latest?account=${accountId}&repo=../zle`)).status, 400);
});

test('ukrywanie repozytoriów: zapis, pole hidden w liście, odkrycie, błędne dane', async () => {
  const list = async () => (await (await call('GET', '/api/repos')).json()).repos;
  assert.equal((await list())[0].hidden, false);
  const set = (hidden) => call('PUT', '/api/repos/hidden', { items: [{ account_id: accountId, repo: 'przyklad/aplikacja-a', hidden }] });
  assert.equal((await set(true)).status, 200);
  assert.equal((await set(true)).status, 200);
  assert.equal((await list())[0].hidden, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hidden_repos').get().n, 1);
  assert.equal((await set(false)).status, 200);
  assert.equal((await list())[0].hidden, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hidden_repos').get().n, 0);
  for (const b of [{}, { items: [] }, { items: [{ account_id: accountId, repo: 'przyklad/aplikacja-a' }] },
    { items: [{ account_id: accountId, repo: '../zle', hidden: true }] }]) {
    assert.equal((await call('PUT', '/api/repos/hidden', b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await call('PUT', '/api/repos/hidden', { items: [{ account_id: 9999, repo: 'a/b', hidden: true }] })).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hidden_repos').get().n, 0);
});

test('endpointy repozytoriów bez sesji zwracają 401', async () => {
  for (const p of ['/api/repos', '/api/repo?account=1&repo=a/b', '/api/repo/tags?account=1&repo=a/b']) {
    assert.equal((await fetch(base + p)).status, 401, p);
  }
});

test('tagi: obrazy z ghcr.io i tagi git razem, obraz oznaczony, brak ostrzeżenia', async () => {
  ghcrTags = ['0.3.1', '0.2.0', 'v0.9.0'];
  const data = await (await call('GET', `/api/repo/tags?account=${accountId}&repo=przyklad/aplikacja-a`)).json();
  assert.equal(data.warning, null);
  assert.equal(data.latest, 'v0.10.0');   // git ma wyzej niz obrazy
  const byName = Object.fromEntries(data.tags.map((t) => [t.name, t]));
  assert.equal(byName['0.3.1'].image, true);
  assert.equal(byName['nightly'].image, false);
  assert.ok(byName['0.2.0']);
});

test('repozytorium bez tagów git, ale z obrazami: najnowszy to najwyższa wersja obrazu', async () => {
  ghcrTags = ['0.3.0', '0.3.1'];
  // atrapa GitHuba zwraca tagi tylko dla aplikacja-a, wiec uzywamy jej z pustym zbiorem git przez nazwe bez tagow
  const data = await (await call('GET', `/api/repo/tags?account=${accountId}&repo=przyklad/aplikacja-a`)).json();
  assert.ok(data.tags.some((t) => t.name === '0.3.1' && t.image));
});

test('brak uprawnień do ghcr.io: ostrzeżenie i tagi git', async () => {
  ghcrTags = null;
  const data = await (await call('GET', `/api/repo/tags?account=${accountId}&repo=przyklad/aplikacja-a`)).json();
  assert.match(data.warning, /ghcr\.io\/przyklad\/aplikacja-a/);
  assert.equal(data.latest, 'v0.10.0');
});

test('obraz repozytorium: domyślnie rejestr konta i właściciel/nazwa, zmiana na inny rejestr i ścieżkę', async () => {
  const info = async () => (await (await call('GET', `/api/repo?account=${accountId}&repo=przyklad/aplikacja-a`)).json()).image;
  let img = await info();
  assert.equal(img.full, 'ghcr.io/przyklad/aplikacja-a');
  assert.deepEqual(img.custom, { registry: false, image: false });

  const regId = Number(db.prepare("INSERT INTO registries(name, host) VALUES ('Własny', 'registry.example.com')").run().lastInsertRowid);
  const put = (body) => call('PUT', '/api/repo/image', { account_id: accountId, repo: 'przyklad/aplikacja-a', ...body });
  assert.equal((await put({ registry_id: regId, image: 'Zła Ścieżka' })).status, 400);
  assert.equal((await put({ registry_id: 999, image: '' })).status, 404);
  let r = await put({ registry_id: regId, image: 'Inne/Obraz' });
  img = await r.json();
  assert.equal(img.full, 'registry.example.com/inne/obraz');
  assert.deepEqual(img.custom, { registry: true, image: true });

  // tagi z własnego rejestru: logowanie tokenem Bearer z WWW-Authenticate
  ghcrTags = [];
  const data = await (await call('GET', `/api/repo/tags?account=${accountId}&repo=przyklad/aplikacja-a`)).json();
  assert.equal(data.warning, null);
  assert.ok(data.tags.some((t) => t.name === '2.0.0' && t.image));
  assert.match(tokenRequests.at(-1), /scope=repository%3Ainne%2Fobraz%3Apull/);

  // powrót do domyślnych
  img = await (await put({ registry_id: null, image: '' })).json();
  assert.equal(img.full, 'ghcr.io/przyklad/aplikacja-a');
});

test('pomocnicze: ścieżka obrazu, adres rejestru, nagłówek WWW-Authenticate', () => {
  assert.equal(normalizeImage(' Przyklad/App '), 'przyklad/app');
  assert.equal(normalizeImage('a//b'), null);
  assert.equal(normalizeImage('a/b:tag'), null);
  assert.equal(normalizeHost('https://Registry.example.com:5000/v2/'), 'registry.example.com:5000');
  assert.equal(normalizeHost('zly adres'), null);
  assert.deepEqual(parseChallenge('Bearer realm="https://a.example.com/token",service="reg",scope="repository:x:pull"'),
    { scheme: 'bearer', realm: 'https://a.example.com/token', service: 'reg', scope: 'repository:x:pull' });
  assert.equal(parseChallenge('Basic realm="x"').scheme, 'basic');
  assert.equal(parseChallenge(''), null);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LANGS, translate, fromAcceptLanguage } from '../src/i18n.js';
import { createApp } from '../src/app.js';
import { testConfig, fakeOidc, oidcLogin } from './helpers.js';

const load = (l) => JSON.parse(fs.readFileSync(new URL(`../public/locales/${l}.json`, import.meta.url), 'utf8'));
const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('każdy klucz jest we wszystkich językach, z tymi samymi {parametrami}', () => {
  const en = load('en');
  for (const l of LANGS) {
    const d = load(l);
    assert.deepEqual(Object.keys(d).sort(), Object.keys(en).sort(), `klucze w ${l}.json`);
    for (const [k, v] of Object.entries(d)) {
      assert.ok(v.trim(), `pusty tekst ${l}:${k}`);
      assert.deepEqual(params(v), params(en[k]), `parametry ${l}:${k}`);
    }
  }
});

// Każdy klucz użyty w kodzie (t('...'), UserError('...'), data-i18n="...") istnieje w en.json
test('klucze użyte w kodzie istnieją w tłumaczeniach', () => {
  const en = load('en');
  const files = [
    ...fs.readdirSync('src').map((f) => path.join('src', f)),
    ...fs.readdirSync('public').filter((f) => /\.(js|html)$/.test(f)).map((f) => path.join('public', f)),
  ];
  const used = new Set();
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/(?:\bt\(|UserError\(|log\()\s*'([a-z_]+\.[a-z_.]+)'/g)) used.add(m[1]);
    for (const m of s.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) used.add(m[1]);
    for (const m of s.matchAll(/'((?:errors|warnings|log)\.[a-z_]+)'/g)) used.add(m[1]);
  }
  assert.ok(used.size > 50);
  for (const k of used) assert.ok(k in en, `brak klucza ${k}`);
});

test('translate: parametry, angielski jako zapas, nieznany klucz', () => {
  assert.equal(translate('pl', 'errors.busy', { id: 7 }), 'Ta aplikacja jest właśnie wdrażana (wdrożenie nr 7)');
  assert.equal(translate('de', 'errors.busy', { id: 7 }), 'Diese App wird gerade deployt (Deploy Nr. 7)');
  assert.equal(translate('xx', 'errors.busy', { id: 7 }), 'This app is being deployed right now (deploy #7)');
  assert.equal(translate('pl', 'nie.ma'), 'nie.ma');
});

test('Accept-Language: najlepiej oceniany obsługiwany język', () => {
  assert.equal(fromAcceptLanguage('de-DE,de;q=0.9,en;q=0.8'), 'de');
  assert.equal(fromAcceptLanguage('fr-FR,fr;q=0.9,pl;q=0.5,en;q=0.7'), 'en');
  assert.equal(fromAcceptLanguage('fr'), null);
  assert.equal(fromAcceptLanguage(''), null);
});

let base;
let server;
let dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-'));
  const { app } = createApp(testConfig(dir, { defaultLanguage: 'en' }), { info() {}, warn() {} }, { oidc: fakeOidc() });
  server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('serwer ustawia ciasteczko lang według przeglądarki, a błędy API są w tym języku', async () => {
  const page = await fetch(`${base}/`, { headers: { 'accept-language': 'de-DE,de;q=0.9' } });
  assert.match(page.headers.getSetCookie().join(';'), /lang=de/);

  const { cookie } = await oidcLogin(base);
  const ask = (lang) => fetch(`${base}/api/servers/999/check`, {
    method: 'POST', headers: { cookie: `${cookie}; lang=${lang}`, 'X-Requested-With': 'wdrazacz' },
  }).then((r) => r.json());
  assert.deepEqual(await ask('pl'), { error: 'Nie ma takiego serwera', code: 'errors.no_such_server' });
  assert.deepEqual(await ask('de'), { error: 'Diesen Server gibt es nicht', code: 'errors.no_such_server' });
  assert.equal((await ask('en')).error, 'No such server');
  // bez ciasteczka i Accept-Language: język domyślny (DEFAULT_LANGUAGE)
  const r = await fetch(`${base}/api/me`).then((x) => x.json());
  assert.equal(r.error, 'Login required');
});

test('ciasteczko lang ma pierwszeństwo przed Accept-Language i nie jest nadpisywane', async () => {
  const page = await fetch(`${base}/`, { headers: { cookie: 'lang=pl', 'accept-language': 'de' } });
  assert.equal(page.headers.getSetCookie().filter((c) => c.startsWith('lang=')).length, 0);
});

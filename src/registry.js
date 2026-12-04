import { cloudronRequest, serverMessage, UserError, errorText } from './integrations.js';
import { translate } from './i18n.js';

const EN = (key, params) => translate('en', key, params);

const GHCR = 'ghcr.io';
const GITHUB_USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function parseGithubUsername(input) {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  const v = String(input).trim();
  if (!GITHUB_USER.test(v)) throw new UserError('errors.bad_github_user');
  return v;
}

const serverOf = (r) => String(r?.serverAddress ?? r?.server ?? r?.hostname ?? r?.registry ?? '')
  .toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');

async function describe(res) {
  const msg = await serverMessage(res);
  return `${res.status}${msg ? `: ${msg}` : ''}`;
}

// Dodaje albo aktualizuje wpis ghcr.io na serwerze Cloudron (API wielu rejestrow: /docker/registries).
// Nie nadpisuje innych rejestrow. Na starszym Cloudronie bez tego API zwraca czytelny blad.
export async function syncGhcr(fetchFn, { address, token }, { username, password }) {
  const listRes = await cloudronRequest(fetchFn, address, token, '/api/v1/docker/registries');
  if (listRes.status === 404) {
    throw new UserError('errors.no_multi_registry');
  }
  if (!listRes.ok) throw new UserError('errors.registry_list', 400, { detail: await describe(listRes) });

  const data = await listRes.json().catch(() => []);
  const list = Array.isArray(data) ? data : (data.registries || data.dockerRegistries || []);
  const existing = list.find((r) => serverOf(r) === GHCR);
  if (existing && (existing.id === undefined || existing.id === null)) {
    throw new UserError('errors.registry_no_id');
  }
  const path = existing
    ? `/api/v1/docker/registries/${encodeURIComponent(existing.id)}`
    : '/api/v1/docker/registries';

  // Cloudron wymaga pola provider ("other" = dowolny rejestr, np. ghcr.io). Nazwa pola z adresem
  // nie jest opisana w dokumentacji: najpierw serverAddress, w razie 400 server.
  let lastError = '';
  for (const key of ['serverAddress', 'server']) {
    const res = await cloudronRequest(fetchFn, address, token, path, {
      method: 'POST', body: { provider: 'other', [key]: GHCR, username, password },
    });
    if (res.status === 200 || res.status === 201 || res.status === 204) {
      return { action: existing ? 'updated' : 'added' };
    }
    lastError = await describe(res);
    if (res.status !== 400) break;
  }
  throw new UserError('errors.registry_rejected', 400, { detail: lastError });
}

export function makeRegistrySync({ db, vault, fetchFn }) {
  const read = (key) => {
    const row = db.prepare('SELECT value_enc FROM settings WHERE key = ?').get(key);
    return row ? vault.decrypt(row.value_enc) : null;
  };

  function credentials() {
    const password = read('github_token');
    const username = read('ghcr_username') || read('github_login');
    if (!password || !username) return null;
    return { username, password };
  }

  async function syncServer(server, t = EN) {
    const creds = credentials();
    if (!creds) return { server: server.name, ok: false, message: t('errors.no_github_token') };
    try {
      const { action } = await syncGhcr(fetchFn, { address: server.address, token: vault.decrypt(server.token_enc) }, creds);
      return { server: server.name, ok: true, action };
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      return { server: server.name, ok: false, message: errorText(t, e) };
    }
  }

  async function syncAll(t = EN) {
    const servers = db.prepare('SELECT id, name, address, token_enc FROM servers ORDER BY name').all();
    const results = [];
    for (const s of servers) results.push(await syncServer(s, t));
    return results;
  }

  return { syncServer, syncAll, hasCredentials: () => credentials() !== null };
}

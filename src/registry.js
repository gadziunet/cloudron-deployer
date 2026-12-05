import { cloudronRequest, serverMessage, UserError, errorText } from './integrations.js';
import { makeRegistryClient, normalizeImage } from './registry-client.js';
import { translate } from './i18n.js';

const EN = (key, params) => translate('en', key, params);
const USERNAME = /^[A-Za-z0-9._@+-]{1,100}$/;

// Nazwa użytkownika rejestru (pusta = null)
export function parseUsername(input) {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  const v = String(input).trim();
  if (!USERNAME.test(v)) throw new UserError('errors.bad_username');
  return v;
}

const serverOf = (r) => String(r?.serverAddress ?? r?.server ?? r?.hostname ?? r?.registry ?? '')
  .toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');

async function describe(res) {
  const msg = await serverMessage(res);
  return `${res.status}${msg ? `: ${msg}` : ''}`;
}

// Dodaje albo aktualizuje wpis rejestru (host) na serwerze Cloudron (API wielu rejestrów: /docker/registries).
// Nie rusza innych rejestrów. Na starszym Cloudronie bez tego API zwraca czytelny błąd.
export async function syncRegistry(fetchFn, { address, token }, { host, username, password }) {
  const listRes = await cloudronRequest(fetchFn, address, token, '/api/v1/docker/registries');
  if (listRes.status === 404) throw new UserError('errors.no_multi_registry', 400, { registry: host });
  if (!listRes.ok) throw new UserError('errors.registry_list', 400, { detail: await describe(listRes) });

  const data = await listRes.json().catch(() => []);
  const list = Array.isArray(data) ? data : (data.registries || data.dockerRegistries || []);
  const existing = list.find((r) => serverOf(r) === host);
  if (existing && (existing.id === undefined || existing.id === null)) {
    throw new UserError('errors.registry_no_id', 400, { registry: host });
  }
  const path = existing
    ? `/api/v1/docker/registries/${encodeURIComponent(existing.id)}`
    : '/api/v1/docker/registries';

  // Cloudron wymaga pola provider ("other" = dowolny rejestr). Nazwa pola z adresem
  // nie jest opisana w dokumentacji: najpierw serverAddress, w razie 400 server.
  let lastError = '';
  for (const key of ['serverAddress', 'server']) {
    const res = await cloudronRequest(fetchFn, address, token, path, {
      method: 'POST', body: { provider: 'other', [key]: host, username, password },
    });
    if (res.status === 200 || res.status === 201 || res.status === 204) {
      return { action: existing ? 'updated' : 'added' };
    }
    lastError = await describe(res);
    if (res.status !== 400) break;
  }
  throw new UserError('errors.registry_rejected', 400, { detail: lastError });
}

// Domyślna ścieżka obrazu dla repozytorium: "właściciel/nazwa" małymi literami
export const defaultImage = (repo) => String(repo).toLowerCase();

export function makeRegistries({ db, vault, fetchFn }) {
  const row = (id) => db.prepare('SELECT * FROM registries WHERE id = ?').get(Number(id));

  function get(id) {
    const r = row(id);
    if (!r) throw new UserError('errors.no_such_registry', 404);
    return r;
  }

  // Dane logowania: rejestr powiązany z kontem Git używa tokenu konta
  function credentials(reg) {
    if (reg.account_id) {
      const acc = db.prepare('SELECT login, token_enc FROM git_accounts WHERE id = ?').get(reg.account_id);
      if (!acc) return null;
      return { username: reg.username || acc.login, password: vault.decrypt(acc.token_enc) };
    }
    if (!reg.token_enc) return reg.username ? null : { username: null, password: null };
    return { username: reg.username, password: vault.decrypt(reg.token_enc) };
  }

  function client(reg) {
    const creds = credentials(reg) || {};
    return makeRegistryClient({ host: reg.host, username: creds.username, password: creds.password, fetchFn });
  }

  function list() {
    return db.prepare(`SELECT r.id, r.name, r.host, r.account_id, a.name AS account_name, a.login AS account_login,
        r.username, r.expires, r.token_enc IS NOT NULL AS has_token
      FROM registries r LEFT JOIN git_accounts a ON a.id = r.account_id ORDER BY r.name`).all()
      .map((r) => ({ ...r, has_token: !!r.has_token, effective_username: r.username || r.account_login || null }));
  }

  // Rejestr i obraz dla repozytorium (ustawienia repozytorium albo domyślny rejestr konta)
  function forRepo(accountId, repo) {
    const s = db.prepare('SELECT registry_id, image FROM repo_settings WHERE account_id = ? AND repo = ?').get(accountId, repo);
    let reg = s?.registry_id ? row(s.registry_id) : null;
    if (!reg) reg = db.prepare('SELECT * FROM registries WHERE account_id = ? ORDER BY id LIMIT 1').get(accountId) || null;
    const image = normalizeImage(s?.image) || defaultImage(repo);
    return {
      registry: reg,
      image,
      full: reg ? `${reg.host}/${image}` : null,
      custom: { registry: !!s?.registry_id, image: !!s?.image },
    };
  }

  // Rejestry, które mają dane logowania (do wysłania na serwery Cloudron)
  const withCredentials = () => db.prepare('SELECT * FROM registries ORDER BY name').all()
    .map((r) => ({ reg: r, creds: credentials(r) }))
    .filter((x) => x.creds?.password);

  async function syncServer(server, t = EN, only = null) {
    const results = [];
    for (const { reg, creds } of withCredentials()) {
      if (only && reg.id !== only) continue;
      try {
        const { action } = await syncRegistry(
          fetchFn,
          { address: server.address, token: vault.decrypt(server.token_enc) },
          { host: reg.host, username: creds.username, password: creds.password },
        );
        results.push({ server: server.name, registry: reg.host, ok: true, action });
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        results.push({ server: server.name, registry: reg.host, ok: false, message: errorText(t, e) });
      }
    }
    return results;
  }

  // Wszystkie rejestry (albo jeden: only = id) na wszystkie serwery
  async function syncAll(t = EN, only = null) {
    const servers = db.prepare('SELECT id, name, address, token_enc FROM servers ORDER BY name').all();
    const results = [];
    for (const s of servers) results.push(...await syncServer(s, t, only));
    return results;
  }

  return { get, list, client, credentials, forRepo, syncServer, syncAll, hasAny: () => withCredentials().length > 0 };
}

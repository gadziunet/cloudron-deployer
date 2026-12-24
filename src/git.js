import { UserError } from './integrations.js';

// Dostawcy Git. Każdy dostawca daje ten sam zestaw funkcji:
//   verify() -> { login }, listRepos(), listTagNames(repo), getFile(repo, path, ref)
// repo = ścieżka "właściciel/nazwa" (GitLab: także "grupa/podgrupa/nazwa").

const TTL_MS = 30_000;
const TIMEOUT_MS = 15_000;
const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

const hostOf = (url) => new URL(url).host;

export const PROVIDERS = {
  github: { defaultUrl: 'https://github.com', registryHost: () => 'ghcr.io', maxDepth: 2 },
  // Gitea i Forgejo: rejestr obrazów pod adresem samego serwera (host/właściciel/obraz)
  gitea: { defaultUrl: null, registryHost: hostOf, maxDepth: 2 },
  forgejo: { defaultUrl: null, registryHost: hostOf, maxDepth: 2 },
};

// Sprawdza ścieżkę repozytorium (zwraca ją albo rzuca błąd)
export function checkRepoPath(repo, maxDepth = 2) {
  const parts = String(repo || '').split('/');
  if (parts.length < 2 || parts.length > maxDepth || parts.some((p) => !SEGMENT.test(p) || p === '.' || p === '..')) {
    throw new UserError('errors.bad_repo');
  }
  return parts.join('/');
}

// Adres serwisu: https://github.com albo własny serwer (np. https://git.example.com)
export function normalizeUrl(input, fallback) {
  const raw = String(input || fallback || '').trim().replace(/\/+$/, '');
  if (!raw) throw new UserError('errors.give_url');
  let url;
  try { url = new URL(raw); } catch { throw new UserError('errors.bad_url'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new UserError('errors.bad_url');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

// Wspólne zapytania GET do API dostawcy: cache JSON na 30 s i błędy przetłumaczone na UserError
function makeApi({ url, api, headers, rawAccept, fetchFn }) {
  const cache = new Map();
  return async function get(path, { raw = false } = {}) {
    if (!raw) {
      const hit = cache.get(path);
      if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
    }
    let res;
    try {
      res = await fetchFn(`${api}${path}`, {
        headers: { ...headers, Accept: raw ? rawAccept : 'application/json', 'User-Agent': 'cloudron-deployer' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new UserError('errors.git_unreachable', 502, { url });
    }
    if (res.status === 401) throw new UserError('errors.git_token_rejected', 400, { url });
    if (res.status === 404) throw new UserError('errors.git_not_found', 404);
    if (res.status === 403 || res.status === 429) throw new UserError('errors.git_limited', 502);
    if (!res.ok) throw new UserError('errors.git_status', 502, { status: res.status });
    if (raw) return res.text();
    const data = await res.json();
    cache.set(path, { at: Date.now(), data });
    return data;
  };
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

const githubApi = (url) => (url === 'https://github.com' ? 'https://api.github.com' : `${url}/api/v3`);

function makeGithubClient({ url, token, fetchFn }) {
  const get = makeApi({
    url, api: githubApi(url), fetchFn,
    headers: { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    rawAccept: 'application/vnd.github.raw+json',
  });

  const split = (repo) => checkRepoPath(repo, 2).split('/').map(encodeURIComponent).join('/');

  return {
    async verify() {
      const data = await get('/user');
      return { login: String(data.login || '') };
    },

    async listRepos() {
      const all = [];
      for (let page = 1; page <= 5; page++) {
        const chunk = await get(`/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,organization_member`);
        all.push(...chunk);
        if (chunk.length < 100) break;
      }
      return all.filter((r) => !r.archived).map((r) => ({
        full_name: r.full_name,
        description: r.description || '',
        private: !!r.private,
        pushed_at: r.pushed_at,
      }));
    },

    async listTagNames(repo) {
      const data = await get(`/repos/${split(repo)}/tags?per_page=100`);
      return data.map((t) => t.name);
    },

    // Data tagu git (data commita, na który wskazuje), ISO albo null
    async tagDate(repo, tag) {
      const data = await get(`/repos/${split(repo)}/commits/${encodeURIComponent(tag)}`);
      return data?.commit?.committer?.date || data?.commit?.author?.date || null;
    },

    // Plik z repozytorium (tekst). ref pusty = domyślna gałąź
    async getFile(repo, filePath, ref) {
      const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      return get(`/repos/${split(repo)}/contents/${encodePath(filePath)}${query}`, { raw: true });
    },
  };
}

// Gitea i Forgejo mają to samo API (/api/v1). Token w nagłówku "Authorization: token ...".
const PAGE = 50; // domyślny limit wyników na stronę w Gitea/Forgejo

function makeGiteaClient({ url, token, fetchFn }) {
  const get = makeApi({
    url, api: `${url}/api/v1`, fetchFn,
    headers: { Authorization: `token ${token}` },
    rawAccept: '*/*',
  });
  const split = (repo) => encodePath(checkRepoPath(repo, 2));

  return {
    async verify() {
      const data = await get('/user');
      return { login: String(data.login || data.username || '') };
    },

    async listRepos() {
      const all = [];
      for (let page = 1; page <= 20; page++) {
        const chunk = await get(`/user/repos?limit=${PAGE}&page=${page}`);
        all.push(...chunk);
        if (chunk.length < PAGE) break;
      }
      return all.filter((r) => !r.archived).map((r) => ({
        full_name: r.full_name,
        description: r.description || '',
        private: !!r.private,
        pushed_at: r.updated_at,
      }));
    },

    async listTagNames(repo) {
      const names = [];
      for (let page = 1; page <= 4; page++) {
        const chunk = await get(`/repos/${split(repo)}/tags?limit=${PAGE}&page=${page}`);
        names.push(...chunk.map((t) => t.name));
        if (chunk.length < PAGE) break;
      }
      return names;
    },

    async tagDate(repo, tag) {
      const data = await get(`/repos/${split(repo)}/tags/${encodeURIComponent(tag)}`);
      return data?.commit?.created || null;
    },

    async getFile(repo, filePath, ref) {
      const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      return get(`/repos/${split(repo)}/raw/${encodePath(filePath)}${query}`, { raw: true });
    },
  };
}

const CLIENTS = { github: makeGithubClient, gitea: makeGiteaClient, forgejo: makeGiteaClient };

export function makeGitClient({ provider, url, token, fetchFn }) {
  const make = CLIENTS[provider];
  if (!make) throw new UserError('errors.bad_provider');
  return make({ url, token, fetchFn });
}

// Konta Git z bazy: klient na konto (z krótkim cache), odczyt i lista kont
export function makeGitAccounts({ db, vault, fetchFn }) {
  const clients = new Map();

  function get(id) {
    const row = db.prepare('SELECT * FROM git_accounts WHERE id = ?').get(Number(id));
    if (!row) throw new UserError('errors.no_such_account', 404);
    return row;
  }

  function client(id) {
    const account = get(id);
    const key = `${account.id}:${account.token_enc}:${account.url}`;
    const hit = clients.get(account.id);
    if (hit && hit.key === key) return { account, git: hit.git };
    const git = makeGitClient({ provider: account.provider, url: account.url, token: vault.decrypt(account.token_enc), fetchFn });
    clients.set(account.id, { key, git });
    return { account, git };
  }

  const list = () => db.prepare('SELECT id, provider, name, url, login, expires FROM git_accounts ORDER BY name').all();
  const maxDepth = (account) => PROVIDERS[account.provider]?.maxDepth ?? 2;

  return { get, client, list, maxDepth, forget: (id) => clients.delete(Number(id)) };
}

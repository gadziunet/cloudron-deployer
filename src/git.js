import { UserError } from './integrations.js';

// Dostawcy Git. Każdy dostawca daje ten sam zestaw funkcji:
//   verify() -> { login }, listRepos(), listTagNames(repo), getFile(repo, path, ref)
// repo = ścieżka "właściciel/nazwa" (GitLab: także "grupa/podgrupa/nazwa").

const TTL_MS = 30_000;
const TIMEOUT_MS = 15_000;
const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

export const PROVIDERS = {
  github: { defaultUrl: 'https://github.com', registryHost: () => 'ghcr.io', maxDepth: 2 },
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
  let url;
  try { url = new URL(raw); } catch { throw new UserError('errors.bad_url'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new UserError('errors.bad_url');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

const githubApi = (url) => (url === 'https://github.com' ? 'https://api.github.com' : `${url}/api/v3`);

function makeGithubClient({ url, token, fetchFn }) {
  const api = githubApi(url);
  const cache = new Map();

  async function get(path, { raw = false } = {}) {
    if (!raw) {
      const hit = cache.get(path);
      if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
    }
    let res;
    try {
      res = await fetchFn(`${api}${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
          'User-Agent': 'cloudron-deployer',
        },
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
  }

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

    // Plik z repozytorium (tekst). ref pusty = domyślna gałąź
    async getFile(repo, filePath, ref) {
      const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
      const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      return get(`/repos/${split(repo)}/contents/${encodedPath}${query}`, { raw: true });
    },
  };
}

const CLIENTS = { github: makeGithubClient };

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

// Klient rejestru obrazów zgodnego z Docker Registry v2 (ghcr.io, GitLab, Gitea/Forgejo,
// Docker Registry na Cloudronie, Harbor...). Logowanie: Basic albo token Bearer
// według nagłówka WWW-Authenticate z odpowiedzi 401.
const TIMEOUT_MS = 15_000;
const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
].join(', ');

// Rejestry, dla których adres tokenu jest znany z góry (oszczędza jedno zapytanie)
const KNOWN_REALMS = { 'ghcr.io': { realm: 'https://ghcr.io/token', service: 'ghcr.io' } };

export function parseChallenge(header) {
  const m = /^\s*(Bearer|Basic)\s*(.*)$/i.exec(String(header || ''));
  if (!m) return null;
  const params = {};
  for (const [, k, v] of m[2].matchAll(/(\w+)="([^"]*)"/g)) params[k.toLowerCase()] = v;
  return { scheme: m[1].toLowerCase(), ...params };
}

// Nazwa hosta rejestru: "ghcr.io", "registry.example.com:5000" (bez https:// i ścieżki)
export function normalizeHost(input) {
  const h = String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(h) ? h : null;
}

// Ścieżka obrazu w rejestrze: "właściciel/nazwa" (małe litery, bez hosta i tagu)
export function normalizeImage(input) {
  const v = String(input || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*){0,5}$/.test(v) ? v : null;
}

export function makeRegistryClient({ host, username, password, fetchFn }) {
  const tokens = new Map(); // scope -> bearer
  const basic = password ? `Basic ${Buffer.from(`${username || 'token'}:${password}`).toString('base64')}` : null;
  let challenge = KNOWN_REALMS[host] ? { scheme: 'bearer', ...KNOWN_REALMS[host] } : null;

  async function bearer(scope) {
    if (tokens.has(scope)) return tokens.get(scope);
    const url = new URL(challenge.realm);
    if (challenge.service) url.searchParams.set('service', challenge.service);
    if (scope) url.searchParams.set('scope', scope);
    const res = await fetchFn(url.href, {
      headers: basic ? { Authorization: basic } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    const token = data.token || data.access_token || null;
    if (token) tokens.set(scope, token);
    return token;
  }

  async function authHeader(scope) {
    if (!challenge) return null;
    if (challenge.scheme === 'basic') return basic;
    const token = await bearer(scope);
    return token ? `Bearer ${token}` : null;
  }

  // Zapytanie z logowaniem; przy pierwszym 401 odczytuje sposób logowania i ponawia
  async function request(path, { method = 'GET', accept, scope } = {}) {
    const url = `https://${host}${path}`;
    const send = async () => {
      const headers = {};
      const auth = await authHeader(scope);
      if (auth) headers.Authorization = auth;
      if (accept) headers.Accept = accept;
      return fetchFn(url, { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    };
    let res = await send();
    if (res.status === 401) {
      const next = parseChallenge(res.headers?.get?.('www-authenticate'));
      if (next && (next.scheme === 'basic' || next.realm) && JSON.stringify(next) !== JSON.stringify(challenge)) {
        challenge = next;
        tokens.clear();
        res = await send();
      }
    }
    return res;
  }

  const pull = (image) => `repository:${image}:pull`;

  return {
    // Czy dane logowania działają? 'ok' | 'denied' | 'unreachable'
    async check() {
      try {
        const res = await request('/v2/', { scope: '' });
        if (res.ok) return 'ok';
        return res.status === 401 || res.status === 403 ? 'denied' : 'unreachable';
      } catch {
        return 'unreachable';
      }
    },

    // Tagi obrazu. status: 'ok' | 'unavailable'
    async listTags(image) {
      try {
        const res = await request(`/v2/${image}/tags/list?n=1000`, { scope: pull(image) });
        if (res.status === 404) return { tags: [], status: 'ok' }; // brak obrazu = brak tagów
        if (!res.ok) return { tags: [], status: 'unavailable' };
        const data = await res.json();
        return { tags: Array.isArray(data.tags) ? data.tags : [], status: 'ok' };
      } catch {
        return { tags: [], status: 'unavailable' };
      }
    },

    // Czy obraz:tag istnieje? 'yes' | 'no' | 'unknown'
    async hasTag(image, tag) {
      try {
        const res = await request(`/v2/${image}/manifests/${encodeURIComponent(tag)}`, {
          method: 'HEAD', accept: MANIFEST_TYPES, scope: pull(image),
        });
        if (res.status === 200) return 'yes';
        if (res.status === 404) return 'no';
        return 'unknown';
      } catch {
        return 'unknown';
      }
    },
  };
}

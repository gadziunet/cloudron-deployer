// Wspólne dane do testów: konfiguracja i atrapa dostawcy OIDC
export const TEST_URL = 'https://deployer.example.com';

export function testConfig(dataDir, extra = {}) {
  return {
    authMode: 'oidc', port: 0, dataDir, appSecret: 'test-secret-1234567890', publicUrl: TEST_URL,
    sessionMinutes: 5, secureCookie: false, defaultLanguage: 'pl',
    oidc: { allowedEmails: [], allowedGroups: [] },
    ...extra,
  };
}

// Atrapa OIDC: "strona dostawcy" od razu zwraca kod; kod "bad" = błąd wymiany,
// kod "user:<sub>" = logowanie jako inny użytkownik.
export function fakeOidc(claims = { sub: 'u-1', name: 'Admin', email: 'admin@example.com' }) {
  const finished = [];
  return {
    providerName: 'Testowy IdP',
    finished,
    async start() {
      const state = `st-${Math.random().toString(36).slice(2)}`;
      return { url: `https://idp.example.com/authorize?state=${state}`, state, nonce: 'n-1', verifier: 'v-1' };
    },
    async finish(currentUrl, checks) {
      const url = new URL(currentUrl);
      finished.push({ url: currentUrl, checks });
      const code = url.searchParams.get('code');
      if (code === 'bad' || url.searchParams.get('state') !== checks.state) throw new Error('invalid_grant');
      if (code?.startsWith('user:')) return { ...claims, sub: code.slice(5), email: `${code.slice(5)}@example.com` };
      return { ...claims };
    },
  };
}

const cookiePair = (res, name) => (res.headers.getSetCookie?.() || [])
  .map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`));

// Pełne logowanie przez atrapę: zwraca { res, cookie } (cookie = "wdr_sid=..." albo undefined)
export async function oidcLogin(base, { code = 'ok', tamperState = false } = {}) {
  const start = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const loginCookie = cookiePair(start, 'wdr_oidc');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const qs = new URLSearchParams({ code, state: tamperState ? `${state}x` : state });
  const res = await fetch(`${base}/auth/callback?${qs}`, { redirect: 'manual', headers: { cookie: loginCookie || '' } });
  const sid = cookiePair(res, 'wdr_sid');
  return { res, cookie: sid && sid !== 'wdr_sid=' ? sid : undefined };
}

import crypto from 'node:crypto';
import { randomToken, sha256, hashPassword, verifyPassword } from './crypto.js';
import { isAllowed } from './oidc.js';

const COOKIE = 'wdr_sid';
const LOGIN_COOKIE = 'wdr_oidc';
const LOGIN_TTL_MS = 10 * 60 * 1000;
// Konto lokalne (tryb logowania hasłem) ma stały identyfikator
const LOCAL_SUB = 'local';
export const MIN_PASSWORD = 10;

// Tryb hasła: przy pierwszym starcie zakłada jedno konto z ADMIN_USERNAME i ADMIN_PASSWORD.
// Puste hasło = wygenerowane i wypisane w logach. Gdy konto już jest, nic nie zmienia.
export function ensureLocalAdmin(db, admin, log = console) {
  if (db.prepare('SELECT id FROM users WHERE sub = ?').get(LOCAL_SUB)) return false;
  let password = admin.password;
  if (!password) {
    password = crypto.randomBytes(12).toString('base64url');
    log.warn(`ADMIN_PASSWORD is empty. Generated password for "${admin.username}": ${password}`);
  } else if (password.length < MIN_PASSWORD) {
    log.warn(`ADMIN_PASSWORD is shorter than ${MIN_PASSWORD} characters - change it in Settings.`);
  }
  db.prepare("INSERT INTO users(sub, name, password_hash) VALUES (?, ?, ?)")
    .run(LOCAL_SUB, admin.username, hashPassword(password));
  log.info(`Created account "${admin.username}".`);
  return true;
}

// Nowe hasło konta lokalnego (zmiana w ustawieniach i reset z wiersza poleceń). Wylogowuje wszystkie sesje.
export function setLocalPassword(db, password) {
  const user = db.prepare('SELECT id FROM users WHERE sub = ?').get(LOCAL_SUB);
  if (!user) return false;
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  return true;
}

// Limit prób logowania hasłem: 5 błędnych na 15 minut z jednego adresu
function makeLimiter(max = 5, windowMs = 15 * 60 * 1000) {
  const hits = new Map();
  return {
    blocked(ip) {
      const e = hits.get(ip);
      if (!e) return false;
      if (Date.now() - e.first > windowMs) { hits.delete(ip); return false; }
      return e.count >= max;
    },
    fail(ip) {
      const e = hits.get(ip);
      if (!e || Date.now() - e.first > windowMs) hits.set(ip, { count: 1, first: Date.now() });
      else e.count++;
    },
    reset(ip) { hits.delete(ip); },
  };
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function makeAuth(db, config, oidc, log = console) {
  const ttlMs = config.sessionMinutes * 60 * 1000;
  const limiter = makeLimiter();
  // Hash do porównania, gdy login jest błędny - czas odpowiedzi nie zdradza, czy login istnieje
  const dummyHash = hashPassword(randomToken());

  // SameSite=Lax: ciasteczko musi przyjść po powrocie ze strony dostawcy OIDC.
  // Przed CSRF chroni osobno nagłówek X-Requested-With (requireCsrfHeader).
  function cookie(name, value, maxAgeSec, cookiePath = '/') {
    const flags = ['HttpOnly', 'SameSite=Lax', `Path=${cookiePath}`, `Max-Age=${maxAgeSec}`];
    if (config.secureCookie) flags.push('Secure');
    return `${name}=${value}; ${flags.join('; ')}`;
  }

  function sessionFrom(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const row = db.prepare(
      'SELECT s.token_hash, s.expires_at, u.id AS user_id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
    ).get(sha256(token));
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
      return null;
    }
    // przedłużanie sesji przy aktywności
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() + ttlMs, row.token_hash);
    return row;
  }

  // Middleware: wszystko pod /api wymaga sesji
  function requireSession(req, res, next) {
    const s = sessionFrom(req);
    if (!s) return res.status(401).json({ error: req.t('errors.login_required'), code: 'errors.login_required' });
    req.user = { id: s.user_id, name: s.name, email: s.email };
    next();
  }

  // Ochrona CSRF: zapytania zmieniające dane muszą mieć nagłówek własny
  // (przeglądarka nie dołączy go sama w zapytaniu z innej strony)
  function requireCsrfHeader(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.headers['x-requested-with'] !== 'wdrazacz') {
      return res.status(403).json({ error: req.t('errors.bad_request'), code: 'errors.bad_request' });
    }
    next();
  }

  const fail = (res, code) => {
    res.append('Set-Cookie', cookie(LOGIN_COOKIE, '', 0, '/auth'));
    res.redirect(302, `/?error=${code}`);
  };

  // GET /auth/login - przekierowanie do dostawcy OIDC
  async function loginStart(req, res) {
    let start;
    try {
      start = await oidc.start();
    } catch (e) {
      log.warn(`OIDC: cannot reach the provider: ${e.message}`);
      return res.redirect(302, '/?error=provider');
    }
    db.prepare('DELETE FROM oidc_logins WHERE expires_at < ?').run(Date.now());
    db.prepare('INSERT INTO oidc_logins(state_hash, nonce, verifier, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(start.state), start.nonce, start.verifier, Date.now() + LOGIN_TTL_MS);
    res.append('Set-Cookie', cookie(LOGIN_COOKIE, start.state, LOGIN_TTL_MS / 1000, '/auth'));
    res.redirect(302, start.url);
  }

  // GET /auth/callback - powrót od dostawcy OIDC
  async function loginCallback(req, res) {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const cookieState = parseCookies(req.headers.cookie)[LOGIN_COOKIE] || '';
    if (!state || state !== cookieState) return fail(res, 'state');
    const pending = db.prepare('SELECT nonce, verifier, expires_at FROM oidc_logins WHERE state_hash = ?').get(sha256(state));
    db.prepare('DELETE FROM oidc_logins WHERE state_hash = ?').run(sha256(state));
    if (!pending || pending.expires_at < Date.now()) return fail(res, 'state');
    if (req.query.error) return fail(res, 'denied');

    let claims;
    try {
      claims = await oidc.finish(config.publicUrl + req.originalUrl, { verifier: pending.verifier, state, nonce: pending.nonce });
    } catch (e) {
      log.warn(`OIDC: login failed: ${e.message}`);
      return fail(res, 'provider');
    }
    if (!claims?.sub) return fail(res, 'provider');
    if (!isAllowed(claims, config.oidc || {})) {
      log.warn(`OIDC: access denied for ${claims.email || claims.sub}`);
      return fail(res, 'forbidden');
    }

    const name = String(claims.name || claims.preferred_username || claims.email || claims.sub).slice(0, 200);
    const email = typeof claims.email === 'string' ? claims.email.slice(0, 200) : null;
    db.prepare(`INSERT INTO users(sub, name, email, last_login_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(sub) DO UPDATE SET name = excluded.name, email = excluded.email, last_login_at = excluded.last_login_at`)
      .run(String(claims.sub), name, email);
    const user = db.prepare('SELECT id FROM users WHERE sub = ?').get(String(claims.sub));

    res.append('Set-Cookie', cookie(LOGIN_COOKIE, '', 0, '/auth'));
    startSession(res, user.id);
    res.redirect(302, '/');
  }

  function startSession(res, userId) {
    const token = randomToken();
    db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), userId, Date.now() + ttlMs);
    res.append('Set-Cookie', cookie(COOKIE, token, Math.floor(ttlMs / 1000)));
  }

  // POST /auth/password - logowanie loginem i hasłem (tryb poza Cloudronem)
  function passwordLogin(req, res) {
    const ip = req.ip || req.socket.remoteAddress || '';
    if (limiter.blocked(ip)) {
      return res.status(429).json({ error: req.t('errors.too_many_attempts'), code: 'errors.too_many_attempts' });
    }
    const { username, password } = req.body || {};
    const user = typeof username === 'string' && typeof password === 'string'
      ? db.prepare('SELECT id, password_hash FROM users WHERE sub = ? AND name = ?').get(LOCAL_SUB, username)
      : null;
    const ok = verifyPassword(String(password ?? ''), user?.password_hash || dummyHash) && !!user;
    if (!ok) {
      limiter.fail(ip);
      log.warn(`Failed login for "${String(username ?? '').slice(0, 64)}" from ${ip}`);
      return res.status(401).json({ error: req.t('errors.bad_credentials'), code: 'errors.bad_credentials' });
    }
    limiter.reset(ip);
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    startSession(res, user.id);
    res.json({ ok: true });
  }

  // POST /api/password - zmiana hasła (wymaga obecnego hasła), potem trzeba zalogować się ponownie
  function changePassword(req, res) {
    const { current, next } = req.body || {};
    if (typeof current !== 'string' || typeof next !== 'string') {
      return res.status(400).json({ error: req.t('errors.bad_request'), code: 'errors.bad_request' });
    }
    if (next.length < MIN_PASSWORD) {
      return res.status(400).json({ error: req.t('errors.password_short', { min: MIN_PASSWORD }), code: 'errors.password_short' });
    }
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ? AND sub = ?').get(req.user.id, LOCAL_SUB);
    if (!user || !verifyPassword(current, user.password_hash)) {
      return res.status(400).json({ error: req.t('errors.bad_current_password'), code: 'errors.bad_current_password' });
    }
    setLocalPassword(db, next);
    res.append('Set-Cookie', cookie(COOKIE, '', 0));
    res.json({ ok: true });
  }

  function logout(req, res) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    res.append('Set-Cookie', cookie(COOKIE, '', 0));
    res.json({ ok: true });
  }

  return { requireSession, requireCsrfHeader, loginStart, loginCallback, passwordLogin, changePassword, logout, sessionFrom };
}

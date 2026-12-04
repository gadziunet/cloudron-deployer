import fs from 'node:fs';

// Tłumaczenia: te same pliki co w przeglądarce (public/locales/*.json)
export const LANGS = ['en', 'pl', 'de'];
const dicts = Object.fromEntries(LANGS.map((l) => [
  l, JSON.parse(fs.readFileSync(new URL(`../public/locales/${l}.json`, import.meta.url), 'utf8')),
]));

export function translate(lang, key, params = {}) {
  const text = dicts[lang]?.[key] ?? dicts.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

export const isLang = (v) => LANGS.includes(v);

// Język z nagłówka Accept-Language (np. "de-DE,de;q=0.9,en;q=0.8")
export function fromAcceptLanguage(header = '') {
  const prefs = String(header).split(',')
    .map((part) => {
      const [tag, ...rest] = part.trim().split(';');
      const q = rest.find((r) => r.trim().startsWith('q='));
      return { lang: tag.trim().slice(0, 2).toLowerCase(), q: q ? Number(q.trim().slice(2)) : 1 };
    })
    .filter((p) => p.lang && p.q > 0)
    .sort((a, b) => b.q - a.q);
  return prefs.find((p) => isLang(p.lang))?.lang || null;
}

function cookieLang(header = '') {
  const m = /(?:^|;\s*)lang=([a-z]{2})/.exec(header);
  return m && isLang(m[1]) ? m[1] : null;
}

// Middleware: req.lang i req.t. Gdy brak ciasteczka "lang", ustawia je, żeby przeglądarka
// używała tego samego języka co serwer.
export function i18nMiddleware(defaultLang = 'en') {
  const fallback = isLang(defaultLang) ? defaultLang : 'en';
  return (req, res, next) => {
    const fromCookie = cookieLang(req.headers.cookie);
    req.lang = fromCookie || fromAcceptLanguage(req.headers['accept-language']) || fallback;
    req.t = (key, params) => translate(req.lang, key, params);
    if (!fromCookie && req.method === 'GET' && !req.path.startsWith('/api/')) {
      res.append('Set-Cookie', `lang=${req.lang}; Path=/; Max-Age=31536000; SameSite=Lax`);
    }
    next();
  };
}

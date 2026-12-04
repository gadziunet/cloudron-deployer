// Tłumaczenia w przeglądarce. Język: ciasteczko "lang" (ustawia je serwer albo przełącznik),
// potem język przeglądarki, na końcu angielski.
export const LANGS = { en: 'English', pl: 'Polski', de: 'Deutsch' };

function detect() {
  const m = /(?:^|;\s*)lang=([a-z]{2})/.exec(document.cookie);
  if (m && LANGS[m[1]]) return m[1];
  for (const l of navigator.languages || [navigator.language || '']) {
    const short = String(l).slice(0, 2).toLowerCase();
    if (LANGS[short]) return short;
  }
  return 'en';
}

export const lang = detect();
const dict = await fetch(`/locales/${lang}.json`).then((r) => r.json()).catch(() => ({}));

export function t(key, params = {}) {
  const text = dict[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

// Teksty w HTML: data-i18n (treść), data-i18n-placeholder, data-i18n-title
export function applyI18n(root = document) {
  document.documentElement.lang = lang;
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of root.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of root.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
}

export function setLang(value) {
  if (!LANGS[value]) return;
  document.cookie = `lang=${value}; Path=/; Max-Age=31536000; SameSite=Lax`;
  location.reload();
}

// Lista wyboru języka
export function langSelect() {
  const select = document.createElement('select');
  select.className = 'lang';
  select.title = t('nav.language');
  select.setAttribute('aria-label', t('nav.language'));
  for (const [code, name] of Object.entries(LANGS)) select.append(new Option(name, code, false, code === lang));
  select.addEventListener('change', () => setLang(select.value));
  return select;
}

// Daty w formacie wybranego języka
export const fmtDate = (ymd) => (ymd ? new Date(`${ymd}T00:00:00`).toLocaleDateString(lang) : '');
// Czas z bazy (UTC, "YYYY-MM-DD HH:MM:SS") w czasie lokalnym
export const fmtDateTime = (sql) => (sql ? new Date(`${sql.replace(' ', 'T')}Z`).toLocaleString(lang) : '');

applyI18n();

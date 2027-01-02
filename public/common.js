import { t, langSelect, fmtDate } from './i18n.js';

export { t };
const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' };

export async function api(path, options = {}) {
  const res = await fetch(path, { headers, ...options });
  if (res.status === 401) { location.href = '/'; throw new Error('401'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t('common.error_status', { status: res.status }));
  return data;
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  for (const c of children) node.append(c);
  return node;
}

const NAV = [['/', 'nav.repos'], ['/history.html', 'nav.history'], ['/settings.html', 'nav.settings']];

// Wspólny nagłówek: nazwa, menu (na telefonie rozwijane przyciskiem) i wylogowanie
export function initHeader() {
  const header = document.querySelector('header');
  if (!header) return;
  const here = location.pathname === '/index.html' ? '/' : location.pathname;
  const nav = el('nav', { class: 'nav', id: 'nav' },
    ...NAV.map(([href, key]) => el('a', { href, textContent: t(key), class: here === href ? 'active' : '' })),
    langSelect(),
    el('button', {
      class: 'secondary', id: 'logout', textContent: t('nav.logout'),
      onclick: async () => { await api('/api/logout', { method: 'POST' }); location.href = '/'; },
    }));
  const toggle = el('button', {
    class: 'menu-toggle', id: 'menu-toggle', textContent: '☰', title: t('nav.menu'),
    onclick: () => {
      const open = nav.classList.toggle('open');
      toggle.textContent = open ? '✕' : '☰';
    },
  });
  const version = el('span', { class: 'version', title: t('nav.version') });
  header.replaceChildren(el('span', { class: 'brand-box' }, el('a', { class: 'brand', href: '/' }, el('img', { src: '/logo.svg', width: 30, height: 30, alt: '' }), 'Cloudron Deployer'), version), toggle, nav);
  // wersja aplikacji w rogu nagłówka
  api('/api/me').then((me) => { if (me.version) version.textContent = `v${me.version}`; }).catch(() => {});
}

// Tekst i kolor dla daty ważności tokenu (YYYY-MM-DD lub null)
export function expiryInfo(date) {
  if (!date) return { text: t('expiry.none'), cls: 'muted' };
  const days = Math.ceil((new Date(`${date}T23:59:59`) - new Date()) / 86_400_000);
  if (days < 0) return { text: t('expiry.expired', { date: fmtDate(date) }), cls: 'err-text' };
  const text = t('expiry.valid', { date: fmtDate(date), days });
  return { text, cls: days <= 14 ? 'warn-text' : 'ok-text' };
}

export function dateInput(value, onchange) {
  const input = el('input', { type: 'date', value: value || '', title: t('expiry.title') });
  input.className = 'date';
  input.addEventListener('change', () => onchange(input.value));
  return input;
}

const STATUS_CLS = { running: 'warn-text', success: 'ok-text', failed: 'err-text', interrupted: 'err-text' };
export const statusInfo = (status) => ({ text: STATUS_CLS[status] ? t(`status.${status}`) : status, cls: STATUS_CLS[status] || '' });

// Alerty o wygasających tokenach (strona główna i strona repozytorium)
export async function showAlerts(box) {
  box.textContent = '';
  for (const a of await api('/api/alerts')) {
    box.append(el('div', { class: 'alert', role: 'alert' }, `⚠ ${a.message}`,
      el('a', { href: '/settings.html', textContent: t('common.change_in_settings') })));
  }
}

// Odpytuje wdrożenie co 1,5 s, aż się skończy; wywołuje onUpdate przy każdej odpowiedzi
export async function followDeployment(id, onUpdate) {
  for (;;) {
    const d = await api(`/api/deployments/${id}`);
    onUpdate(d);
    if (d.status !== 'running') return d;
    await new Promise((r) => setTimeout(r, 1500));
  }
}


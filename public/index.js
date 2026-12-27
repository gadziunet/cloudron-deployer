import { api, el, initHeader, showAlerts, t } from './common.js';
import { lang } from './i18n.js';

initHeader();

let repos = [];
let errors = [];
const multi = () => new Set(repos.map((r) => r.account_id)).size > 1;

function render() {
  const box = document.getElementById('repos');
  box.className = 'repos';
  const q = document.getElementById('filter').value.trim().toLowerCase();
  box.textContent = '';
  for (const e of errors) {
    box.append(el('div', { class: 'error error-list', textContent: `${e.account_name}: ${e.error}` }));
  }
  // ukryte (wybór w Ustawieniach) tylko po zaznaczeniu "Pokaż ukryte"
  const hiddenCount = repos.filter((r) => r.hidden).length;
  document.getElementById('show-hidden-label').hidden = hiddenCount === 0;
  document.getElementById('show-hidden-text').textContent = t('index.show_hidden', { count: hiddenCount });
  const showHidden = document.getElementById('show-hidden').checked;
  const shown = repos.filter((r) => r.full_name.toLowerCase().includes(q) && (showHidden || !r.hidden));
  if (!shown.length) box.append(t('index.empty'));
  for (const r of shown) {
    const href = `/repo.html?account=${r.account_id}&name=${encodeURIComponent(r.full_name)}`;
    box.append(el('a', { class: r.hidden ? 'repo is-hidden' : 'repo', href },
      el('span', {}, el('strong', { class: 'repo-name', textContent: r.full_name }),
        el('small', { textContent: r.description }),
        latestLine(r),
        multi() ? el('small', { class: 'account', textContent: r.account_name }) : ''),
      el('span', { class: 'badge muted', textContent: t(r.private ? 'index.private' : 'index.public') })));
  }
}

// --- Najnowsza wersja i kiedy się pojawiła: wczytywane po kolei (po 4 naraz), zapamiętane do odświeżenia strony
const latest = new Map();
const queue = [];
let running = 0;
const keyOf = (r) => `${r.account_id}/${r.full_name}`;
const dateFmt = new Intl.DateTimeFormat(lang, {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function latestText(info) {
  if (!info) return t('common.loading');
  if (info.error || !info.tag) return t('index.no_version');
  return info.date
    ? t('index.latest', { tag: info.tag, date: dateFmt.format(new Date(info.date)) })
    : t('index.latest_no_date', { tag: info.tag });
}

// Tekst wersji i plakietka "Nowa wersja", gdy najnowsza jest nowsza od ostatnio wdrożonej (z historii)
function fillLatest(line, info) {
  line.textContent = latestText(info);
  if (info?.is_new) {
    line.append(el('span', { class: 'badge warn-text', textContent: t('index.new_version'), title: t('index.deployed', { tag: info.deployed }) }));
  }
}

function latestLine(r) {
  const key = keyOf(r);
  const line = el('small', { class: 'latest' });
  fillLatest(line, latest.get(key));
  line.dataset.key = key;
  if (!latest.has(key) && !queue.some((q) => keyOf(q) === key)) { queue.push(r); pump(); }
  return line;
}

function pump() {
  while (running < 4 && queue.length) {
    const r = queue.shift();
    running++;
    const q = new URLSearchParams({ account: String(r.account_id), repo: r.full_name });
    api(`/api/repo/latest?${q}`)
      .then((info) => latest.set(keyOf(r), info))
      .catch(() => latest.set(keyOf(r), { error: true }))
      .finally(() => {
        running--;
        for (const line of document.querySelectorAll('small.latest')) {
          if (line.dataset.key === keyOf(r)) fillLatest(line, latest.get(keyOf(r)));
        }
        pump();
      });
  }
}

async function loadRepos() {
  const box = document.getElementById('repos');
  try {
    ({ repos, errors } = await api('/api/repos'));
    render();
  } catch (e) {
    box.textContent = '';
    box.append(el('div', { class: 'error', textContent: e.message }),
      el('a', { href: '/settings.html', textContent: t('index.go_settings') }));
  }
}

document.getElementById('filter').addEventListener('input', render);
document.getElementById('show-hidden').addEventListener('change', render);
showAlerts(document.getElementById('alerts'));
loadRepos();

import { api, el, initHeader, showAlerts, t } from './common.js';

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
      el('span', {}, r.full_name,
        el('small', { textContent: r.description }),
        multi() ? el('small', { class: 'account', textContent: r.account_name }) : ''),
      el('span', { class: 'muted', textContent: t(r.private ? 'index.private' : 'index.public') })));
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

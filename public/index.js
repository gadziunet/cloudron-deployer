import { api, el, initHeader, showAlerts, t } from './common.js';

initHeader();

let repos = [];
function render() {
  const box = document.getElementById('repos');
  box.className = 'repos';
  const q = document.getElementById('filter').value.trim().toLowerCase();
  box.textContent = '';
  const shown = repos.filter((r) => r.full_name.toLowerCase().includes(q));
  if (!shown.length) box.textContent = t('index.empty');
  for (const r of shown) {
    box.append(el('a', { class: 'repo', href: `/repo.html?name=${encodeURIComponent(r.full_name)}` },
      el('span', {}, r.full_name, el('small', { textContent: r.description })),
      el('span', { class: 'muted', textContent: t(r.private ? 'index.private' : 'index.public') })));
  }
}

async function loadRepos() {
  const box = document.getElementById('repos');
  try {
    repos = await api('/api/repos');
    render();
  } catch (e) {
    box.textContent = '';
    box.append(el('div', { class: 'error', textContent: e.message }),
      el('a', { href: '/settings.html', textContent: t('index.go_settings') }));
  }
}

document.getElementById('filter').addEventListener('input', render);
showAlerts(document.getElementById('alerts'));
loadRepos();

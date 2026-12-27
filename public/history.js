import { api, el, initHeader, statusInfo, t } from './common.js';
import { fmtDateTime } from './i18n.js';

initHeader();

async function load() {
  const box = document.getElementById('list');
  const rows = await api('/api/deployments');
  box.textContent = '';
  if (!rows.length) box.textContent = t('history.empty');
  for (const d of rows) {
    const st = statusInfo(d.status);
    const log = el('pre', { class: 'log' });
    log.hidden = true;
    const kind = d.environment ? t(`kind_full.${d.environment}`) : '?';
    const head = el('div', { class: 'row clickable' },
      el('span', {}, `${d.repo}:${d.tag}${d.action === 'install' ? ` (${t('history.install')})` : ''}`,
        el('small', { textContent: `${kind} · ${d.server_name || '?'} · ${d.app_domain || '?'} · ${fmtDateTime(d.started_at)}` })),
      el('span', { class: `badge ${st.cls}`, textContent: st.text }));
    head.addEventListener('click', async () => {
      if (log.hidden) log.textContent = (await api(`/api/deployments/${d.id}`)).log || t('history.empty_log');
      log.hidden = !log.hidden;
    });
    box.append(head, log);
  }
}

load();

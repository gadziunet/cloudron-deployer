import { api, el, initHeader, statusInfo, followDeployment, showAlerts, t } from './common.js';
import { fmtDateTime } from './i18n.js';

initHeader();
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const name = params.get('name') || '';
const accountId = Number(params.get('account')) || null;
const query = new URLSearchParams({ account: String(accountId), repo: name }).toString();
const key = `${accountId}:${name}`;
const kindFull = (kind) => t(`kind_full.${kind}`);

let targets = {};   // { "<id serwera>": "domena" }
let servers = [];

const currentServer = () => servers.find((s) => String(s.id) === $('server').value);

function showServer() {
  const s = currentServer();
  if (!s) {
    $('server-hint').textContent = t('repo.no_servers');
    $('domain').value = '';
    return;
  }
  $('server-hint').textContent = `${s.address} · ${kindFull(s.kind)}`;
  const domain = targets[s.id] || '';
  $('domain').value = domain;
  $('domain-hint').textContent = domain
    ? t('repo.domain_remembered')
    : t('repo.domain_first');
}

// Zapamiętanie wybranego serwera w bazie aplikacji (działa na każdym urządzeniu i po restarcie)
async function saveServer(serverId) {
  if (!serverId) return;
  try {
    await api('/api/repo/server', { method: 'PUT', body: JSON.stringify({ account_id: accountId, repo: name, server_id: Number(serverId) }) });
    try { localStorage.removeItem(`server:${key}`); } catch { /* brak pamięci przeglądarki */ }
  } catch (e) { $('error').textContent = e.message; }
}

// Linia "Ostatnio wdrożono: serwer · domena · tag · data" z historii
function showLastDeploy(last) {
  $('last-deploy').textContent = last
    ? t('repo.last_deploy', { server: last.server_name || '?', domain: last.app_domain || '?', tag: last.tag, date: fmtDateTime(last.finished_at) })
    : t('repo.last_deploy_none');
}

async function saveDomain() {
  const s = currentServer();
  const value = $('domain').value.trim();
  if (!s || !value) return;
  try {
    const r = await api(`/api/repo/targets/${s.id}`, { method: 'PUT', body: JSON.stringify({ account_id: accountId, repo: name, app_domain: value }) });
    targets[s.id] = r.app_domain;
    $('domain').value = r.app_domain;
    $('domain-hint').textContent = t('repo.saved');
    $('error').textContent = '';
  } catch (e) { $('error').textContent = e.message; }
}

// Obraz: rejestr i ścieżka (domyślnie rejestr konta i "właściciel/nazwa")
let registries = [];
function showImage(info) {
  $('image-full').textContent = info.full || t('repo.no_registry');
  $('image-full').className = info.full ? '' : 'err-text';
  $('registry').value = info.custom.registry ? String(info.registry_id) : '';
  $('image').value = info.custom.image ? info.image : '';
  $('image').placeholder = info.default_image;
}

async function saveImage() {
  try {
    const info = await api('/api/repo/image', {
      method: 'PUT',
      body: JSON.stringify({ account_id: accountId, repo: name, registry_id: $('registry').value || null, image: $('image').value }),
    });
    showImage(info);
    $('error').textContent = '';
    loadTags();
  } catch (e) { $('error').textContent = e.message; }
}

async function loadTags() {
  $('tag').textContent = '';
  $('tag-hint').textContent = '';
  try {
    const { latest, tags, warning } = await api(`/api/repo/tags?${query}`);
    if (!tags.length) $('tag-hint').textContent = t('repo.no_tags');
    if (warning) $('tag-hint').textContent = warning;
    for (const tg of tags) {
      $('tag').append(el('option', {
        value: tg.name,
        textContent: [tg.name, tg.name === latest && t('repo.latest'), tg.prerelease && t('repo.prerelease'), !tg.image && t('repo.git_only')].filter(Boolean).join(' '),
      }));
    }
    if (latest) $('tag').value = latest;
  } catch (e) { $('error').textContent = e.message; }
}

async function init() {
  if (!name || !accountId) { $('error').textContent = t('repo.no_name'); return; }
  $('title').textContent = name;
  showAlerts($('alerts'));

  try {
    let info;
    [servers, info, registries] = await Promise.all([api('/api/servers'), api(`/api/repo?${query}`), api('/api/registries')]);
    targets = info.targets;
    $('account').textContent = info.account.name;
    $('registry').append(el('option', { value: '', textContent: t('repo.registry_default') }));
    for (const r of registries) $('registry').append(el('option', { value: String(r.id), textContent: `${r.name} (${r.host})` }));
    showImage(info.image);
    for (const s of servers) {
      $('server').append(el('option', { value: String(s.id), textContent: `${s.name} (${kindFull(s.kind)})` }));
    }
    // ostatnio wybrany serwer dla tego repozytorium: zapisany w bazie aplikacji,
    // a dla starszych instalacji jednorazowo przeniesiony z pamięci przeglądarki
    let saved = info.server_id ? String(info.server_id) : null;
    if (!saved) {
      try { saved = localStorage.getItem(`server:${key}`); } catch { /* brak pamięci przeglądarki */ }
      if (saved && servers.some((s) => String(s.id) === saved)) saveServer(saved);
    }
    if (saved && servers.some((s) => String(s.id) === saved)) $('server').value = saved;
    showLastDeploy(info.last_deploy);
    showServer();
  } catch (e) { $('error').textContent = e.message; return; }
  loadTags();
}

// Okienko dodatkowych domen (httpPorts w manifeście). Zwraca { ZMIENNA: domena } albo null po "Anuluj".
function askSecondary(ports, mainDomain) {
  const dialog = $('secondary-dialog');
  const fields = $('secondary-fields');
  fields.textContent = '';
  $('secondary-error').textContent = '';
  for (const p of ports) {
    const id = `secondary-${p.env}`;
    fields.append(
      el('label', { htmlFor: id, textContent: p.title }),
      el('input', { id, value: p.value, placeholder: 'api.example.com', autocomplete: 'off' }),
      el('p', { className: 'hint', textContent: p.description ? `${p.description} (${p.env})` : p.env }),
    );
  }
  return new Promise((resolve) => {
    const form = $('secondary-form');
    const onSubmit = (e) => {
      if (e.submitter?.value === 'cancel') { finish(null); return; }
      const out = {};
      const seen = new Set([mainDomain.toLowerCase()]);
      for (const p of ports) {
        const value = $(`secondary-${p.env}`).value.trim().toLowerCase();
        if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(value) || !value.includes('.')) {
          e.preventDefault();
          $('secondary-error').textContent = t('errors.secondary_bad', { env: p.env, domain: value });
          return;
        }
        if (seen.has(value)) {
          e.preventDefault();
          $('secondary-error').textContent = t('errors.secondary_duplicate', { domain: value });
          return;
        }
        seen.add(value);
        out[p.env] = value;
      }
      finish(out);
    };
    const onCancel = () => finish(null);
    function finish(result) {
      form.removeEventListener('submit', onSubmit);
      dialog.removeEventListener('cancel', onCancel);
      dialog.close();
      resolve(result);
    }
    form.addEventListener('submit', onSubmit);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
    fields.querySelector('input')?.focus();
  });
}

async function run(action) {
  $('error').textContent = '';
  const tag = $('tag').value;
  const s = currentServer();
  if (!tag) { $('error').textContent = t('repo.err_no_tag'); return; }
  if (!s) { $('error').textContent = t('repo.err_no_server'); return; }
  const domain = $('domain').value.trim();
  if (!domain) { $('error').textContent = t('repo.err_no_domain'); return; }
  let secondary;
  if (action === 'install') {
    if (!domain.includes('.')) { $('error').textContent = t('repo.err_full_domain'); return; }
    // dodatkowe domeny: okienko tylko, gdy manifest ich wymaga
    try {
      const q = new URLSearchParams({ account: String(accountId), repo: name, tag, server_id: String(s.id), domain });
      const { ports } = await api(`/api/repo/secondary?${q}`);
      if (ports.length) {
        secondary = await askSecondary(ports, domain);
        if (!secondary) return;
      }
    } catch (e) { $('error').textContent = e.message; return; }
    let question = t('repo.confirm_install', { repo: name, tag, server: s.name, domain });
    if (secondary) question += `\n${t('repo.confirm_secondary', { list: Object.values(secondary).join(', ') })}`;
    if (!confirm(question)) return;
  } else if (s.kind === 'produkcja' && !confirm(t('repo.confirm_prod', { repo: name, tag, server: s.name }))) {
    return;
  }
  $('deploy').disabled = true;
  $('install').disabled = true;
  try {
    if (domain !== targets[s.id]) await saveDomain();
    const { id } = await api('/api/deployments', { method: 'POST', body: JSON.stringify({ account_id: accountId, repo: name, tag, server_id: s.id, action, secondary_domains: secondary }) });
    $('run').hidden = false;
    await followDeployment(id, (d) => {
      const st = statusInfo(d.status);
      $('status').textContent = st.text;
      $('status').className = `badge ${st.cls}`;
      $('log').textContent = d.log;
      $('log').scrollTop = $('log').scrollHeight;
    });
  } catch (e) {
    $('error').textContent = e.message;
  } finally {
    $('deploy').disabled = false;
    $('install').disabled = false;
  }
}

$('deploy').addEventListener('click', () => run('update'));
$('install').addEventListener('click', () => run('install'));
$('server').addEventListener('change', () => {
  saveServer($('server').value);
  showServer();
});
$('domain').addEventListener('change', saveDomain);
$('registry').addEventListener('change', saveImage);
$('image').addEventListener('change', saveImage);
init();

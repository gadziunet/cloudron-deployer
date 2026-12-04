import { api, el, initHeader, expiryInfo, dateInput, t } from './common.js';

initHeader();
const $ = (id) => document.getElementById(id);

function say(box, text, ok = false) {
  box.className = ok ? 'ok' : 'error';
  box.textContent = text;
}

// Wynik synchronizacji rejestru ghcr.io: jedna linia na serwer
function showRegistry(results) {
  const box = $('sync-msg');
  box.textContent = '';
  for (const r of results || []) {
    const text = r.ok
      ? t(r.action === 'updated' ? 'settings.registry_updated' : 'settings.registry_added', { server: r.server })
      : t('settings.registry_error', { server: r.server, message: r.message });
    box.append(el('div', { class: r.ok ? 'ok-text' : 'err-text', textContent: text }));
  }
}

// --- GitHub
async function loadGithub() {
  const s = await api('/api/settings/github');
  const box = $('github-status');
  box.textContent = '';
  if (s.configured) {
    const info = expiryInfo(s.expires);
    const label = el('small', { class: info.cls, textContent: info.text });
    const userInput = el('input', { value: s.username || '', placeholder: s.login, title: t('settings.ghcr_user_title') });
    userInput.className = 'date';
    userInput.addEventListener('change', async () => {
      try {
        const r = await api('/api/settings/github', { method: 'PATCH', body: JSON.stringify({ username: userInput.value }) });
        showRegistry(r.registry);
      } catch (err) { say($('github-msg'), err.message); }
    });
    box.append(el('div', { class: 'row' },
      el('span', {}, t('settings.connected_as', { login: s.login }), label,
        el('small', { textContent: t('settings.ghcr_user_label') }), userInput,
        dateInput(s.expires, async (value) => {
          await api('/api/settings/github', { method: 'PATCH', body: JSON.stringify({ expires: value }) });
          loadGithub();
        })),
      el('button', {
        class: 'danger', textContent: t('common.delete'),
        onclick: async () => { await api('/api/settings/github', { method: 'DELETE' }); loadGithub(); },
      })));
  } else {
    box.textContent = t('settings.no_token');
  }
}

$('github-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/settings/github', { method: 'PUT', body: JSON.stringify({ token: $('github-token').value, expires: $('github-expires').value, username: $('github-username').value }) });
    $('github-token').value = '';
    $('github-expires').value = '';
    $('github-username').value = '';
    say($('github-msg'), t('settings.saved_account', { login: r.login }), true);
    showRegistry(r.registry);
    loadGithub();
  } catch (err) { say($('github-msg'), err.message); }
});

// --- Serwery i środowiska
async function loadServers() {
  const servers = await api('/api/servers');
  const box = $('servers');
  box.textContent = '';
  if (!servers.length) box.textContent = t('settings.no_servers');
  for (const s of servers) {
    const status = el('small', {}, s.address);
    const info = expiryInfo(s.expires);
    const expiry = el('small', { class: info.cls, textContent: t('settings.token_info', { info: info.text }) });
    const kind = el('select', { title: t('settings.server_kind') },
      el('option', { value: 'testowa', textContent: t('kind.testowa') }),
      el('option', { value: 'produkcja', textContent: t('kind.produkcja') }));
    kind.className = 'date';
    kind.value = s.kind;
    kind.addEventListener('change', async () => {
      await api(`/api/servers/${s.id}`, { method: 'PATCH', body: JSON.stringify({ kind: kind.value }) });
    });
    box.append(el('div', { class: 'row' },
      el('span', {}, s.name, status, expiry, kind,
        dateInput(s.expires, async (value) => {
          await api(`/api/servers/${s.id}`, { method: 'PATCH', body: JSON.stringify({ expires: value }) });
          loadAll();
        })),
      el('span', { class: 'actions' },
        el('button', {
          class: 'secondary', textContent: t('common.check'),
          onclick: async () => {
            status.textContent = t('settings.checking', { address: s.address });
            try { const r = await api(`/api/servers/${s.id}/check`, { method: 'POST' }); status.textContent = t('settings.check_ok', { address: s.address, user: r.username }); }
            catch (err) { status.textContent = `${s.address} - ${err.message}`; }
          },
        }),
        el('button', {
          class: 'danger', textContent: t('common.delete'),
          onclick: async () => {
            if (!confirm(t('settings.confirm_delete_server', { name: s.name }))) return;
            await api(`/api/servers/${s.id}`, { method: 'DELETE' });
            loadAll();
          },
        }))));
  }
  return servers;
}

async function loadAll() {
  await loadServers();
}

$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/servers', {
      method: 'POST',
      body: JSON.stringify({ name: $('server-name').value, address: $('server-address').value, token: $('server-token').value, expires: $('server-expires').value, kind: $('server-kind').value }),
    });
    e.target.reset();
    $('server-form').hidden = true;
    $('add-server').hidden = false;
    say($('sync-msg'), t('settings.server_added', { user: r.username }), true);
    if (r.registry) showRegistry([r.registry]);
    loadAll();
  } catch (err) { say($('server-msg'), err.message); }
});

$('add-server').addEventListener('click', () => {
  $('server-form').hidden = false;
  $('add-server').hidden = true;
  $('server-name').focus();
});
$('cancel-server').addEventListener('click', () => {
  $('server-form').reset();
  $('server-msg').textContent = '';
  $('server-form').hidden = true;
  $('add-server').hidden = false;
});

// --- Ręczna synchronizacja ghcr.io
$('sync-registry').addEventListener('click', async () => {
  $('sync-msg').textContent = t('settings.syncing');
  try {
    const r = await api('/api/registry/sync', { method: 'POST', body: JSON.stringify({}) });
    if (!r.registry.length) $('sync-msg').textContent = t('settings.sync_none');
    else showRegistry(r.registry);
  } catch (err) { $('sync-msg').textContent = err.message; }
});

loadGithub();
loadAll();

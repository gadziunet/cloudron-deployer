import { api, el, initHeader, expiryInfo, dateInput, t } from './common.js';

initHeader();
const $ = (id) => document.getElementById(id);
const json = (body) => JSON.stringify(body);

function say(box, text, ok = false) {
  box.className = ok ? 'ok' : 'error';
  box.textContent = text;
}

// Wynik synchronizacji rejestrów na serwery Cloudron: jedna linia na serwer i rejestr
function showSync(results) {
  const box = $('sync-msg');
  box.textContent = '';
  for (const r of results || []) {
    const text = r.ok
      ? t(r.action === 'updated' ? 'settings.registry_updated' : 'settings.registry_added', { server: r.server, registry: r.registry })
      : t('settings.registry_error', { server: r.server, registry: r.registry, message: r.message });
    box.append(el('div', { class: r.ok ? 'ok-text' : 'err-text', textContent: text }));
  }
}

// Wspólny wiersz listy: opis po lewej, przyciski po prawej
function checkButton(path, status, okText) {
  return el('button', {
    class: 'secondary', textContent: t('common.check'),
    onclick: async () => {
      status.textContent = t('settings.checking_short');
      try { status.textContent = okText(await api(path, { method: 'POST' })); status.className = 'ok-text'; }
      catch (err) { status.textContent = err.message; status.className = 'err-text'; }
    },
  });
}
function deleteButton(question, path) {
  return el('button', {
    class: 'danger', textContent: t('common.delete'),
    onclick: async () => {
      if (!confirm(question)) return;
      await api(path, { method: 'DELETE' });
      loadAll();
    },
  });
}

// --- Konta Git
const PROVIDER_INFO = {
  github: { name: 'GitHub', url: 'https://github.com', tokenHint: 'settings.token_hint_github' },
  forgejo: { name: 'Forgejo', url: null, tokenHint: 'settings.token_hint_gitea' },
  gitea: { name: 'Gitea', url: null, tokenHint: 'settings.token_hint_gitea' },
};
function providerChanged() {
  const info = PROVIDER_INFO[$('account-provider').value];
  $('account-url').placeholder = info.url || 'https://git.example.com';
  $('account-url').required = !info.url;
  $('account-url-hint').textContent = info.url
    ? t('settings.account_url_hint', { url: info.url })
    : t('settings.account_url_hint_required');
  $('account-token-hint').textContent = t(info.tokenHint);
}
$('account-provider').addEventListener('change', providerChanged);

async function loadAccounts() {
  const list = await api('/api/git-accounts');
  const box = $('accounts');
  box.textContent = '';
  if (!list.length) box.textContent = t('settings.no_accounts');
  for (const a of list) {
    const status = el('small', { textContent: `${PROVIDER_INFO[a.provider]?.name || a.provider} · ${a.url} · ${a.login}` });
    const info = expiryInfo(a.expires);
    const tokenInput = el('input', { type: 'password', autocomplete: 'off', placeholder: t('settings.new_token') });
    tokenInput.className = 'date';
    const tokenBox = el('span', { class: 'actions' }, tokenInput, el('button', {
      class: 'secondary', textContent: t('settings.save_token'),
      onclick: async () => {
        try {
          const r = await api(`/api/git-accounts/${a.id}`, { method: 'PATCH', body: json({ token: tokenInput.value }) });
          tokenInput.value = '';
          showSync(r.sync);
          loadAll();
        } catch (err) { status.textContent = err.message; status.className = 'err-text'; }
      },
    }));
    tokenBox.hidden = true;
    box.append(el('div', { class: 'row' },
      el('span', {}, a.name, status,
        el('small', { class: info.cls, textContent: t('settings.token_info', { info: info.text }) }),
        dateInput(a.expires, async (value) => {
          await api(`/api/git-accounts/${a.id}`, { method: 'PATCH', body: json({ expires: value }) });
          loadAll();
        }),
        tokenBox),
      el('span', { class: 'actions' },
        checkButton(`/api/git-accounts/${a.id}/check`, status, (r) => t('settings.check_ok_login', { login: r.login })),
        el('button', { class: 'secondary', textContent: t('settings.account_repos'), onclick: () => openVisible(a) }),
        el('button', { class: 'secondary', textContent: t('settings.change_token'), onclick: () => { tokenBox.hidden = !tokenBox.hidden; } }),
        deleteButton(t('settings.confirm_delete_account', { name: a.name }), `/api/git-accounts/${a.id}`))));
  }
}

$('account-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/git-accounts', {
      method: 'POST',
      body: json({
        provider: $('account-provider').value, url: $('account-url').value, token: $('account-token').value,
        name: $('account-name').value, expires: $('account-expires').value,
      }),
    });
    e.target.reset();
    toggleForm('account', false);
    say($('account-msg-top'), t('settings.saved_account', { login: r.login }), true);
    showSync(r.sync);
    loadAll();
  } catch (err) { say($('account-msg'), err.message); }
});

// --- Rejestry obrazów
async function loadRegistries() {
  const list = await api('/api/registries');
  const box = $('registries');
  box.textContent = '';
  if (!list.length) box.textContent = t('settings.no_registries');
  for (const r of list) {
    const who = r.account_id
      ? t('settings.registry_from_account', { account: r.account_name, user: r.effective_username || '-' })
      : (r.username ? t('settings.registry_user', { user: r.username }) : t('settings.registry_anonymous'));
    const status = el('small', { textContent: `${r.host} · ${who}` });
    const parts = [r.name, status];
    if (r.account_id) {
      // użytkownik rejestru (gdy inny niż login konta, np. organizacja)
      const user = el('input', { value: r.username || '', placeholder: r.account_login || '', title: t('settings.registry_username') });
      user.className = 'date';
      user.addEventListener('change', async () => {
        try { showSync((await api(`/api/registries/${r.id}`, { method: 'PATCH', body: json({ username: user.value }) })).sync); loadRegistries(); }
        catch (err) { status.textContent = err.message; status.className = 'err-text'; }
      });
      parts.push(el('small', { textContent: t('settings.registry_username_override') }), user);
    } else if (r.has_token) {
      const info = expiryInfo(r.expires);
      parts.push(el('small', { class: info.cls, textContent: t('settings.token_info', { info: info.text }) }),
        dateInput(r.expires, async (value) => {
          await api(`/api/registries/${r.id}`, { method: 'PATCH', body: json({ expires: value }) });
          loadAll();
        }));
    }
    box.append(el('div', { class: 'row' },
      el('span', {}, ...parts),
      el('span', { class: 'actions' },
        checkButton(`/api/registries/${r.id}/check`, status, () => t('settings.check_ok_registry', { host: r.host })),
        deleteButton(t('settings.confirm_delete_registry', { name: r.name }), `/api/registries/${r.id}`))));
  }
}

$('registry-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/registries', {
      method: 'POST',
      body: json({
        host: $('registry-host').value, username: $('registry-username').value, token: $('registry-token').value,
        name: $('registry-name').value, expires: $('registry-expires').value,
      }),
    });
    e.target.reset();
    toggleForm('registry', false);
    showSync(r.sync);
    loadAll();
  } catch (err) { say($('registry-msg'), err.message); }
});

// --- Serwery Cloudron
async function loadServers() {
  const servers = await api('/api/servers');
  const box = $('servers');
  box.textContent = '';
  if (!servers.length) box.textContent = t('settings.no_servers');
  for (const s of servers) {
    const status = el('small', { textContent: s.address });
    const info = expiryInfo(s.expires);
    const kind = el('select', { title: t('settings.server_kind') },
      el('option', { value: 'testowa', textContent: t('kind.testowa') }),
      el('option', { value: 'produkcja', textContent: t('kind.produkcja') }));
    kind.className = 'date';
    kind.value = s.kind;
    kind.addEventListener('change', async () => {
      await api(`/api/servers/${s.id}`, { method: 'PATCH', body: json({ kind: kind.value }) });
    });
    box.append(el('div', { class: 'row' },
      el('span', {}, s.name, status,
        el('small', { class: info.cls, textContent: t('settings.token_info', { info: info.text }) }), kind,
        dateInput(s.expires, async (value) => {
          await api(`/api/servers/${s.id}`, { method: 'PATCH', body: json({ expires: value }) });
          loadAll();
        })),
      el('span', { class: 'actions' },
        checkButton(`/api/servers/${s.id}/check`, status, (r) => t('settings.check_ok', { address: s.address, user: r.username })),
        deleteButton(t('settings.confirm_delete_server', { name: s.name }), `/api/servers/${s.id}`))));
  }
}

$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/servers', {
      method: 'POST',
      body: json({
        name: $('server-name').value, address: $('server-address').value, token: $('server-token').value,
        expires: $('server-expires').value, kind: $('server-kind').value,
      }),
    });
    e.target.reset();
    toggleForm('server', false);
    say($('sync-msg'), t('settings.server_added', { user: r.username }), true);
    if (r.registry?.length) showSync(r.registry);
    loadAll();
  } catch (err) { say($('server-msg'), err.message); }
});

$('sync-registry').addEventListener('click', async () => {
  $('sync-msg').textContent = t('settings.syncing');
  try {
    const r = await api('/api/registry/sync', { method: 'POST', body: json({}) });
    if (!r.registry.length) $('sync-msg').textContent = t('settings.sync_none');
    else showSync(r.registry);
  } catch (err) { $('sync-msg').textContent = err.message; }
});

// --- Formularze dodawania (pokaż / ukryj)
function toggleForm(name, show) {
  $(`${name}-form`).hidden = !show;
  $(`add-${name}`).hidden = show;
  if (!show) { $(`${name}-form`).reset(); $(`${name}-msg`).textContent = ''; }
  if (name === 'account') providerChanged();
}
for (const name of ['account', 'registry', 'server']) {
  $(`add-${name}`).addEventListener('click', () => { toggleForm(name, true); $(`${name}-form`).querySelector('input').focus(); });
  $(`cancel-${name}`).addEventListener('click', () => toggleForm(name, false));
}

function loadAll() {
  loadAccounts();
  loadRegistries();
  loadServers();
}

// --- Zmiana hasła (tylko logowanie hasłem, poza Cloudronem). Po zmianie trzeba zalogować się ponownie.
const MIN_PASSWORD = 10;
$('password-new-label').textContent = t('settings.password_new', { min: MIN_PASSWORD });
api('/api/me').then((me) => { $('password-card').hidden = me.authMode !== 'password'; }).catch(() => {});
$('password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('password-new').value !== $('password-repeat').value) return say($('password-msg'), t('settings.password_mismatch'));
  try {
    await api('/api/password', { method: 'POST', body: json({ current: $('password-current').value, next: $('password-new').value }) });
    location.href = '/';
  } catch (err) { say($('password-msg'), err.message); }
});

// --- Widoczne repozytoria: okno z repozytoriami jednego konta (przycisk "Repozytoria" przy koncie).
// Zaznaczone są na stronie głównej, nowe widoczne od razu.
let visibleRepos = [];

function filteredVisible() {
  const q = $('visible-filter').value.trim().toLowerCase();
  return visibleRepos.filter((r) => r.full_name.toLowerCase().includes(q));
}

function renderVisible() {
  const box = $('visible-list');
  box.textContent = '';
  const shown = filteredVisible();
  if (!shown.length) box.append(t('index.empty'));
  for (const r of shown) {
    const id = `vis-${r.account_id}-${r.full_name}`;
    const check = el('input', { type: 'checkbox', id, checked: !r.hidden });
    check.addEventListener('change', () => saveVisible([r], !check.checked));
    box.append(el('label', { class: 'visible-row', htmlFor: id }, check, el('span', { textContent: r.full_name })));
  }
  const hiddenCount = visibleRepos.filter((r) => r.hidden).length;
  $('visible-count').textContent = t('settings.visible_count', { shown: visibleRepos.length - hiddenCount, all: visibleRepos.length });
}

async function saveVisible(list, hidden) {
  $('visible-msg').textContent = '';
  const items = list.filter((r) => r.hidden !== hidden).map((r) => ({ account_id: r.account_id, repo: r.full_name, hidden }));
  if (!items.length) return;
  try {
    await api('/api/repos/hidden', { method: 'PUT', body: json({ items }) });
    for (const r of list) r.hidden = hidden;
  } catch (e) { say($('visible-msg'), e.message); }
  renderVisible();
}

async function openVisible(account) {
  visibleRepos = [];
  $('visible-title').textContent = t('settings.visible_title', { name: account.name });
  $('visible-filter').value = '';
  $('visible-msg').textContent = '';
  $('visible-count').textContent = '';
  $('visible-list').textContent = t('common.loading');
  $('visible-dialog').showModal();
  try {
    const { repos, errors } = await api('/api/repos');
    const err = errors.find((e) => e.account_id === account.id);
    if (err) { $('visible-list').textContent = ''; say($('visible-msg'), err.error); return; }
    visibleRepos = repos.filter((r) => r.account_id === account.id);
    renderVisible();
  } catch (e) { $('visible-list').textContent = ''; say($('visible-msg'), e.message); }
}

$('visible-filter').addEventListener('input', renderVisible);
$('visible-all').addEventListener('click', () => saveVisible(filteredVisible(), false));
$('visible-none').addEventListener('click', () => saveVisible(filteredVisible(), true));
$('visible-close').addEventListener('click', () => $('visible-dialog').close());


providerChanged();
loadAll();

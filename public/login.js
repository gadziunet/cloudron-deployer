import { t, langSelect } from './i18n.js';

const ERRORS = ['denied', 'forbidden', 'provider', 'state'];
const code = new URLSearchParams(location.search).get('error');
if (code) document.getElementById('error').textContent = t(`login.err.${ERRORS.includes(code) ? code : 'provider'}`);

document.getElementById('lang').append(langSelect());
const button = document.getElementById('login');
const form = document.getElementById('password-form');
const errorBox = document.getElementById('error');

// Tryb logowania: OIDC (Cloudron) = przycisk, hasło (Docker Compose) = formularz
fetch('/auth/provider')
  .then((r) => r.json())
  .then(({ mode, name }) => {
    if (mode === 'password') {
      form.hidden = false;
      document.getElementById('username').focus();
    } else {
      button.textContent = t('login.button', { name: name || 'OIDC' });
      button.hidden = false;
    }
  })
  .catch(() => { errorBox.textContent = t('login.err.provider'); });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorBox.textContent = '';
  const res = await fetch('/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'wdrazacz' },
    body: JSON.stringify({ username: form.username.value, password: form.password.value }),
  }).catch(() => null);
  if (res?.ok) { location.href = '/'; return; }
  const data = res ? await res.json().catch(() => ({})) : {};
  errorBox.textContent = data.error || t('login.err.provider');
  form.password.value = '';
  form.password.focus();
});

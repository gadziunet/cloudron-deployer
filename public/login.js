import { t, langSelect } from './i18n.js';

const ERRORS = ['denied', 'forbidden', 'provider', 'state'];
const code = new URLSearchParams(location.search).get('error');
if (code) document.getElementById('error').textContent = t(`login.err.${ERRORS.includes(code) ? code : 'provider'}`);

document.getElementById('lang').append(langSelect());
const button = document.getElementById('login');
button.textContent = t('login.button', { name: 'OIDC' });
fetch('/auth/provider')
  .then((r) => r.json())
  .then(({ name }) => { button.textContent = t('login.button', { name }); })
  .catch(() => {});

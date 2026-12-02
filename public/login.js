const ERRORS = {
  denied: 'Logowanie zostalo anulowane.',
  forbidden: 'To konto nie ma dostepu do aplikacji.',
  provider: 'Nie udalo sie polaczyc z dostawca logowania. Sprobuj ponownie.',
  state: 'Logowanie wygaslo albo zostalo przerwane. Sprobuj ponownie.',
};

const code = new URLSearchParams(location.search).get('error');
if (code) document.getElementById('error').textContent = ERRORS[code] || ERRORS.provider;

fetch('/auth/provider')
  .then((r) => r.json())
  .then(({ name }) => { document.getElementById('login').textContent = `Zaloguj przez ${name}`; })
  .catch(() => {});

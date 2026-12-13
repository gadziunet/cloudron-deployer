// Reset hasła konta (tryb logowania hasłem, Docker Compose).
// Użycie w kontenerze:
//   docker exec -u node cloudron-deployer node src/reset-password.js            (hasło wygenerowane)
//   docker exec -u node cloudron-deployer node src/reset-password.js NoweHaslo  (własne hasło)
// Wszystkie sesje zostają wylogowane.
import crypto from 'node:crypto';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { setLocalPassword, MIN_PASSWORD } from './auth.js';

const config = loadConfig();
if (config.authMode !== 'password') {
  console.error('This instance uses OIDC login (Cloudron) - there is no password to reset.');
  process.exit(1);
}
const given = process.argv[2];
if (given && given.length < MIN_PASSWORD) {
  console.error(`The password must be at least ${MIN_PASSWORD} characters long.`);
  process.exit(1);
}
const password = given || crypto.randomBytes(12).toString('base64url');
const db = openDb(config.dataDir);
const changed = setLocalPassword(db, password);
db.close();
if (!changed) {
  console.error('No account yet - start the app once, it creates the account from ADMIN_USERNAME and ADMIN_PASSWORD.');
  process.exit(1);
}
console.log(given ? 'Password changed.' : `New password: ${password}`);

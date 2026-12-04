import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Klucz szyfrowania z pliku w katalogu danych. Gdy go nie ma, tworzy nowy (tylko przy pierwszym starcie).
// Używany, gdy APP_SECRET nie jest ustawiony (np. w Cloudronie).
export function loadOrCreateSecret(dataDir, log = console) {
  const file = path.join(dataDir, 'app_secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true });
  const secret = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: 'wx' });
  log.info(`Created the encryption key in ${file}`);
  return secret;
}

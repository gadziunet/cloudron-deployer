import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'wdrazacz.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  // migracja 2.0: tabela kont z wersji 1.x (kolumna username) jest zastępowana - stare konta i sesje znikają
  const oldUsers = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (oldUsers.includes('username')) db.exec('DROP TABLE IF EXISTS sessions; DROP TABLE users;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      sub TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oidc_logins (
      state_hash TEXT PRIMARY KEY,
      nonce TEXT NOT NULL,
      verifier TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_enc TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      address TEXT NOT NULL,
      token_enc TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS environments (
      name TEXT PRIMARY KEY CHECK (name IN ('testowa','produkcja')),
      server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS targets (
      repo TEXT NOT NULL,
      environment TEXT NOT NULL REFERENCES environments(name),
      app_domain TEXT NOT NULL,
      PRIMARY KEY (repo, environment)
    );
    CREATE TABLE IF NOT EXISTS deployments (
      id INTEGER PRIMARY KEY,
      repo TEXT NOT NULL,
      tag TEXT NOT NULL,
      environment TEXT NOT NULL,
      server_name TEXT,
      app_domain TEXT,
      status TEXT NOT NULL,
      log TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );
    INSERT OR IGNORE INTO environments(name) VALUES ('testowa'), ('produkcja');
  `);
  // konto lokalne (logowanie hasłem poza Cloudronem): hash hasła w tabeli users
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('password_hash')) db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');

  // migracja: data ważności tokenu serwera (YYYY-MM-DD, wpisywana ręcznie)
  const cols = db.prepare('PRAGMA table_info(servers)').all().map((c) => c.name);
  if (!cols.includes('token_expires')) db.exec('ALTER TABLE servers ADD COLUMN token_expires TEXT');

  // rodzaj operacji w historii: update (aktualizacja) albo install (nowa instalacja)
  const depCols = db.prepare('PRAGMA table_info(deployments)').all().map((c) => c.name);
  if (!depCols.includes('action')) db.exec("ALTER TABLE deployments ADD COLUMN action TEXT NOT NULL DEFAULT 'update'");

  // wiele serwerow: kazdy serwer ma rodzaj (testowa/produkcja), a domena aplikacji jest per serwer
  db.exec(`CREATE TABLE IF NOT EXISTS server_targets (
    repo TEXT NOT NULL,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    app_domain TEXT NOT NULL,
    PRIMARY KEY (repo, server_id)
  )`);
  if (!cols.includes('kind')) {
    db.exec("ALTER TABLE servers ADD COLUMN kind TEXT NOT NULL DEFAULT 'testowa'");
    // przeniesienie dotychczasowego przypisania srodowisk i zapamietanych domen
    db.exec(`UPDATE servers SET kind = (SELECT e.name FROM environments e WHERE e.server_id = servers.id LIMIT 1)
             WHERE id IN (SELECT server_id FROM environments WHERE server_id IS NOT NULL)`);
    db.exec(`INSERT OR IGNORE INTO server_targets(repo, server_id, app_domain)
             SELECT t.repo, e.server_id, t.app_domain FROM targets t
             JOIN environments e ON e.name = t.environment WHERE e.server_id IS NOT NULL`);
  }

  // 2.0: wiele kont Git i rejestrów obrazów
  db.exec(`
    CREATE TABLE IF NOT EXISTS git_accounts (
      id INTEGER PRIMARY KEY,
      provider TEXT NOT NULL,
      name TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      login TEXT NOT NULL,
      token_enc TEXT NOT NULL,
      expires TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS registries (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      host TEXT NOT NULL,
      account_id INTEGER REFERENCES git_accounts(id) ON DELETE CASCADE,
      username TEXT,
      token_enc TEXT,
      expires TEXT
    );
    CREATE TABLE IF NOT EXISTS repo_settings (
      account_id INTEGER NOT NULL REFERENCES git_accounts(id) ON DELETE CASCADE,
      repo TEXT NOT NULL,
      registry_id INTEGER REFERENCES registries(id) ON DELETE SET NULL,
      image TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (account_id, repo)
    );
  `);
  // domeny aplikacji i historia: repozytorium rozpoznawane jako konto + ścieżka.
  // Dotychczasowe wpisy należą do konta nr 1 (GitHub przeniesiony z ustawień, patrz migrateSettings).
  const targetCols = db.prepare('PRAGMA table_info(server_targets)').all().map((c) => c.name);
  if (!targetCols.includes('account_id')) {
    db.exec(`
      CREATE TABLE server_targets_new (
        account_id INTEGER NOT NULL,
        repo TEXT NOT NULL,
        server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        app_domain TEXT NOT NULL,
        PRIMARY KEY (account_id, repo, server_id)
      );
      INSERT INTO server_targets_new(account_id, repo, server_id, app_domain) SELECT 1, repo, server_id, app_domain FROM server_targets;
      DROP TABLE server_targets;
      ALTER TABLE server_targets_new RENAME TO server_targets;
    `);
  }
  // repozytoria ukryte na stronie głównej (nowe są widoczne od razu, więc zapisujemy tylko ukryte)
  db.exec(`CREATE TABLE IF NOT EXISTS hidden_repos (
    account_id INTEGER NOT NULL REFERENCES git_accounts(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    PRIMARY KEY (account_id, repo)
  )`);

  // ostatnio wybrany serwer dla repozytorium (wcześniej tylko w localStorage przeglądarki)
  db.exec(`CREATE TABLE IF NOT EXISTS repo_servers (
    account_id INTEGER NOT NULL REFERENCES git_accounts(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, repo)
  )`);

  // dodatkowe domeny aplikacji (httpPorts z manifestu) zapamiętane per repozytorium i serwer, JSON { ZMIENNA: domena }
  const targetCols2 = db.prepare('PRAGMA table_info(server_targets)').all().map((c) => c.name);
  if (!targetCols2.includes('secondary_domains')) db.exec('ALTER TABLE server_targets ADD COLUMN secondary_domains TEXT');
  const depCols2 = db.prepare('PRAGMA table_info(deployments)').all().map((c) => c.name);
  if (!depCols2.includes('account_id')) {
    db.exec('ALTER TABLE deployments ADD COLUMN account_id INTEGER');
    db.exec('UPDATE deployments SET account_id = 1');
  }
  return db;
}

// Przeniesienie tokenu GitHub z ustawień (wersja 1.x) do kont Git i rejestru ghcr.io.
// Potrzebny klucz szyfrowania, więc wywoływane po openDb.
export function migrateSettings(db, vault) {
  const read = (key) => {
    const row = db.prepare('SELECT value_enc FROM settings WHERE key = ?').get(key);
    return row ? vault.decrypt(row.value_enc) : null;
  };
  const tokenRow = db.prepare("SELECT value_enc FROM settings WHERE key = 'github_token'").get();
  if (!tokenRow) return false;
  db.exec('BEGIN');
  try {
    if (!db.prepare('SELECT 1 FROM git_accounts WHERE id = 1').get()) {
      const login = read('github_login') || 'github';
      db.prepare("INSERT INTO git_accounts(id, provider, name, url, login, token_enc, expires) VALUES (1, 'github', 'GitHub', 'https://github.com', ?, ?, ?)")
        .run(login, tokenRow.value_enc, read('github_expires'));
      db.prepare("INSERT INTO registries(name, host, account_id, username) VALUES ('ghcr.io', 'ghcr.io', 1, ?)")
        .run(read('ghcr_username'));
    }
    db.exec("DELETE FROM settings WHERE key IN ('github_token', 'github_login', 'github_expires', 'ghcr_username')");
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return true;
}

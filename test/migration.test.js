import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, migrateSettings } from '../src/db.js';
import { makeVault } from '../src/crypto.js';

test('migracja ze starego układu: środowiska przypisane do serwerów stają się rodzajem serwera, domeny trafiają do serwerów', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-mig-'));
  try {
    const old = new DatabaseSync(path.join(dir, 'wdrazacz.db'));
    old.exec(`
      CREATE TABLE servers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, address TEXT NOT NULL, token_enc TEXT NOT NULL);
      CREATE TABLE environments (name TEXT PRIMARY KEY CHECK (name IN ('testowa','produkcja')), server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL);
      CREATE TABLE targets (repo TEXT NOT NULL, environment TEXT NOT NULL REFERENCES environments(name), app_domain TEXT NOT NULL, PRIMARY KEY (repo, environment));
      INSERT INTO servers(id, name, address, token_enc) VALUES (1, 'Dom', 'my.example.com', 'x'), (2, 'Prod', 'prod.example.com', 'x'), (3, 'Luzem', 'inny.example.com', 'x');
      INSERT INTO environments(name, server_id) VALUES ('testowa', 1), ('produkcja', 2);
      INSERT INTO targets(repo, environment, app_domain) VALUES ('o/r', 'testowa', 'app-dev.example.com'), ('o/r', 'produkcja', 'app.example.com');
    `);
    old.close();

    const db = openDb(dir);
    const kinds = Object.fromEntries(db.prepare('SELECT name, kind FROM servers').all().map((r) => [r.name, r.kind]));
    assert.deepEqual(kinds, { Dom: 'testowa', Prod: 'produkcja', Luzem: 'testowa' });
    const targets = db.prepare('SELECT server_id, app_domain FROM server_targets WHERE repo = ? ORDER BY server_id').all('o/r');
    assert.deepEqual(targets.map((t) => ({ ...t })), [
      { server_id: 1, app_domain: 'app-dev.example.com' },
      { server_id: 2, app_domain: 'app.example.com' },
    ]);
    db.close();

    // ponowne otwarcie nie psuje danych
    const again = openDb(dir);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM server_targets').get().n, 2);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migracja 2.0: token GitHub z ustawień staje się kontem Git nr 1 z rejestrem ghcr.io, domeny i historia zostają', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-mig-'));
  const vault = makeVault('test-secret-1234567890');
  try {
    const old = new DatabaseSync(path.join(dir, 'wdrazacz.db'));
    old.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value_enc TEXT NOT NULL);
      CREATE TABLE servers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, address TEXT NOT NULL, token_enc TEXT NOT NULL, token_expires TEXT, kind TEXT NOT NULL DEFAULT 'testowa');
      CREATE TABLE server_targets (repo TEXT NOT NULL, server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, app_domain TEXT NOT NULL, PRIMARY KEY (repo, server_id));
      CREATE TABLE deployments (id INTEGER PRIMARY KEY, repo TEXT NOT NULL, tag TEXT NOT NULL, environment TEXT NOT NULL, server_name TEXT, app_domain TEXT, status TEXT NOT NULL, log TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT, action TEXT NOT NULL DEFAULT 'update');
      INSERT INTO servers(id, name, address, token_enc) VALUES (1, 'Dom', 'my.example.com', 'x');
      INSERT INTO server_targets VALUES ('przyklad/app', 1, 'app.example.com');
      INSERT INTO deployments(repo, tag, environment, status) VALUES ('przyklad/app', 'v1.0.0', 'testowa', 'success');
    `);
    const put = old.prepare('INSERT INTO settings(key, value_enc) VALUES (?, ?)');
    put.run('github_token', vault.encrypt('ghp_stary'));
    put.run('github_login', vault.encrypt('przyklad'));
    put.run('github_expires', vault.encrypt('2027-01-31'));
    put.run('ghcr_username', vault.encrypt('organizacja'));
    old.close();

    const db = openDb(dir);
    assert.equal(migrateSettings(db, vault), true);
    const acc = db.prepare('SELECT * FROM git_accounts').get();
    assert.equal(acc.id, 1);
    assert.equal(acc.provider, 'github');
    assert.equal(acc.login, 'przyklad');
    assert.equal(acc.expires, '2027-01-31');
    assert.equal(vault.decrypt(acc.token_enc), 'ghp_stary');
    const reg = db.prepare('SELECT * FROM registries').get();
    assert.deepEqual({ host: reg.host, account_id: reg.account_id, username: reg.username }, { host: 'ghcr.io', account_id: 1, username: 'organizacja' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM settings').get().n, 0);
    assert.deepEqual({ ...db.prepare('SELECT account_id, repo, server_id, app_domain FROM server_targets').get() },
      { account_id: 1, repo: 'przyklad/app', server_id: 1, app_domain: 'app.example.com' });
    assert.equal(db.prepare('SELECT account_id FROM deployments').get().account_id, 1);
    // drugi start: nic się nie dubluje
    assert.equal(migrateSettings(db, vault), false);
    db.close();
    const again = openDb(dir);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM git_accounts').get().n, 1);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM server_targets').get().n, 1);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

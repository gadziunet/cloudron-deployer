import express from 'express';
import { buildAlerts } from './alerts.js';
import { normalizeAddress, verifyCloudron, parseExpires, UserError, wrap } from './integrations.js';
import { PROVIDERS, makeGitClient, normalizeUrl } from './git.js';
import { parseUsername } from './registry.js';
import { normalizeHost } from './registry-client.js';

const KINDS = ['testowa', 'produkcja'];

const parseName = (v, key = 'errors.name') => {
  const name = String(v ?? '').trim();
  if (!name || name.length > 60) throw new UserError(key);
  return name;
};
const unique = (fn) => {
  try {
    return fn();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new UserError('errors.name_taken');
    throw e;
  }
};

// Wszystkie ścieżki są montowane pod /api (czyli za ochroną sesji).
export function settingsRouter({ db, vault, fetchFn, accounts, registries }) {
  const router = express.Router();

  const parseKind = (v) => {
    if (v === undefined || v === null || v === '') return 'testowa';
    if (!KINDS.includes(v)) throw new UserError('errors.bad_kind');
    return v;
  };

  // --- Konta Git
  router.get('/git-accounts', (req, res) => res.json(accounts.list()));

  router.post('/git-accounts', wrap(async (req, res) => {
    const provider = String(req.body?.provider || '');
    const def = PROVIDERS[provider];
    if (!def) throw new UserError('errors.bad_provider');
    const url = normalizeUrl(req.body?.url, def.defaultUrl);
    const token = String(req.body?.token || '').trim();
    if (!token) throw new UserError('errors.give_token');
    const expires = parseExpires(req.body?.expires);
    const { login } = await makeGitClient({ provider, url, token, fetchFn }).verify();
    const name = req.body?.name ? parseName(req.body.name) : `${login} (${new URL(url).host})`;

    let registry = null;
    const id = unique(() => {
      db.exec('BEGIN');
      try {
        const info = db.prepare('INSERT INTO git_accounts(provider, name, url, login, token_enc, expires) VALUES (?, ?, ?, ?, ?, ?)')
          .run(provider, name, url, login, vault.encrypt(token), expires);
        const accountId = Number(info.lastInsertRowid);
        // rejestr obrazów dostawcy (np. ghcr.io dla GitHub) z tokenem tego konta
        const host = def.registryHost?.(url);
        if (host) {
          const regName = db.prepare('SELECT 1 FROM registries WHERE name = ?').get(host) ? `${host} (${login})` : host;
          const r = db.prepare('INSERT INTO registries(name, host, account_id) VALUES (?, ?, ?)').run(regName, host, accountId);
          registry = { id: Number(r.lastInsertRowid), name: regName, host };
        }
        db.exec('COMMIT');
        return accountId;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    });
    const sync = registry ? await registries.syncAll(req.t, registry.id) : [];
    res.status(201).json({ id, provider, name, url, login, expires, registry, sync });
  }));

  router.patch('/git-accounts/:id', wrap(async (req, res) => {
    const account = accounts.get(req.params.id);
    const body = req.body || {};
    const out = {};
    if ('name' in body) {
      out.name = parseName(body.name);
      unique(() => db.prepare('UPDATE git_accounts SET name = ? WHERE id = ?').run(out.name, account.id));
    }
    if ('expires' in body) {
      out.expires = parseExpires(body.expires);
      db.prepare('UPDATE git_accounts SET expires = ? WHERE id = ?').run(out.expires, account.id);
    }
    if ('token' in body) {
      const token = String(body.token || '').trim();
      if (!token) throw new UserError('errors.give_token');
      const { login } = await makeGitClient({ provider: account.provider, url: account.url, token, fetchFn }).verify();
      db.prepare('UPDATE git_accounts SET token_enc = ?, login = ? WHERE id = ?').run(vault.encrypt(token), login, account.id);
      accounts.forget(account.id);
      out.login = login;
      // nowy token trafia do rejestrów powiązanych z kontem na wszystkich serwerach
      out.sync = [];
      for (const r of db.prepare('SELECT id FROM registries WHERE account_id = ?').all(account.id)) {
        out.sync.push(...await registries.syncAll(req.t, r.id));
      }
    }
    if (!Object.keys(out).length) throw new UserError('errors.no_changes');
    res.json(out);
  }));

  router.post('/git-accounts/:id/check', wrap(async (req, res) => {
    const { git } = accounts.client(req.params.id);
    res.json({ ok: true, login: (await git.verify()).login });
  }));

  router.delete('/git-accounts/:id', wrap(async (req, res) => {
    const account = accounts.get(req.params.id);
    db.prepare('DELETE FROM server_targets WHERE account_id = ?').run(account.id);
    db.prepare('DELETE FROM hidden_repos WHERE account_id = ?').run(account.id);
    db.prepare('DELETE FROM git_accounts WHERE id = ?').run(account.id);
    accounts.forget(account.id);
    res.json({ ok: true });
  }));

  // --- Rejestry obrazów
  router.get('/registries', (req, res) => res.json(registries.list()));

  router.post('/registries', wrap(async (req, res) => {
    const host = normalizeHost(req.body?.host);
    if (!host) throw new UserError('errors.bad_host');
    const name = req.body?.name ? parseName(req.body.name) : host;
    const username = parseUsername(req.body?.username);
    const token = String(req.body?.token || '').trim() || null;
    if (token && !username) throw new UserError('errors.give_username');
    const expires = parseExpires(req.body?.expires);
    const reg = { host, username, token_enc: token ? vault.encrypt(token) : null };
    const status = await registries.client(reg).check();
    if (status === 'unreachable') throw new UserError('errors.registry_unreachable', 502, { host });
    if (status === 'denied' && token) throw new UserError('errors.registry_denied', 400, { host });
    const id = unique(() => Number(db.prepare('INSERT INTO registries(name, host, username, token_enc, expires) VALUES (?, ?, ?, ?, ?)')
      .run(name, host, username, reg.token_enc, expires).lastInsertRowid));
    const sync = token ? await registries.syncAll(req.t, id) : [];
    res.status(201).json({ id, name, host, username, expires, sync });
  }));

  router.patch('/registries/:id', wrap(async (req, res) => {
    const reg = registries.get(req.params.id);
    const body = req.body || {};
    const out = {};
    if ('name' in body) {
      out.name = parseName(body.name);
      unique(() => db.prepare('UPDATE registries SET name = ? WHERE id = ?').run(out.name, reg.id));
    }
    if ('expires' in body) {
      out.expires = parseExpires(body.expires);
      db.prepare('UPDATE registries SET expires = ? WHERE id = ?').run(out.expires, reg.id);
    }
    let resync = false;
    if ('username' in body) {
      out.username = parseUsername(body.username);
      db.prepare('UPDATE registries SET username = ? WHERE id = ?').run(out.username, reg.id);
      resync = true;
    }
    if ('token' in body && !reg.account_id) {
      const token = String(body.token || '').trim() || null;
      db.prepare('UPDATE registries SET token_enc = ? WHERE id = ?').run(token ? vault.encrypt(token) : null, reg.id);
      resync = true;
    }
    if (!Object.keys(out).length && !resync) throw new UserError('errors.no_changes');
    if (resync) out.sync = await registries.syncAll(req.t, reg.id);
    res.json(out);
  }));

  router.post('/registries/:id/check', wrap(async (req, res) => {
    const reg = registries.get(req.params.id);
    const status = await registries.client(reg).check();
    if (status === 'unreachable') throw new UserError('errors.registry_unreachable', 502, { host: reg.host });
    if (status === 'denied') throw new UserError('errors.registry_denied', 400, { host: reg.host });
    res.json({ ok: true });
  }));

  router.delete('/registries/:id', wrap(async (req, res) => {
    const reg = registries.get(req.params.id);
    db.prepare('DELETE FROM registries WHERE id = ?').run(reg.id);
    res.json({ ok: true });
  }));

  // Ręczna synchronizacja rejestrów na serwery Cloudron (wszystkie albo jeden: { server_id })
  router.post('/registry/sync', wrap(async (req, res) => {
    if (!registries.hasAny()) throw new UserError('errors.no_registry_credentials', 409);
    if (req.body?.server_id !== undefined && req.body?.server_id !== null) {
      const s = db.prepare('SELECT id, name, address, token_enc FROM servers WHERE id = ?').get(Number(req.body.server_id));
      if (!s) throw new UserError('errors.no_such_server', 404);
      return res.json({ registry: await registries.syncServer(s, req.t) });
    }
    res.json({ registry: await registries.syncAll(req.t) });
  }));

  // --- Ostrzeżenia o wygasających tokenach
  router.get('/alerts', (req, res) => {
    const items = [
      ...db.prepare('SELECT name, expires FROM git_accounts').all().map((r) => ({ type: 'account', ...r })),
      ...db.prepare('SELECT name, expires FROM registries WHERE token_enc IS NOT NULL').all().map((r) => ({ type: 'registry', ...r })),
      ...db.prepare('SELECT name, token_expires AS expires FROM servers').all().map((r) => ({ type: 'server', ...r })),
    ];
    res.json(buildAlerts(items, new Date(), req.t));
  });

  // --- Serwery Cloudron
  router.get('/servers', (req, res) => {
    res.json(db.prepare('SELECT id, name, address, kind, token_expires AS expires FROM servers ORDER BY name').all());
  });

  router.post('/servers', wrap(async (req, res) => {
    const name = parseName(req.body?.name, 'errors.server_name');
    const token = String(req.body?.token || '').trim();
    if (!token) throw new UserError('errors.give_cloudron_token');
    const address = normalizeAddress(req.body?.address);
    const expires = parseExpires(req.body?.expires);
    const kind = parseKind(req.body?.kind);
    const { username } = await verifyCloudron(fetchFn, address, token);
    const id = unique(() => Number(db.prepare('INSERT INTO servers(name, address, token_enc, token_expires, kind) VALUES (?, ?, ?, ?, ?)')
      .run(name, address, vault.encrypt(token), expires, kind).lastInsertRowid));
    // nowy serwer od razu dostaje dane logowania do rejestrów
    const sync = await registries.syncServer({ id, name, address, token_enc: vault.encrypt(token) }, req.t);
    res.status(201).json({ id, name, address, kind, expires, username, registry: sync });
  }));

  router.post('/servers/:id/check', wrap(async (req, res) => {
    const s = db.prepare('SELECT * FROM servers WHERE id = ?').get(Number(req.params.id));
    if (!s) throw new UserError('errors.no_such_server', 404);
    const { username } = await verifyCloudron(fetchFn, s.address, vault.decrypt(s.token_enc));
    res.json({ ok: true, username });
  }));

  router.patch('/servers/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM servers WHERE id = ?').get(id)) throw new UserError('errors.no_such_server', 404);
    const body = req.body || {};
    if (!('expires' in body) && !('kind' in body)) throw new UserError('errors.no_changes');
    const out = {};
    if ('expires' in body) {
      out.expires = parseExpires(body.expires);
      db.prepare('UPDATE servers SET token_expires = ? WHERE id = ?').run(out.expires, id);
    }
    if ('kind' in body) {
      if (!KINDS.includes(body.kind)) throw new UserError('errors.bad_kind');
      out.kind = body.kind;
      db.prepare('UPDATE servers SET kind = ? WHERE id = ?').run(out.kind, id);
    }
    res.json(out);
  }));

  router.delete('/servers/:id', wrap(async (req, res) => {
    const info = db.prepare('DELETE FROM servers WHERE id = ?').run(Number(req.params.id));
    if (!info.changes) throw new UserError('errors.no_such_server', 404);
    res.json({ ok: true });
  }));

  return router;
}

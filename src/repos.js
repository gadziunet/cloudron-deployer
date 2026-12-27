import express from 'express';
import { UserError, normalizeAddress, wrap } from './integrations.js';
import { checkRepoPath } from './git.js';
import { normalizeImage } from './registry-client.js';
import { defaultImage } from './registry.js';
import { sortTags, latestTag, isNewer } from './tags.js';
import { listDeployableTags } from './deployable.js';
import { loadManifest, saveRepoServer, secondaryPorts, suggestDomain, TAG_RE } from './deploy.js';

export function reposRouter({ db, accounts, registries }) {
  const router = express.Router();

  // Konto i ścieżka repozytorium z zapytania (?account=1&repo=właściciel/nazwa albo z body)
  function pick(src) {
    const account = accounts.get(src?.account ?? src?.account_id);
    const repo = checkRepoPath(src?.repo, accounts.maxDepth(account));
    return { account, repo };
  }

  // Repozytoria ze wszystkich kont. Błąd jednego konta nie blokuje reszty.
  router.get('/repos', wrap(async (req, res) => {
    const list = accounts.list();
    if (!list.length) throw new UserError('errors.no_git_accounts', 409);
    const repos = [];
    const errors = [];
    await Promise.all(list.map(async (a) => {
      try {
        const { git } = accounts.client(a.id);
        for (const r of await git.listRepos()) {
          repos.push({ ...r, account_id: a.id, account_name: a.name, provider: a.provider });
        }
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        errors.push({ account_id: a.id, account_name: a.name, error: e instanceof UserError ? req.t(e.message, e.params) : req.t('errors.unexpected') });
      }
    }));
    repos.sort((x, y) => String(y.pushed_at || '').localeCompare(String(x.pushed_at || '')));
    const hidden = new Set(db.prepare('SELECT account_id, repo FROM hidden_repos').all().map((h) => `${h.account_id}/${h.repo}`));
    for (const r of repos) r.hidden = hidden.has(`${r.account_id}/${r.full_name}`);
    res.json({ repos, errors });
  }));

  // Widoczność repozytoriów na stronie głównej: { items: [{ account_id, repo, hidden }] }
  router.put('/repos/hidden', wrap(async (req, res) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length || items.length > 5000) throw new UserError('errors.bad_request');
    const parsed = items.map((it) => {
      if (typeof it?.hidden !== 'boolean') throw new UserError('errors.bad_request');
      return { ...pick(it), hidden: it.hidden };
    });
    const hide = db.prepare('INSERT OR IGNORE INTO hidden_repos(account_id, repo) VALUES (?, ?)');
    const show = db.prepare('DELETE FROM hidden_repos WHERE account_id = ? AND repo = ?');
    db.exec('BEGIN');
    try {
      for (const it of parsed) (it.hidden ? hide : show).run(it.account.id, it.repo);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    res.json({ ok: true });
  }));

  function imageInfo(account, repo) {
    const target = registries.forRepo(account.id, repo);
    return {
      registry_id: target.registry?.id ?? null,
      registry_name: target.registry?.name ?? null,
      host: target.registry?.host ?? null,
      image: target.image,
      default_image: defaultImage(repo),
      full: target.full,
      custom: target.custom,
    };
  }

  // Szczegóły repozytorium: konto, obraz, zapamiętane domeny ({ "<id serwera>": "domena" })
  router.get('/repo', wrap(async (req, res) => {
    const { account, repo } = pick(req.query);
    const targets = {};
    for (const r of db.prepare('SELECT server_id, app_domain FROM server_targets WHERE account_id = ? AND repo = ?').all(account.id, repo)) {
      targets[r.server_id] = r.app_domain;
    }
    // ostatnie udane wdrożenie tego repozytorium (serwer, domena, tag, data)
    const last = db.prepare(`SELECT tag, server_name, app_domain, finished_at FROM deployments
      WHERE account_id = ? AND repo = ? AND status = 'success' ORDER BY id DESC LIMIT 1`).get(account.id, repo) || null;
    // wybrany serwer: zapisany w bazie, a gdy go nie ma, serwer z ostatniego udanego wdrożenia
    let serverId = db.prepare('SELECT server_id FROM repo_servers WHERE account_id = ? AND repo = ?').get(account.id, repo)?.server_id;
    if (!serverId && last) serverId = db.prepare('SELECT id FROM servers WHERE name = ?').get(last.server_name)?.id;
    res.json({
      account: { id: account.id, name: account.name, provider: account.provider, url: account.url },
      repo,
      image: imageInfo(account, repo),
      targets,
      server_id: serverId ?? null,
      last_deploy: last,
    });
  }));

  router.get('/repo/tags', wrap(async (req, res) => {
    const { account, repo } = pick(req.query);
    const { git } = accounts.client(account.id);
    const target = registries.forRepo(account.id, repo);
    const { names, imageTags, warning } = await listDeployableTags({ git, repo, target, registries });
    const tags = sortTags(names).map((t) => ({ ...t, image: imageTags.includes(t.name) }));
    res.json({ latest: latestTag(tags), tags, warning: warning ? req.t(warning.key, warning.params) : null });
  }));

  // Najnowsza wersja repozytorium (jak na stronie repozytorium) i kiedy się pojawiła (data tagu git).
  // Data null, gdy tag jest tylko w rejestrze obrazów albo serwer Git jej nie podał.
  router.get('/repo/latest', wrap(async (req, res) => {
    const { account, repo } = pick(req.query);
    const { git } = accounts.client(account.id);
    const target = registries.forRepo(account.id, repo);
    const { names } = await listDeployableTags({ git, repo, target, registries });
    const tag = latestTag(sortTags(names));
    let date = null;
    if (tag) {
      try { date = await git.tagDate(repo, tag); } catch { date = null; }
    }
    // porównanie z ostatnim udanym wdrożeniem z historii (dowolny serwer)
    const deployed = db.prepare(`SELECT tag FROM deployments WHERE account_id = ? AND repo = ? AND status = 'success'
      ORDER BY id DESC LIMIT 1`).get(account.id, repo)?.tag ?? null;
    res.json({ tag, date, deployed, is_new: isNewer(tag, deployed) });
  }));

  // Rejestr i obraz dla repozytorium (puste = domyślne)
  router.put('/repo/image', wrap(async (req, res) => {
    const { account, repo } = pick(req.body);
    const body = req.body || {};
    let registryId = null;
    if (body.registry_id !== null && body.registry_id !== undefined && body.registry_id !== '') {
      registryId = registries.get(body.registry_id).id;
    }
    let image = null;
    if (body.image !== undefined && body.image !== null && String(body.image).trim() !== '') {
      image = normalizeImage(body.image);
      if (!image) throw new UserError('errors.bad_image');
      if (image === defaultImage(repo)) image = null;
    }
    db.prepare(`INSERT INTO repo_settings(account_id, repo, registry_id, image) VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id, repo) DO UPDATE SET registry_id = excluded.registry_id, image = excluded.image`)
      .run(account.id, repo, registryId, image);
    res.json(imageInfo(account, repo));
  }));

  // Dodatkowe domeny, których aplikacja potrzebuje (httpPorts w manifeście dla tagu), z zapamiętanymi
  // albo proponowanymi wartościami. ?account&repo&tag&server_id&domain (domena główna z formularza)
  router.get('/repo/secondary', wrap(async (req, res) => {
    const { account, repo } = pick(req.query);
    const tag = String(req.query.tag || '');
    if (!TAG_RE.test(tag)) throw new UserError('errors.bad_tag');
    const { git } = accounts.client(account.id);
    const { manifest } = await loadManifest(git, repo, tag);
    const row = db.prepare('SELECT app_domain, secondary_domains FROM server_targets WHERE account_id = ? AND repo = ? AND server_id = ?')
      .get(account.id, repo, Number(req.query.server_id));
    let saved = {};
    try { saved = JSON.parse(row?.secondary_domains || '{}') || {}; } catch { saved = {}; }
    const main = String(req.query.domain || row?.app_domain || '');
    const ports = secondaryPorts(manifest).map((p) => ({
      env: p.env, title: p.title, description: p.description,
      value: saved[p.env] || suggestDomain(p.default_value, main),
    }));
    res.json({ ports });
  }));

  // Zapamiętanie wybranego serwera dla repozytorium
  router.put('/repo/server', wrap(async (req, res) => {
    const { account, repo } = pick(req.body);
    const serverId = Number(req.body?.server_id);
    if (!db.prepare('SELECT 1 FROM servers WHERE id = ?').get(serverId)) throw new UserError('errors.no_such_server', 404);
    saveRepoServer(db, account.id, repo, serverId);
    res.json({ server_id: serverId });
  }));

  router.put('/repo/targets/:serverId', wrap(async (req, res) => {
    const { account, repo } = pick(req.body);
    const serverId = Number(req.params.serverId);
    if (!db.prepare('SELECT 1 FROM servers WHERE id = ?').get(serverId)) throw new UserError('errors.no_such_server', 404);
    const domain = normalizeAddress(req.body?.app_domain);
    db.prepare(`INSERT INTO server_targets(account_id, repo, server_id, app_domain) VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id, repo, server_id) DO UPDATE SET app_domain = excluded.app_domain`)
      .run(account.id, repo, serverId, domain);
    res.json({ server_id: serverId, app_domain: domain });
  }));

  return router;
}

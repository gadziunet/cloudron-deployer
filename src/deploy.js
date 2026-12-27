import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { UserError, cloudronRequest, normalizeAddress } from './integrations.js';
import { checkRepoPath } from './git.js';
import { listDeployableTags } from './deployable.js';
import { translate } from './i18n.js';

const EN = (key, params) => translate('en', key, params);

export const TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const MAX_LOG = 200_000;
const CLI_TIMEOUT_MS = 20 * 60_000;

// Uruchamia Cloudron CLI. Wstrzykiwane, żeby testy nie potrzebowały prawdziwego CLI.
export function defaultRunCli({ args, env, cwd, onData, t = EN }) {
  return new Promise((resolve) => {
    const child = spawn('cloudron', args, { env, cwd });
    const timer = setTimeout(() => {
      onData(`\n${t('log.timeout')}\n`);
      child.kill('SIGKILL');
    }, CLI_TIMEOUT_MS);
    child.stdout.on('data', (d) => onData(d.toString()));
    child.stderr.on('data', (d) => onData(d.toString()));
    child.on('error', (e) => { clearTimeout(timer); onData(`${t('log.cli_start_failed', { message: e.message })}\n`); resolve(127); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code ?? 1); });
  });
}

// Znajduje aplikację o danej domenie (fqdn) na serwerze Cloudron
export async function findCloudronApp(fetchFn, address, token, domain) {
  const res = await cloudronRequest(fetchFn, address, token, '/api/v1/apps');
  if (res.status === 401 || res.status === 403) throw new UserError('errors.cloudron_token_rejected');
  if (!res.ok) throw new UserError('errors.cloudron_status', 400, { status: res.status });
  const { apps = [] } = await res.json();
  const app = apps.find((a) => String(a.fqdn).toLowerCase() === domain.toLowerCase());
  if (!app) return null;
  // dodatkowe domeny aplikacji (nazwy zmiennych z manifestu); null = serwer ich nie podaje
  const secondary = Array.isArray(app.secondaryDomains)
    ? app.secondaryDomains.map((d) => d.environmentVariable).filter(Boolean)
    : null;
  return { id: app.id, fqdn: app.fqdn, secondary };
}

// Manifest z repozytorium dla tagu. Tag obrazu nie musi być tagiem git (np. obraz 0.3.1, tag git v0.3.1
// albo brak): próbujemy po kolei, na końcu domyślna gałąź (ref = '').
export async function loadManifest(git, repo, tag) {
  const refs = [...new Set([tag, tag.startsWith('v') ? tag.slice(1) : `v${tag}`])];
  for (const ref of [...refs, '']) {
    let text;
    try {
      text = await git.getFile(repo, 'CloudronManifest.json', ref);
    } catch (e) {
      if (!(e instanceof UserError) || e.status !== 404) throw e;
      continue;
    }
    let manifest;
    try { manifest = JSON.parse(text); } catch { throw new UserError('errors.manifest_invalid'); }
    return { text, ref, manifest };
  }
  throw new UserError('errors.manifest_missing');
}

const ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

// Dodatkowe domeny, których aplikacja potrzebuje (pole httpPorts manifestu)
export function secondaryPorts(manifest) {
  const ports = manifest?.httpPorts;
  if (!ports || typeof ports !== 'object' || Array.isArray(ports)) return [];
  return Object.entries(ports)
    .filter(([env, p]) => ENV_RE.test(env) && p && typeof p === 'object')
    .map(([env, p]) => ({
      env,
      title: String(p.title || env),
      description: String(p.description || ''),
      default_value: String(p.defaultValue || ''),
    }));
}

// Propozycja dodatkowej domeny: defaultValue z manifestu + domena główna bez pierwszej części
// (np. "api" i app.example.com -> api.example.com). Pełna domena w defaultValue zostaje jak jest.
export function suggestDomain(defaultValue, mainDomain) {
  const value = String(defaultValue || '').trim().toLowerCase();
  if (!value) return '';
  if (value.includes('.')) return value;
  const parts = String(mainDomain || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return '';
  const base = parts.length > 2 ? parts.slice(1).join('.') : parts.join('.');
  return `${value}.${base}`;
}

// Sprawdza dodatkowe domeny z formularza: { ZMIENNA: "pelna.domena" }, bez powtórzeń i bez domeny głównej
export function parseSecondaryDomains(input, mainDomain) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new UserError('errors.bad_request');
  const out = {};
  const seen = new Set([String(mainDomain || '').toLowerCase()]);
  for (const [env, raw] of Object.entries(input)) {
    if (!ENV_RE.test(env)) throw new UserError('errors.bad_request');
    let domain;
    try { domain = normalizeAddress(raw); } catch { domain = ''; }
    if (!domain || !domain.includes('.') || domain.includes(':')) {
      throw new UserError('errors.secondary_bad', 400, { env, domain: String(raw ?? '') });
    }
    if (seen.has(domain)) throw new UserError('errors.secondary_duplicate', 400, { domain });
    seen.add(domain);
    out[env] = domain;
  }
  return out;
}

// Domeny skonfigurowane w Cloudronie (potrzebne do instalacji). null = nie udalo sie odczytac.
export async function listCloudronDomains(fetchFn, address, token) {
  try {
    const res = await cloudronRequest(fetchFn, address, token, '/api/v1/domains');
    if (!res.ok) return null;
    const { domains = [] } = await res.json();
    return domains.map((d) => String(d.domain).toLowerCase());
  } catch {
    return null;
  }
}

function safeRelPath(p) {
  const n = path.posix.normalize(String(p));
  if (!n || n === '.' || n.startsWith('/') || n.startsWith('..') || n.includes('\0')) {
    throw new UserError('errors.unsafe_path', 400, { path: p });
  }
  return n;
}

// Pliki, do których odwołuje się manifest (CLI czyta je z katalogu obok manifestu)
export function referencedFiles(manifest) {
  const files = new Set();
  const icon = manifest.icon;
  if (typeof icon === 'string' && icon && !/^[a-z]+:\/\//i.test(icon.replace(/^file:\/\//, 'x'))) {
    files.add(safeRelPath(icon.startsWith('file://') ? icon.slice(7) : icon));
  }
  for (const key of ['description', 'changelog', 'postInstallMessage']) {
    const v = manifest[key];
    if (typeof v === 'string' && v.startsWith('file://')) files.add(safeRelPath(v.slice(7)));
  }
  return [...files];
}

export function makeDeployer({ db, vault, accounts, registries, fetchFn, runCli = defaultRunCli }) {
  // Po restarcie aplikacji wdrożenia, które były w toku, nie mają już procesu
  db.prepare("UPDATE deployments SET status = 'interrupted', finished_at = datetime('now') WHERE status = 'running'").run();

  function stamp() { return new Date().toISOString().slice(11, 19); }

  async function run(id, ctx) {
    const { repo, tag, server, serverToken, domain, secondary = {}, git, target, secrets: extraSecrets, action, t } = ctx;
    const installing = action === 'install';
    const image = target.full;
    const secrets = [serverToken, ...extraSecrets].filter(Boolean);
    let buffer = '';
    let timer = null;
    let workDir = null;

    const mask = (text) => secrets.reduce((t, s) => t.split(s).join('***'), text);
    const flush = () => {
      clearTimeout(timer); timer = null;
      db.prepare('UPDATE deployments SET log = ? WHERE id = ?').run(buffer.slice(-MAX_LOG), id);
    };
    const append = (text) => {
      buffer += mask(text);
      if (!timer) timer = setTimeout(flush, 400);
    };
    const log = (key, params) => append(`[${stamp()}] ${t(key, params)}\n`);

    let status = 'failed';
    try {
      log(installing ? 'log.start_install' : 'log.start_update', { repo, tag, server: server.name, kind: t(`kind_full.${server.kind}`), domain });

      const exists = await registries.client(target.registry).hasTag(target.image, tag);
      if (exists === 'no') throw new UserError('errors.image_missing', 400, { image, tag });
      if (exists === 'yes') log('log.image_ok', { image, tag });
      else log('log.image_unknown');

      const app = await findCloudronApp(fetchFn, server.address, serverToken, domain);
      let domains = null;
      if (installing) {
        if (app) throw new UserError('errors.app_exists', 400, { server: server.address, domain });
        domains = await listCloudronDomains(fetchFn, server.address, serverToken);
        if (domains === null) {
          log('log.domains_unknown');
        } else if (!domains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
          throw new UserError('errors.no_matching_domain', 400, { server: server.address, domain, domains: domains.join(', ') || t('common.none') });
        } else {
          log('log.domain_free', { domain });
        }
      } else {
        if (!app) throw new UserError('errors.app_missing', 400, { server: server.address, domain });
        log('log.app_found', { fqdn: app.fqdn, id: app.id });
      }

      workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdr-deploy-'));
      const { text: manifestText, ref: manifestRef, manifest } = await loadManifest(git, repo, tag);
      if (manifestRef === '') {
        log('log.manifest_default_branch', { tag });
      }
      fs.writeFileSync(path.join(workDir, 'CloudronManifest.json'), manifestText);
      log('log.manifest_loaded', { ref: manifestRef === '' ? t('log.default_branch') : t('log.ref', { ref: manifestRef }) });

      for (const rel of referencedFiles(manifest)) {
        const text = await git.getFile(repo, rel, manifestRef);
        const target = path.join(workDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
        log('log.file_loaded', { file: rel });
      }

      // Dodatkowe domeny (httpPorts): przy instalacji z okienka, przy aktualizacji zostają te z Cloudrona
      const ports = secondaryPorts(manifest);
      const secondaryArg = [];
      if (installing) {
        for (const p of ports) {
          const d = secondary[p.env];
          if (!d) throw new UserError('errors.secondary_missing', 400, { env: p.env, title: p.title });
          if (domains && !domains.some((x) => d === x || d.endsWith(`.${x}`))) {
            throw new UserError('errors.no_matching_domain', 400, { server: server.address, domain: d, domains: domains.join(', ') || t('common.none') });
          }
          log('log.secondary_domain', { title: p.title, env: p.env, domain: d });
          secondaryArg.push(`${p.env}=${d}`);
        }
      } else if (app.secondary) {
        const added = ports.filter((p) => !app.secondary.includes(p.env)).map((p) => p.env);
        if (added.length) throw new UserError('errors.secondary_new', 400, { envs: added.join(', ') });
      }

      log('log.running', { command: installing ? 'install' : 'update' });
      const cliArgs = installing
        ? ['--server', server.address, '--wait-timeout', '15m', 'install', '--location', domain,
          ...(secondaryArg.length ? ['--secondary-domains', secondaryArg.join(',')] : []), '--image', `${image}:${tag}`]
        : ['--server', server.address, '--wait-timeout', '15m', 'update', '--app', app.id, '--image', `${image}:${tag}`];
      const code = await runCli({
        args: cliArgs,
        // token tylko w zmiennej srodowiskowej (nie w argumentach), HOME w katalogu tymczasowym
        env: { PATH: process.env.PATH, HOME: workDir, CLOUDRON_CLI_AUTH_TOKEN: serverToken, NO_COLOR: '1' },
        cwd: workDir,
        onData: append,
        t,
      });
      if (code !== 0) throw new UserError('errors.cli_exit', 400, { code });
      log(installing ? 'log.done_install' : 'log.done_update');
      status = 'success';
    } catch (e) {
      if (e instanceof UserError) log('log.error', { message: t(e.message, e.params) });
      else { console.error(e); log('log.unexpected'); }
    } finally {
      flush();
      db.prepare("UPDATE deployments SET status = ?, finished_at = datetime('now') WHERE id = ?").run(status, id);
      if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // Kontrole przed startem (błędy wracają od razu), potem wdrożenie działa w tle.
  async function start({ account_id: accountId, repo: repoInput, tag, server_id: serverId, action = 'update', secondary_domains: secondaryInput }, t = EN) {
    if (!['update', 'install'].includes(action)) throw new UserError('errors.unknown_action');
    const account = accounts.get(accountId);
    const repo = checkRepoPath(repoInput, accounts.maxDepth(account));
    if (!TAG_RE.test(String(tag || ''))) throw new UserError('errors.bad_tag');

    const server = db.prepare('SELECT id, name, address, token_enc, kind FROM servers WHERE id = ?').get(Number(serverId));
    if (!server) throw new UserError('errors.no_such_server_choose', 404);
    const dest = db.prepare('SELECT app_domain, secondary_domains FROM server_targets WHERE account_id = ? AND repo = ? AND server_id = ?').get(account.id, repo, server.id);
    if (!dest) throw new UserError('errors.domain_first', 409);
    if (action === 'install' && !dest.app_domain.includes('.')) {
      throw new UserError('errors.full_domain');
    }
    // dodatkowe domeny z okienka instalacji są zapamiętywane dla repozytorium i serwera
    let secondary = {};
    try { secondary = JSON.parse(dest.secondary_domains || '{}') || {}; } catch { secondary = {}; }
    if (action === 'install') {
      const given = parseSecondaryDomains(secondaryInput, dest.app_domain);
      if (given) {
        secondary = { ...secondary, ...given };
        db.prepare('UPDATE server_targets SET secondary_domains = ? WHERE account_id = ? AND repo = ? AND server_id = ?')
          .run(JSON.stringify(secondary), account.id, repo, server.id);
      }
    }
    const target = registries.forRepo(account.id, repo);
    if (!target.registry) throw new UserError('errors.no_registry', 409);
    const { git } = accounts.client(account.id);

    const { names } = await listDeployableTags({ git, repo, target, registries });
    if (!names.includes(tag)) throw new UserError('errors.tag_missing', 404, { image: target.full });

    // od tego miejsca bez await: kontrola blokady i zapis sa atomowe
    const busy = db.prepare("SELECT id FROM deployments WHERE status = 'running' AND server_name = ? AND app_domain = ?")
      .get(server.name, dest.app_domain);
    if (busy) throw new UserError('errors.busy', 409, { id: busy.id });

    const info = db.prepare(
      "INSERT INTO deployments(account_id, repo, tag, environment, server_name, app_domain, status, action) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)"
    ).run(account.id, repo, tag, server.kind, server.name, dest.app_domain, action);
    const id = Number(info.lastInsertRowid);
    saveRepoServer(db, account.id, repo, server.id);

    const done = run(id, {
      repo, tag, server,
      serverToken: vault.decrypt(server.token_enc),
      domain: dest.app_domain,
      secondary,
      git,
      target,
      secrets: [vault.decrypt(account.token_enc), registries.credentials(target.registry)?.password],
      action,
      t,
    });
    return { id, done };
  }

  return { start };
}

// Ostatnio wybrany serwer dla repozytorium (strona repozytorium i każde wdrożenie)
export function saveRepoServer(db, accountId, repo, serverId) {
  db.prepare(`INSERT INTO repo_servers(account_id, repo, server_id) VALUES (?, ?, ?)
    ON CONFLICT(account_id, repo) DO UPDATE SET server_id = excluded.server_id`).run(accountId, repo, serverId);
}

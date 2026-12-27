import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrateSettings } from './db.js';
import { makeVault } from './crypto.js';
import { makeAuth, ensureLocalAdmin } from './auth.js';
import { makeOidc } from './oidc.js';
import { settingsRouter } from './settings.js';
import { makeGitAccounts } from './git.js';
import { reposRouter } from './repos.js';
import { makeDeployer, defaultRunCli } from './deploy.js';
import { deploymentsRouter } from './deployments.js';
import { makeRegistries } from './registry.js';
import { i18nMiddleware } from './i18n.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Wersja aplikacji: z package.json, a w obrazie z tagu wydania (APP_VERSION, np. 2.1.0-1 albo edge)
const pkgVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export function appVersion(build = process.env.APP_VERSION) {
  const b = String(build || '').replace(/^v/, '').trim();
  if (!b || b === pkgVersion) return pkgVersion;
  return b.startsWith(pkgVersion) ? b : `${pkgVersion} (${b})`;
}

export function createApp(config, log = console, { fetchFn = fetch, runCli = defaultRunCli, oidc = null } = {}) {
  const db = openDb(config.dataDir);
  const vault = makeVault(config.appSecret);
  if (migrateSettings(db, vault)) log.info('Moved the GitHub token from settings to Git accounts');
  const passwordMode = config.authMode === 'password';
  if (passwordMode) ensureLocalAdmin(db, config.admin, log);
  // Klient OIDC tylko w trybie OIDC (Cloudron)
  const provider = passwordMode ? null : (oidc || makeOidc(config.oidc, log));
  const auth = makeAuth(db, config, provider, log);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(i18nMiddleware(config.defaultLanguage));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'");
    next();
  });

  // --- Publiczne: zdrowie i logowanie (OIDC w Cloudronie, login i hasło poza nim)
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  if (passwordMode) {
    app.post('/auth/password', auth.requireCsrfHeader, auth.passwordLogin);
  } else {
    app.get('/auth/login', auth.loginStart);
    app.get('/auth/callback', auth.loginCallback);
  }
  app.get('/auth/provider', (req, res) => res.json(passwordMode
    ? { mode: 'password' }
    : { mode: 'oidc', name: provider.providerName || 'OIDC' }));

  // --- Od tego miejsca wszystko pod /api wymaga sesji
  app.use('/api', auth.requireSession, auth.requireCsrfHeader);
  app.get('/api/me', (req, res) => res.json({ name: req.user.name, email: req.user.email, authMode: config.authMode, version: appVersion() }));
  app.post('/api/logout', auth.logout);
  if (passwordMode) app.post('/api/password', auth.changePassword);
  const accounts = makeGitAccounts({ db, vault, fetchFn });
  const registries = makeRegistries({ db, vault, fetchFn });
  const deployer = makeDeployer({ db, vault, accounts, registries, fetchFn, runCli });
  app.use('/api', settingsRouter({ db, vault, fetchFn, accounts, registries }));
  app.use('/api', reposRouter({ db, accounts, registries }));
  app.use('/api', deploymentsRouter({ db, deployer }));

  // Strony statyczne: login.html jest publiczny, reszta ładuje dane przez /api
  app.use(express.static(publicDir, { index: false }));
  app.get('/', (req, res) => {
    res.sendFile(path.join(publicDir, auth.sessionFrom(req) ? 'index.html' : 'login.html'));
  });

  app.use((req, res) => res.status(404).json({ error: req.t('errors.not_found'), code: 'errors.not_found' }));
  return { app, db, vault, auth, deployer };
}

import express from 'express';
import { sendError } from './integrations.js';

export function deploymentsRouter({ db, deployer }) {
  const router = express.Router();

  router.post('/deployments', async (req, res) => {
    try {
      const { id } = await deployer.start({
        account_id: req.body?.account_id, repo: req.body?.repo, tag: req.body?.tag, server_id: req.body?.server_id, action: req.body?.action,
        secondary_domains: req.body?.secondary_domains,
      }, req.t);
      res.status(202).json({ id });
    } catch (e) {
      sendError(req, res, e);
    }
  });

  // Historia (ostatnie 50). Filtr: ?repo=właściciel/nazwa (opcjonalnie &account=id)
  router.get('/deployments', (req, res) => {
    const cols = `d.id, d.account_id, a.name AS account_name, d.repo, d.tag, d.environment, d.action,
      d.server_name, d.app_domain, d.status, d.started_at, d.finished_at`;
    const where = [];
    const args = [];
    if (typeof req.query.repo === 'string') { where.push('d.repo = ?'); args.push(req.query.repo); }
    if (req.query.account !== undefined) { where.push('d.account_id = ?'); args.push(Number(req.query.account)); }
    const rows = db.prepare(`SELECT ${cols} FROM deployments d LEFT JOIN git_accounts a ON a.id = d.account_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.id DESC LIMIT 50`).all(...args);
    res.json(rows);
  });

  router.get('/deployments/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM deployments WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: req.t('errors.no_such_deployment'), code: 'errors.no_such_deployment' });
    res.json(row);
  });

  return router;
}

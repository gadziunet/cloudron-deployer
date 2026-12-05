import { translate } from './i18n.js';

// Ostrzeżenia o wygasających tokenach na podstawie dat wpisanych ręcznie w ustawieniach.
export const WARN_DAYS = 14;

export function daysLeft(expires, today = new Date()) {
  const end = Date.parse(`${expires}T00:00:00Z`);
  const start = Date.parse(`${today.toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}

const SUBJECT = { account: 'alerts.subject_account', registry: 'alerts.subject_registry', server: 'alerts.subject_server' };

// items: [{ type: 'account' | 'registry' | 'server', name, expires }]
// Zwraca ostrzeżenia dla tokenów, którym zostało WARN_DAYS dni lub mniej (albo już wygasły).
export function buildAlerts(items, today = new Date(), t = (k, p) => translate('en', k, p)) {
  return items
    .filter((i) => i.expires)
    .map((i) => ({ ...i, days: daysLeft(i.expires, today) }))
    .filter((i) => i.days <= WARN_DAYS)
    .map((i) => {
      const subject = t(SUBJECT[i.type] || SUBJECT.server, { name: i.name });
      const key = i.days < 0 ? 'alerts.expired' : i.days === 0 ? 'alerts.today' : 'alerts.in_days';
      return { ...i, expired: i.days < 0, message: t(key, { subject, date: i.expires, days: i.days }) };
    })
    .sort((a, b) => a.days - b.days);
}

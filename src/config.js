import path from 'node:path';

const list = (v, lower = false) => String(v || '')
  .split(',').map((s) => s.trim()).filter(Boolean).map((s) => (lower ? s.toLowerCase() : s));

export function loadConfig(env = process.env) {
  const secret = env.APP_SECRET || '';
  // Publiczny adres aplikacji (np. https://deployer.example.com). W Cloudronie: CLOUDRON_APP_ORIGIN.
  const publicUrl = String(env.APP_URL || env.CLOUDRON_APP_ORIGIN || '').replace(/\/+$/, '');
  const allowedGroups = list(env.OIDC_ALLOWED_GROUPS);
  const defaultScopes = allowedGroups.length ? 'openid profile email groups' : 'openid profile email';
  return {
    // Tryb logowania: w Cloudronie OIDC (dodatek "oidc"), poza Cloudronem (Docker Compose) login i hasło
    authMode: env.CLOUDRON_APP_ORIGIN ? 'oidc' : 'password',
    // Konto zakładane przy pierwszym starcie w trybie hasła (puste hasło = wygenerowane i wypisane w logach)
    admin: {
      username: String(env.ADMIN_USERNAME || 'admin').trim(),
      password: env.ADMIN_PASSWORD || '',
    },
    port: Number(env.PORT || 3000),
    // Język, gdy przeglądarka nie podaje obsługiwanego (en, pl, de)
    defaultLanguage: env.DEFAULT_LANGUAGE || 'en',
    dataDir: env.DATA_DIR || path.resolve('data'),
    appSecret: secret,
    publicUrl,
    // Sesja wygasa po bezczynności (minuty)
    sessionMinutes: Number(env.SESSION_MINUTES || 120),
    // Ciasteczko Secure: domyślnie włączone, gdy adres aplikacji to https://
    secureCookie: env.SECURE_COOKIE ? env.SECURE_COOKIE === 'true' : publicUrl.startsWith('https://'),
    oidc: {
      issuer: env.OIDC_ISSUER || env.CLOUDRON_OIDC_ISSUER || '',
      clientId: env.OIDC_CLIENT_ID || env.CLOUDRON_OIDC_CLIENT_ID || '',
      clientSecret: env.OIDC_CLIENT_SECRET || env.CLOUDRON_OIDC_CLIENT_SECRET || '',
      providerName: env.OIDC_PROVIDER_NAME || env.CLOUDRON_OIDC_PROVIDER_NAME || (env.CLOUDRON_OIDC_ISSUER ? 'Cloudron' : 'OIDC'),
      scopes: env.OIDC_SCOPES || defaultScopes,
      redirectUri: publicUrl ? `${publicUrl}/auth/callback` : '',
      allowedEmails: list(env.OIDC_ALLOWED_EMAILS, true),
      allowedGroups,
    },
  };
}

// Brakujące ustawienia (puste = wszystko w porządku)
export function missingConfig(config) {
  const missing = [];
  if (!config.appSecret || config.appSecret.length < 16) missing.push('APP_SECRET (at least 16 characters)');
  if (config.authMode === 'password') {
    if (!/^[A-Za-z0-9._@-]{1,64}$/.test(config.admin.username)) missing.push('ADMIN_USERNAME (letters, digits, . _ @ -)');
    return missing;
  }
  if (!config.publicUrl) missing.push('APP_URL (public address of the app, e.g. https://deployer.example.com)');
  if (!config.oidc.issuer) missing.push('OIDC_ISSUER');
  if (!config.oidc.clientId) missing.push('OIDC_CLIENT_ID');
  if (!config.oidc.clientSecret) missing.push('OIDC_CLIENT_SECRET');
  return missing;
}

import * as client from 'openid-client';

// Klient OIDC. Adres dostawcy, client ID i secret pochodzą z konfiguracji
// (w Cloudronie podaje je dodatek "oidc"). Metadane dostawcy pobieramy raz (discovery).
export function makeOidc(cfg, log = console) {
  let configPromise = null;

  function getConfig() {
    if (!configPromise) {
      const url = new URL(cfg.issuer);
      const options = url.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : undefined;
      if (options) log.warn('Dostawca OIDC uzywa http:// - uzywaj tego tylko do testow.');
      configPromise = client.discovery(url, cfg.clientId, cfg.clientSecret, undefined, options)
        .catch((e) => { configPromise = null; throw e; });
    }
    return configPromise;
  }

  return {
    providerName: cfg.providerName,

    // Początek logowania: adres strony dostawcy i dane do sprawdzenia powrotu
    async start() {
      const config = await getConfig();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: cfg.redirectUri,
        scope: cfg.scopes,
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      return { url: url.href, state, nonce, verifier };
    },

    // Powrót od dostawcy: wymiana kodu na tokeny, zwraca dane użytkownika (claims + userinfo)
    async finish(currentUrl, { verifier, state, nonce }) {
      const config = await getConfig();
      const tokens = await client.authorizationCodeGrant(config, new URL(currentUrl), {
        pkceCodeVerifier: verifier,
        expectedState: state,
        expectedNonce: nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      let info = {};
      try {
        info = await client.fetchUserInfo(config, tokens.access_token, claims.sub);
      } catch (e) {
        log.warn(`Nie udalo sie pobrac userinfo: ${e.message}`);
      }
      return { ...info, ...claims };
    },
  };
}

// Czy użytkownik może wejść? Puste listy = każdy, kto zalogował się u dostawcy.
export function isAllowed(claims, { allowedEmails = [], allowedGroups = [] }) {
  if (!allowedEmails.length && !allowedGroups.length) return true;
  const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
  if (email && claims.email_verified !== false && allowedEmails.includes(email)) return true;
  const groups = Array.isArray(claims.groups) ? claims.groups.map(String) : [];
  return groups.some((g) => allowedGroups.includes(g));
}

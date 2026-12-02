# cloudron-deployer

Aplikacja do wdrazania obrazow Docker na serwery Cloudron. Logowanie przez OIDC.
Stan: wersja 2.0 w budowie (gałąź `v2`), plan w [PLAN.md](PLAN.md).

## Logowanie (OIDC)

Aplikacja nie ma wlasnych hasel. Logujesz sie u dostawcy OIDC (Authentik, Pocket ID, Keycloak,
Authelia, Cloudron itp.). Kazdy zalogowany uzytkownik ma pelny dostep.

U dostawcy utworz klienta (aplikacje) typu "confidential" z adresem powrotu:

    https://deployer.example.com/auth/callback

czyli `APP_URL` + `/auth/callback`. Wymagane zakresy: `openid profile email`.

Ograniczenie dostepu (opcjonalnie, po przecinku):

- `OIDC_ALLOWED_EMAILS` - tylko te adresy e-mail,
- `OIDC_ALLOWED_GROUPS` - tylko czlonkowie tych grup (aplikacja prosi wtedy tez o zakres `groups`).

Puste oba = wchodzi kazdy, kto zaloguje sie u dostawcy. Przy publicznym dostawcy ustaw ograniczenie.

## Docker Compose (zalecane)

    cp .env.example .env      # uzupelnij APP_SECRET, APP_URL i dane OIDC
    docker compose up -d

Obraz (`ghcr.io/gadziunet/cloudron-deployer`) buduje GitHub Actions: tag `edge` to ostatni commit z `main`,
tagi `vX.Y.Z` daja wersje `X.Y.Z`, `X.Y` i `latest`.

Aplikacja powinna stac za reverse proxy z HTTPS pod adresem `APP_URL`.
Dane (baza) sa w wolumenie `cloudron-deployer-data`.
Kontener dziala jako uzytkownik `node` (uid 1000), wiec katalog z danymi musi nalezec do uid 1000.

Budowanie lokalnie zamiast pobierania: `docker build -t cloudron-deployer .` i w compose zamien `image:` na `cloudron-deployer`.

## Zmienne srodowiskowe

| Zmienna | Opis |
|---|---|
| `APP_SECRET` | klucz do szyfrowania tokenow w bazie (min. 16 znakow); zmiana uniewaznia zapisane tokeny |
| `APP_URL` | publiczny adres aplikacji, np. `https://deployer.example.com` |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | dane klienta OIDC |
| `OIDC_PROVIDER_NAME` | nazwa na przycisku logowania (domyslnie `OIDC`) |
| `OIDC_ALLOWED_EMAILS`, `OIDC_ALLOWED_GROUPS` | ograniczenie dostepu (opcjonalnie) |
| `OIDC_SCOPES` | zakresy (domyslnie `openid profile email`) |
| `SECURE_COOKIE` | domyslnie `true`, gdy `APP_URL` to https:// |
| `SESSION_MINUTES` | wygasanie sesji po bezczynnosci (domyslnie 120) |

Przejscie z wersji 1.x: przy pierwszym starcie stare konto `admin` i sesje sa usuwane,
ustawienia, serwery i historia zostaja. `ADMIN_PASSWORD` nie jest juz uzywane.

## Aktualizacja i instalacja

Przycisk "Wdroz" robi `cloudron update` istniejacej aplikacji (jej domena musi byc na serwerze).
Przycisk "Zainstaluj nowa" robi `cloudron install` pod wpisana pelna domena, gdy aplikacji jeszcze nie ma.
Przed instalacja aplikacja sprawdza, czy domena pasuje do domen skonfigurowanych w Cloudronie.

## Wiele serwerow

Kazdy serwer Cloudron ma w ustawieniach rodzaj (testowy lub produkcyjny). Na stronie repozytorium wybierasz
konkretny serwer z listy, a domena aplikacji jest zapamietywana osobno dla kazdej pary repozytorium i serwer.
Przy serwerze produkcyjnym aplikacja pyta o potwierdzenie przed wdrozeniem.

## Rejestr ghcr.io na serwerach Cloudron

Po zapisaniu tokenu GitHub, po dodaniu serwera i po zmianie nazwy uzytkownika ghcr.io aplikacja dodaje
(albo aktualizuje) wpis `ghcr.io` w Cloudronie (Docker -> rejestry), uzywajac tokenu GitHub i nazwy
uzytkownika z ustawien. Inne rejestry zostaja nietkniete. Przycisk "Zsynchronizuj ghcr.io na serwerach"
robi to recznie. Token musi miec uprawnienie `read:packages`.

## Testy

    npm test

# cloudron-deployer

Aplikacja do wdrazania obrazow Docker na serwery Cloudron. Logowanie przez OIDC.
Stan: wersja 2.0 w budowie (gałąź `v2`), plan w [PLAN.md](PLAN.md).

## Konta Git i rejestry obrazow

W ustawieniach dodajesz:

- **Konta Git**: GitHub (takze GitHub Enterprise pod wlasnym adresem), Forgejo i Gitea. Mozna miec kilka kont naraz.
  Dla GitHub automatycznie powstaje rejestr `ghcr.io`, a dla Forgejo/Gitea rejestr pod adresem serwera
  (np. `git.example.com`), oba z tokenem konta.
  Token Forgejo/Gitea: uprawnienia `read:user`, `read:repository`, `read:package`.
- **Rejestry obrazow** zgodne z Docker Registry v2 (np. Docker Registry na Cloudronie, Harbor):
  adres, uzytkownik i haslo/token. Rejestr bez logowania tez mozna dodac.
- **Serwery Cloudron.**

Rejestry z danymi logowania trafiaja automatycznie na wszystkie serwery Cloudron
(przy dodaniu konta/rejestru/serwera i po zmianie tokenu), reczne odswiezenie: "Zsynchronizuj rejestry".

Dla kazdego repozytorium mozna wybrac inny rejestr i sciezke obrazu (strona repozytorium -> "Obraz").
Domyslnie: rejestr konta i sciezka `wlasciciel/nazwa`.

Przejscie z 1.x: token GitHub z ustawien staje sie kontem Git nr 1 z rejestrem `ghcr.io`,
zapamietane domeny i historia zostaja.

## Jezyki

Interfejs, komunikaty bledow i log wdrozenia: angielski, polski, niemiecki. Jezyk wybiera sie
sam z ustawien przegladarki, mozna go zmienic w menu. Tlumaczenia sa w `public/locales/*.json`
(nowy jezyk = nowy plik + wpis w `LANGS` w `src/i18n.js` i `public/i18n.js`).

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

## Instalacja w Cloudronie (pakiet spolecznosci)

Wymaga Cloudrona 9.1 lub nowszego. W Cloudronie: App Store -> Community -> wklej adres:

    https://github.com/gadziunet/cloudron-deployer/blob/main/CloudronVersions.json

albo z terminala: `cloudron install --versions-url <adres wyzej>`.

Logowanie przez Cloudron (OIDC) dziala od razu. Kto ma dostep, ustawiasz w Cloudronie
w ustawieniach aplikacji (Access Control). Klucz szyfrowania tworzy sie sam w `/app/data`.

### Wydania (dla autora)

1. Tag `vX.Y.Z` (albo `vX.Y.Z-N` dla wersji testowych, np. `v2.0.0-1`) buduje obraz
   i dopisuje wersje do `CloudronVersions.json` na `main` ze stanem `testing`.
2. Po sprawdzeniu: GitHub -> Actions -> "Wersja Cloudron" -> wersja + `published`.
   Tam tez mozna wycofac wersje (`revoked`).

Zmiany do wersji wpisuj w `CHANGELOG` (sekcja `[X.Y.Z]`). Opis aplikacji: `DESCRIPTION.md`,
wiadomosc po instalacji: `POSTINSTALL.md`.

## Docker Compose

    cp .env.example .env      # uzupelnij APP_URL i dane OIDC (APP_SECRET zalecany)
    docker compose up -d

Obraz (`ghcr.io/gadziunet/cloudron-deployer`) buduje GitHub Actions: tag `edge` to ostatni commit z `main`,
tagi `vX.Y.Z` daja wersje `X.Y.Z`, `X.Y` i `latest`.

Aplikacja powinna stac za reverse proxy z HTTPS pod adresem `APP_URL`.
Dane (baza) sa w wolumenie `cloudron-deployer-data`.
Kontener startuje jako root, ustawia wlasciciela katalogu danych i dalej dziala jako uzytkownik `node`.

Budowanie lokalnie zamiast pobierania: `docker build -t cloudron-deployer .` i w compose zamien `image:` na `cloudron-deployer`.

## Zmienne srodowiskowe

| Zmienna | Opis |
|---|---|
| `APP_SECRET` | klucz do szyfrowania tokenow w bazie (min. 16 znakow); zmiana uniewaznia zapisane tokeny. Bez niego klucz tworzy sie sam w pliku `app_secret` w katalogu danych |
| `APP_URL` | publiczny adres aplikacji, np. `https://deployer.example.com` |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | dane klienta OIDC |
| `OIDC_PROVIDER_NAME` | nazwa na przycisku logowania (domyslnie `OIDC`) |
| `OIDC_ALLOWED_EMAILS`, `OIDC_ALLOWED_GROUPS` | ograniczenie dostepu (opcjonalnie) |
| `OIDC_SCOPES` | zakresy (domyslnie `openid profile email`) |
| `SECURE_COOKIE` | domyslnie `true`, gdy `APP_URL` to https:// |
| `SESSION_MINUTES` | wygasanie sesji po bezczynnosci (domyslnie 120) |
| `DEFAULT_LANGUAGE` | jezyk, gdy przegladarka nie podaje obslugiwanego: `en` (domyslnie), `pl`, `de` |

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

## Licencja

AGPL-3.0, zobacz [LICENSE](LICENSE).

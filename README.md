# cloudron-deployer

Aplikacja do wdrazania obrazow Docker na serwery Cloudron. Logowanie: w Cloudronie przez OIDC,
w Docker Compose loginem i haslem.
Stan: wersja stabilna 2.1.1 (koniec testow). Dalsze plany w [PLAN.md](PLAN.md).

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

## Tokeny i uprawnienia

Aplikacja tylko czyta z Git i rejestrow (repozytoria, tagi, plik `CloudronManifest.json`, tagi obrazow).
Zapis potrzebny jest tylko w Cloudronie (instalacja i aktualizacja aplikacji, wpisy rejestrow Docker).

**GitHub** (takze GitHub Enterprise): token klasyczny, bo rejestr `ghcr.io` nie obsluguje tokenow
fine-grained. GitHub -> Settings -> Developer settings -> Personal access tokens -> Tokens (classic) ->
Generate new token (classic). Zaznacz:

| Uprawnienie | Po co |
|---|---|
| `repo` | lista prywatnych repozytoriow, tagi i `CloudronManifest.json` (dla samych publicznych repozytoriow niepotrzebne) |
| `read:packages` | tagi obrazow w `ghcr.io` i pobieranie obrazow przez Cloudron (synchronizacja rejestru) |

**Forgejo / Gitea**: Ustawienia -> Aplikacje -> Wygeneruj nowy token. Uprawnienia (tylko odczyt):

| Uprawnienie | Po co |
|---|---|
| `read:user` | sprawdzenie tokenu i nazwa konta |
| `read:repository` | lista repozytoriow, tagi i `CloudronManifest.json` |
| `read:package` | tagi obrazow we wbudowanym rejestrze i pobieranie obrazow przez Cloudron |

**Wlasny rejestr obrazow** (np. Docker Registry, Harbor): uzytkownik i haslo/token z prawem pobierania (pull).

**Cloudron**: token konta administratora. Cloudron -> Profil -> API Tokens -> nowy token z dostepem
**Read and Write** (sam odczyt nie wystarczy do instalacji i aktualizacji). Token z jednego serwera nie dziala
na innym, wiec kazdy serwer ma swoj token. Jesli token ma date waznosci, wpisz ja w ustawieniach serwera,
a strona glowna ostrzeze przed jej koncem.

## Jezyki

Interfejs, komunikaty bledow i log wdrozenia: angielski, polski, niemiecki. Jezyk wybiera sie
sam z ustawien przegladarki, mozna go zmienic w menu. Tlumaczenia sa w `public/locales/*.json`
(nowy jezyk = nowy plik + wpis w `LANGS` w `src/i18n.js` i `public/i18n.js`).

## Logowanie

Tryb logowania aplikacja wybiera sama:

- **Cloudron** - logowanie przez Cloudron (OIDC), bez wlasnych hasel. Kazdy zalogowany uzytkownik
  ma pelny dostep. Kto ma dostep, ustawiasz w Cloudronie w ustawieniach aplikacji (Access Control).
- **Docker Compose** - jedno konto z loginem i haslem.

### Konto w Docker Compose

Konto zaklada sie przy pierwszym starcie z pliku `.env`:

    ADMIN_USERNAME=admin
    ADMIN_PASSWORD=dlugie-mocne-haslo

Puste `ADMIN_PASSWORD` = haslo wygenerowane i wypisane w logach kontenera (`docker logs cloudron-deployer`).
Te zmienne dzialaja tylko przy pierwszym starcie. Pozniej haslo zmieniasz w Ustawieniach
("Zmiana hasla", min. 10 znakow), a po pierwszym logowaniu mozesz usunac `ADMIN_PASSWORD` z `.env`.

5 blednych prob logowania z jednego adresu blokuje logowanie na 15 minut.

Zapomniane haslo:

    docker exec -u node cloudron-deployer node src/reset-password.js            # nowe haslo w odpowiedzi
    docker exec -u node cloudron-deployer node src/reset-password.js NoweHaslo  # wlasne haslo

Po zmianie lub resecie hasla wszystkie sesje sa wylogowane.

## Instalacja w Cloudronie (pakiet spolecznosci)

Wymaga Cloudrona 9.1 lub nowszego. W Cloudronie: App Store -> Community -> wklej adres:

    https://github.com/gadziunet/cloudron-deployer/blob/main/CloudronVersions.json

albo z terminala: `cloudron install --versions-url <adres wyzej>`.

Logowanie przez Cloudron (OIDC) dziala od razu. Klucz szyfrowania tworzy sie sam w `/app/data`.

### Wydania (dla autora)

1. Tag `vX.Y.Z` (wersja stabilna, np. `v2.1.1`) albo `vX.Y.Z-N` (wersja testowa, np. `v2.1.0-1`) buduje obraz
   i dopisuje wersje do `CloudronVersions.json` na `main` ze stanem `testing`. Numer wersji z tagu
   trafia do obrazu (`APP_VERSION`) i widac go w naglowku aplikacji.
2. Po sprawdzeniu: GitHub -> Actions -> "Wersja Cloudron" -> wersja + `published`.
   Tam tez mozna wycofac wersje (`revoked`).

Zmiany do wersji wpisuj w `CHANGELOG` (sekcja `[X.Y.Z]`; wersje testowe `X.Y.Z-N` biora ta sama sekcje).
Wersje podnosisz razem w `package.json`, `package-lock.json` i `CloudronManifest.json`.

Uwaga: Cloudron traktuje `-N` jako numer wydania pakietu, nie jako wersje testowa, wiec `X.Y.Z-N`
jest dla niego WYZSZE niz `X.Y.Z` (np. `2.1.0` < `2.1.0-1` < `2.1.1`). Po wydaniu `X.Y.Z-N` kolejne
wydanie to `X.Y.Z-(N+1)` albo wyzszy numer (np. `X.Y.(Z+1)`), nigdy samo `X.Y.Z`. Opis aplikacji: `DESCRIPTION.md`,
wiadomosc po instalacji: `POSTINSTALL.md`.

## Docker Compose

    cp .env.example .env      # uzupelnij ADMIN_USERNAME i ADMIN_PASSWORD (APP_SECRET zalecany)
    docker compose up -d

Obraz (`ghcr.io/gadziunet/cloudron-deployer`) buduje GitHub Actions: tag `edge` to ostatni commit z `main`,
tagi `vX.Y.Z` daja wersje `X.Y.Z`, `X.Y` i `latest` (tagi testowe `vX.Y.Z-N` nie zmieniaja `latest`).

Aplikacja powinna stac za reverse proxy z HTTPS pod adresem `APP_URL`.
Dane (baza) sa w wolumenie `cloudron-deployer-data`.
Kontener startuje jako root, ustawia wlasciciela katalogu danych i dalej dziala jako uzytkownik `node`.

Budowanie lokalnie zamiast pobierania: `docker build -t cloudron-deployer .` i w compose zamien `image:` na `cloudron-deployer`.

## Zmienne srodowiskowe

| Zmienna | Opis |
|---|---|
| `APP_SECRET` | klucz do szyfrowania tokenow w bazie (min. 16 znakow); zmiana uniewaznia zapisane tokeny. Bez niego klucz tworzy sie sam w pliku `app_secret` w katalogu danych |
| `ADMIN_USERNAME` | login konta, zakladanego przy pierwszym starcie (domyslnie `admin`) |
| `ADMIN_PASSWORD` | haslo tego konta, tylko przy pierwszym starcie; puste = wygenerowane i wypisane w logach |
| `APP_URL` | publiczny adres aplikacji, np. `https://deployer.example.com` (opcjonalnie, wlacza ciasteczko Secure dla https://) |
| `SECURE_COOKIE` | domyslnie `true`, gdy `APP_URL` to https:// |
| `SESSION_MINUTES` | wygasanie sesji po bezczynnosci (domyslnie 120) |
| `DEFAULT_LANGUAGE` | jezyk, gdy przegladarka nie podaje obslugiwanego: `en` (domyslnie), `pl`, `de` |

Przejscie z wersji 1.x: przy pierwszym starcie stare konto `admin` i sesje sa usuwane,
ustawienia, serwery i historia zostaja. W Docker Compose konto zaklada sie na nowo
z `ADMIN_USERNAME` i `ADMIN_PASSWORD`.

## Aktualizacja i instalacja

Przycisk "Wdroz" robi `cloudron update` istniejacej aplikacji (jej domena musi byc na serwerze).
Przycisk "Zainstaluj nowa" robi `cloudron install` pod wpisana pelna domena, gdy aplikacji jeszcze nie ma.
Przed instalacja aplikacja sprawdza, czy domena pasuje do domen skonfigurowanych w Cloudronie.

Dodatkowe domeny: jesli manifest aplikacji ma `httpPorts`, przy "Zainstaluj nowa" pojawia sie okienko
z polem na kazda dodatkowa domene (propozycja: `defaultValue` + domena glowna, np. `api.example.com`).
Domeny sa zapamietywane dla repozytorium i serwera. Przy "Wdroz" zostaja domeny ustawione w Cloudronie;
jesli nowa wersja wymaga dodatkowej domeny, ktorej zainstalowana aplikacja nie ma, wdrozenie jest zatrzymane.

## Wiele serwerow

Kazdy serwer Cloudron ma w ustawieniach rodzaj (testowy lub produkcyjny). Na stronie repozytorium wybierasz
konkretny serwer z listy, a domena aplikacji jest zapamietywana osobno dla kazdej pary repozytorium i serwer.
Przy serwerze produkcyjnym aplikacja pyta o potwierdzenie przed wdrozeniem.

## Strona glowna, repozytorium i historia

- **Strona glowna**: repozytoria ze wszystkich kont Git z najnowsza wersja i data. Plakietka **Nowa wersja**
  pojawia sie, gdy najnowsza wersja jest wyzsza niz wersja z ostatniego udanego wdrozenia w historii
  (na dowolny serwer). Repozytorium, ktorego jeszcze nie wdrazales, nie ma plakietki.
- **Strona repozytorium**: linia "Ostatnio wdrozono" (serwer, domena, tag, data). Wybrany serwer jest
  zapamietywany w bazie aplikacji osobno dla kazdego repozytorium, wiec dziala na kazdym urzadzeniu
  i po restarcie. Gdy nic nie jest zapisane, aplikacja bierze serwer z ostatniego udanego wdrozenia.
- **Historia**: wszystkie wdrozenia ze statusem; klikniecie wiersza pokazuje log.
- Wersja aplikacji jest w lewym gornym rogu, obok nazwy.

## Testy

    npm test

## Licencja

AGPL-3.0, zobacz [LICENSE](LICENSE).

# Plan: Cloudron Deployer 2.0

Cel: publiczna aplikacja dla społeczności Cloudrona (licencja AGPL-3.0), instalowana z linku
jako pakiet społeczności Cloudron (`CloudronVersions.json`) albo przez Docker Compose.

## Etapy

1. **Logowanie** - w Cloudronie przez OIDC (każdy zalogowany ma pełny dostęp),
   w Docker Compose jedno konto z loginem i hasłem (`ADMIN_USERNAME`, `ADMIN_PASSWORD` przy pierwszym starcie).
2. **Pakiet społeczności Cloudron** - `CloudronManifest.json` z dodatkami `oidc` i `localstorage`,
   `APP_SECRET` tworzony automatycznie, `CloudronVersions.json` w repozytorium, publiczny obraz
   na ghcr.io, wydania najpierw jako `testing`, potem `published`.
3. **Języki PL, EN, DE** - teksty w `public/locales/*.json`, serwer zwraca kody błędów,
   język z przeglądarki i ręczny przełącznik, test kompletności tłumaczeń.
4. **Konta Git i rejestry (podstawa)** - osobne sekcje w ustawieniach: "Konta Git" i "Rejestry",
   wiele kont naraz, repozytorium rozpoznawane jako konto + ścieżka, dla repozytorium wybór
   rejestru i nazwy obrazu. Na start GitHub i ghcr.io z migracją obecnych danych.
5. **Gitea i Forgejo** - wspólny kod, wbudowany rejestr proponowany automatycznie.
6. **GitLab** - zagnieżdżone grupy, rejestr GitLab (także własny serwer).
7. **Pozostałe rejestry** - Docker Hub i dowolny rejestr zgodny z Docker Registry v2.
8. **Synchronizacja rejestrów na serwery Cloudron i strona główna** - na stronie głównej
   repozytoria ze wszystkich kont (pogrupowane po koncie), nowe widoczne od razu,
   ukrywanie w ustawieniach, przełącznik "pokaż ukryte".
9. **Wydanie publiczne** - README EN + PL, CHANGELOG, zrzuty ekranu na przykładowych danych,
   link do instalacji w Cloudronie.

Po wydaniu: powiadomienia Pushover, powrót do poprzedniego tagu.

## Stan

- [x] Etap 1
- [x] Etap 2
- [x] Etap 3
- [x] Etap 4 (dodawanie dowolnego rejestru v2 jest już gotowe; w etapie 7 zostaje Docker Hub)
- [x] Etap 5
- [ ] Etap 6
- [ ] Etap 7
- [ ] Etap 8
- [ ] Etap 9

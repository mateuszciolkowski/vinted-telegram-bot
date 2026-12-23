# Vinted → Telegram

Bot wysyła na Telegrama nowe ogłoszenia z Twoich wyszukiwań: zdjęcie, cena, marka, rozmiar i przycisk do oferty. Filtry ustawiasz w panelu w przeglądarce.

## Start na serwerze (Docker)

1. W Telegramie napisz do **@BotFather**, wyślij `/newbot` i skopiuj token.
2. W folderze projektu: `cp .env.example .env`, potem wpisz token i długie hasło do panelu.
3. `docker compose up -d --build`
4. Od razu napisz do swojego bota `/start`. Właścicielem zostaje pierwsza osoba, która to zrobi; resztę bot ignoruje.
5. Otwórz panel (niżej), ustaw filtry, zapisz.

Logi: `docker compose logs -f`

Bez Dockera (Node.js 20.6+, bez `npm install`): `npm start`.

## Coolify

Nowy zasób z tego repo, build pack **Docker Compose**, plik `/docker-compose.coolify.yml`. W zmiennych ustaw `TELEGRAM_TOKEN` i `PANEL_PASSWORD`, a domenę usługi `bot` wpisz z portem kontenera: `https://twoja-domena:8080`.

## Dostęp do panelu

Panel słucha tylko lokalnie na serwerze, na porcie 8080. Login dowolny, hasło z `.env`.

- **Tunel SSH**, najprościej: `ssh -L 8080:localhost:8080 user@serwer`, potem http://localhost:8080
- **Własna domena z HTTPS**, np. Caddy: `bot.twojadomena.pl { reverse_proxy localhost:8080 }`

Nie wystawiaj portu 8080 wprost do internetu: hasło szłoby bez szyfrowania.

## Filtry

Panel pobiera listy (kategoria, marka, rozmiar, stan, kolor, materiał itd.) z Vinted. Jeśli Vinted je zablokuje, ustaw filtry na samym Vinted i wklej link w panelu albo użyj zakładki „Do łowcy”. Wszystkie filtry z linku przechodzą do bota.

## Komendy w Telegramie

- wklejony link: dodaje wyszukiwanie
- `/dodaj Nazwa LINK`: dodaje z własną nazwą
- `/lista`, `/usun NUMER`

## Warto wiedzieć

- Pierwsze sprawdzenie po dodaniu, edycji lub wznowieniu tylko zapamiętuje obecne oferty. Powiadomienia dostajesz od następnych.
- Minimalny odstęp to 60 s. Po błędach bot sam zwalnia, maksymalnie do godziny.
- Vinted nie ma publicznego API do wyszukiwania. Bot używa wewnętrznych endpointów strony, więc może przestać działać po zmianach albo zostać zablokowany, a automatyczne odpytywanie może być niezgodne z regulaminem. Bot nie loguje się na Twoje konto.

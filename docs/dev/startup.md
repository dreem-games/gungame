# Настройка проекта и разработка

GunGame состоит из браузерного клиента без физического движка (Phaser 4) и авторитетного сервера (Node.js 26 + Matter.js + `ws`), который всегда отвечает за игровой мир по протоколу `v: 3`.

## Требования

- **Node.js 26 LTS** — строго диапазон `>=26 <27` (поле `engines.node` в `package.json`): сервер исполняет `.ts` файлы нативным type stripping Node 26. В корне лежит `.nvmrc` со значением `26`; если используется nvm, выполните:
    ```bash
    nvm use
    ```
    Если системный Node отличается от 26 (например v24 или v22), переключайте версию через nvm, Volta, devenv или Nix перед запуском команд.
- **npm** из комплекта Node 26. Поле `packageManager` в `package.json` намеренно отсутствует — отдельного пина менеджера пакетов через Corepack не требуется.
- **Установка зависимостей — только `npm ci`:** основной и воспроизводимый способ установки — `npm ci`, который ставит точные версии из `package-lock.json` и не переписывает lockfile (в отличие от `npm install`, который используется только при осознанном изменении зависимостей через PR).

### Воспроизводимая среда с devenv / Nix

Если на машине установлены Nix и devenv, можно войти в окружение проекта без ручной установки Node:

```bash
devenv shell
gg-install    # выполняет npm ci
```

В `devenv.nix` включён `languages.javascript` на пакете `nodejs_26` (с npm), добавлены `git`, `jq` и `actionlint`. Для каждого скрипта из `package.json` автоматически создаётся команда с префиксом `gg-` (двоеточия и слэши в имени заменяются на дефис): `npm run typecheck` доступен как `gg-typecheck`, `npm run format:check` — как `gg-format-check`, `npm run test:e2e` — как `gg-test-e2e`.

## Быстрый старт локально

1. Склонируйте репозиторий и переключитесь на ветку `web` (или рабочую ветку задачи).
2. Установите зависимости:
    ```bash
    npm ci
    ```
3. Запустите dev-окружение:
    ```bash
    npm run dev
    ```
4. Откройте адрес Vite в браузере (по умолчанию `http://localhost:5173/`).

Отдельный терминал с сервером для разработки **не нужен**: команда `npm run dev` одновременно поднимает Vite и игровой WebSocket-сервер на пути `/ws` **на одном порту**. Это делает плагин `gameWs` в `vite.config.mts`: в хуке `configureServer` он создаёт `GameServer` с `embedded: true` на HTTP-сервере Vite.

- Клиент в браузере по умолчанию строит адрес подключения сам (`defaultWebSocketUrl` в `shared/sessionEnv.ts`): `ws://<location.host>/ws` (или `wss://` при HTTPS-странице), без query-параметров.
- `GameServer` в режиме Vite перехватывает только upgrade на путь `/ws`. Остальные WebSocket-upgrade запросы (включая собственный канал HMR Vite с subprotocol `vite-hmr`) не трогаются и обслуживаются самим Vite — горячая перезагрузка модулей работает вместе с игрой.
- При закрытии HTTP-сервера Vite, программной остановке сервера (`closeServer` / `closePreviewServer`) плагин корректно вызывает `stop()` всех созданных экземпляров `GameServer` и снимает их слушатели `'upgrade'`, не оставляя висящих таймеров и портов.
- Открытие игры в двух независимо открытых вкладках браузера даёт двух разных игроков (у них разный `sessionStorage`). Если продублировать вкладку с активной сессией кнопкой «Дублировать» (браузер клонирует `sessionStorage`), вторая вкладка подхватит ту же сессию по `sessionToken`, а первая получит код `4001` и оверлей `replaced` — это штатная защита сессии.

## Автономный сервер (`npm run server`) и сборка (`npm run preview`)

Когда клиент и сервер запускаются раздельно:

```bash
npm run server
```

Это запускает `node server/main.ts` напрямую (нативное исполнение TypeScript без сборки сервера). Параметры через переменные окружения:

| Переменная                | По умолчанию                      | Назначение                                                                                                                                                                                       |
| ------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HOST`                    | `127.0.0.1`                       | Адрес привязки HTTP/WebSocket сервера (для внешних подключений — `0.0.0.0` или конкретный IP интерфейса).                                                                                        |
| `PORT`                    | `8080`                            | Порт прослушивания. `PORT=0` просит ОС выбрать свободный эфемерный порт (удобно в тестах).                                                                                                       |
| `ALLOWED_ORIGINS`         | пусто (только same-host `Origin`) | Дополнительные разрешённые Origin через запятую, например `ALLOWED_ORIGINS=https://app.example.com,https://cdn.example.com`.                                                                     |
| `GUNGAME_BOSSES`          | не задана (1 босс)                | `0` отключает автономного босса-робота; без этой переменной или при любом значении кроме `0` на карте один босс. Аналогично действует для встроенного `/ws` в `npm run dev` и `npm run preview`. |
| `GAME_SERVER_METRICS_LOG` | не задана                         | Значение `1` включает печать JSON-метрик сервера (`event: "metrics"`, tick, online, eventLoopP95Ms, simulateP95Ms, broadcastP95Ms, shotsFired) раз в 2 с.                                        |

Особенности жизненного цикла автономного сервера:

- После **реального** события `listening` печатается ровно одна строка JSON вида `{"event":"listening","port":8080}` (для `PORT=0` здесь будет фактически выданный ОС порт). Именно по этой строке ждут готовности тесты и CI.
- На автономном HTTP-сервере отвечает healthcheck `GET /healthz` — код `200`, тело `ok`. На остальные HTTP GET-маршруты автономный сервер отвечает `404` (статику он не раздаёт — её отдаёт Nginx, `vite preview` или хостинг). Путь WebSocket — строго `/ws`; upgrade на другой путь в standalone получает HTTP `404`, битый URL запроса — HTTP `400`, недопустимый `Origin` — HTTP `403`.
- По сигналам `SIGTERM` и `SIGINT` выполняется асинхронный `gameServer.stop()`: останавливаются интервалы цикла тиков, heartbeat и метрик, закрываются клиентские сокеты, `WebSocketServer` и собственный `http.Server`, снимается обработчик `'upgrade'`, после чего процесс завершается естественно с кодом 0. Упавшая при старте ошибка `listen` (например занятый порт) выставляет код возврата 1.

Клиентскую сборку и её превью запускают так:

```bash
npm run build      # npm run typecheck (tsc --noEmit по всему проекту) + vite build → dist/
npm run preview    # vite preview: раздаёт dist/ И обслуживает игровой /ws
```

Плагин `gameWs` реализует не только `configureServer`, но и **`configurePreviewServer`**, поэтому `npm run preview` самодостаточен: собранный production-клиент из `dist/` подключается к встроенному игровому серверу на том же порту `/ws`, а тестовый хук `window.__GAME__` в прод-сборке отсутствует (он выставляется только при `import.meta.env.DEV` в `src/main.ts`).

## Игра по локальной сети (LAN)

Когда играете через `npm run dev` по локальной сети, откройте порт Vite на всех интерфейсах:

```bash
npm run dev -- --host 0.0.0.0 --port 5173
```

С других устройств (телефон, другой ПК в той же сети) откройте `http://<LAN-IP-компьютера>:5173/`. Поскольку клиент ходит WebSocket'ом на тот же `location.host` и путь `/ws`, дополнительный порт открывать **не нужно** — нужно лишь разрешить входящие соединения на порт Vite (5173) в брандмауэре хоста. Заголовок `Origin` браузера (`http://<LAN-IP>:5173`) совпадает по `host` с заголовком `Host` запроса, поэтому проверка `Origin` проходит без `ALLOWED_ORIGINS`.

Если клиент и сервер находятся на **разных хостах или доменах** (например статика на одном домене, а `npm run server` на другом), работают два условия:

1. **Политика `Origin` на сервере (`isOriginAllowed` в `server/GameServer.ts`):**
    - отсутствующий или пустой заголовок `Origin` **разрешён** — это позволяет подключаться CLI-ботам, скриптам на `ws` и тестам без браузера;
    - если `Origin` присутствует, он должен корректно парситься как URL, и тогда доступ разрешён, когда `origin.host` **равен заголовку `Host` запроса** (совпадают и домен, и порт), **ИЛИ** `Origin` входит в `ALLOWED_ORIGINS` (сравниваются либо точная строка записи, либо нормализованный `new URL(...).origin` записи с `origin` браузера);
    - при несовпадении сервер отклоняет HTTP upgrade ответом `403 Forbidden` до создания сессии, а клиент показывает оверлей потери соединения. Указывайте в `ALLOWED_ORIGINS` точную схему и хост фронтенда (например `https://app.example.com`, а не `https://app.example.com/` с лишними путями и не голое имя домена без схемы).
2. **Адрес сервера у клиента через `VITE_WS_URL`:** в `NetworkManager` адрес берётся через `defaultWebSocketUrl(metaEnv?.VITE_WS_URL)`. Если `VITE_WS_URL` задана, она используется **как есть**, без добавления пути автоматически. Поэтому задавайте полный URL с протоколом `ws://` или `wss://` и путём `/ws` (без query-параметров), например при сборке клиента:
    ```bash
    VITE_WS_URL="wss://game.example.com/ws" npm run build
    ```
    Или для локального standalone-сервера при dev-запуске Vite:
    ```bash
    VITE_WS_URL="ws://127.0.0.1:8080/ws" npm run dev
    ```
    При кросс-доменном подключении (`Origin` клиента отличается от `Host` игрового сервера) не забудьте передать серверу `ALLOWED_ORIGINS` с Origin клиентского сайта. Для страницы, открытой по `https://`, браузер не пустит незащищённый `ws://` (смешанный контент) — используйте `wss://` через TLS на Nginx.

## Nginx reverse proxy (production-развёртывание вручную)

Для ручного production-контура на VPS типична схема: Nginx терминирует TLS, раздаёт собранный `dist/` и проксирует WebSocket `/ws` на отдельный процесс `npm run server` (`127.0.0.1:8080`). Запуск сервера под `systemd` описан в разделе про NixOS-модуль ниже.

Пример полного серверного блока Nginx:

```nginx
server {
    listen 443 ssl;
    server_name game.example.com;

    ssl_certificate     /etc/letsencrypt/live/game.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/game.example.com/privkey.pem;

    root /srv/gungame/dist;
    index index.html;

    # Только точный путь /ws уходит на игровой сервер
    location = /ws {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;
        proxy_read_timeout 75s;
    }

    location = /index.html {
        add_header Cache-Control "no-store" always;
    }

    location = /version.json {
        add_header Cache-Control "no-store" always;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Важные детали этого блока:

- **`proxy_set_header Host $http_host;` обязателен.** По умолчанию Nginx перезаписывает заголовок `Host` именем апстрима (`127.0.0.1:8080`). Тогда `origin.host` браузера (`game.example.com`) не совпадёт с `headers.host` (`127.0.0.1:8080`), и проверка `Origin` на сервере закроет соединение с `403`. Передача `$http_host` сохраняет и домен, и нестандартный порт ровно так, как их видит браузер в адресной строке.
- `proxy_http_version 1.1`, `Upgrade $http_upgrade` и `Connection "upgrade"` обязательны для WebSocket handshake.
- Сервер рассылает протокольный `ping` всем подключённым сокетам каждые **30 с** (`HEARTBEAT_INTERVAL_MS` = 30000 мс), а браузеры и `ws` отвечают `pong` автоматически. Этого достаточно, чтобы соединение не простаивало: `proxy_read_timeout` ставится **больше интервала ping** — `75s` даёт двукратный запас (стандартные `65s` тоже больше 30 с).
- Basic Auth на уровне Nginx (если включён) не заменяет проверку `Origin` и не мешает ей: браузер при handshake всё равно присылает домен страницы в `Origin`.
- **Зачем `Cache-Control: no-store` для `/index.html`.** Статика релиза лежит в Nix store, где `mtime` всех файлов — `01.01.1970`: без `Cache-Control` браузер включает эвристический кэш (~10% от возраста файла, т.е. годами) и держит старый HTML даже по той же ссылке. Одного `no-cache` мало: Nginx строит ETag как `mtime-размер`, поэтому у нового `index.html` того же байтового размера ETag и `Last-Modified` совпадают со старыми и ревалидация возвращает `304 Not Modified` со старым телом. `no-store` не даёт браузеру хранить HTML в кэше вообще — любой заход по той же ссылке и F5 забирают свежий `index.html` полным ответом `200` (HTML крошечный, а хешированные JS/CSS и ассеты `?v=` кэшируются по-прежнему). Оба `location` (`location /` делает внутренний редирект в `/index.html` через `try_files`/`index`, и запрос `/` тоже попадает в `location = /index.html`) задают этот заголовок; они же добавлены и в `devenv.nix`. На боевом внешнем деплой-контроллере (его Nginx живёт вне репозитория — см. [контракт внешнего деплой-контроллера](../agents/deployment.md), статика в `<outputs.frontend>/share/gungame/`) эти два `location` рекомендуется продублировать вручную: сам репозиторий внешний Nginx не перенастраивает, но **автоперезагрузка клиента работает и без этой правки** за счёт предварительного `fetch(..., { cache: 'reload' })` ниже.
- **`version.json` и автоперезагрузка клиента.** При `vite build` плагин `buildVersionPlugin` (`vite.config.mts`) кладёт в `dist/version.json` JSON `{"build": "..."}` с тем же значением `assetVersion`, которое вшито в бандл через `import.meta.env.VITE_ASSET_VERSION`. Рядом через `define` вшивается `import.meta.env.VITE_COMMIT_HASH` — короткий 7-символьный хэш коммита из `resolveCommitHash` (приоритет: `process.env.VITE_COMMIT_HASH`, в Nix-сборке задаётся `flake.nix`/`nix/packages.nix` из `self.shortRev`; затем `GITHUB_SHA`; затем `git rev-parse --short=7 HEAD`; фолбэк `dev`) — он показывается строкой `Сборка: <hash>` во второй строке футера корня меню (Esc / Start) и не требует pre-commit хуков или правки отслеживаемых файлов; в `vite dev` тот же путь отдаёт middleware с `Content-Type: application/json; charset=utf-8` и `Cache-Control: no-store` (поэтому проверка работает и в dev, и на `vite preview`, и на любом статическом хостинге без backend-маршрута). Контроллер `src/core/autoReload.ts` (`AutoReloader`) запускается один раз на всю жизнь страницы в `src/main.ts` и работает на любой стадии (подключение, бой, оверлей `version-mismatch`, обрыв связи): опрашивает `/version.json` с `fetch(..., { cache: 'no-store' })` каждые 30 с (первая проверка через 10 с) и при возвращении на вкладку (`visibilitychange` на `document` при `document.visibilityState === 'visible'`, подписка в `main.ts` с отпиской в `import.meta.hot.dispose` вместе с `reloader.stop()`; внешние проверки ограничены зазором 5 с и защитой от параллельных fetch), а при `network.connectionState === 'version-mismatch'` проверяет условие каждые 3 с и запрашивает свежий `version.json` (перезагрузка идёт только когда `build` в нём отличается от текущего — сам `close 4002` при неизменной сборке статики страницу не перезагружает, сохраняя существующий контракт `version-mismatch`). Если полученный `build` отличается от текущего — перезагружает страницу через `createCacheRefreshingReload` (`src/core/autoReload.ts`): сначала безусловно обновляет запись HTML в HTTP-кэше запросом текущего URL с `cache: 'reload'` (без query-параметров в адресной строке и без `If-None-Match`), затем вызывает `location.reload()` (при зависании/ошибке этого fetch перезагрузка всё равно выполняется по таймауту 3 с, повторный вызов идемпотентен). Поэтому клиент получает новый HTML по тому же URL даже на внешнем Nginx без правки заголовков; в оверлее `version-mismatch` ручное обновление остаётся запасным вариантом.
- **Антицикл перезагрузок.** Перед каждым `location.reload()` в `sessionStorage` под ключом `gungame.autoReload` синхронно (до перезагрузки) записывается `{ targetBuild, attempts, lastAtMs }` с wall-clock меткой `Date.now()`. Между любыми двумя авто-перезагрузками выдерживается минимум **20 с** (даже при переводе системных часов назад), а на один и тот же `targetBuild` выполняется не более **3 попыток**. Поэтому при rolling-деплое, когда статика и сервер обновляются не одновременно, вкладка не уходит в вечный цикл и не перезагружается после каждого ответа `4002`, а выход нового релиза (`targetBuild` изменился) снова получает свежий счётчик после общего 20-секундного зазора.
- **Перезагрузка не создаёт нового игрока.** `sessionToken` хранится в `sessionStorage`, переживает `location.reload()` и остаётся в той же вкладке. Сервер держит отключённую сессию в grace-период **15 с** (`sessionGraceMs`), перезагрузка страницы занимает около 1–2 с, поэтому `hello` с прежним `sessionToken` попадает в resume: игрок возвращается с тем же `playerId` и прежней позицией/состоянием (токен сессии при resume сервер штатно ротирует и присылает новый в `welcome`). Новый игрок появляется только в другой вкладке с собственным `sessionStorage`.

### Статический хостинг без `/ws`

**Статический хостинг без `/ws` не работает как игра.** Игра не имеет офлайн-режима и не запускает локальную симуляцию мира в браузере. Если просто залить содержимое `dist/` на чисто статический хостинг (GitHub Pages, Netlify, Vercel static, S3 без прокси) и не обеспечить ни reverse-proxy `/ws` до запущенного сервера, ни сборку с `VITE_WS_URL` на живой игровой сервер с разрешённым `ALLOWED_ORIGINS`, WebSocket не сможет выполнить handshake. Клиент останется на оверлее «Подключение к серверу…», а после первого закрытия сокета — на «Соединение потеряно — нажмите ENTER или A на геймпаде». Для игры всегда нужен живой авторитетный `GameServer` с доступным путём `/ws`.

## Сборка и пакеты через Nix

### Платформы и команды

`flake.nix` задаёт два списка систем:

- `packageSystems` — **`x86_64-linux` и `aarch64-linux`**: для них собираются `packages` (`gungame-server`, `gungame-frontend`, а `default` = `gungame-server`) и вычисляются `checks` (пакеты + проверка `nixos-module`).
- `formatterSystems` — оба Linux-списка **плюс `aarch64-darwin`**: только для форматтера `nixfmt-tree` (`nix fmt`). На `aarch64-darwin` пакеты и NixOS-проверки в flake не объявлены — поддержка macOS здесь best-effort только на уровне форматтера (платформа `x86_64-darwin` в flake вообще не перечислена).

Команды проверки и сборки (на машине с установленным Nix с flakes):

```bash
nix flake check --print-build-logs
nix build .#gungame-server
nix build .#gungame-frontend
# Для ARM Linux (на ARM-хосте или настроенном remote builder):
nix build .#packages.aarch64-linux.gungame-server
nix build .#packages.aarch64-linux.gungame-frontend
```

Что лежит в результатах сборки:

- `.#gungame-frontend` — собранная статика клиента в каталоге `share/gungame/` (результат `npm run build` → `dist/`).
- `.#gungame-server` — каталог `lib/gungame/` с `server/`, `shared/`, `package.json` и production `node_modules`, а также обёртка `bin/gungame-server`.

В CI джоба `Nix packages` выполняет `nix flake check --print-build-logs`, собирает серверный пакет, измеряет `du -sb "$out/lib/gungame/node_modules"` и падает, если размер **≥ 10 MiB** (`10 * 1024 * 1024` байт), запускает собранный `$out/bin/gungame-server` с `PORT=0 HOST=127.0.0.1` вне песочницы до строки `"event":"listening"` в логе и проверяет через `nix eval --raw` вычислимость `drvPath` обоих пакетов для `aarch64-linux`.

### `importNpmLock` и состав серверного пакета

Пакеты в `nix/packages.nix` собираются через `pkgs.buildNpmPackage` с зависимостями от `pkgs.importNpmLock { npmRoot = ../.; }` и `npmConfigHook = pkgs.importNpmLock.npmConfigHook`, а `nodejs` — `pkgs.nodejs_26`. Поскольку Nix получает дерево пакетов и хеши напрямую из `package-lock.json`, **ручной пересчёт хеша зависимостей в Nix при изменении lockfile не нужен**: PR Dependabot, меняющие только `package.json`/`package-lock.json`, проходят Nix-проверку без правок файлов в `nix/`. Исходники для пакетов выбираются явно через `lib.fileset` (`serverSource` — только `package.json`, `package-lock.json`, `server`, `shared`), поэтому новые файлы попадают в сборку лишь после коммита в разрешённые каталоги.

Серверный пакет намеренно минимален:

- собирается с `npmInstallFlags = [ "--omit=dev" ]` и `dontNpmBuild = true` (компилировать TypeScript не нужно — серверный пакет запускает исходные `.ts` нативно под Node 26);
- runtime-зависимости в `package.json` (ключ `dependencies`) — строго **`matter-js` и `ws`** (`phaser` и `simplex-noise` лежат в `devDependencies` как зависимости сборки/инструментов клиента, хотя `simplex-noise` используется процедурной генерацией текстур клиента — и серверный пакет не тянет ни Phaser ~118 МБ, ни лишний клиентский код);
- фактический размер `node_modules` сервера — около **1,5–2 МБ** вместо прежних ~119 МБ;
- `bin/gungame-server` создаётся `makeWrapper` и вызывает `${pkgs.nodejs_26}/bin/node $out/lib/gungame/server/main.ts` — нативный запуск `.ts` под Node 26 с рабочим каталогом `lib/gungame`.

### NixOS модуль `services.gungame`

**Важно про путь импорта и дефолт пакета:** `flake.nix` экспортирует `nixosModules.gungame` (и `nixosModules.default` с тем же значением) как **обёртку** над файлом `nix/modules/gungame.nix`:

```nix
{ pkgs, ... }: {
  imports = [ (import ./nix/modules/gungame.nix) ];
  services.gungame.package = lib.mkDefault self.packages.${pkgs.stdenv.hostPlatform.system}.gungame-server;
}
```

Сам файл `nix/modules/gungame.nix` объявляет опцию `package` **без собственного `default`** (иначе модуль не знал бы, откуда взять пакет flake без `specialArgs`). Дефолт даёт именно flake-обёртка через `lib.mkDefault`. Поэтому:

- при подключении модуля **из flake** (`inputs.gungame.nixosModules.gungame`) достаточно написать `services.gungame.enable = true;` — параметр `services.gungame.package` **не обязателен**, он получит рабочий пакет `gungame-server` этой системы;
- если задать `services.gungame.package = ...` явно, ваше значение **перекрывает** `lib.mkDefault` без конфликта приоритетов;
- если импортировать файл `nix/modules/gungame.nix` напрямую мимо `flake.nix` (в обход `nixosModules.gungame`), обёртки с `mkDefault` там не будет и `package` придётся задать вручную.

Все опции модуля `services.gungame` (ровно те, что объявлены в `nix/modules/gungame.nix`):

| Опция                      | Тип и значение по умолчанию                                       | Куда попадает в сервис                                                                                     |
| -------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `services.gungame.enable`  | `bool`, по умолчанию `false` (`mkEnableOption`)                   | Включает systemd-сервис `gungame-server.service`                                                           |
| `services.gungame.package` | `package`, дефолт ставится обёрткой `flake.nix` (`lib.mkDefault`) | Пути `ExecStart = "${cfg.package}/bin/gungame-server"` и `WorkingDirectory = "${cfg.package}/lib/gungame"` |
| `services.gungame.address` | `str`, по умолчанию `"127.0.0.1"`                                 | Переменная окружения `HOST`                                                                                |
| `services.gungame.port`    | `port`, по умолчанию `8080`                                       | Переменная окружения `PORT` (строкой)                                                                      |

Опции `openFirewall` в модуле **нет**, и модуль **не настраивает** Nginx, TLS, домены или `ALLOWED_ORIGINS`: открытие портов брандмауэра и reverse proxy остаются на стороне конфигурации конкретного хоста (рекомендуемая схема — оставить `address = "127.0.0.1"` и выпускать наружу только Nginx по `443`, проксируя `/ws` с `proxy_set_header Host $http_host;`).

Пример фрагмента `configuration.nix` (с подключённым flake-входом `gungame` и импортом `gungame.nixosModules.gungame` в `imports`):

```nix
{ ... }:
{
  imports = [
    # ... ваши импорты, включая inputs.gungame.nixosModules.gungame
  ];

  services.gungame = {
    enable = true;
    address = "127.0.0.1";
    port = 8080;
    # package = ...;  # необязательно: при импорте flake-модуля уже задан через lib.mkDefault
  };
}
```

Сервис `systemd.services.gungame-server` запускается с харденингом:

- `wantedBy = [ "multi-user.target" ]`, `after` и `wants` = `network-online.target`;
- окружение `HOST = cfg.address`, `PORT = toString cfg.port`, `NODE_ENV = "production"`;
- `Type = "simple"`, `ExecStart = "${cfg.package}/bin/gungame-server"`, `WorkingDirectory = "${cfg.package}/lib/gungame"`;
- автоперезапуск `Restart = "on-failure"` с паузой `RestartSec = 2` (штатный выход с кодом 0 по SIGTERM не перезапускает сервис);
- `DynamicUser = true`, `NoNewPrivileges = true`, `PrivateTmp = true`, `ProtectHome = true`, `ProtectSystem = "strict"`, `RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ]`.

**Дешёвая проверка модуля в `nix flake check`:** в `checks.<system>.nixos-module` (`flake.nix`) строится `lib.nixosSystem` с модулями `self.nixosModules.gungame` и `{ services.gungame.enable = true; system.stateVersion = "24.11"; }` — **без явного `package`**, что доказывает работоспособность дефолта `mkDefault`. Nix лениво вычисляет только `config.systemd.services.gungame-server` (без сборки ядра Linux и полного системного `toplevel`), проверяет Nix-утверждения (`assert`): в `ExecStart` есть `/bin/gungame-server` и путь `packages.gungame-server.outPath`, `WorkingDirectory == "${packages.gungame-server}/lib/gungame"`, `environment.NODE_ENV == "production"` и `serviceConfig.Restart == "on-failure"`, и собирает пустой проверочный derivation через `pkgs.runCommand "gungame-nixos-module-check" {} "touch $out"`. Выполняется за секунды.

### Профиль `devenv` для production-подобного локального запуска

`devenv.nix` воспроизводит контракт «статика + same-origin WebSocket через Nginx» на отдельных loopback-портах:

- процесс `processes.gungame-server` запускает `HOST=127.0.0.1 PORT=18082 npm run server` (отдельный Node 26 сервер);
- сервис `services.nginx` слушает `http://127.0.0.1:18083`, раздаёт `root ${projectRoot}/dist`, делает SPA fallback `try_files $uri $uri/ /index.html` и проксирует `location = /ws` на `http://127.0.0.1:18082` с заголовками `Upgrade`, `Connection "upgrade"`, `Host $http_host` и `proxy_read_timeout 65s` (ping каждые 30 с держит соединение активным);
- скрипт `gg-production` экспортирует `NODE_ENV=production`, выполняет `npm run build` (собирает свежий `dist/`) и запускает `exec devenv up` (поднимает процесс сервера и Nginx). Базовый `env.NODE_ENV` в остальном devenv остаётся `"development"`.

Запуск: `devenv shell`, затем `gg-production` и открыть `http://127.0.0.1:18083/`.

## Артефакты релизов и их имена

Релизные workflow и скрипты подробно разобраны в `docs/agents/deployment.md`. Здесь — контракт имён и локальной упаковки, без вымышленных старых тегов вроде общего `gungame-build-cache` (такого сборочного потока больше нет).

- **Веточные сборочные релизы** публикуются как prerelease в GitHub Releases с отдельным тегом на каждый коммит: **`gungame-build-<полный-40-символьный-sha-коммита>`** (префикс `gungame-build-`, далее ровно 40 строчных hex-символов полного SHA коммита, например `gungame-build-0123456789abcdef0123456789abcdef01234567`). Такой тег не подходит под `v*.*.*` и поэтому **не запускает** повторно теговую сборку.
- **Релизы по версиям (SemVer):** теги `v*.*.*`, проходящие строгую проверку `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$` — формат `vMAJOR.MINOR.PATCH` без ведущих нулей, без prerelease- и build-суффиксов (`v0.1` и `v0.1-dev` отклоняются). Публикуются как обычный GitHub Release на существующий тег (`--verify-tag`), а не prerelease.
- **Имена файлов артефакта:**
    - архив файлового Nix binary cache: `gungame-<полный-sha>-x86_64-linux.nix-cache.tar.gz`;
    - контрольная сумма SHA-256: `gungame-<полный-sha>-x86_64-linux.nix-cache.tar.gz.sha256` (формат `sha256sum`: `<hex>  <имя файла>`);
    - внешний `manifest.json` лежит в каталоге вывода рядом с архивом (и попадает в upload-artifact workflow), а **внутри tar-архива** находятся `./manifest.json` и каталог файлового кеша `./cache` (`nix copy --to file://...` store paths фронтенда и бэкенда). В GitHub Release `publish_nix_release.sh` загружает `.tar.gz` и `.sha256`; `manifest.json` доступен внутри архива и в артефакте workflow.
    - Пути `outputs.frontend` и `outputs.backend` в `manifest.json` — абсолютные `/nix/store/<hash>-...` store paths соответствующих пакетов, которые при импорте кеша появляются на целевой системе под теми же store-путями.
- **Сборка релизов и превью.** Workflow `Build release artifact` запускается следующими способами.
    - по событию `workflow_run` успешного завершения workflow `CI` (`conclusion == 'success'` и `event == 'push'`) на ветке `web` — сборка стартует **после** зелёного CI, без параллельной гонки;
    - по push SemVer-тега `'v*.*.*'`;
    - вручную через `workflow_dispatch` с обязательными входами `commit_sha` (40 hex), `ref_type` (`branch` или `tag`, по умолчанию `branch`) и `ref_name` (по умолчанию `web`).
      Перед сборкой workflow проверяет принадлежность коммита указанной ветке (для тегов — `origin/web`) и зелёные (`conclusion: success`, статус `skipped` не подходит) check-runs `Quality`, `Nix packages` и `E2E` через скрипт `scripts/verify_release_manifest.mjs` из `origin/web` с `--check-ci "$COMMIT_SHA" --wait` (сверка самого свежего по `id` запуска каждого check, ожидание незавершённых проверок до 25 минут). Сам скрипт `scripts/build_nix_release.sh` дополнительно проверяет до вызова `nix build`: `GUNGAME_COMMIT_SHA` равен `git rev-parse HEAD`, **чистое рабочее дерево** (`git status --porcelain --untracked-files=normal` пуст — незакоммиченные и untracked файлы запрещены), наследование от deployment-baseline `75dc118083ad0ac017837c68df1c76ccafa5845c`, допустимость ветки/тега (для тега — что `refs/tags/<ref_name>` реально указывает на этот же коммит) и систему сборки `x86_64-linux` (`GUNGAME_ARTIFACT_SYSTEM` по умолчанию `x86_64-linux`).

Ручная локальная упаковка на `x86_64-linux` (требует `nix` и `jq` в `PATH` и чистого checkout на ветке `web` с прошедшим CI коммитом):

```bash
GUNGAME_COMMIT_SHA="$(git rev-parse HEAD)" \
GUNGAME_REF_TYPE=branch \
GUNGAME_REF_NAME=web \
bash scripts/build_nix_release.sh release-artifacts
```

Скрипт пишет в указанный каталог (по умолчанию `release-artifacts`) три файла и выводит их имена в `GITHUB_OUTPUT`, если переменная задана. Упаковка детерминирована по метаданным tar (`--sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner`) и `gzip -n`.

## Проверки качества и тесты

Основная команда перед сдачей изменений:

```bash
npm run check
```

`npm run check` — единый локальный гейт, который также запускает CI-джоба `Quality` (после `npm ci` и проверки, что мажорная версия Node ровно 26). Скрипт последовательно выполняет реальные этапы из `package.json`: `test:release` → `typecheck` → `lint` → `format:check` → `build` → `check:budgets` → `node scripts/convert_atlas.js --check` → `check:scripts` → `test:unit` → `test:integration` → `test:load`.

Отдельные команды (все существуют в `package.json`):

| Команда                                 | Что делает                                                                                                                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                     | `tsc --noEmit` по `src`, `server`, `shared`, `tests`, `vite.config.mts`, `playwright.config.ts` (`strict`, `erasableSyntaxOnly`)                                                                                                   |
| `npm run lint`                          | Строгий `oxlint --deny-warnings .` — **не меняет файлы**, любое предупреждение роняет проверку                                                                                                                                     |
| `npm run lint:fix`                      | `oxlint --fix .` — автоисправление исправимых правил линтера в файлах                                                                                                                                                              |
| `npm run format`                        | `oxfmt --write .` — форматирование файлов проекта                                                                                                                                                                                  |
| `npm run format:check`                  | `oxfmt --check .` — только проверка форматирования без записи                                                                                                                                                                      |
| `npm run check:budgets`                 | `node scripts/check_budgets.mjs` — проверка бюджетов ресурсов и gzip JS (требует уже собранного `dist/`)                                                                                                                           |
| `npm run check:scripts`                 | `bash -n` проверка синтаксиса shell-скриптов релизов и перекодирования ресурсов                                                                                                                                                    |
| `npm run test:unit`                     | Юнит-тесты `node:test` в `tests/unit` через `scripts/run_node_tests.mjs` (включает проверку геометрии, предиктора, интерполятора, жизненного цикла мира, валидаторов и целостности документации `tests/unit/docs.test.ts`)         |
| `npm run test:integration`              | Интеграционные тесты `node:test` в `tests/integration` — реальный `ws` сервер на `127.0.0.1` и порту `0`, протокол, безопасность, сессии, встроенный `/ws` в Vite dev/preview                                                      |
| `npm run test:load`                     | Нагрузочный тест `node:test` в `tests/load` — бой 100 ботов и пороги частоты тиков, интервалов снапшотов, event loop и CPU                                                                                                         |
| `npm run test:release`                  | Тесты релизного контура (`scripts/test_publish_release.mjs`, `test_verify_release_manifest.mjs`, `test_build_script.mjs`, `test_cleanup_build_releases.mjs`, `test_run_node_tests.mjs`) через единый раннер без установленного Nix |
| `node scripts/convert_atlas.js --check` | Проверяет без записи, что все 5 `.json` атласов в `public/assets/` побайтово совпадают с результатом конвертации `tools/atlases/`                                                                                                  |

**Правила запуска тестов:**

- **Нагрузочный тест — только последовательно.** Запускайте `npm run test:load` (и `npm run check`, который его включает) **строго последовательно на тихой машине**: не запускайте два `test:load` или `npm run check` параллельно в двух терминалах — они измеряют CPU и event loop и мешают друг другу, давая ложные падения порогов. Обычные сетевые интеграционные тесты используют эфемерный порт `0` (`127.0.0.1:0`), поэтому не конфликтуют по портам.
- В тестах запрещены фокусировка и безусловные пропуски, а процесс должен завершаться сам за несколько секунд после закрытия серверов и сокетов (`stop()` снимает таймеры и слушатели), без принудительного выхода из процесса в коде тестов.
- Уязвимости зависимостей проверяются двумя командами из CI (ожидается код 0 — ни одной уязвимости уровня high или critical):
    ```bash
    npm audit --omit=dev --audit-level=high
    npm audit --audit-level=high
    ```
- Атласы: исходники libGDX `.atlas` лежат в `tools/atlases/texture/` и `tools/atlases/ui/`, конвертер `scripts/convert_atlas.js` пишет JSON в `public/assets/texture/` и `public/assets/ui/` для `.webp` страниц. При изменении `.atlas` обновите массив `ATLASES` в скрипте (если добавился новый файл) и выполните `node scripts/convert_atlas.js`, затем проверьте `node scripts/convert_atlas.js --check`. В `public/` не размещайте `.atlas` и `.wav`.

## Краткая ориентировка по архитектуре кода

Старых классов `EntityManager`, клиентских физических объектов (`src/objects/`), клиентских классов оружия (`src/weapons/`) и событийного шины `EventBus` в проекте больше нет. Актуальное устройство:

- **Клиент (`src/`):** цепочка сцен `BootScene` → `PreloadScene` → `GameScene` (плюс параллельная `UIScene` через `scene.launch`). `src/core/` — `InputManager`, `NetworkManager` (единственный писатель `self`, `objects` и интерполяции на клиенте), `FlashManager`, типизированные события HUD в `events.ts`; `src/player/` — отображение локального героя и лазера поверх общего `LocalHeroPredictor`; `src/view/` — `ObjectViewSync` и эффекты от серверных событий. Физика Matter на клиенте не используется.
- **Сервер (`server/`) и общий модуль (`shared/`):** `server/main.ts` → `server/GameServer.ts` (транспорт `ws`, сессии, безопасность, дельта-рассылки через `server/delta.ts`) → `server/World.ts` (Matter.js без гравитации, геометрические пули, бой и респавны) и `server/mapGen.ts` (генерация карты). Общие константы, `WEAPONS`, геометрия, модель движения, схема протокола `v: 3`, валидаторы, предиктор, интерполятор и тексты оверлеев — в `shared/`.

Полное описание сообщений протокола, владельцев состояния и кодов закрытия — в `docs/architecture.md`, обоснования ключевых решений — в `docs/decisions/`.

## E2E тесты (Playwright)

Браузерные end-to-end тесты лежат в `tests/e2e/` и запускаются командой:

```bash
npm run test:e2e
```

Команда вызывает `playwright test` с конфигом `playwright.config.ts` из корня. **Вручную поднимать серверы заранее не нужно:** конфиг сам выбирает два свободных порта на `127.0.0.1` (функция `allocateFreePort` открывает временный `net.createServer().listen(0)` в дочернем Node и закрывает его при старте Playwright) и поднимает **два независимых сервера** в массиве `webServer` с `reuseExistingServer: false` (никогда не подхватывает чужой процесс, случайно занявший порт):

1. **dev-сервер:** `npm run dev -- --host 127.0.0.1 --port <devPort> --strictPort` (готовность по URL, таймаут старта 60 000 мс) — Vite dev вместе со встроенным игровым `/ws` в одном процессе; проект `dev` запускает все spec-файлы, кроме `prod-preview.spec.ts`.
2. **production preview:** `npm run build && npm run preview -- --host 127.0.0.1 --port <previewPort> --strictPort` (таймаут старта 180 000 мс, чтобы успела полная сборка) — собранный минифицированный production-бандл из `dist/` вместе с `/ws` плагина `gameWs`; проект `prod-preview` (`testMatch: '**/prod-preview.spec.ts'`) проверяет, что прод-клиент грузится, подключается к `/ws`, рисует игру без ошибок и что тестовый хук `window.__GAME__` в production **отсутствует**.

Каждый из двух серверов — отдельный процесс Vite со своим отдельным экземпляром `GameServer`, поэтому dev- и prod-проекты не делят один мир. Тем не менее внутри одного проекта все тесты разделяют общий игровой сервер своего процесса (`fullyParallel: false`), поэтому тесты пишутся изолированно относительно своих `player.id` (не делают предположений «на сервере ровно N игроков»), а фикстуры `tests/e2e/` следят за `pageerror`, `console.error` и предупреждениями об отсутствующих кадрах текстур.

### Браузер для E2E: штатный Chromium и системный Chrome

Обычный способ установки браузера (и рекомендуемый для CI и большинства машин):

```bash
npx playwright install --with-deps chromium
```

Опция `--with-deps` ставит и системные библиотеки Linux для Chromium (может запросить sudo при отсутствии пакетов ОС). В CI джоба `E2E` в `.github/workflows/ci.yml` устанавливает браузер командой `npx --no-install playwright install chromium` без `--with-deps` (в образе `ubuntu-latest` все системные библиотеки Chromium уже предустановлены, поэтому `apt` не вызывается и не тратит время на скачивание шрифтов; на сам шаг установки стоит `timeout-minutes: 5`, а на джобу — `timeout-minutes: 30`). Флаг `--no-install` гарантирует, что запускается локальный пакет `@playwright/test` из `package-lock.json` (уже поставленный через `npm ci`), а не скачивается случайная новая версия пакета из реестра. Затем джоба вызывает `npm run test:e2e`. Если E2E уже прогнан локально и хочется не тратить раннер на PR, допиши маркер в сообщение **последнего** коммита PR и запушь (джоба `E2E skip gate` прочитает его через GitHub API; есть два маркера с разным итогом для джобы `E2E`):

- `[local e2e]` (только на PR из ветки, отличной от `web`): джоба `E2E` **не пропускается, а выполняется за ~10 секунд и завершается `success` без запуска браузерных тестов** (шаг `Check E2E mode` пишет `::notice::`, тяжёлые шаги пропускаются). Check-run `E2E` зелёный → проходит релизная проверка `REQUIRED_CI_CHECKS` (`Quality`, `Nix packages`, `E2E` — все обязаны иметь `conclusion: success` по скрипту из `origin/web`), поэтому внешний контур может сразу собрать превью ветки при открытии её URL. Маркер означает, что E2E уже прогнан локально автором.
- `[skip e2e]` (имеет приоритет, если в сообщении оба маркера): джоба `E2E` получает статус `skipped`, сам workflow `CI` остаётся успешным, но сборка/публикация релиза на этом коммите **не пройдёт** проверку `--check-ci` (`E2E` со статусом `skipped` не считается `success`). Годится для промежуточных пушей, где превью этой ревизии не нужно.

Поиск идёт **подстрокой по всему `commit.message`** (включая заголовок и тело коммита): если в коммите с маркером `local` в поясняющем тексте процитировать литеральную строку маркера пропуска (например при описании обоих маркеров), сработает приоритет маркера пропуска и джоба уйдёт в `skipped`. Поэтому в сообщении коммита указывай только тот маркер, который реально хочешь применить.

На `push` в `web` и ручном запуске `workflow_dispatch` оба маркера игнорируются — там реальный `E2E` всегда выполняется, поэтому в production попадает только код с настоящим зелёным E2E. Повторный пуш нового коммита без маркеров снова запускает полный E2E.

Для машин, где браузеры Playwright не скачаны, но уже стоит системный Google Chrome, поддерживается переменная окружения **`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`**:

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome npm run test:e2e
```

Как выбирается бинарь в `playwright.config.ts` (`chromeExecutable`):

1. если задана переменная `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` — используется её значение как `launchOptions.executablePath`;
2. иначе, если переменная не задана, но на файловой системе существует файл `/usr/bin/google-chrome` (`existsSync`), берётся автоматически он;
3. иначе — стандартный Chromium, скачанный Playwright через `playwright install`.

При запуске в `launchOptions.args` всегда передаются `--no-sandbox` и `--autoplay-policy=no-user-gesture-required` (чтобы звуки Phaser не блокировались браузерной политикой автовоспроизведения без жеста пользователя). Проверка фикстур допускает только браузерные особенности автоплея (если они относятся к `console.warn`, а не к `console.error`).

### Потоки (`workers`), retries и артефакты отчётов

- **`PLAYWRIGHT_WORKERS`** — переменная окружения для явного задания числа параллельных воркеров: `workers: process.env.PLAYWRIGHT_WORKERS ? Number(process.env.PLAYWRIGHT_WORKERS) : process.env.CI ? 1 : 2`. По умолчанию в CI (`CI` выставлен в GitHub Actions) — **1 worker** (сценарии одного запуска не дерутся в одном общем игровом мире и не грузят CPU раннера поверх реального WS), локально — **2 worker**. Чтобы задать вручную, например: `PLAYWRIGHT_WORKERS=1 npm run test:e2e`.
- Таймаут одного теста — 60 с, таймаут ожиданий `expect` — 12 с; в CI включается `retries: 1` и штатная опция `forbidOnly: true` (наличие сфокусированных тестов в CI считается ошибкой), локально `retries: 0`.
- Трейс записывается только при падении (`trace: 'retain-on-failure'`), видео выключено (`video: 'off'`), скриншот делается только при падении (`screenshot: 'only-on-failure'`).
- Результаты сохраняются в каталоги **`playwright-report/`** (HTML-отчёт Playwright) и **`test-results/`** (трейсы, скриншоты, выводы упавших тестов). Оба каталога перечислены в `.gitignore` и не коммитятся. При падении или отмене (`if: failure() || cancelled()`) в CI джоба `E2E` загружает их как GitHub Actions artifact `playwright-report-<run_id>` через `actions/upload-artifact` с `retention-days: 7`.
- В `npm run check` набор `test:e2e` **не входит** намеренно: локальный `check` должен работать быстро и без скачанного браузера на любой машине разработчика. E2E проверяется отдельной CI-джобой `E2E` (и локально явной командой `npm run test:e2e` при изменениях поведения в браузере).

# ADR-002: Сервер и shared на нативном TypeScript Node 26

## Статус: Принято

## Контекст

Исходный сервер был написан на CommonJS JavaScript (`server.js` эпохи до переезда — монолит почти на 800 строк) и не проверялся `tsc`: `tsconfig.json` включал только `src`. Общие константы оружия, движения и правил дублировались между JS-сервером и TS-клиентом, расходясь при любой правке баланса или протокола.

Запуск TypeScript-сервера через `tsx`, `ts-node` или сборку серверного бандла добавил бы лишнюю зависимость, шаг трансляции, рассинхрон путей в `dist` и проблемы с Nix-обёртками. Node.js 26 умеет исполнять `.ts` файлы нативно (type stripping), но делает это по правилам ESM и только для стираемого синтаксиса TypeScript.

## Решение

- Сервер и общие модули пишутся на TypeScript и запускаются напрямую Node 26 (`node server/main.ts`, `npm run server`) без сборщика сервера, без `tsx` и без `ts-node`.
- Корень репозитория остаётся `"type": "commonjs"` в `package.json` (совместимость скриптов `.js` вроде `scripts/convert_atlas.js`), а каталоги `server/`, `shared/` и `tests/` содержат собственные минимальные `package.json` с `{"type": "module"}`. Все три области работают как ESM.
- Относительные импорты внутри `server/`, `shared/`, `tests/` и между ними указывают полное имя с расширением `.ts` (`import { World } from './World.ts'`), типы импортируются через `import type` или inline `type` (синтаксис стирается, остаётся корректный ESM импорт значений). В `tsconfig.json` включены `allowImportingTsExtensions: true`, `noEmit: true`, `"moduleResolution": "bundler"`.
- Включается `"erasableSyntaxOnly": true` в `tsconfig.json`: запрещены `enum` (используются `as const` массивы и объединения строковых/числовых литералов), parameter properties в конструкторах и namespace с кодом. Клиент в `src/` собирается Vite/Rolldown и тоже живёт под тем же `erasableSyntaxOnly`.
- Внешние пакеты CommonJS подключаются в форме, корректной при нативном ESM запуске Node: только `import Matter from 'matter-js'` (default import) и `import { WebSocketServer, WebSocket } from 'ws'` (именованные импорты `ws`). Порядок импортов в файлах следует `.oxfmtrc.json` (builtin → external → internal → parent).
- `tsc --noEmit` (`npm run typecheck`, часть `npm run build` и `npm run check`) покрывает весь код: `include` в `tsconfig.json` равен `["src", "server", "shared", "tests", "vite.config.mts", "playwright.config.ts"]`. Алиасов путей `compilerOptions.paths` нет — тот же путь импорта работает и в `tsc`, и в Node, и в Vite без резолвера.
- Общая логика живёт в `shared/` (`constants.ts`, `weapons.ts`, `geometry.ts`, `movement.ts`, `protocol.ts`, `validators.ts`, `predictor.ts`, `interpolator.ts`) и не зависит ни от DOM браузера, ни от API Node — её одинаково исполняют клиент Vite и сервер Node.
- Nix (`nix/packages.nix`) собирает оба пакета через `pkgs.buildNpmPackage` с `nodejs = pkgs.nodejs_26`, `npmDeps = pkgs.importNpmLock { npmRoot = ../.; }` и `npmConfigHook = pkgs.importNpmLock.npmConfigHook`. Ручной хеш зависимостей npm не хранится: Nix читает `package-lock.json` напрямую, и PR Dependabot не требуют правки `flake`/`nix` файлов.
- Зависимости рантайма сервера строго `ws` и `matter-js` (ключ `dependencies` в `package.json`); `phaser`, `simplex-noise`, Vite, TypeScript и инструменты лежат в `devDependencies`. Пакет `gungame-server` собирается с `npmInstallFlags = [ "--omit=dev" ]`, `dontNpmBuild = true`, копирует только `server/`, `shared/`, `package.json` и production `node_modules` в `$out/lib/gungame` и оборачивает `bin/gungame-server` через `makeWrapper` на `${pkgs.nodejs_26}/bin/node $out/lib/gungame/server/main.ts` (`fileset` сервера ограничен этими каталогами, `package-lock.json` нужен только на стадии установки). В джобе `Nix packages` проверяется размер `node_modules` сервера `< 10 MiB` (фактически около 1,5–2 МБ вместо ~119 МБ с Phaser) и реальный boot упакованного сервера.
- NixOS-модуль `nixosModules.gungame` в `flake.nix` оборачивает `nix/modules/gungame.nix` и задаёт `services.gungame.package` через `lib.mkDefault` на пакет текущей системы flake: значение работает без явной настройки и перекрывается пользователем. В `checks.<system>` добавлена дешевая проверка `nixos-module` (eval `nixosSystem` + assert по `ExecStart`, `WorkingDirectory`, `NODE_ENV` и `Restart`, затем `runCommand` с `touch $out` без сборки ядра ОС).
- Запасной план (план Б) при смене поведения Node в будущем не требует новых зависимостей: тот же исходный код компилируется уже установленным `typescript` (`tsc`) в отдельный выходной каталог, поскольку импорты строго ESM с явными расширениями и без TS-only рантайм-фич. Переход на план Б — только отдельным осознанным решением, сейчас сервер идёт нативно.

## Последствия

Что упрощаем: сервер и клиент читают одну таблицу `WEAPONS`, одни константы и одни валидаторы; исчез шаг сборки сервера и дрейф версий логики; цикл разработки `node server/main.ts` мгновенный.

Что теряем: нельзя использовать нестираемый синтаксис TS и path-алиасы; для запуска обязателен Node 26 (`>=26 <27` в `engines`, `.nvmrc` = `26`). Системный Node другой версии (например 24 на машине разработчика вне nvm) нужно переключать на 26 перед командами.

## Как проверяется

- `npm run typecheck` и `npm run build` проверяют `server/`, `shared/`, `tests/` и клиент одним `tsc --noEmit` с `erasableSyntaxOnly`.
- Тесты границ модулей в `tests/unit/` проверяют отсутствие обращений к сети и системным часам в `server/World.ts` и к браузерным глобалам в `shared/` и `server/`, а также отсутствие `.js` файлов рантайма в `server/`.
- Интеграционные тесты в `tests/integration/` и скрипт `npm run test:release` проверяют запуск `node server/main.ts` на `port: 0` и естественное завершение процесса.
- В CI джоба `Quality` проверяет мажорную версию Node (26), выполняет `npm run check` и `npm audit`, а джоба `Nix packages` выполняет `nix flake check --print-build-logs` (включая `checks.nixos-module`), `nix build .#gungame-server`, проверку `< 10 MiB` и smoke-запуск бинаря `bin/gungame-server` с `PORT=0` до строки `{"event":"listening",...}`.

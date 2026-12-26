# GunGame — AGENTS.md

## Что это

Top-down шутер в браузере с авторитетным мультиплеером на 100 игроков.
Клиент — Phaser 4 **без физического движка**: в конфиге `src/main.ts` нет блока физики, в браузере 0 тел Matter.
Клиент рисует состояние сервера и предсказывает только позицию своего героя; вся физика, бой и правила мира — на сервере.
Сервер — авторитетный `World` на Matter.js, запущенный под Node 26 (нативный запуск TypeScript), протокол `v: 3`.

## Стек и версии

- **Язык:** TypeScript 7 (`strict`, `erasableSyntaxOnly`, `noUnusedLocals`, `noUnusedParameters` в `tsconfig.json`).
- **Рантайм сервера:** Node.js 26 LTS (`engines.node` = `>=26 <27`, `.nvmrc` содержит `26`), нативный type stripping без сборщика сервера.
- **Сборка клиента:** Vite 8 + Rolldown (`vite.config.mts`), точка входа `index.html` → `src/main.ts`.
- **Клиент:** Phaser 4 (`^4.2.1`, devDependency), рендеринг спрайтов/графики/текста и ввод с клавиатуры, мыши и геймпада.
- **Серверная физика:** Matter.js (`^0.20.0`, зависимость рантайма, только на сервере; только `import Matter from 'matter-js'`).
- **WebSocket:** `ws` (`^8.23.4`, зависимость рантайма; `import { WebSocketServer } from 'ws'`).
- **Тесты:** встроенный `node:test` через `scripts/run_node_tests.mjs` (никаких Vitest, Jest, tsx или ts-node); Playwright (`@playwright/test`) только для E2E в `tests/e2e/`.
- **Качество:** `oxlint` (`--deny-warnings`, конфиг `.oxlintrc.json`) и `oxfmt` (конфиг `.oxfmtrc.json`); Nix (`flake.nix`, `nix/packages.nix`) использует `pkgs.importNpmLock` и `npmConfigHook` вместо ручного хеша зависимостей.

## Структура проекта

```
├── index.html, vite.config.mts, playwright.config.ts, tsconfig.json, package.json
├── server/                  # авторитетный сервер (package.json с type: module)
│   ├── main.ts              # CLI-вход: env HOST/PORT/ALLOWED_ORIGINS, SIGTERM/SIGINT
│   ├── GameServer.ts        # ws, апгрейд /ws, Origin, сессии, rate limit, цикл 60/30 Гц
│   ├── World.ts             # чистая игровая симуляция и Matter.js без сети и часов
│   ├── mapGen.ts            # детерминированная генерация карты и выбор точки спавна
│   └── delta.ts             # RecipientDelta: дельта-снимки и backpressure получателя
├── shared/                  # общий код клиента и сервера (без DOM и Node API)
│   ├── constants.ts, weapons.ts, protocol.ts, validators.ts, rng.ts, mapData.ts
│   ├── geometry.ts, movement.ts, predictor.ts, interpolator.ts, overlayText.ts, sessionEnv.ts
├── src/                     # браузерный клиент без физики
│   ├── scenes/              # BootScene → PreloadScene → GameScene (+ UIScene параллельно)
│   ├── core/                # InputManager, NetworkManager, FlashManager, events, overlay, interpolator
│   ├── player/              # LocalHeroController, heroFrame, re-export LocalHeroPredictor
│   └── view/                # ObjectViewSync, EffectsManager, fxMath, эффекты звуков/взрывов, iconLayout, hero visuals
├── tests/                   # unit/, integration/, load/, e2e/ (+ package.json type: module)
├── tools/atlases/           # исходники libGDX .atlas для конвертера
├── tools/art-src/           # PNG-исходники кадров атласа level1
├── public/assets/           # раздаваемые ресурсы: .webp, .json атласов, .ogg, orbitron.ttf
├── scripts/                 # convert_atlas.js, pack_textures.mjs, check_budgets.mjs, релизные скрипты
├── nix/                     # packages.nix и modules/gungame.nix
└── docs/                    # architecture.md, decisions/ (5 ADR), play/, dev/, agents/
```

## Запуск и проверки

```bash
npm ci                                  # установка строго по package-lock.json
npm run dev                             # Vite dev + встроенный игровой /ws на одном порту
npm run server                          # автономный сервер node server/main.ts (порт 8080)
npm run build                           # tsc --noEmit + vite build → dist/
npm run preview                         # превью dist/ с тем же встроенным /ws
npm run check                           # полный локальный гейт (как джоба Quality в CI)
npm run typecheck                       # проверка типов всего репозитория
npm run lint / npm run lint:fix         # проверка oxlint --deny-warnings / автоисправление
npm run format / npm run format:check   # форматирование / проверка форматирования oxfmt
npm run test:unit                       # юнит-тесты tests/unit/
npm run test:integration                # WS/серверные/Vite интеграционные тесты
npm run test:load                       # нагрузочный тест (только последовательно, без параллельной CPU-нагрузки)
npm run test:release                    # тесты манифеста, публикации, релизного скрипта, cleanup
npm run test:e2e                        # Playwright E2E (при системном Chrome задать PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)
node scripts/convert_atlas.js --check   # проверка воспроизводимости 5 JSON-атласов без записи
npm run pack:textures -- --check         # проверка .atlas и размера level1.webp по tools/art-src без записи
```

## Параметры сервера и игровые константы

- **Env автономного сервера (`server/main.ts`):** `HOST` (по умолчанию `127.0.0.1`), `PORT` (по умолчанию `8080`, `0` выбирает свободный порт ОС), `ALLOWED_ORIGINS` (список Origin через запятую). При успешном listen печатается одна JSON-строка `{"event":"listening","port":N}`. Остановка по `SIGTERM`/`SIGINT` вызывает `stop()` и выставляет `process.exitCode`, без принудительного выхода.
- **Дополнительные опции и healthcheck:** `GET /healthz` у автономного HTTP-сервера возвращает `200` `ok`. Переменная `GAME_SERVER_METRICS_LOG=1` включает вывод JSON-метрик (`event: 'metrics'`) раз в 2 с. Программные опции `GameServerOptions` (`port`, `host`, `server`, `embedded`, `allowedOrigins`, `helloTimeoutMs`, `sessionGraceMs`, `maxPlayers`, `maxIdleSessions`, `seed`, `mapSeed`, `heartbeatIntervalMs`) используются тестами и Vite-плагином.
- **Где лежат числа:** все игровые числа живут в `shared/constants.ts` и `shared/weapons.ts` — их нельзя дублировать магическими литералами ни в `server/`, ни в `src/`. Частота симуляции — `TICK_HZ` = 60 (`STEP_MS`), частота рассылки — `BROADCAST_HZ` = 30, максимальный шаг реального аккумулятора цикла — `MAX_FRAME_MS` = 250 мс.
- **Карта и спавны:** размер арены `WORLD_SIZE` = 6144×6144, толщина базовых стен `WALL_THICKNESS` = 128 px, а игровой контур со скошенными углами задаёт общий `borderWallShapes` в `shared/geometry.ts` (4 базовые полосы и 4 наклонных среза `border-*` — единый источник для сервера, пуль, предиктора, лазера и отрисовки периметра; тела border в физдвижок не добавляются). 8 точек спавна `MAP_DATA.spawns` в `shared/mapData.ts` (разнос ≥ 1400 px, на любом seed чистые коридоры влево до `x = 215` и окна вправо ≥ 300 px). `generateMap` в `server/mapGen.ts` строит по `mapSeed` 1 танк, 16 бочек, 75 ящиков, 8 сегментов деревянной стены и 28 неразрушимых бункеров `bunker` (повёрнутые статичные квадраты размера `BUNKER_SIZE` = 128 в общем `worldObjects`, всего 128 шаблонов); в `World` по умолчанию `mapSeed` = 42, `seed` боевого RNG = 12345.

## Архитектурные правила

- **Границы модулей:** `server/World.ts` не знает про сеть, WebSocket, сокеты и не читает системные часы — текущее время
  передаётся параметром `nowMs` (в цикле сервера это монотонное `simulationTimeMs`, никогда системные часы). Транспорт и сессии живут в `server/GameServer.ts`.
- **Изоляция `shared/`:** `shared/` и `server/` не обращаются к браузерному DOM и браузерным глобалам. В `server/` и `shared/` импорт Matter — только `import Matter from 'matter-js'`.
- **Поля и единицы:** в снапшотах угол всегда `rotation` (в `input` — `aimAngle`, событии `playerShot` — `angle`). Скорости `vx, vy` в снапшотах в `px/s`, а `Matter.Body.setVelocity` получает `px/tick` (`pxPerSec / 60`).
- **Тела игроков:** одна активная сессия — одно тело в физике при подключении. Офлайн-тело немедленно убирается из физического мира (`connected=false`, вне `Composite`), сессия ждёт grace 15 с.
- **Пули:** чистые данные `ServerProjectile` и swept-пересечение отрезков в `World.step` после `Engine.update`, не тела Matter. Координаты рождения пули вычисляет только сервер (`bulletSpawnPoint`), клиент их не присылает.
- **Столкновения пуль:** piercing (винтовка) проходит только сквозь `thinWall`, не более 1 попадания на сегмент благодаря `hitIds`; ящики, бункеры, бочки, танки, границы (осевые полосы и наклонные OBB срезов через `segmentShapeT`) и игроки останавливают пулю (кроме объектов мира, перекрывающих дуло в момент выстрела — их пуля игнорирует по `ignoreIds` из общего хелпера `muzzleIgnoreIds`, но границы `border` не игнорируются никогда; лазер указателя на клиенте получает тот же `muzzleIgnoreIds` и тоже проходит сквозь укрытие под дулом). Бункер `bunker` не пробивается винтовкой, не получает урона от пуль и взрывов и не сдвигается взрывом; его коллайдер OBB общий через `colliderFromState` для сервера и предиктора. Владелец пули иммунен к ней.
- **Один писатель состояния на клиенте:** HP, стамина, патроны, перезарядка и смена оружия приходят только из серверного `self` снимка в `NetworkManager`. Событие `playerDamaged` вызывает только красную вспышку (`LocalHeroController.flashDamage`) и никогда не вычитает HP на клиенте.
- **Сессии и токены:** `sessionToken` передаётся только в теле `hello` первым сообщением, хранится в `sessionStorage` под ключом `gungame.sessionToken` (через `shared/sessionEnv.ts`), никогда в URL и никогда в логах.
- **Окружение и HUD:** карту генерирует сервер (`server/mapGen.ts`), `GameScene` только отображает снапшоты и события и чистит подписки на `SHUTDOWN`. Бэкдроп арены в `drawArenaBackdrop` выпекается один раз из тайлов земли, мягких кромок и стен атласа `level1` в две кэшируемые в `TextureManager` CanvasTexture (`arena-ground-baked` на `DEPTHS.ground` и `arena-perimeter-baked` на `DEPTHS.perimeterWall`, масштаб выпечки 0.5 под зум камеры 0.5) и рисуется двумя `Image` в DisplayList без физики и без процедурного шума травы (на программном WebGL — SwiftShader/llvmpipe — `src/core/rendererType.ts` в `src/main.ts` выбирает `Phaser.CANVAS` вместо `Phaser.AUTO`, на аппаратном GPU остаётся WebGL) (объекты `barrel` и `box` рисуются 1 из 3 скинов с `flipX`/`flipY` по `hashId` из `src/view/fxMath.ts` один раз в `createView` при серверном `rotation`, а `oilTank`, `thinWall` и `scorch` — кадрами `level1` без процедурных текстур и `NoiseGenerator`; клиент не импортирует `simplex-noise` — пакет остаётся в `package.json` под проверку `docs.test.ts`, но в бандл не входит; `playServerEventsFeedback` передаёт события также в `EffectsManager` из `src/view/effectsManager.ts` — единый пул 700 `Image` кадров `level1` с зонами 480 быстрых и 220 долгих слотов, обновляемый из `GameScene.update` и очищаемый в `cleanupScene`, без звука, тряски камеры, вспышек урона и штатного `explosion`). События HUD между `GameScene` и `UIScene` идут через типизированные хелперы `src/core/events.ts` (`emitHudWeapon`, `emitHudHealth`, `emitHudStamina`, `emitHudProgress`, `emitUiOverlay`). Оверлеи текста считает `computeOverlayState` из `shared/overlayText.ts`. Глубины слоёв мира задаются общей таблицей `DEPTHS` из `src/view/depths.ts`.
- **Движение, предиктор и интерполятор:** общие функции `normalizeMove`, `stepStamina`, `computeMoveSpeedPxPerSec`, `turnTowards` лежат в `shared/movement.ts` и используются и сервером, и клиентским предиктором — расхождение моделей исключено по построению. `src/player/predictor.ts` и `src/core/interpolator.ts` — тонкие реэкспорты классов из `shared/predictor.ts` и `shared/interpolator.ts`.
- **Ввод и команды клиента:** `src/core/InputManager.ts` собирает состояние клавиш, колеса, мыши и геймпада (мёртвая зона стиков 0.15, порог R2 0.4) и отдаёт фронты нажатий через `consumeDash`, `consumeReload`, `consumeConfirm`, `consumeWeaponDelta`. `GameScene.update` отправляет `input` каждые ~33 мс (и сразу при дэше), а `reload`, `switchWeapon`, `respawn` — отдельными сообщениями по фронту нажатия только при готовом соединении и живом герое (кроме `respawn`/`retryNow` по `consumeConfirm`).

### Порядок обработки сети и жизненного цикла

- **Порядок проверок входящего кадра в `GameServer.handleRawMessage`:**
    1. бинарный кадр → `close(1003)`;
    2. token bucket сокета (60/с, burst 120, время `simulationTimeMs`) — при нехватке пакет отбрасывается без разбора и без закрытия;
    3. размер буфера `> 16384` → `close(1009)` (основной предел фрейма держит и `ws` через `maxPayload`);
    4. `JSON.parse` в `try/catch` — битый JSON до сессии закрывает `1008`, после сессии игнорируется;
    5. `parseClientCommand` — `unsupported-version` закрывает `4002` всегда, прочая невалидность до сессии закрывает `1008`, после сессии игнорируется;
    6. без сессии принимается только `hello` (таймаут `HELLO_TIMEOUT_MS` = 5000 мс проверяется в цикле сервера и закрывает `1008`).
- **Подключение и resume:** при `hello` новая сессия получает `id` вида `p<N>` и `sessionToken` из `randomUUID()`, если `onlineCount < maxPlayers` (иначе `1013`). При resume токен ротируется, `session.socket` переключается на новый сокет **до** закрытия старого (`4001`, затем `terminate` через 2000 мс), `delta.needsBaseline` выставляется в `true` и клиенту отправляется `welcome`.
- **Дисконнект:** `onSocketClose` проверяет, что закрывшийся сокет всё ещё владеет сессией (`session.socket === ws`); только тогда `session.socket = null`, `expiresAtMs = simulationTimeMs + 15000` и `world.setConnected(player, false)` сразу убирает тело из физического мира. Heartbeat (`heartbeatIntervalMs`, по умолчанию 30 с) пингует сокеты и делает `terminate` без `pong`; заменённый при resume сокет немедленно теряет доступ к сессии.
- **Апгрейд HTTP:** `GameServer.upgradeHandler` парсит `req.url` через `new URL(..., 'http://localhost')` в `try/catch` (ошибка → HTTP 400 и destroy). Во встроенном режиме (`embedded: true`) апгрейды не на `/ws` просто игнорируются `GameServer` и достаются Vite (HMR); в standalone они отклоняются HTTP 404.
- **Снимки получателя (`RecipientDelta` в `server/delta.ts`):** `self` сериализуется всегда целиком, `players` и `objects` — только изменившиеся JSON-строки относительно `prevPlayers`/`prevObjects` в пределах `viewRadius` (клэмп `[1400, 2900]`). Обновление `previous` и сброс `needsBaseline` делаются только в `commitAfterSend` после успешного `sendRaw`. При `ws.bufferedAmount > 65536` кадр пропускается (`markBackpressureSkipped`), накапливаются требование `baseline` и сброс старых событий, но `previous` не трогается.
- **Смерть и возрождение:** смерть ставит `isDead = true`, `respawnAtMs = nowMs + 2000` и сразу удаляет тело из мира. Респавн по `respawn` исполняется только мёртвым и подключённым после `respawnAtMs`, восстанавливает HP 100, стамину 100 и все магазины, растит `teleportSeq` — клиентский предиктор делает snap без lerp. Сокет и сцена при этом не пересоздаются.

## Тестирование и типизация

- **Нативный запуск TS:** в `server/`, `shared/`, `tests/` лежат `package.json` с `{"type": "module"}`; относительные импорты в них пишутся с расширением `.ts`, типы — через `import type` или inline `type`.
- **`erasableSyntaxOnly`:** запрещены `enum` и parameter properties в конструкторах — только стираемый синтаксис TS.
- **Без явного `any`:** `typescript/no-explicit-any` в `.oxlintrc.json` стоит в `error`, `npm run lint` запускается с `--deny-warnings`. Внешние данные сужаются через `unknown` и проверки типов (`shared/validators.ts`).
- **Честные тесты:** тесты завершаются естественно после `stop()` (допустимо только выставление `process.exitCode`), без принудительного выхода процесса, фокусировки на одном тесте и безусловных пропусков (раннер `scripts/run_node_tests.mjs` отклоняет маркеры принудительного пропуска остальных тестов до запуска).
- **Изоляция и время:** сетевые тесты слушают `127.0.0.1` и порт `0` (`PORT=0`, динамический выбор порта), без фиксированных портов и долгих sleep — используют опрос условия (`waitFor` / `expect.poll`) с разумным таймаутом. Нагрузочные тесты запускаются последовательно.
- **Детерминизм:** генерация карты, разброс оружия и тесты геометрии/валидаторов используют `mulberry32(seed)` из `shared/rng.ts` и виртуальное `nowMs` в `World.step` вместо реального ожидания таймеров.

## Ассеты и ресурсы

- Ресурсы правятся только в `public/assets/` (исходники `level1` — в `tools/art-src/`). Лимиты размеров в `scripts/check_budgets.mjs`: `public/assets` ≤ 3 МиБ, `dist` ≤ 5 МиБ. В `public/` и `dist/` не должно быть `.atlas` и `.wav`.
- Текстуры — `.webp` (4 атласа в `public/assets/texture/` и иконки `guns` в `public/assets/ui/`), звуки — 7 файлов `.ogg` в `public/assets/sound/` (ключи перечислены в `src/scenes/PreloadScene.ts`), шрифт Orbitron подключён в `src/style.css` через `@font-face` с путём `/assets/font/orbitron.ttf`.
- Конвертер `scripts/convert_atlas.js` читает libGDX `.atlas` из `tools/atlases/` и генерирует все 5 `.json` атласов в `public/assets/` (включая `ui/guns`). JSON атласов руками не правятся.
- Атлас `level1` (35 кадров, страница 2048×2048; 4 скина Э4 `barrel_b`, `barrel_c`, `box_b`, `box_c` по 224×224 дописаны в конец `FRAMES` append-only, первые 31 кадр не сдвинуты) собирается командой `npm run pack:textures` через `scripts/pack_textures.mjs` из PNG в `tools/art-src/` (`convert` для RGBA и `cwebp` для `level1.webp`, затем `generateAtlases` пишет `level1.json`). Имена и размеры кадров фиксированы: новые кадры только дописываются в конец списка `FRAMES` без переноса старых. Проверка без записи и внешних утилит — `npm run pack:textures -- --check`.
- `scripts/reencode_assets.sh` перекодирует из `origin/web` (нужны исходные WAV и PNG) 7 звуков и 4 текстуры без `level1`, а сам `level1` пересобирает из локальных `tools/art-src/` вызовом `node scripts/pack_textures.mjs` (больше не затирает `level1` старой страницей из `origin/web`).
- При добавлении или правке остальных `.atlas` обнови массив `ATLASES` в `scripts/convert_atlas.js` (для `level1` состав кадров меняется только через `FRAMES` в `scripts/pack_textures.mjs`), выполни `node scripts/convert_atlas.js` и проверь `node scripts/convert_atlas.js --check`.

## CI, релизы и ветки

- Default и production-ветка — `web` (имя важно для внешнего контура). Trunk-based: короткие ветки от `web`, один Issue = один маленький PR, описание по шаблону `.github/pull_request_template.md`.
- Имена workflow `CI`, `Build release artifact`, `Publish release artifact` и джоб `Quality`, `Nix packages`, `E2E` не переименовываются без синхронного изменения `workflow_run` ссылок, скрипта проверки CI и ruleset.
- Все GitHub Actions пинятся проверенными 40-символьными SHA с комментарием версии. В `Quality` выполняются `npm run check` и `npm audit` с уровнем `high` (0 уязвимостей high/critical для prod и dev).
- Nix-пакеты используют `pkgs.importNpmLock` и `package-lock.json`: PR Dependabot с изменением lockfile не требуют ручного пересчёта хешей. Dependabot настроен только на `npm` и `github-actions` для ветки `web`.
- Цепочка релизов: `CI` на `web` → `Build release artifact` (`workflow_run` успешного `CI`, либо тег `v*.*.*` / ручной запуск после проверки зелёного CI и принадлежности коммита указанной ветке, для тегов — `origin/web`) → `Publish release artifact`.
- Публикация идёт только из доверенного checkout `web`; архив проверяется потоково (`tar -xOzf`) без распаковки на диск; чужие черновики не трогаются (только `author.login` = `github-actions[bot]`). Очистка `gungame-build-` релизов — только ручной запуск, по умолчанию dry-run.

## Правила для ассистента

1. Вносить изменения только в рамках явно поставленной задачи и её разрешённых файлов. При код-ревью, вопросах или анализе ничего не менять в коде, тестах и `AGENTS.md` — только докладывать выводы.
2. Записывать в `AGENTS.md` и переписывать этот файл только когда пользователь явно просит или задача меняет факт, описанный здесь (в рамках разрешённого scope). Попутные улучшения вне scope выноси в отчёт, а не правь молча.
3. Перед поиском кода используй инструмент `ast-index` (если он вернул результат, это полный ответ; для длинных файлов сначала outline). Не запускай интерактивные программы. В `shell` не ставь префикс `cd` — используй параметр `workdir` или абсолютные пути (`git -C`).
4. Не выполнять деструктивные git/GitHub/релизные действия без явного подтверждения владельца: force push, удаление веток/тегов/релизов, закрытие чужих PR, правка rulesets, публикацию/удаление чужих черновиков, запуск очистки с `--execute`, изменение внешнего деплой-контроллера без подтверждения его контракта.
5. Подробности устройства — в `docs/architecture.md`, решения и их проверка — в `docs/decisions/`, запуск — в `docs/dev/startup.md`.

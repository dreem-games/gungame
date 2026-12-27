# GunGame

Top-down шутер в браузере.

Игра переписана с Java (libGDX) на веб-стек: **TypeScript, Vite 8 и Phaser 4** на клиенте и **авторитетный сервер Node.js 26** с физикой **Matter.js** и WebSocket (`ws`). В браузере физический движок не запускается: клиент рисует снимки сервера и локально предсказывает только движение своего героя, а вся физика, баллистика пуль, взрывы и правила жизненного цикла считаются на сервере в `server/World.ts`. Общие константы, оружие, геометрия и валидаторы протокола `v: 3` живут в `shared/`.

## Игра на сервере

Публичные игровые адреса и развёртывание обслуживаются внешним контуром владельца (за пределами этого репозитория):

| Версия | Адрес | Источник |
| --- | --- | --- |
| Production | [production.gungame.obergodmar.ru](https://production.gungame.obergodmar.ru/) | Ветка `web` |
| Preview ветки `web` | [branch-web-4b5e57f6.gungame.obergodmar.ru](https://branch-web-4b5e57f6.gungame.obergodmar.ru/) | Та же ветка `web`, отдельная инсталляция |
| Preview другой ветки | `https://branch-<slug>-<hash>.gungame.obergodmar.ru/` | Последний подходящий коммит ветки |
| Релиз | `https://release-v<MAJOR>-<MINOR>-<PATCH>.gungame.obergodmar.ru/` | Тег `vMAJOR.MINOR.PATCH` |

Для входа браузер запрашивает логин и пароль (HTTP Basic Auth). Данные доступа выдаёт владелец сервера отдельно; в репозитории они не публикуются.

Например, тег `v1.2.3` соответствует адресу `https://release-v1-2-3.gungame.obergodmar.ru/`. Это пример формата: адрес заработает, когда такой поддерживаемый тег действительно появится в репозитории. Старые теги `v0.1` и `v0.1-dev` этой схемой не поддерживаются.

### Как получить адрес ветки

В PR из веток этого репозитория GitHub Actions публикует ссылки на превью и production в одном комментарии и обновляет его при новых коммитах. Для форков и Dependabot комментарий не создаётся.

`slug` — имя ветки в нижнем регистре: последовательности символов, кроме `a–z` и `0–9`, заменяются на `-`, крайние дефисы удаляются. Пустой результат заменяется на `branch`; длинное имя обрезается до 8 символов, после чего удаляются крайние справа дефисы. `hash` — первые 8 hex-символов SHA-256 **исходного имени ветки**, с учётом регистра и без завершающего перевода строки. Это хеш имени, а не коммита; URL ветки остаётся постоянным.

Команда из корня проекта выводит адрес для указанной ветки:

```bash
node - feature/new-map <<'NODE'
const { createHash } = require('node:crypto');
const branch = process.argv[2];
const normalized = branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'branch';
const slug = normalized.slice(0, 8).replace(/-+$/g, '') || 'branch';
const hash = createHash('sha256').update(branch).digest('hex').slice(0, 8);
console.log(`https://branch-${slug}-${hash}.gungame.obergodmar.ru/`);
NODE
```

Для `feature/new-map` результат — `https://branch-feature-9a52084e.gungame.obergodmar.ru/`. Адрес лишь описывает имя; развёртывание выполняет внешний контур по своим правилам (наличие ветки в GitHub и совпадение deployment-baseline `75dc118083ad0ac017837c68df1c76ccafa5845c` в истории коммита). У каждой инсталляции свой игровой backend, поэтому игра требует живого подключения к его `/ws`.

### Как публикуются сборки

В GitHub Actions сборка и публикация релизов идут строго по цепочке доверия: зелёный `CI` на push в `web` → workflow `Build release artifact` → проверка манифеста, контрольной суммы и предков `origin/web` в `Publish release artifact` → публикация GitHub Release с тегом `gungame-build-<полный-40-символьный-sha-коммита>` (prerelease для ветки `web`) или обычного релиза для строгого SemVer-тега `vMAJOR.MINOR.PATCH`. Подробности и границы ответственности внешнего деплой-контроллера — в [документе по деплою](docs/agents/deployment.md).

## Быстрый запуск локально

Требуется **Node.js 26 LTS** (`>=26 <27` в `engines` `package.json`; файл `.nvmrc` содержит `26` — при использовании nvm выполните `nvm use`). Установка зависимостей — строго по lockfile:

```bash
npm ci
npm run dev
```

`npm run dev` поднимает Vite dev-сервер и встроенный авторитетный WebSocket-сервер игры на пути `/ws` **на одном и том же порту** (обычно `http://localhost:5173/`). Отдельный терминал для сервера не нужен — игра сразу готова к мультиплееру (можно открыть в двух вкладках или с другого устройства в сети).

Альтернативные режимы:

```bash
npm run server    # только автономный игровой сервер (по умолчанию ws://127.0.0.1:8080/ws)
npm run build     # проверка типов tsc --noEmit и production-сборка клиента в dist/
npm run preview   # раздача собранного dist/ через Vite preview — встроенный /ws тоже работает
npm run check     # полный локальный набор проверок (типы, линтер, формат, бюджеты, тесты)
```

## Документация

- [Настройка проекта, сборка, Nix, Nginx и E2E](docs/dev/startup.md) — `docs/dev/startup.md`
- [Управление, правила боя и оверлеи](docs/play/controls.md) — `docs/play/controls.md`
- [Архитектура и протокол v3](docs/architecture.md) — `docs/architecture.md` (решения — в `docs/decisions/`)
- [Релизы, CI и контракт деплоя](docs/agents/deployment.md) — `docs/agents/deployment.md`
- [Правила для разработчиков и AI-агентов](AGENTS.md) — `AGENTS.md`

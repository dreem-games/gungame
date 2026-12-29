# Публикация, CI/CD и deployment-артефакты

Этот документ фиксирует публичный контракт производителя релизов в репозитории и честно разделяет то, что закреплено в коде и конфигурации, и то, что должен сделать или подтвердить человек-владелец. Домены, имена хостов, топология сети, TLS-сертификаты, секреты, пути на VPS и конкретный деплой-контроллер принадлежат окружению владельца и находятся вне этого репозитория. Публичные игровые URL перечислены в `README.MD` по решению владельца; пароли, токены и ключи здесь не публикуются.

## Принятые решения и границы контракта

- `flake.nix` собирает согласованную пару пакетов `gungame-frontend` (статика в `share/gungame/`) и `gungame-server` (авторитетный сервер в `lib/gungame/` + обёртка `bin/gungame-server`) для `x86_64-linux` и `aarch64-linux`. Дефолтный пакет flake — `gungame-server`.
- `nixosModules.gungame` — переиспользуемый systemd-сервис авторитетного backend `gungame-server.service` с дефолтом пакета через `lib.mkDefault` в обёртке `flake.nix`. Модуль ничего не знает о внешнем reverse proxy, доменах и доставке артефактов.
- Production-подобный профиль `devenv` проверяет тот же сетевой контракт, что и обычное развёртывание: Nginx раздаёт собранную статику `dist/`, а `/ws` проксируется на отдельный loopback-порт backend с заголовком `Host $http_host`.
- Зависимости Nix-пакетов ставятся через `pkgs.importNpmLock { npmRoot = ../.; }` и `pkgs.importNpmLock.npmConfigHook` внутри `pkgs.buildNpmPackage` на `pkgs.nodejs_26`. Ручной хеш npm-зависимостей в `nix/packages.nix` отсутствует, поэтому обновления `package-lock.json` (в том числе Dependabot PR) не требуют ручного пересчёта хешей в Nix. В серверный пакет попадают только `server/`, `shared/`, `package.json` и production `node_modules` (`--omit=dev` — только `ws` и `matter-js`); его размер в CI проверяется `< 10 MiB`.
- Поддерживаемые release-теги версий имеют строгий вид `vMAJOR.MINOR.PATCH` без ведущих нулей и суффиксов (regex `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`).
- Гарантированная история deployment-сборок начинается с коммита `75dc118083ad0ac017837c68df1c76ccafa5845c` — deployment-baseline, в котором закреплён переносимый manifest `schemaVersion: 2`. Этот baseline уже входит в историю ветки `web`, поэтому коммиты `web` и squash-коммиты поверх `web` остаются его потомками. Оба контура проверяют это через `git merge-base --is-ancestor`: `scripts/build_nix_release.sh` (`GUNGAME_BASELINE_SHA` по умолчанию `75dc118...`) и `scripts/verify_release_manifest.mjs` (при заданном env `BASELINE_SHA`, который `publish-release.yml` передаёт как `75dc118083ad0ac017837c68df1c76ccafa5845c`). Если baseline когда-либо переносится squash/rebase в новую историю со сменой SHA, новый SHA обновляется одним PR одновременно в `scripts/build_nix_release.sh` и `.github/workflows/publish-release.yml`.
- Один артефакт всегда содержит именованные Nix-outputs `frontend` и `backend` одного `commitSha` для `x86_64-linux`. Формат manifest и структура архива намеренно не менялись при рефакторинге протокола — их читает внешний контроллер.
- Архив — сжатый файловый Nix binary cache. Внутри tar лежат ровно `./manifest.json` и `./cache/` (`nix copy --to file://<cache_dir>` обоих store-путей). Архив пакуется детерминированно (`tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner` + `gzip -n`), рядом в каталоге сборки создаются `manifest.json` и `<имя>.sha256`. В GitHub Release assets выкладываются **два файла**: `.tar.gz` и `.sha256` (манифест читается изнутри архива `./manifest.json`).
  Ветки используют общий кэш по SHA. Для двух веток на одном коммите достаточно первого опубликованного артефакта. Production следует за SHA ветки `web`. Для проверки ветки без PR сначала запустите **CI → Run workflow** на этой ветке. Для ручной сборки выберите **Build release artifact → Run workflow** из `web`, укажите `ref_type=branch`, точное имя ветки в `ref_name` и полный SHA в `commit_sha`.

- **Имена тегов и релизов:**
    - веточная сборка (`refType: "branch"`, `refName` — имя ветки от `web`, включая саму `web`) → GitHub Release-prerelease с тегом `gungame-build-<полный 40 hex commitSha>`, флагами `--prerelease --target <commitSha>` и при публикации `--latest=false`;
    - теговая сборка (`refType: "tag"`, SemVer `vX.Y.Z`) → обычный GitHub Release на существующий тег с `--verify-tag --generate-notes` (без `--latest=false` — обычные версии могут становиться latest).
- **Immutable draft → upload → publish:** публикация совместима с GitHub immutable releases. Сначала создаётся черновик (или берётся существующий свой черновик после сбоя), в него через `gh release upload --clobber` загружаются архив и `.sha256`, и только затем `gh release edit --draft=false` замораживает assets. Повторный запуск идемпотентен:
    - уже опубликованный релиз (`isDraft == false`) с обоими ожидаемыми assets возвращает `exit 0` («already published») без изменений;
    - уже опубликованный, но **неполный** immutable релиз не чинится загрузкой — скрипт падает с кодом `65` («cannot be repaired after becoming immutable»), потому что GitHub запрещает менять замороженные assets;
    - существующий черновик допускается восстанавливать **только если `author.login == "github-actions[bot]"`** (проверяется поле `author` в `gh release view --json author`). Чужой черновик (созданный человеком под другим логином) скрипт **не загружает, не редактирует и не публикует**: выводит ошибку в stderr и выходит с кодом `65` **до** любых `gh release upload` и `gh release edit`.
- Потребитель веточных сборок должен искать отдельный релиз `gungame-build-<полный commit SHA>`. Прежний общий технический тег `gungame-build-cache` сборочным и публикационным потоком **больше не используется и не обновляется**.
- Сборочный workflow (`Build release artifact`) имеет только read-права к коду (`contents: read`, `checks: read`). Отдельный доверенный workflow `Publish release artifact` работает из checkout ветки `web` и проверяет артефакт до использования `contents: write` для GitHub Releases. Скачанный архив **никогда не распаковывается на диск и не исполняется**: `manifest.json` читается из него потоково командой `tar -xOzf <archive> ./manifest.json` в память процесса проверки.

## Триггеры и логика workflow (по фактическим YAML в `.github/workflows/`)

### `ci.yml` — workflow `CI`

- **Триггеры:** `push` только в ветку `web`, `pull_request` (без ограничения базовой ветки), `workflow_dispatch`. Никаких двойных прогонов `push` + `pull_request` на одну ветку PR (push слушается только для `web`).
- **Права и параллелизм:** `permissions: { contents: read }`, `concurrency: group: ${{ github.workflow }}-${{ github.ref }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` (на PR устаревший запуск отменяется при новом коммите, на `web` — нет).
- **Джобы (имена стабильны — их проверяет ruleset и релизный контур):**
    - **`Quality`** (ключ `quality`, `name: Quality`, `ubuntu-latest`, `timeout-minutes: 15`): checkout (`actions/checkout` пин по 40-символьному SHA) → `actions/setup-node` с `node-version: '26'`, `cache: 'npm'` (SHA-пин) → `npm ci` → проверка мажорной версии Node ровно 26 → `npm run check` (полный гейт: release-тесты, `tsc --noEmit`, `oxlint --deny-warnings`, `oxfmt --check`, сборка, бюджеты ресурсов/JS, `--check` атласов, `bash -n` shell-скриптов, unit + integration + load тесты) → `npm audit --omit=dev --audit-level=high` → `npm audit --audit-level=high`.
    - **`Nix packages`** (ключ `nix`, `name: Nix packages`, `timeout-minutes: 20`): checkout и `cachix/install-nix-action` (оба пин по SHA) → `nix flake check --print-build-logs` (собирает пакеты и проверки `checks`, включая eval-проверку `nixos-module` и форматтер) → сборка `.#gungame-server` с проверкой `du -sb "$out/lib/gungame/node_modules" < 10 MiB` → smoke boot собранного `$out/bin/gungame-server` с `PORT=0 HOST=127.0.0.1` до `"event":"listening"` → `nix eval --raw` `drvPath` `gungame-server` и `gungame-frontend` для `aarch64-linux`.
    - **`E2E skip gate`** (ключ `e2e-gate`, `name: E2E skip gate`, `ubuntu-latest`, `timeout-minutes: 2`, только на `pull_request` — `if: ${{ github.event_name == 'pull_request' }}`): без checkout и `npm ci` одним REST-запросом к `GET /repos/<repo>/commits/<pull_request.head.sha>` через встроенный `fetch` системного `node` образа (`GH_TOKEN` = `github.token`, права `contents: read`) читает сообщение **последнего коммита PR** и пишет outputs `skip` и `local`. Приоритет у `[skip e2e]`: он даёт `skip=true, local=false`. Подстрока `[local e2e]` при отсутствии `[skip e2e]` и `pull_request.head.ref != 'web'` даёт `local=true, skip=false`. Иначе оба `false`. Fail-open: при ошибке HTTP/JSON или сети пишет warning, `skip=false, local=false` и завершается с exit 0 — реальный E2E запускается, а весь CI из-за сбоя гейта не краснеет. Маркеры ставит автор PR, когда E2E уже прогнан локально; `[skip ci]` намеренно не используется, потому что отключает весь `CI` и лишает `web` зелёных `Quality`/`Nix packages`/`E2E` для релизов.
    - **`E2E`** (ключ `e2e`, `name: E2E` — строго одна джоба с таким именем, иначе два check-run `E2E` заставят `verifyRequiredChecks` выбирать по max `id` между `skipped` и `success`, `timeout-minutes: 30`, `needs: [e2e-gate]`, `if: ${{ !cancelled() && (github.event_name != 'pull_request' || needs.e2e-gate.outputs.skip != 'true') }}`): `!cancelled()` — функция статуса, которая отключает неявный `success()` в `if:` (поэтому `skipped` гейта на `push`/`workflow_dispatch` не блокирует `E2E`), но в отличие от `always()` не запускает `E2E` при отмене workflow через `concurrency`. На `push` в `web` и `workflow_dispatch` (где `e2e-gate` сам `skipped`, `outputs.local` пустой) джоба `E2E` всегда выполняет реальные тесты — **на `web` E2E пропускать нельзя**. Важная связка с релизным гейтом `origin/web` после PR #123: `REQUIRED_CI_CHECKS` в `scripts/verify_release_manifest.mjs` = `['Quality', 'Nix packages', 'E2E']`, и у каждого check-run требуется `status === 'completed'` и **`conclusion === 'success'`**. Поэтому: (1) на PR с `[skip e2e]` джоба `E2E` получает `skipped`, workflow `CI` остаётся `success`, но `build-release.yml` (`--check-ci`) и `publish-release.yml` **не пропустят** такой коммит в сборку/релиз — внешний контур превью на нём не соберёт; (2) на PR с `[local e2e]` джоба `E2E` **выполняется и завершается `success` без браузерных тестов**: первый шаг `Check E2E mode` (всегда выполняется, не имеет `if` пропуска) проверяет, что событие — `pull_request` и `head.ref` непустой и `!= 'web'` (иначе `exit 1` — fail-closed защита `web`), и пишет `::notice::` в лог, а шаги `Checkout`, `Setup Node 26`, `npm ci`, `playwright install chromium`, `npm run test:e2e` имеют `if: ${{ needs.e2e-gate.outputs.local != 'true' }}`, шаг upload артефактов — `if: ${{ needs.e2e-gate.outputs.local != 'true' && (failure() || cancelled()) }}`. В результате check-run `E2E` имеет `conclusion: success` и проходит релизный гейт, позволяя внешнему контуру сразу собрать превью ветки; (3) без маркеров шаги джобы прежние: checkout → `setup-node` Node 26 с кешем npm → `npm ci` → `npx --no-install playwright install chromium` (шаг с `timeout-minutes: 5`, без `--with-deps`) → `npm run test:e2e` → при падении или отмене загрузка `playwright-report/` и `test-results/` в артефакт `playwright-report-${{ github.run_id }}` с `retention-days: 7` (`if-no-files-found: ignore`).

### `build-release.yml` — workflow `Build release artifact`

Имя workflow ровно `Build release artifact` — на эту строку подписан `workflow_run` в `publish-release.yml`.

- **Триггеры:**
    - `workflow_run`: `workflows: ['CI']`, `types: [completed]`, `branches: ['web']`, и дополнительно условие на джобу `if` (`build`): `${{ github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push') }}` — сборка после CI идёт только для **успешного** CI, вызванного событием **push** в `web` (не после PR-синтетики и не после упавшего CI);
    - `push` тегов `'v*.*.*'` (шаблон фильтра GitHub — дополнительно проверяется строгим SemVer regex в шаге и скрипте);
    - `workflow_dispatch` с входами:
        - `commit_sha` (string, required, без дефолта — «Полный SHA коммита с зелёным CI»);
        - `ref_type` (choice `branch` или `tag`, required, default `branch`);
        - `ref_name` (string, required, default `web` — имя ветки или SemVer тег `vX.Y.Z`).
- **Права и очередь:** `permissions: { contents: read, checks: read }`; `concurrency.group: gungame-build-<branch|vX.Y.Z>-<commit_sha>` с `cancel-in-progress: false` — уже начатая сборка коммита не обрывается новым коммитом.
- **Шаги джобы `build` (одна джоба `Build x86_64-linux artifact`):**
    1. `Resolve release metadata` выбирает источник значений и проверяет `commit_sha =~ ^[0-9a-f]{40}$`:
        - `workflow_run` → `commit_sha = github.event.workflow_run.head_sha` (точно коммит проверенного CI, а не текущий tip default ветки!), `ref_type = branch`, `ref_name = web`;
        - `push` тега → `commit_sha = github.sha`, `ref_type = tag`, `ref_name = github.ref_name`;
        - `workflow_dispatch` → `commit_sha`, `ref_type`, `ref_name` из `inputs`.
    2. Checkout по `ref: <commit_sha>` с `fetch-depth: 0` и `fetch-tags: false`.
    3. `Verify source ancestry and green CI`:
        - checkout с полной историей включает удалённые ветки;
        - `git merge-base --is-ancestor` проверяет принадлежность коммита указанной ветке (для тегов — `origin/web`);
        - версия `scripts/verify_release_manifest.mjs` из `origin/web` с параметрами `--check-ci "$COMMIT_SHA" --wait` опрашивает GitHub каждые 15 секунд до 25 минут. Отсутствующие и незавершённые проверки ожидаются. Ошибка или отмена любой обязательной проверки останавливает сборку сразу. Общий лимит джобы — 55 минут;
        - для `ref_type == "tag"` дополнительно: строгий regex `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`, `git fetch --no-tags origin "refs/tags/$REF_NAME:refs/tags/$REF_NAME"`, сверка `git rev-list -n 1` тега с `COMMIT_SHA` (тег указывает ровно на этот коммит).
    4. Установка Nix (`cachix/install-nix-action`, SHA-пин) и запуск `bash scripts/build_nix_release.sh release-artifacts` с env `GUNGAME_COMMIT_SHA`, `GUNGAME_REF_TYPE`, `GUNGAME_REF_NAME` (скрипт повторно проверяет `HEAD == commit_sha`, чистоту дерева включая untracked файлы, предка deployment-baseline, допустимость `ref_type`/`ref_name`, совпадение тега с коммитом и `system == x86_64-linux`).
    5. Upload через `actions/upload-artifact` (SHA-пин) под именем **`gungame-release-<commit_sha>`** (путь `release-artifacts`, `retention-days: 7`, `compression-level: 0` — внутри уже `.tar.gz` со сжатием gzip, повторное сжатие бесполезно; `if-no-files-found: error`).

### `publish-release.yml` — workflow `Publish release artifact`

- **Триггер:** только `workflow_run` на workflow `Build release artifact` (`types: [completed]`). На джобе `publish` стоит условие `if: ${{ github.event.workflow_run.conclusion == 'success' }}` — при неуспешной сборке публикация не запускается вовсе.
- **Права и очередь:** `permissions: { actions: read, contents: write, checks: read }` (на уровне workflow; `actions: read` нужно для скачивания артефактов и API, `checks: read` — для проверки CI check-runs). `concurrency: group: gungame-publish-${{ github.event.workflow_run.display_title }}`, `cancel-in-progress: false`. Имя запуска сборки `build-<branch|vX.Y.Z>-<commit_sha>` содержит целевой SHA даже при ручном запуске из `web`.
- **Шаги одной джобы `Publish verified artifact` (почему одна джоба безопасна):**
    1. `Checkout trusted web workflow code` — `actions/checkout` с `ref: web` и `fetch-depth: 0` (полная история для `git merge-base --is-ancestor`). Все исполняемые проверки и скрипт публикации (`scripts/verify_release_manifest.mjs`, `scripts/publish_nix_release.sh`) берутся **из доверенного checkout `web`**, а не из скачанного артефакта; файлы из скачанного артефакта не исполняются и не распаковываются на диск.
    2. Fetch актуальной ветки и тегов: `git fetch --no-tags origin web:refs/remotes/origin/web` и `git fetch --no-tags origin 'refs/tags/v*:refs/tags/v*'`.
    3. `Download artifact from trusted workflow_run` через `gh run download "$RUN_ID" --repo "$GITHUB_REPOSITORY" --dir incoming`. Проверяется, что среди `incoming/gungame-release-*` найдена **ровно одна** директория, и её имя строго `incoming/gungame-release-<EXPECTED_SHA>` (`EXPECTED_SHA` берётся из внешнего манифеста и проверяется по имени каталога). Внутри проверяется наличие `gungame-<EXPECTED_SHA>-x86_64-linux.nix-cache.tar.gz` и файла `.sha256`; пути выставляются в `$GITHUB_ENV` (`ASSET_PATH`, `ASSET`, `CHECKSUM`).
    4. `Verify manifest, checksum, ancestry, and CI status` — `node scripts/verify_release_manifest.mjs` (без аргументов — режим проверки полного артефакта по env `ASSET_PATH`, `EXPECTED_SHA`, `GITHUB_REPOSITORY`, `GH_TOKEN`, `WEB_REF = refs/remotes/origin/web`, `BASELINE_SHA = 75dc118083ad0ac017837c68df1c76ccafa5845c`). Функция `verifyReleaseArtifactFromEnv` и чистая `verifyManifest` проверяют:
        - точное имя файла архива `gungame-<expectedSha>-x86_64-linux.nix-cache.tar.gz` и формат `.sha256` (два поля, второе — имя этого же файла);
        - фактический SHA-256 архива (через `node:crypto`) равен хешу из `.sha256` (64 hex-символа);
        - байтовое совпадение внешнего `manifest.json` и внутреннего (`execFileSync('tar', ['-xOzf', assetPath, './manifest.json'])` — чтение в stdout потоком, **без распаковки на диск**, буфер ограничен 4 MiB);
        - `manifest` содержит **ровно** ожидаемый набор из 7 ключей (`commitSha`, `outputs`, `projectId`, `refName`, `refType`, `schemaVersion`, `system` — лишний ключ с инъекцией отклоняется);
        - `schemaVersion === 2`, `projectId === 'gungame'`, `system === 'x86_64-linux'`;
        - `commitSha` — 40 строчных hex и строго равен `EXPECTED_SHA` из каталога сборки;
        - `refType` равен `branch` или `tag`; для `branch` — корректное имя ветки Git; для `tag` — `refName` соответствует строгому `SEMVER_TAG_RE`;
        - `outputs` содержит ровно ключи `frontend` и `backend`, оба значения проходят regex путей Nix store `/nix/store/<32 nix-base32 символа>-<допустимые символы>`;
        - `commitSha` входит в историю указанной ветки (для тегов — `origin/web`) и наследует deployment-baseline;
        - на коммите зелёные обязательные проверки `Quality`, `Nix packages` и `E2E` (`verifyRequiredChecks` через `gh api repos/<repo>/commits/<sha>/check-runs?per_page=100`): среди всех check-run с данным именем выбирается **самый последний по максимальному `id`** (защита от повторных запусков re-run, где старый failed не должен перекрывать новый success — и наоборот), и у каждого обязательного имени должно быть `status === 'completed'` и `conclusion === 'success'`.
    5. `Publish verified release` — вычисляет `ref_type` и `ref_name` из уже проверенного `manifest.json` каталога артефакта и вызывает `bash scripts/publish_nix_release.sh` из checkout `web` с env `GH_TOKEN` (`${{ github.token }}`), `COMMIT_SHA`, `REF_TYPE`, `REF_NAME` и ранее выставленными `ASSET`/`CHECKSUM`/`GITHUB_REPOSITORY`.

### `.github/workflows/cleanup-build-releases.yml` — workflow `Cleanup build releases`

- **Триггер:** **только ручной `workflow_dispatch`**. Расписания (`schedule`, cron) в workflow **нет** — автоматической фоновой очистки релизов не происходит. Вход `dry_run` (`boolean`, required, **по умолчанию `true`**, описание «Только показать план без удаления релизов»). При `dry_run == true` запускается `node scripts/cleanup_build_releases.mjs` (печатает JSON-план `{ dryRun: true, toDelete, skipped }` без удаления); при явном `dry_run: false` — `node scripts/cleanup_build_releases.mjs --execute`.
- **Права и очередь:** `permissions: { contents: write }` (нужно для удаления релизов и тегов при `--execute`), `concurrency: group: cleanup-build-releases`, `cancel-in-progress: false`, `timeout-minutes: 10`.
- **Правила отбора в `scripts/cleanup_build_releases.mjs` (`planBuildReleaseCleanup`):**
    - кандидат по тегу — **строго** `BUILD_RELEASE_TAG_RE = /^gungame-build-[0-9a-f]{40}$/`: SemVer-теги (`v1.2.3`, `v0.1`), `gungame-build-cache`, укороченные или не-hex хеши и любые другие теги попадают в `skipped` с причиной `non-build-tag` и никогда не удаляются (дополнительно перед каждым `gh release delete` в режиме `--execute` regex проверяется повторно);
    - черновики (`isDraft === true`) никогда не удаляются (`skipped` причина `draft`);
    - возраст: `olderThanDays` по умолчанию **30** дней (параметр CLI `--older-than-days <дней>`); релизы моложе порога пропускаются (`too-new`);
    - **защита последних 5:** из кандидатов, прошедших порог возраста (отсортированных от самого нового по `createdAt` к старому, с детерминированным тай-брейком по имени тега), первые **5** дополнительно пропускаются с причиной `recent-five` — даже если сервер месяцами не получал новых сборок, очистка не удалит последние пять кандидатов подряд;
    - явный `keepTags` (набор тегов параметра функции `planBuildReleaseCleanup`; в текущем CLI отдельного флага для него нет, используется пустой список по умолчанию и защита `recent-five`) пропускает указанные теги с причиной `keep-tag`;
    - для удаляемых в `--execute` вызывается `gh release delete <tag> --repo <repo> --yes --cleanup-tag` — удаляется и GitHub Release, и git-тег этого build-релиза. Скрипт требует env `GITHUB_REPOSITORY`.

## Dependabot и зависимости

`.github/dependabot.yml` содержит ровно два блока `updates`, оба с `target-branch: web` и `schedule.interval: weekly`, без Gradle и без других экосистем:

1. `package-ecosystem: npm` (`directory: /`) — с единственной группой `ws` (`patterns: [ws, '@types/ws']`). Намеренно **нет группы форматтеров/линтеров и нет массовой группировки всех пакетов**: стилевые обновления (`oxfmt` и подобные) не смешиваются в одну группу с логикой или друг с другом в общую лавину реформата, а обновления `ws` и его типов идут вместе атомарно.
2. `package-ecosystem: github-actions` (`directory: /`) — обновляет пины actions в workflow; так как действия закреплены по 40-символьному SHA с комментарием версии (`# v7`, `# v31`), Dependabot `github-actions` умеет обновлять и SHA, и комментарий версии.

Все `uses:` в четырёх workflow файлах на диске закреплены проверенными 40-символьными SHA реальных релизов (`actions/checkout` v7, `actions/setup-node` v7, `actions/upload-artifact` v7, `cachix/install-nix-action` v31) с комментарием мажорной версии — никаких плавающих тегов `@v4` или `@main`.

## Контракт manifest и проверки потребителем

`manifest.json` (JSON-объект строго из 7 ключей):

```json
{
    "schemaVersion": 2,
    "projectId": "gungame",
    "commitSha": "<40 lowercase hex>",
    "refType": "branch | tag",
    "refName": "web | feat/example | vX.Y.Z",
    "system": "x86_64-linux",
    "outputs": {
        "frontend": "/nix/store/<hash>-gungame-frontend-...",
        "backend": "/nix/store/<hash>-gungame-server-..."
    }
}
```

- `schemaVersion` — целое число `2` (`schemaVersion: 2`); `projectId` — строка `"gungame"`.
- `commitSha` — полный 40-символьный lowercase hex коммита.
- `refType` — только `"branch"` или `"tag"`; `refName` — имя ветки Git при `refType == "branch"`, либо строгий SemVer `vMAJOR.MINOR.PATCH` при `refType == "tag"`.
- `system` — `"x86_64-linux"` (релизные workflow собирают и проверяют только эту систему, даже если flake умеет собирать пакеты и для `aarch64-linux`).
- `outputs` — объект ровно с ключами `frontend` и `backend`, значения — абсолютные пути `/nix/store/...`.

Потребитель (внешний контроллер или человек вручную) **обязан** до импорта binary cache и активации проверить:

1. SHA-256 архива по `.sha256` и поля `manifest.json` (сверив внешний манифест с `./manifest.json` внутри архива).
2. Коммит наследует deployment-baseline `75dc118083ad0ac017837c68df1c76ccafa5845c` и входит в историю указанной ветки. Для SemVer требуется коммит из `origin/web`, на который указывает тег.
3. Что на этом `commitSha` последние check-runs `Quality`, `Nix packages` и `E2E` зелёные (при использовании релизов, уже проверенных `Publish release artifact`, это гарантировано на стороне публикации, но перепроверка потребителем не лишняя).
4. Импорт кеша в `/nix/store` выполнять штатными средствами Nix (`nix copy --from file://<распакованный cache> <storePaths>` или `nix-store --import`/`--restore` для narinfo/nar кеша — на целевом хосте должен быть Nix с доступом к записи в `/nix/store`), не распаковывая store-пути в произвольный каталог вручную.
5. Значения из HTTP-запросов, манифеста или тегов нельзя вставлять в shell-команды строковой конкатенацией — только проверенные параметры, сверенные с regex.

## Граница универсального CI/CD-сервиса и внешнего контура

Публичный репозиторий реализует только контракт **производителя**: собирает именованные Nix-outputs, упаковывает файловый Nix binary cache с манифестом `schemaVersion: 2` и публикует проверенные immutable GitHub Releases. Slug домена, схема публичных URL веток/релизов, преобразование имён тегов в поддомены, pathname статического сайта, TLS, Basic Auth, страницы состояния развёртывания («Сборка не найдена» и т.п.), расписание или триггеры переключения версии и команды перезапуска сервисов задаются у внешнего потребителя (деплой-контроллера владельца). Эти параметры не должны зашиваться в код репозитория.

## Как проверяется релизный контур

Команды локальной проверки без Nix (доступны на любой машине с Node 26 после `npm ci`):

```bash
npm run check
npm run test:release
bash -n scripts/build_nix_release.sh scripts/publish_nix_release.sh
```

Что покрывают тесты `npm run test:release` (входят в `npm run check` и джобу `Quality`):

- `scripts/test_publish_release.mjs` — моки `gh`: создание черновика, идемпотентность полного опубликованного immutable релиза, отказ ремонтировать неполный опубликованный immutable релиз (exit 65), защита чужого человеческого черновика (в журнале моков нет `release upload` и `release edit --draft=false`, код выхода ненулевой), восстановление своего бот-черновика `github-actions[bot]`.
- `scripts/test_verify_release_manifest.mjs` — чистые проверки схемы и ключей манифеста, `projectId`, `system`, имени ветки и принадлежности коммита, строгого SemVer (отказ `v0.1`, `v0.1-dev`), совпадения `commitSha` и ancestry, regex `/nix/store/...`, байтового равенства внутреннего/внешнего манифеста, хеша sha256, а также `verifyRequiredChecks` (все зелёные, падение `Quality`, отсутствие `Nix packages`, выбор последнего run по максимальному `id` при повторных прогонах).
- `scripts/test_build_script.mjs` — реальный запуск `scripts/build_nix_release.sh` во временном git-репозитории с заглушкой `nix` в `PATH`: чистое дерево доходит до заглушки `nix`, грязное дерево или untracked-файл в исходниках падают **до вызова `nix`**.
- `scripts/test_cleanup_build_releases.mjs` — dry-run по умолчанию без вызова удаления, фильтр строгого `gungame-build-[0-9a-f]{40}`, защита черновиков, SemVer и молодых релизов (< 30 дней), защита последних 5, явный `--execute` только для разрешённых кандидатов.

Команды, требующие Nix (на машине с установленным Nix и flakes; **локально в текущем окружении подготовки этого документа бинарник `nix` отсутствует** — в этой среде проверялись Node/скриптовые тесты, а Nix-проверки выполняются CI-джобой `Nix packages`):

```bash
nix flake check --print-build-logs
nix build .#gungame-server .#gungame-frontend
actionlint   # установлен в devenv.nix; проверяет синтаксис и схемы workflow YAML
```

## Текущее состояние (честные чекбоксы)

Условные обозначения, чтобы не было самообмана:

- `[x]` — **закреплено в файлах этого репозитория на диске и проверено локально** (код, YAML, Nix-выражения, `package.json`, `.gitignore`, тестовые проверки, которые реально запускаются в текущем окружении). Это НЕ означает, что настройка уже применена в настройках GitHub или на боевом сервере.
- `[ ]` — **не сделано вне репозитория, не подтверждено владельцем или не проверено в этом локальном окружении** (требуется человек с правами владельца в GitHub, машина с Nix, реальный прогон GitHub Actions после push или доступ к внешнему серверу/контроллеру). Такие пункты нельзя отмечать `[x]` без реального подтверждения.

Сделано в коде и файлах репозитория:

- [x] Воспроизводимые Nix-пакеты `gungame-frontend` и `gungame-server` (`nix/packages.nix`) через `buildNpmPackage` + `importNpmLock` + `npmConfigHook` на `nodejs_26`, серверный пакет без dev-зависимостей (`--omit=dev`, только `ws` и `matter-js`, без Phaser и `simplex-noise`).
- [x] Переиспользуемый NixOS-модуль `nix/modules/gungame.nix` с systemd-харденингом и дефолтом `package` через `lib.mkDefault` в обёртке `flake.nix` (`nixosModules.gungame`), плюс дешёвая проверка `checks.<system>.nixos-module` без сборки ядра ОС.
- [x] Production-подобный профиль Nginx + `/ws` WebSocket с `Host $http_host` в `devenv.nix` (`127.0.0.1:18083` → сервер `127.0.0.1:18082`, скрипт `gg-production` с `NODE_ENV=production`).
- [x] Единый CI gate на Node 26 в джобе `Quality` (`npm ci`, проверка мажорной версии 26, один вызов `npm run check`, обе проверки `npm audit --audit-level=high`), триггеры `CI` без дублей `push`+`PR` (`push` только `web`, `pull_request`, `workflow_dispatch`), стабильные имена джоб `Quality`, `Nix packages`, `E2E`.
- [x] Пин всех GitHub Actions по проверенным 40-символьным SHA с комментарием версии во всех workflow (`ci.yml`, `build-release.yml`, `publish-release.yml`, `cleanup-build-releases.yml`).
- [x] Цепочка сборки только после зелёного CI: `build-release.yml` запускается от `workflow_run` успешного `CI` на `web` (push), от тегов `'v*.*.*'` и ручного `workflow_dispatch` с проверкой принадлежности коммита ветке и зелёных `Quality`/`Nix packages`/`E2E` по max `id`; права сборки только read (`contents: read`, `checks: read`).
- [x] Проверка чистоты git-дерева (включая untracked файлы) и совпадения `HEAD == GUNGAME_COMMIT_SHA` в `scripts/build_nix_release.sh` до запуска `nix build`, плюс проверка deployment-baseline `75dc118...` и формата имени ветки / SemVer-тега с совпадением тега и коммита.
- [x] Тестируемый `scripts/verify_release_manifest.mjs` (функции `verifyManifest` и `verifyRequiredChecks` + CLI): точный набор ключей схемы 2, `projectId`, `system`, имя ветки, SemVer, SHA-256, потоковое сравнение inner/outer `manifest.json` через `tar -xOzf` без распаковки на диск, принадлежность ветке и baseline, последние по `id` зелёные `Quality`, `Nix packages` и `E2E` — покрыто юнит-кейсами в `npm run test:release`.
- [x] Разделение доверенной публикации из checkout `web` и недоверенного скачанного артефакта в `publish-release.yml` (`gh run download` с проверкой ровно одной директории `gungame-release-<commit_sha>`, `concurrency` по имени запуска сборки с `cancel-in-progress: false`, `retention-days: 7` и `compression-level: 0` на артефакте сборки).
- [x] Защита immutable-релизов и черновиков в `scripts/publish_nix_release.sh`: схема draft → `upload --clobber` → `edit --draft=false`, идемпотентность полного опубликованного релиза, отказ чинить неполный immutable релиз, проверка `author.login == "github-actions[bot]"` перед восстановлением черновика — покрыто тестами `scripts/test_publish_release.mjs`.
- [x] Безопасная очистка старых build-релизов по умолчанию в dry-run: `scripts/cleanup_build_releases.mjs` и `cleanup-build-releases.yml` (только `workflow_dispatch`, вход `dry_run` default `true`, без `schedule`, regex `gungame-build-[0-9a-f]{40}`, защита draft, 30 дней и последних 5 кандидатов, `--execute` только при явном `dry_run: false`) — покрыто тестами `scripts/test_cleanup_build_releases.mjs`.
- [x] `.github/dependabot.yml` только с `npm` и `github-actions` на `target-branch: web`, группой `ws` + `@types/ws`, без `gradle`; `package-lock.json` читается Nix через `importNpmLock`.
- [x] Гигиена репозитория для сборки и тестов: `.gitignore` содержит `result`, `result-*`, `release-artifacts/`, `incoming/`, `playwright-report/`, `test-results/`, `blob-report/`, `.env`; временные планы и дубли ресурсов убраны, документация сверена тестом `tests/unit/docs.test.ts`.
- [x] Ранее введённый механизм schema 2 и deployment-baseline `75dc118083ad0ac017837c68df1c76ccafa5845c` присутствует в текущей истории ветки и скриптах сборки/публикации (проверяется наличие SHA и проверки `merge-base --is-ancestor` в коде и тестах `test_build_script` / `verify_release_manifest`).

Требует действий человека-владельца или внешнего окружения (не отмечено выполненным):

- [ ] **Настроить активный GitHub Ruleset на ветку `web`** (волна H0, делает владелец в UI GitHub или подтверждённым вызовом API): правила `deletion`, `non_fast_forward`, `pull_request` (с `required_approving_review_count: 0` для соло-владельца — GitHub не даёт аппрув собственного PR, при появлении второго ревьюера поднять до 1), `required_status_checks` с **реальными именами** check-runs `Quality`, `Nix packages` и `E2E` (сверить через `gh api repos/<owner>/<repo>/commits/<web_sha>/check-runs --jq '.check_runs[].name'`). Check `E2E` добавлять в `required_status_checks` **только после того, как джоба `E2E` хотя бы раз отчиталась на `web`** (иначе GitHub никогда не получит отчёт по этому имени на новых PR и заблокирует их навсегда). Проверять защиту через `gh api .../rulesets` (`enforcement == "active"`) и `mergeStateStatus == "BLOCKED"` на PR с незелёным обязательным check, а не по полю `protected` (`protected` относится к Classic Branch Protection и при Rulesets может оставаться `false`).
- [ ] **Включить в настройках репозитория GitHub** `delete_branch_on_merge = true`, разрешить squash merge (`allow_squash_merge: true`, при желании оставить только squash для линейной истории `web` и отката одним `git revert`) и подтвердить включённость Dependabot security updates в UI (`gh api repos/<owner>/<repo> --jq '{squash: .allow_squash_merge, delete_branch: .delete_branch_on_merge}'`).
- [ ] **Влить рефакторинг в default branch `web` через PR с зелёным CI** (текущие правки находятся на локальной ветке `refactoring` и ещё не являются защищённым состоянием `origin/web`). Проверить после мержа реальный запуск полной цепочки на GitHub: `CI` (`Quality`, `Nix packages`, `E2E` зелёные на merge SHA) → автоматический `Build release artifact` на этом `head_sha` → автоматический `Publish release artifact` → появление опубликованного (не draft) prerelease `gungame-build-<sha>` с двумя assets и отсутствие у него отметки `--latest`. Проверить также первый реальный SemVer-тег `vMAJOR.MINOR.PATCH` на коммите-предке `origin/web` после зелёного CI.
- [ ] **Проверить Nix-сборки на машине с Nix и в CI `Nix packages` на ветке результата:** локально на машине подготовки документации бинарь `nix` отсутствует, поэтому `nix flake check --print-build-logs` и `nix build .#gungame-server .#gungame-frontend` здесь локально **не выполнялись**. Нужно получить зелёную джобу `Nix packages` на PR в `web` (проверка `checks.nixos-module`, лимит `node_modules` сервера `< 10 MiB`, smoke boot пакета и `nix eval` для `aarch64-linux`) либо прогнать эти команды на хосте с Nix и приложить вывод.
- [ ] **Контрольный lockfile-only PR Dependabot** на ветку `web` (или тестовый PR, меняющий только `package-lock.json` допустимым обновлением `ws` в рамках semver): убедиться ссылкой на CI run, что джоба `Nix packages` проходит зелёной **без ручного редактирования файлов в `nix/`**, а старые зависшие lockfile-PR эпохи ручного хеша больше не актуальны.
- [ ] **Разбор хвоста старых веток, тегов и релизов (волны H0, только человек с бэкапом):** сделать и проверить бэкап `git bundle` за пределами репозитория, после чего человеку закрыть мёртвые зависшие PR (старые Gradle/npm lockfile PR), удалить старые невлитые ветки ботов (`dependabot/gradle/*` и не привязанные к открытым PR ветки после инспекции diff), привести постоянные ветки на `origin` к минимуму (`web`, плюс `master` или архивный тег `archive/java-master` только по явному решению владельца), закрыть открытые PR с `baseRefName` отличным от `web` (в частности старые PR в `master`). Удалять старый тег/релиз `gungame-build-cache` и старые массовые `gungame-build-<sha>` — **только человеком после проверки с владельцем внешнего контроллера**, что ни один живой инсталлятор или откат на них не ссылается (и только после теста одного ручного удаления / проверки dry-run плана). Агентам такие удаления не поручаются.
- [ ] **Ручная проверка очистки build-релизов на GitHub:** запустить workflow `Cleanup build releases` вручную с `dry_run: true`, прочитать JSON `toDelete`/`skipped` в логе и убедиться, что в плане нет SemVer-тегов, молодых релизов, черновиков и 5 свежих кандидатов. Запуск с `dry_run: false` (реальное удаление) — отдельное осознанное решение владельца после проверки dry-run; расписание `schedule` не включать без отдельного решения владельца.
- [ ] **Проверить и подтвердить внешний деплой-контроллер и прод-контур** (см. следующий раздел): подтвердить владельцем контракт контроллера, что прод следует только на проверенные релизы `gungame-build-<sha>` (или SemVer-теги после зелёного CI), а не на «сырой tip ветки `web` по факту push»; проверить на реальном VPS Nginx (`Host $http_host`, `Upgrade`/`Connection`, TLS), работу systemd-сервиса, подключение клиента к `/ws` с боевым `Origin` и процедуру отката на предыдущий проверенный immutable-релиз. До этих проверок боевой деплой этой ветки не считается проверенным.

## Контракт внешнего деплой-контроллера

Статус подтверждения владельцем: НЕ подтверждено (ожидает подтверждения владельца)

Этот раздел описывает **точную сторону производителя**, которую репозиторий гарантирует кодом и workflow, и отдельно перечисляет параметры **внешнего контроллера**, которые находятся вне репозитория и пока **не подтверждены его владельцем**. Пока стоит отметка «НЕ подтверждено», нельзя считать доказанным, что боевой контур разворачивает именно проверенные релизы этой схемы, а не следит напрямую за push в ветку или не использует старый механизм.

### Что публикует репозиторий (подтверждено кодом на диске)

1. **Каналы и теги GitHub Releases:**
    - веточные сборки — prerelease с тегом **`gungame-build-<40 hex commitSha>`** (`release_tag = "gungame-build-${COMMIT_SHA}"` в `scripts/publish_nix_release.sh`), создаваемый с `--draft --prerelease --target <COMMIT_SHA>` и публикуемый с `--draft=false --latest=false` (не перехватывает флаг «Latest» у версионных релизов). На каждый новый коммит `web` создаётся отдельный такой релиз; теги технические, не SemVer, и не запускают повторную сборку.
    - версионные сборки — обычный GitHub Release на существующий SemVer-тег **`vX.Y.Z`** (`REF_TYPE=tag`, `REF_NAME` строго по regex `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`), с `--verify-tag --generate-notes` и публикацией `--draft=false`. Тег указывает ровно на `commitSha`, который является предком `origin/web` и прошёл зелёные `Quality`, `Nix packages` и `E2E`.
2. **Assets внутри GitHub Release:**
    - `gungame-<commitSha>-x86_64-linux.nix-cache.tar.gz` — сжатый файловый Nix binary cache плюс манифест;
    - `gungame-<commitSha>-x86_64-linux.nix-cache.tar.gz.sha256` — строка `<64 hex sha256>  <basename архива>`;
    - отдельный файл `manifest.json` в GitHub Release **не загружается** скриптом `publish_nix_release.sh` (`gh release upload` вызывается только с `"$ASSET" "$CHECKSUM"`). Манифест находится **внутри архива** как `./manifest.json` (а также кладётся в корневой `manifest.json` внешнего артефакта GitHub Actions `gungame-release-<commitSha>` сроком хранения 7 дней — для автоматического деплоя на прод длительным источником должен служить GitHub Release, а не временный workflow artifact).
3. **Состав tar-архива (пути внутри архива относительно `./`):**
    - `./manifest.json` — JSON манифест схемы 2 (побайтово совпадает с проверенным публикатором манифестом);
    - `./cache/` — локальный файловый Nix binary cache, созданный командой `nix copy --to file://<work_dir>/payload/cache <frontend_path> <server_path>`, включающий `nix-cache-info` и narinfo/nar записи для всех store-путей обоих outputs (и их runtime-замыканий) — импортируется штатно в `/nix/store` целевого хоста через Nix, без распаковки store-каталогов в произвольные пути.
4. **Схема и значения `manifest.json` (schemaVersion 2):**
    - ровно ключи `schemaVersion: 2`, `projectId: "gungame"`, `commitSha`, `refType` (`"branch"` или `"tag"`), `refName` (имя исходной ветки для branch, SemVer `vX.Y.Z` для tag), `system: "x86_64-linux"`, `outputs`;
    - `outputs` — ровно `{ "frontend": "<storePath frontend>", "backend": "<storePath backend>" }`, где оба пути соответствуют `/nix/store/<32 символа nix-base32>-<имя>` и являются **store-путями на целевой системе после импорта кеша** (результат сборки Nix не «переезжает» в другой префикс при копировании кеша — store path сохраняется);
    - `outputs.backend` указывает на пакет сервера `gungame-server`, `outputs.frontend` — на каталог пакета клиента, внутри которого статика лежит в подкаталоге `share/gungame/`.
5. **Имена systemd unit и пути запуска в пакете / NixOS-модуле:**
    - имя systemd-сервиса (unit) — **`gungame-server.service`** (`systemd.services.gungame-server` в `nix/modules/gungame.nix`, описание `GunGame authoritative multiplayer server`);
    - `ExecStart` в модуле — **`${cfg.package}/bin/gungame-server`** (после подстановки — `/nix/store/<...>-gungame-server-.../bin/gungame-server`; внутри обёртки `makeWrapper` вызывается `nodejs_26/bin/node /nix/store/<...>/lib/gungame/server/main.ts`);
    - `WorkingDirectory` в модуле — **`${cfg.package}/lib/gungame`** (то есть `<outputs.backend>/lib/gungame`, там лежат `server/`, `shared/`, `package.json` и `node_modules`);
    - окружение в модуле: `HOST` (по умолчанию `127.0.0.1`), `PORT` (по умолчанию `8080`), `NODE_ENV=production`; слушаемый WebSocket-путь сервера — **`/ws`** (healthcheck HTTP `GET /healthz` на standalone возвращает `200 ok`).
    - Если потребитель запускает backend не через NixOS-модуль, а напрямую из store-пути пакета `outputs.backend` (например своим unit-файлом), ему достаточно выполнять `<outputs.backend>/bin/gungame-server` (или `node <outputs.backend>/lib/gungame/server/main.ts` под `nodejs_26` в `PATH`) с рабочим каталогом `<outputs.backend>/lib/gungame` и переменными `HOST`, `PORT`, при необходимости `ALLOWED_ORIGINS`.
6. **Гарантии перед появлением релиза:** публичный (не draft) GitHub Release `gungame-build-<sha>` или `vX.Y.Z` появляется благодаря workflow `Publish release artifact` только когда: сборка шла из `Build release artifact` с `conclusion == 'success'`; `commitSha` проверен как предок указанной ветки (для тегов — `origin/web`) и потомок deployment-baseline `75dc118083ad0ac017837c68df1c76ccafa5845c`; на `commitSha` последние check-runs `Quality`, `Nix packages` и `E2E` зелёные; SHA-256 и внутренний/внешний манифест совпали; архив загружен в черновик `github-actions[bot]` до снятия флага draft (после этого момента assets immutable и уже не меняются).

### Что находится вне репозитория и НЕ подтверждено владельцем

Следующие сведения **отсутствуют в этом репозитории** и **не проверены и не подтверждены владельцем в рамках этой работы** — агенты и CI не должны выдумывать их или менять под них формат пакета/манифеста:

- **Расположение репозитория на боевом хосте** (есть ли там вообще git-клон репозитория, по какому пути он лежит, используется ли git fetch/merge или контроллер работает исключительно по GitHub Releases API и `gh`).
- **Пути и код внешнего деплой-контроллера** (где на хосте или в отдельном репозитории живут его бинарники, unit-файлы, конфиги, systemd timers/services, build adapter и спецификация проекта GunGame).
- **Расписание и триггеры работы контроллера** (периодический опрос GitHub API раз в N секунд/минут, webhook от GitHub, ручной запуск по кнопке/команде или обращение при первом HTTP-запросе к адресу ветки — какое из них реально включено у владельца).
- **Способ активации и переключения релиза на хосте:** как контроллер импортирует `./cache` в `/nix/store` (`nix copy` с локального cache-каталога, подписанные/неподписанные narinfo, требуемые права root/sudo для записи в `/nix/store`), как выбирает между свежим `gungame-build-<sha>` и стабильным SemVer-тегом, как обновляет симлинки/конфигурацию Nginx на статику (`share/gungame/`), как перезапускает `gungame-server` (systemd `restart` конкретного экземпляра сервиса или контейнер), и какие инсталляции (production / preview веток / релизные URL) на какие источники подписаны.
- **Источник истины для production (ключевой вопрос безопасности):** подтверждено ли у контроллера, что прод-инсталляция следует **только на проверенные immutable-релизы `gungame-build-<sha>` (или SemVer-теги после зелёного CI)** и никогда — на «сырой tip ветки `web` по факту push» (минуя ожидание зелёного `CI` → `Build release artifact` → `Publish release artifact`). Требование к настройке владельца: прод должен брать коммит ровно из `commitSha` проверенного GitHub Release, а не делать `git pull` за вершиной ветки.

### Откат и эксплуатационная безопасность

- **Откат кода на стороне репозитория** выполняется обычным PR в `web` с `git revert <merge_sha>` (без force-push на `web`) — после зелёного CI автоматически соберётся и опубликуется новый проверенный `gungame-build-<revert_sha>`. Мгновенный откат без нового коммита — задача внешнего контроллера: переключить целевую инсталляцию на ранее опубликованный immutable `gungame-build-<предыдущий проверенный sha>` (или SemVer-релиз) и перезапустить сервис/статику этого релиза.
- **Откат и удаление релизов не смешиваются:** нельзя удалять предыдущие проверенные `gungame-build-<sha>` релизы, пока они могут понадобиться для отката или активны в контроллере. Именно поэтому очистка по умолчанию только dry-run, не трогает последние 5 старых кандидатов и никогда не трогает SemVer-теги, а любые массовые удаления старых тегов/релизов выполняются человеком только после подтверждения владельца контроллера.
- **Смена внешнего контракта запрещена без синхронного PR:** любое изменение `schemaVersion`, имён ключей `manifest.json`, структуры каталогов внутри tar (`./manifest.json`, `./cache`), имён файлов assets, шаблона тегов `gungame-build-<sha>` или имени systemd-сервиса `gungame-server` обязано быть согласовано с владельцем внешнего контроллера заранее и подтверждено в этом документе сменой строки статуса на «подтверждено» с указанием даты/ссылки на подтверждение владельца (пока владелец реально не подтвердил — строка остаётся «НЕ подтверждено»).

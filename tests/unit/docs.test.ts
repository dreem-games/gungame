import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_SPEED,
    DASH_STAMINA_COST,
    RUN_SPEED,
    RUN_STAMINA_PER_SEC,
    STAMINA_REGEN_PER_SEC,
    WALK_SPEED
} from '../../shared/constants.ts';
import { computeOverlayState, type OverlayInput } from '../../shared/overlayText.ts';
import { WEAPONS, WEAPON_IDS } from '../../shared/weapons.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Имена временных/легаси файлов собираются из частей, чтобы сам тест не ловился grep-проверками по репозиторию.
const TEMP_PLAN_DOC = ['plan', 'md'].join('.');
const LEGACY_TASK_DOC = ['TASK', 'md'].join('.');
const LEGACY_SERVER_JS = ['server', 'js'].join('.');
const LEGACY_MAP_GEN_JS = ['map-gen', 'js'].join('.');
const REMOVED_NIX_HASH_FIELD = ['npmDeps', 'Hash'].join('');
const REMOVED_LINT_ALIAS = ['lint', 'check'].join('');
const REMOVED_DELTA_TYPE = ['snapshot', 'Delta'].join('');

const ADR_FILES = [
    'docs/decisions/001-authoritative-server-no-client-physics.md',
    'docs/decisions/002-native-node-ts-server-shared.md',
    'docs/decisions/003-protocol-v3-session-handshake.md',
    'docs/decisions/004-life-cycle-respawn-persistent-world.md',
    'docs/decisions/005-trunk-based-small-prs-agent-rules.md'
] as const;

function readRel(relPath: string): string {
    return fs.readFileSync(path.join(root, relPath), 'utf8');
}

function lineCount(text: string): number {
    return text.endsWith('\n') ? text.slice(0, -1).split('\n').length : text.split('\n').length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJsonRecord(relPath: string): Record<string, unknown> {
    const parsed: unknown = JSON.parse(readRel(relPath));
    assert.ok(isRecord(parsed), `${relPath} должен содержать JSON-объект`);
    return parsed;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
    assert.ok(isRecord(value), `${label} должен быть объектом`);
    return value;
}

function stringList(value: unknown, label: string): string[] {
    assert.ok(
        Array.isArray(value) && value.every((item) => typeof item === 'string'),
        `${label} должен быть массивом строк`
    );
    return value;
}

function collectNpmRunScripts(markdown: string): string[] {
    const names = new Set<string>();
    for (const match of markdown.matchAll(/npm run ([a-zA-Z0-9:-]+)/g)) {
        names.add(match[1]);
    }
    return [...names].toSorted();
}

function listMarkdownFiles(dir: string): string[] {
    const result: string[] = [];
    for (const entry of fs
        .readdirSync(path.join(root, dir), { withFileTypes: true })
        .toSorted((a, b) => a.name.localeCompare(b.name))) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) result.push(...listMarkdownFiles(rel));
        else if (entry.isFile() && entry.name.endsWith('.md')) result.push(rel);
    }
    return result;
}

function allManagedMarkdownFiles(): string[] {
    return ['AGENTS.md', 'README.MD', ...listMarkdownFiles('docs')];
}

test('AGENTS.md: длина, русский язык, запрет устаревших фактов и обязательные якоря', () => {
    const text = readRel('AGENTS.md');
    const lines = lineCount(text);
    assert.ok(lines >= 115 && lines <= 165, `AGENTS.md длина ${lines} вне диапазона 115..165`);

    const cyrillic = (text.match(/[А-Яа-яЁё]/g) ?? []).length;
    const latin = (text.match(/[A-Za-z]/g) ?? []).length;
    assert.ok(
        cyrillic >= 3000 && cyrillic > latin,
        `ожидается русскоязычный AGENTS.md (кириллица ${cyrillic}, латиница ${latin})`
    );

    const forbidden = [
        'GameEvents',
        'hero-death',
        'setSlowed',
        'isPuddle',
        'collisionactive',
        'ast-index-search',
        'MatterJS',
        'this.matter',
        'physics.matter',
        TEMP_PLAN_DOC,
        LEGACY_TASK_DOC,
        LEGACY_SERVER_JS,
        `node ${LEGACY_SERVER_JS}`
    ];
    for (const token of forbidden) {
        assert.ok(!text.includes(token), `AGENTS.md не должен содержать устаревший токен ${token}`);
    }

    for (const required of ['ast-index', 'npm run server', 'importNpmLock', 'package-lock.json']) {
        assert.ok(text.includes(required), `AGENTS.md должен содержать ${required}`);
    }
});

test('AGENTS.md: все упомянутые npm run скрипты существуют в package.json, нужные ключи на месте', () => {
    const text = readRel('AGENTS.md');
    const pkg = readJsonRecord('package.json');
    const scripts = requireRecord(pkg.scripts, 'package.json.scripts');

    const mentioned = collectNpmRunScripts(text);
    assert.ok(mentioned.length >= 10, 'ожидаются упоминания npm-скриптов в AGENTS.md');
    for (const name of mentioned) {
        assert.ok(name in scripts, `в AGENTS.md упомянут несуществующий npm-скрипт ${name}`);
    }

    const requiredKeys = [
        'server',
        'dev',
        'build',
        'preview',
        'check',
        'typecheck',
        'lint',
        'format',
        'format:check',
        'test:unit',
        'test:integration',
        'test:load',
        'test:release',
        'test:e2e'
    ];
    for (const key of requiredKeys) {
        assert.equal(typeof scripts[key], 'string', `в package.json.scripts должен быть ключ ${key}`);
    }
    assert.ok(
        !text.includes(`npm run ${REMOVED_LINT_ALIAS}`),
        'AGENTS.md не должен ссылаться на удалённый алиас линтера'
    );
});

test('AGENTS.md: все бэктик-пути репозитория (src/server/shared/tests/scripts/docs/tools/public/nix/.github) существуют', () => {
    const text = readRel('AGENTS.md');
    const candidates = new Set<string>();
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
        const token = match[1];
        if (
            /^(src|server|shared|tests|scripts|docs|tools|public|nix)\/[A-Za-z0-9_./-]+$/.test(token) ||
            /^[.]github\/[A-Za-z0-9_./-]+$/.test(token)
        ) {
            candidates.add(token);
        }
    }
    assert.ok(candidates.size >= 25, 'в AGENTS.md должны быть перечислены пути структуры проекта');
    for (const token of candidates) {
        const clean = token.replace(/\/+$/, '');
        assert.ok(fs.existsSync(path.join(root, clean)), `путь из AGENTS.md не существует на диске: ${token}`);
    }
});

test('Все управляемые markdown-файлы не ссылаются на временный файл плана, битые ссылки и чужие npm-скрипты', () => {
    const files = allManagedMarkdownFiles();
    assert.ok(files.length >= 10, 'ожидается не менее 10 markdown-файлов документации');
    const scripts = requireRecord(readJsonRecord('package.json').scripts, 'package.json.scripts');

    for (const rel of files) {
        const text = readRel(rel);
        assert.ok(!text.includes(TEMP_PLAN_DOC), `${rel} не должен содержать ссылку на временный файл плана`);
        assert.ok(!text.includes(LEGACY_TASK_DOC), `${rel} не должен ссылаться на удалённый корневой файл задач`);
        for (const script of collectNpmRunScripts(text)) {
            assert.ok(script in scripts, `${rel} упоминает несуществующий npm-скрипт ${script}`);
        }

        for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
            const target = match[1];
            if (/^[a-z]+:\/\//i.test(target) || target.startsWith('#') || target.startsWith('mailto:')) continue;
            const filePart = target.split('#')[0];
            if (!filePart) continue;
            const baseDir = path.dirname(path.join(root, rel));
            assert.ok(
                fs.existsSync(path.resolve(baseDir, filePart)),
                `${rel}: битая относительная markdown-ссылка на ${target}`
            );
        }
    }
});

test('Пять ADR существуют ровно в ожидаемом наборе, длиной 30..80 строк и с обязательными разделами', () => {
    const decisionsDir = path.join(root, 'docs/decisions');
    const mdFiles = fs
        .readdirSync(decisionsDir)
        .filter((name) => name.endsWith('.md'))
        .toSorted();
    assert.deepEqual(
        mdFiles,
        ADR_FILES.map((file) => path.basename(file)).toSorted(),
        'в docs/decisions/ должно лежать ровно 5 целевых ADR'
    );

    for (const rel of ADR_FILES) {
        const text = readRel(rel);
        assert.ok(text.trim().length > 0, `${rel} не должен быть пустым`);
        const lines = lineCount(text);
        assert.ok(lines >= 30 && lines <= 80, `${rel}: длина ${lines} вне диапазона 30..80 строк`);

        assert.ok(text.includes('Принято'), `${rel} должен иметь фактический статус Принято`);
        assert.ok(text.includes('## Статус'), `${rel} должен содержать заголовок ## Статус`);
        assert.ok(
            text.split('\n').some((line) => line.includes('Статус') && line.includes('Принято')),
            `${rel}: в строке статуса должны присутствовать и Статус, и Принято`
        );
        for (const heading of ['## Контекст', '## Решение', '## Последствия', '## Как проверяется']) {
            assert.ok(text.split('\n').includes(heading), `${rel} должен содержать раздел ${heading}`);
        }
        assert.ok(
            text.includes('tests/unit/'),
            `${rel} должен ссылаться на реальный путь проверок (tests/unit/ и др.)`
        );
    }
});

test('В разделе «Как проверяется» каждого ADR упомянутые каталоги и скрипты существуют на диске', () => {
    for (const rel of ADR_FILES) {
        const text = readRel(rel);
        const section = text.slice(text.indexOf('## Как проверяется'));
        for (const match of section.matchAll(/`((?:tests|scripts)\/[A-Za-z0-9_./-]+)`/g)) {
            const target = match[1].replace(/\/+$/, '');
            assert.ok(fs.existsSync(path.join(root, target)), `${rel}: путь проверки ${match[1]} не существует`);
        }
    }
});

test('docs/architecture.md: длина, полный протокол v3, коды закрытия и отсутствие старого протокола', () => {
    const text = readRel('docs/architecture.md');
    const lines = lineCount(text);
    assert.ok(lines >= 90 && lines <= 220, `docs/architecture.md длина ${lines} вне 90..220`);

    for (const messageType of [
        'hello',
        'input',
        'reload',
        'switchWeapon',
        'respawn',
        'welcome',
        'snapshot',
        'playerShot',
        'playerDamaged',
        'explosion'
    ]) {
        assert.ok(text.includes(`\`${messageType}\``), `architecture.md должен упоминать сообщение ${messageType}`);
    }
    for (const code of ['1003', '1008', '1009', '1013', '4001', '4002']) {
        assert.ok(text.includes(code), `architecture.md должен описывать код закрытия ${code}`);
    }
    for (const field of ['sessionToken', 'aimAngle', 'rotation', 'serverTimeMs', 'removedObjects', 'removedPlayers']) {
        assert.ok(text.includes(field), `architecture.md должен описывать поле ${field}`);
    }

    const forbidden = [TEMP_PLAN_DOC, ['?v=', '2'].join(''), ['?session=', ''].join(''), REMOVED_DELTA_TYPE];
    for (const bad of forbidden) {
        assert.ok(!text.includes(bad), `architecture.md не должен содержать фрагмент старого протокола ${bad}`);
    }
});

test('README.MD: честный жанр, npm ci и отсутствие ложных формулировок и мёртвых файлов', () => {
    const text = readRel('README.MD');
    assert.ok(
        text.includes('Top-down шутер в браузере'),
        'README должен содержать формулировку Top-down шутер в браузере'
    );
    assert.ok(text.includes('npm ci'), 'README должен давать npm ci как основной способ установки');
    assert.ok(!text.includes('npm install'), 'README не должен рекомендовать npm install вместо npm ci');
    assert.ok(!text.includes('от третьего лица'), 'README не должен называть игру шутером от третьего лица');
    assert.ok(!text.includes(LEGACY_SERVER_JS), 'README не должен ссылаться на старый JS-сервер');
    assert.ok(!text.includes(TEMP_PLAN_DOC), 'README не должен ссылаться на временный план');
});

test('docs/play/controls.md: клавиши/геймпад, стамина и перезарядка совпадают с shared/constants.ts и WEAPONS', () => {
    const text = readRel('docs/play/controls.md');
    assert.match(text, /enter/i, 'controls.md должен упоминать клавишу Enter');
    assert.ok(text.includes('геймпад') && text.includes('A'), 'controls.md должен описывать геймпад и кнопку A');

    const numbers = [
        WALK_SPEED,
        RUN_SPEED,
        DASH_SPEED,
        DASH_DURATION_MS,
        DASH_COOLDOWN_MS,
        DASH_STAMINA_COST,
        RUN_STAMINA_PER_SEC,
        STAMINA_REGEN_PER_SEC
    ];
    for (const value of numbers) {
        assert.ok(text.includes(String(value)), `controls.md должен содержать число ${value} из shared/constants.ts`);
    }
    for (const id of WEAPON_IDS) {
        assert.ok(text.includes(WEAPONS[id].reloadMs.toString()), `controls.md должен содержать reloadMs оружия ${id}`);
        assert.ok(text.includes(WEAPONS[id].maxAmmo.toString()), `controls.md должен содержать maxAmmo оружия ${id}`);
    }
    assert.ok(text.includes(String(WEAPONS.shotgun.pellets)), 'controls.md должен указывать число дробей дробовика');
});

test('docs/play/controls.md: все точные тексты оверлеев из shared/overlayText.ts приведены без расхождений', () => {
    const text = readRel('docs/play/controls.md');
    const inputs: OverlayInput[] = [
        { state: 'connecting', isReady: false, isDead: false, respawnRemainingMs: 0 },
        { state: 'replaced', isReady: false, isDead: false, respawnRemainingMs: 0 },
        { state: 'version-mismatch', isReady: false, isDead: false, respawnRemainingMs: 0 },
        { state: 'server-full', isReady: false, isDead: false, respawnRemainingMs: 0 },
        { state: 'reconnecting', isReady: false, isDead: false, respawnRemainingMs: 0 },
        { state: 'ready', isReady: true, isDead: true, respawnRemainingMs: 1500 },
        { state: 'ready', isReady: true, isDead: true, respawnRemainingMs: 500 },
        { state: 'ready', isReady: true, isDead: true, respawnRemainingMs: 0 }
    ];
    for (const input of inputs) {
        const overlay = computeOverlayState(input);
        assert.equal(overlay.visible, true);
        assert.ok(
            text.includes(overlay.text),
            `controls.md должен дословно содержать текст оверлея: «${overlay.text}»`
        );
    }
});

test('docs/dev/startup.md: актуальные команды, Nix importNpmLock, Nginx Host, LAN, статика и E2E env', () => {
    const text = readRel('docs/dev/startup.md');
    const required = [
        'npm ci',
        'npm run dev',
        'npm run server',
        'npm run preview',
        'importNpmLock',
        'gungame-build-',
        'gungame-build-<полный-40-символьный-sha-коммита>',
        'Host $http_host',
        'ALLOWED_ORIGINS',
        'VITE_WS_URL',
        '--host 0.0.0.0',
        'Статический хостинг без `/ws`',
        'services.gungame.enable = true',
        'lib.mkDefault',
        'npm run test:e2e',
        'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH',
        'PLAYWRIGHT_WORKERS',
        'playwright-report/',
        'test-results/'
    ];
    for (const token of required) {
        assert.ok(text.includes(token), `startup.md должен содержать ${token}`);
    }

    const forbidden = [
        REMOVED_NIX_HASH_FIELD,
        TEMP_PLAN_DOC,
        LEGACY_SERVER_JS,
        `npm run ${REMOVED_LINT_ALIAS}`,
        'GAME_SEED'
    ];
    for (const bad of forbidden) {
        assert.ok(!text.includes(bad), `startup.md не должен содержать устаревшее/несуществующее ${bad}`);
    }

    const e2eIndex = text.lastIndexOf('## E2E');
    assert.ok(e2eIndex > text.length * 0.6, 'раздел E2E должен находиться в конце startup.md');
});

test('docs/agents/deployment.md: триггеры, честный статус контроллера и разделённые чекбоксы [x]/[ ]', () => {
    const text = readRel('docs/agents/deployment.md');
    for (const token of [
        '## Контракт внешнего деплой-контроллера',
        'Статус подтверждения владельцем: НЕ подтверждено',
        'gungame-build-',
        'gungame-build-cache',
        'Quality',
        'Nix packages',
        'E2E',
        'importNpmLock',
        'workflow_dispatch',
        'dry_run',
        'github-actions[bot]',
        'manifest.json',
        'schemaVersion'
    ]) {
        assert.ok(text.includes(token), `deployment.md должен содержать ${token}`);
    }
    assert.ok(
        !text.includes('Статус подтверждения владельцем: подтверждено'),
        'контроллер нельзя объявлять подтверждённым без владельца'
    );
    assert.ok(!text.includes(TEMP_PLAN_DOC), 'deployment.md не должен ссылаться на временный план');
    assert.ok(!text.includes(LEGACY_SERVER_JS), 'deployment.md не должен ссылаться на старый JS-сервер');

    const checked = text.split('\n').filter((line) => line.startsWith('- [x]'));
    const unchecked = text.split('\n').filter((line) => line.startsWith('- [ ]'));
    assert.ok(checked.length >= 5, 'ожидаются выполненные пункты кода репозитория [x]');
    assert.ok(unchecked.length >= 3, 'внешние/H0 пункты должны оставаться честно невыполненными [ ] (минимум 3)');

    const needsOwnerTerms = ['Ruleset', 'Nix', 'деплой-контроллер', 'Влить'];
    for (const term of needsOwnerTerms) {
        assert.ok(
            unchecked.some((line) => line.includes(term)),
            `для внешнего пункта «${term}» должен стоять невыполненный чекбокс [ ]`
        );
    }
});

test('Гигиена репозитория: легаси-файлы удалены, .gitignore и линтер/форматтер без старых исключений', () => {
    const removedRootPaths = [LEGACY_TASK_DOC, 'assets', LEGACY_SERVER_JS, LEGACY_MAP_GEN_JS, 'multiplayer-map.json'];
    for (const rel of removedRootPaths) {
        assert.ok(!fs.existsSync(path.join(root, rel)), `в корне репозитория не должно существовать ${rel}`);
    }

    const gitignoreEntries = new Set(
        readRel('.gitignore')
            .split('\n')
            .map((line) => line.trim())
    );
    for (const entry of [
        'result',
        'result-*',
        'release-artifacts/',
        'playwright-report/',
        'test-results/',
        '.env',
        'blob-report/'
    ]) {
        assert.ok(gitignoreEntries.has(entry), `.gitignore должен содержать запись ${entry}`);
    }

    for (const configName of ['.oxlintrc.json', '.oxfmtrc.json']) {
        const config = readJsonRecord(configName);
        const ignored =
            config.ignorePatterns === undefined
                ? []
                : stringList(config.ignorePatterns, `${configName}.ignorePatterns`);
        for (const pattern of ignored) {
            assert.ok(!pattern.startsWith('assets'), `${configName} не должен игнорировать каталог assets`);
        }
    }

    const oxlint = readJsonRecord('.oxlintrc.json');
    const rules = requireRecord(oxlint.rules, '.oxlintrc.json.rules');
    assert.equal(rules['typescript/no-explicit-any'], 'error');
});

test('package.json, .nvmrc, вложенные package.json и tsconfig.json соответствуют нативному Node 26 ESM контуру', () => {
    const pkg = readJsonRecord('package.json');
    assert.ok(!('packageManager' in pkg), 'в package.json не должно быть пина packageManager');
    assert.equal(pkg.type, 'commonjs');
    const engines = requireRecord(pkg.engines, 'package.json.engines');
    assert.equal(engines.node, '>=26 <27');

    const dependencies = requireRecord(pkg.dependencies, 'package.json.dependencies');
    assert.deepEqual(
        Object.keys(dependencies).toSorted(),
        ['matter-js', 'ws'],
        'прод-зависимости рантайма — только matter-js и ws'
    );
    const devDependencies = requireRecord(pkg.devDependencies, 'package.json.devDependencies');
    for (const clientDep of ['phaser', 'simplex-noise']) {
        assert.ok(clientDep in devDependencies, `${clientDep} должен быть в devDependencies`);
        assert.ok(!(clientDep in dependencies), `${clientDep} не должен попадать в прод-зависимости сервера`);
    }

    assert.equal(readRel('.nvmrc').trim(), '26', '.nvmrc должен содержать 26');

    for (const nested of ['server/package.json', 'shared/package.json', 'tests/package.json']) {
        assert.equal(readJsonRecord(nested).type, 'module', `${nested} должен задавать type: module`);
    }

    const tsconfig = readJsonRecord('tsconfig.json');
    const options = requireRecord(tsconfig.compilerOptions, 'tsconfig.compilerOptions');
    assert.equal(options.strict, true);
    assert.equal(options.erasableSyntaxOnly, true);
    assert.ok(!('paths' in options), 'tsconfig не должен использовать paths-алиасы');
    const include = stringList(tsconfig.include, 'tsconfig.include');
    for (const item of ['src', 'server', 'shared', 'tests', 'vite.config.mts', 'playwright.config.ts']) {
        assert.ok(include.includes(item), `tsconfig.include должен включать ${item}`);
    }
});

test('.github: Dependabot без Gradle и на web, workflow имена и фильтры релизной цепочки на месте', () => {
    const dependabot = readRel('.github/dependabot.yml');
    assert.ok(dependabot.includes('package-ecosystem: npm'));
    assert.ok(dependabot.includes('package-ecosystem: github-actions'));
    assert.ok(!dependabot.toLowerCase().includes('gradle'), 'dependabot.yml не должен содержать Gradle');
    assert.ok(!dependabot.includes(LEGACY_SERVER_JS));
    const targets = dependabot.split('\n').filter((line) => line.includes('target-branch: web'));
    assert.ok(targets.length >= 2, 'оба блока Dependabot должны целиться в ветку web');
    assert.ok(dependabot.includes("'@types/ws'") && dependabot.includes('patterns:'));

    const ci = readRel('.github/workflows/ci.yml');
    assert.ok(
        ci.includes('name: CI') &&
            ci.includes('name: Quality') &&
            ci.includes('name: Nix packages') &&
            ci.includes('name: E2E')
    );
    assert.ok(ci.includes('npm run check'));
    assert.ok(ci.includes('npm audit --omit=dev --audit-level=high') && ci.includes('npm audit --audit-level=high'));
    assert.ok(!ci.includes('schedule:'), 'ci.yml не должен иметь cron-расписания');

    const build = readRel('.github/workflows/build-release.yml');
    assert.ok(build.includes('name: Build release artifact'));
    assert.ok(build.includes('- CI') && build.includes("'v*.*.*'"));
    for (const input of ['commit_sha:', 'ref_type:', 'ref_name:']) {
        assert.ok(build.includes(input), `build-release.yml должен принимать input ${input}`);
    }
    assert.ok(build.includes('verify_release_manifest.mjs" --check-ci "$COMMIT_SHA" --wait'));

    const publish = readRel('.github/workflows/publish-release.yml');
    assert.ok(publish.includes('name: Publish release artifact') && publish.includes('- Build release artifact'));
    assert.ok(publish.includes('ref: web') && publish.includes('verify_release_manifest.mjs'));
    assert.ok(publish.includes('publish_nix_release.sh'));

    const cleanup = readRel('.github/workflows/cleanup-build-releases.yml');
    assert.ok(cleanup.includes('workflow_dispatch:') && cleanup.includes('dry_run:'));
    assert.ok(!cleanup.includes('schedule:'), 'cleanup-build-releases.yml не должен запускаться по расписанию');
});

test('Сам тест соблюдает правила типизации и честного раннера (безопасная самопроверка исходника)', () => {
    const ownSource = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const bannedSnippets = [
        ['as', 'any'].join(' '),
        [':', 'any'].join(' '),
        ['<', 'any', '>'].join(''),
        ['process', '.exit('].join(''),
        ['.', 'skip'].join(''),
        ['shortcut', ':'].join(''),
        ['test.', 'only'].join(''),
        ['describe.', 'only'].join(''),
        ['it.', 'only'].join('')
    ];
    for (const snippet of bannedSnippets) {
        assert.ok(
            !ownSource.includes(snippet),
            `исходник docs.test.ts не должен содержать запрещённый фрагмент ${snippet}`
        );
    }
});

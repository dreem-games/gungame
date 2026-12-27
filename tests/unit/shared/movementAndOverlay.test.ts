import assert from 'node:assert/strict';
import test from 'node:test';

import { DASH_SPEED, OIL_SLOW_MULTIPLIER, RUN_SPEED, STAMINA_MAX, WALK_SPEED } from '../../../shared/constants.ts';
import {
    canonicalAngle,
    computeMoveSpeedPxPerSec,
    isSlowedAt,
    normalizeMove,
    stepStamina,
    turnTowards
} from '../../../shared/movement.ts';
import { computeOverlayState } from '../../../shared/overlayText.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import {
    TOKEN_STORAGE_KEY,
    createMemoryStorage,
    defaultTokenStorage,
    defaultWebSocketUrl,
    extractMessageText
} from '../../../shared/sessionEnv.ts';

test('normalizeMove: длина >1 нормализуется до 1, длина ≤1 сохраняется, NaN/Infinity дают ноль', () => {
    const n = normalizeMove(3, 4);
    assert.ok(Math.abs(n.x - 0.6) < 1e-12 && Math.abs(n.y - 0.8) < 1e-12);
    assert.ok(Math.abs(Math.hypot(n.x, n.y) - 1) < 1e-12);
    const small = normalizeMove(0.3, 0.4);
    assert.deepEqual(small, { x: 0.3, y: 0.4 });
    assert.deepEqual(normalizeMove(0, 0), { x: 0, y: 0 });
    assert.deepEqual(normalizeMove(NaN, 1), { x: 0, y: 0 });
    assert.deepEqual(normalizeMove(1, Infinity), { x: 0, y: 0 });
});

test('canonicalAngle и turnTowards: диапазон (-π, π], кратчайший путь через шов ±π', () => {
    assert.equal(canonicalAngle(-Math.PI), Math.PI);
    assert.equal(canonicalAngle(0), 0);
    for (const a of [-100, -3 * Math.PI, -Math.PI, -0.1, Math.PI, 3 * Math.PI, 100]) {
        const c = canonicalAngle(a);
        assert.ok(c > -Math.PI && c <= Math.PI, `canonicalAngle(${a}) = ${c}`);
    }

    const crossPos = turnTowards(3.1, -3.1, 0.01);
    assert.ok(crossPos > 3.1, `должен идти к +π, получено ${crossPos}`);
    const crossFull = turnTowards(3.1, -3.1, 1);
    assert.ok(Math.abs(Math.atan2(Math.sin(crossFull - -3.1), Math.cos(crossFull - -3.1))) < 1e-9);

    const crossNeg = turnTowards(-3.1, 3.1, 0.01);
    assert.ok(crossNeg < -3.1, `должен идти к -π, получено ${crossNeg}`);
    // Когда дельта меньше maxDelta — достигает цели ровно.
    const reached = turnTowards(0.1, 0.15, 1);
    assert.ok(Math.abs(reached - 0.15) < 1e-12);
});

test('computeMoveSpeedPxPerSec: ходьба 300, бег 540 только при stamina>0, масло 0.45, дэш 3000', () => {
    const base = { running: false, moving: true, stamina: 100, isDashing: false, slowed: false };
    assert.equal(computeMoveSpeedPxPerSec(base), WALK_SPEED);
    assert.equal(computeMoveSpeedPxPerSec({ ...base, running: true }), RUN_SPEED);
    assert.equal(computeMoveSpeedPxPerSec({ ...base, running: true, stamina: 0 }), WALK_SPEED);
    assert.equal(computeMoveSpeedPxPerSec({ ...base, running: true, stamina: -1 }), WALK_SPEED);
    assert.equal(computeMoveSpeedPxPerSec({ ...base, slowed: true }), WALK_SPEED * OIL_SLOW_MULTIPLIER);
    assert.equal(computeMoveSpeedPxPerSec({ ...base, running: true, slowed: true }), RUN_SPEED * OIL_SLOW_MULTIPLIER);
    assert.equal(
        computeMoveSpeedPxPerSec({ running: true, moving: true, stamina: 0, isDashing: true, slowed: true }),
        DASH_SPEED
    );
});

test('stepStamina: ходьба без траты, бег −20/с, стоящий Shift +15/с, на 0 стамины не мерцает, в дэше не тратит', () => {
    let stamina = 100;
    for (let i = 0; i < 60; i++) {
        stamina = stepStamina(stamina, { dtSeconds: 1 / 60, running: true, moving: true, isDashing: false });
    }
    assert.ok(Math.abs(stamina - 80) < 1e-9, `run 1s stamina=${stamina}`);

    let stand = 50;
    for (let i = 0; i < 60; i++) {
        stand = stepStamina(stand, { dtSeconds: 1 / 60, running: true, moving: false, isDashing: false });
    }
    assert.ok(Math.abs(stand - 65) < 1e-9, `stand Shift 1s stamina=${stand}`);
    assert.equal(stepStamina(100, { dtSeconds: 1 / 60, running: false, moving: false, isDashing: false }), STAMINA_MAX);

    let walk = 40;
    for (let i = 0; i < 60; i++) {
        walk = stepStamina(walk, { dtSeconds: 1 / 60, running: false, moving: true, isDashing: false });
    }
    assert.ok(Math.abs(walk - 55) < 1e-9, `walk должен восстанавливать без траты, получено ${walk}`);

    let zero = 0;
    for (let i = 0; i < 30; i++) {
        zero = stepStamina(zero, { dtSeconds: 1 / 60, running: true, moving: true, isDashing: false });
        assert.equal(zero, 0);
    }
    assert.equal(stepStamina(50, { dtSeconds: 1 / 60, running: false, moving: false, isDashing: true }), 50);
});

test('isSlowedAt: центр и точная граница radius включительно замедляют, снаружи — нет', () => {
    const puddles = new Map([['p1', { x: 100, y: 200, radius: 420 }]]).values();
    assert.equal(isSlowedAt(100, 200, puddles), true);
    assert.equal(isSlowedAt(100 + 420, 200, [{ x: 100, y: 200, radius: 420 }]), true);
    assert.equal(isSlowedAt(100, 200 + 420, [{ x: 100, y: 200, radius: 420 }]), true);
    assert.equal(isSlowedAt(100 + 420.01, 200, [{ x: 100, y: 200, radius: 420 }]), false);
});

test('computeOverlayState: точные тексты и видимость оверлеев соединения и смерти', () => {
    const base = { isReady: false, isDead: false, respawnRemainingMs: 0 };

    const replaced = computeOverlayState({ ...base, state: 'replaced' });
    assert.equal(replaced.visible, true);
    assert.ok(replaced.text.includes('обновите страницу'));
    assert.equal(replaced.text.includes('ENTER'), false);

    const versionMismatch = computeOverlayState({ ...base, state: 'version-mismatch' });
    assert.equal(versionMismatch.visible, true);
    assert.ok(versionMismatch.text.includes('обновите страницу'));
    assert.equal(versionMismatch.text.includes('ENTER'), false);

    const full = computeOverlayState({ ...base, state: 'server-full' });
    assert.equal(full.visible, true);
    assert.ok(full.text.includes('ENTER') || full.text.includes('A'));

    const reconnecting = computeOverlayState({ ...base, state: 'reconnecting' });
    assert.equal(reconnecting.visible, true);
    assert.ok(reconnecting.text.includes('ENTER'));

    assert.deepEqual(computeOverlayState({ ...base, state: 'connecting' }), {
        text: 'Подключение к серверу…',
        visible: true
    });

    assert.deepEqual(computeOverlayState({ state: 'ready', isReady: true, isDead: false, respawnRemainingMs: 0 }), {
        text: '',
        visible: false
    });

    const deadWaiting = computeOverlayState({
        state: 'ready',
        isReady: true,
        isDead: true,
        respawnRemainingMs: 1500
    });
    assert.equal(deadWaiting.visible, true);
    assert.ok(deadWaiting.text.includes(`${Math.ceil(1500 / 1000)}`));
    assert.ok(deadWaiting.text.includes('2'));

    const deadCanRespawn = computeOverlayState({
        state: 'ready',
        isReady: true,
        isDead: true,
        respawnRemainingMs: 0
    });
    assert.equal(deadCanRespawn.visible, true);
    assert.ok(deadCanRespawn.text.includes('ENTER') && deadCanRespawn.text.includes('A'));
});

test('computeOverlayState: manualDisconnect даёт текст ручного отключения при reconnecting, без флага прежний текст', () => {
    const base = { state: 'reconnecting', isReady: false, isDead: false, respawnRemainingMs: 0 };
    const manualText = 'Вы отключились — нажмите ENTER или A на геймпаде, чтобы вернуться';

    assert.deepEqual(computeOverlayState({ ...base, manualDisconnect: true }), {
        text: manualText,
        visible: true
    });
    assert.deepEqual(computeOverlayState(base), {
        text: 'Соединение потеряно — нажмите ENTER или A на геймпаде',
        visible: true
    });
    assert.deepEqual(computeOverlayState({ ...base, manualDisconnect: false }), {
        text: 'Соединение потеряно — нажмите ENTER или A на геймпаде',
        visible: true
    });

    // Терминальные состояния и готовое соединение не перекрываются флагом ручного отключения.
    const replaced = computeOverlayState({ ...base, state: 'replaced', manualDisconnect: true });
    assert.ok(replaced.text.includes('обновите страницу'));
    assert.deepEqual(
        computeOverlayState({
            state: 'ready',
            isReady: true,
            isDead: false,
            respawnRemainingMs: 0,
            manualDisconnect: true
        }),
        { text: '', visible: false }
    );
});

test('rng/sessionEnv: mulberry32 детерминирован в [0,1), хранилище токена и URL без секретов', () => {
    for (const seed of [0, 1, 7, 0xffffffff]) {
        const a = mulberry32(seed);
        const b = mulberry32(seed);
        for (let i = 0; i < 1000; i++) {
            const v = a();
            assert.ok(v >= 0 && v < 1);
            assert.equal(v, b());
        }
    }
    assert.notEqual(mulberry32(1)(), mulberry32(2)());

    assert.equal(TOKEN_STORAGE_KEY, 'gungame.sessionToken');
    const mem = createMemoryStorage();
    assert.equal(mem.getItem(TOKEN_STORAGE_KEY), null);
    mem.setItem(TOKEN_STORAGE_KEY, 'tok');
    assert.equal(mem.getItem(TOKEN_STORAGE_KEY), 'tok');
    mem.removeItem(TOKEN_STORAGE_KEY);
    assert.equal(mem.getItem(TOKEN_STORAGE_KEY), null);

    const def = defaultTokenStorage();
    def.setItem('unit-probe', '1');
    assert.equal(def.getItem('unit-probe'), '1');
    def.removeItem('unit-probe');
    assert.equal(def.getItem('unit-probe'), null);

    assert.equal(defaultWebSocketUrl('wss://game.example/ws'), 'wss://game.example/ws');
    const url = defaultWebSocketUrl();
    assert.ok(url.startsWith('ws') && url.endsWith('/ws'));

    assert.equal(extractMessageText('abc'), 'abc');
    const bytes = new TextEncoder().encode('{"ok":1}');
    assert.equal(extractMessageText(bytes), '{"ok":1}');
    assert.equal(extractMessageText(bytes.buffer), '{"ok":1}');
    assert.equal(extractMessageText(123), null);
    assert.equal(extractMessageText(null), null);
});

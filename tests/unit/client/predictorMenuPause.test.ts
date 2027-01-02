import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_SPEED,
    DASH_STAMINA_COST,
    STAMINA_MAX,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { stepStamina } from '../../../shared/movement.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { LocalHeroPredictor } =
    await loadSrcModule<typeof import('../../../src/player/predictor.ts')>('src/player/predictor.ts');

test('LocalHeroPredictor: ~3 с в меню (enabled=false) не двигают simPos, старый дэш не продолжается, кулдаун и стамина идут по реальному времени', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);

    const started = p.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true);
    assert.equal(started, true, 'первый дэш стартовал');
    assert.ok(
        Math.abs(p.simPos.x - (3000 + DASH_SPEED * STEP_SECONDS)) < 1e-6,
        'первый кадр дэша прошёл со скоростью DASH_SPEED'
    );
    assert.equal(p.localStamina, STAMINA_MAX - DASH_STAMINA_COST, 'стоимость дэша списана один раз');

    const frozenPos = { ...p.simPos };
    const frozenOffset = { ...p.renderOffset };
    const menuFrames = Math.ceil(3000 / STEP_MS);
    assert.ok(menuFrames * STEP_MS >= 3000 && menuFrames * STEP_MS >= DASH_COOLDOWN_MS);

    for (let i = 0; i < menuFrames; i++) {
        // While the menu is open, held movement and dashHint neither move the hero nor start a dash.
        assert.equal(
            p.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, false, true),
            false,
            `enabled=false кадр ${i} не стартует дэш`
        );
        assert.deepEqual(p.simPos, frozenPos, `enabled=false кадр ${i} не двигает simPos по дэш-вектору`);
        assert.deepEqual(p.renderOffset, frozenOffset);
        assert.deepEqual(p.visual(), frozenPos);
    }

    // Close the menu without movement keys: the dash does NOT resume (dashUntilMs is already in the past).
    let expectedStamina = p.localStamina;
    assert.equal(
        p.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false),
        false,
        'первый кадр после закрытия меню не запускает дэш сам'
    );
    expectedStamina = stepStamina(expectedStamina, {
        dtSeconds: STEP_SECONDS,
        running: false,
        moving: false,
        isDashing: false
    });
    for (let i = 0; i < 10; i++) {
        assert.equal(p.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false), false);
        assert.deepEqual(p.simPos, frozenPos, 'после меню нет призрачного продолжения рывка');
        expectedStamina = stepStamina(expectedStamina, {
            dtSeconds: STEP_SECONDS,
            running: false,
            moving: false,
            isDashing: false
        });
    }
    assert.ok(Math.abs(p.localStamina - expectedStamina) < 1e-9, 'стамина восстанавливается вне дэша по stepStamina');
    assert.ok(p.localStamina >= DASH_STAMINA_COST);

    // The server cooldown (DASH_COOLDOWN_MS) expired during 3 s in the menu; a new dash starts immediately with dashStarted=true.
    const xBefore = p.simPos.x;
    assert.equal(
        p.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true),
        true,
        'после ~3 с реального времени в меню новый дэш стартует (dashStarted=true)'
    );
    assert.ok(p.simPos.x > xBefore, 'новый дэш реально сдвинул simPos');
});

test('LocalHeroPredictor: внутреннее время при enabled=false ни не замерзает, ни не сбрасывается в 0', () => {
    // Pause between DASH_DURATION_MS and DASH_COOLDOWN_MS: the active dash ended, but cooldown remains.
    const shortPauseMs = Math.round((DASH_DURATION_MS + DASH_COOLDOWN_MS) / 2);
    assert.ok(shortPauseMs > DASH_DURATION_MS && shortPauseMs < DASH_COOLDOWN_MS);

    const paused = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    const live = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    assert.equal(paused.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true), true);
    assert.equal(live.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true), true);

    const shortFrames = Math.ceil(shortPauseMs / STEP_MS);
    for (let i = 0; i < shortFrames; i++) {
        paused.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, false, false);
        live.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false);
    }
    assert.equal(
        paused.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true),
        false,
        'короткая пауза короче DASH_COOLDOWN_MS — дэш ещё в кулдауне (время не сбросилось в 0)'
    );

    // Extend the pause beyond DASH_COOLDOWN_MS: paused and live must now behave identically.
    const restFrames = Math.ceil(DASH_COOLDOWN_MS / STEP_MS);
    for (let i = 0; i < restFrames; i++) {
        paused.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, false, false);
        live.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false);
    }
    const pausedDash = paused.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true);
    const liveDash = live.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true);
    assert.equal(pausedDash, true, 'после реального времени > DASH_COOLDOWN_MS дэш разрешён');
    assert.equal(liveDash, true, 'контрольный предиктор с enabled=true тоже разрешает дэш');
});

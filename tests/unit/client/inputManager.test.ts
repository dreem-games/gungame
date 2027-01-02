import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import type { PadButtonLike, PadLike } from '../../../src/core/InputManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const inputModule = await loadSrcModule<typeof import('../../../src/core/InputManager.ts')>('src/core/InputManager.ts');
const { InputManager, applyRadialDeadzone } = inputModule;

interface FakeHarness {
    scene: Phaser.Scene;
    keys: Record<string, { isDown: boolean }>;
    wheel: (ev: { deltaY?: number } | number) => void;
}

function makeFakeScene(options: { withKeyboard?: boolean } = {}): FakeHarness {
    const keys: Record<string, { isDown: boolean }> = {};
    let wheelHandler: ((ev: { deltaY?: number } | number) => void) | null = null;
    const withKeyboard = options.withKeyboard ?? true;
    const scene = {
        input: {
            keyboard: withKeyboard
                ? {
                      addKey(code: string) {
                          const key = { isDown: false };
                          keys[code] = key;
                          return key;
                      }
                  }
                : undefined,
            on(event: string, cb: (ev: { deltaY?: number } | number) => void) {
                if (event === 'wheel') wheelHandler = cb;
                return scene.input;
            }
        }
    };
    return {
        scene: scene as unknown as Phaser.Scene,
        keys,
        wheel: (ev) => wheelHandler?.(ev)
    };
}

function makeButton(pressed: boolean, value = pressed ? 1 : 0): PadButtonLike {
    return { pressed, value };
}

type MutablePad = Omit<PadLike, 'axes' | 'buttons'> & {
    axes: number[];
    buttons: PadButtonLike[];
};

function makePad(axes: number[] = [0, 0, 0, 0], buttonCount = 16): MutablePad {
    return {
        axes,
        buttons: Array.from({ length: buttonCount }, () => makeButton(false)),
        connected: true
    };
}

test('applyRadialDeadzone: мёртвая зона, пересчёт радиуса (0.5, dz=0.1) и нечисловые входы', () => {
    assert.deepEqual(applyRadialDeadzone(0, 0), { x: 0, y: 0, magnitude: 0 });
    assert.deepEqual(applyRadialDeadzone(0.1, 0.1, 0.15), { x: 0, y: 0, magnitude: 0 });
    // Exactly at the deadzone boundary -> still 0.
    assert.equal(applyRadialDeadzone(0.15, 0, 0.15).magnitude, 0);

    const mid = applyRadialDeadzone(0.5, 0, 0.1);
    assert.ok(Math.abs(mid.magnitude - 0.4 / 0.9) < 1e-12);
    assert.ok(Math.abs(mid.x - 0.4 / 0.9) < 1e-12 && mid.y === 0);

    assert.deepEqual(applyRadialDeadzone(NaN, 0.5), { x: 0, y: 0, magnitude: 0 });
    assert.deepEqual(applyRadialDeadzone(Infinity, 0), { x: 0, y: 0, magnitude: 0 });
    assert.equal(applyRadialDeadzone(5, 0, 0.1).magnitude, 1); // magnitude is capped at 1
});

test('InputManager: клавиатура WASD нормализует диагональ, Shift бег, колесо и цифры меняют оружие', () => {
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => []);

    assert.equal(input.rightStick.active, false);
    h.keys.D.isDown = true;
    input.update();
    assert.equal(input.moveX, 1);
    assert.equal(input.moveY, 0);
    assert.equal(input.running, false);

    h.keys.W.isDown = true;
    h.keys.SHIFT.isDown = true;
    input.update();
    assert.ok(Math.abs(input.moveX - 1 / Math.SQRT2) < 1e-12);
    assert.ok(Math.abs(input.moveY - -1 / Math.SQRT2) < 1e-12);
    assert.equal(input.running, true);

    h.keys.D.isDown = false;
    h.keys.W.isDown = false;
    h.keys.SHIFT.isDown = false;
    input.update();
    assert.equal(input.moveX, 0);
    assert.equal(input.moveY, 0);

    h.wheel({ deltaY: 120 });
    input.update();
    assert.equal(input.consumeWeaponDelta(0), 1);
    assert.equal(input.consumeWeaponDelta(0), null);

    h.wheel(-80);
    input.update();
    assert.equal(input.consumeWeaponDelta(1), -1);

    h.keys.THREE.isDown = true;
    input.update();
    assert.equal(input.consumeWeaponDelta(0), 2);
    assert.equal(input.consumeWeaponDelta(0), null);
    h.keys.THREE.isDown = false;

    assert.equal(input.weaponIdForSlot(4), 'assaultRifle');
    assert.equal(input.getSelectedSlot(), 1);
    input.syncWeaponId('shotgun');
    assert.equal(input.getSelectedSlot(), 2);
});

test('InputManager: правый стик геймпада даёт atan2(rsY, rsX) независимо от камеры и active=false в мёртвой зоне', () => {
    const pad = makePad([0, 0, 0, 0]);
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    input.update();
    assert.deepEqual(input.rightStick, { x: 0, y: 0, active: false });
    assert.ok(Number.isFinite(input.moveX) && Number.isFinite(input.moveY));

    pad.axes[2] = 0.8;
    pad.axes[3] = 0.6;
    input.update();
    assert.equal(input.rightStick.active, true);
    assert.ok(Math.abs(input.rightStick.x - 0.8) < 1e-12 && Math.abs(input.rightStick.y - 0.6) < 1e-12);
    assert.ok(Math.abs(Math.atan2(input.rightStick.y, input.rightStick.x) - Math.atan2(0.6, 0.8)) < 1e-12);

    // The left stick takes priority over the keyboard when moved outside the deadzone.
    h.keys.D.isDown = true;
    pad.axes[0] = 0.5;
    pad.axes[1] = 0;
    input.update();
    assert.ok(input.moveX < 0.5 && input.moveX > 0.4); // (0.5 - 0.15)/0.85 ≈ 0.4118
    assert.equal(input.moveY, 0);

    // Returning the right stick to the deadzone clears active.
    pad.axes[2] = 0.1;
    pad.axes[3] = 0.05;
    input.update();
    assert.deepEqual(input.rightStick, { x: 0, y: 0, active: false });
});

test('InputManager: Y (геймпад) и R (клавиша) перезарядка срабатывают один раз за удержание 20 кадров (~300 мс)', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    pad.buttons[3] = makeButton(true, 1);
    let reloadCount = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeReload()) reloadCount++;
        // A repeated consume in the same frame is already false.
        assert.equal(input.consumeReload(), false);
    }
    assert.equal(reloadCount, 1, `gamepad Y reload count=${reloadCount}`);

    pad.buttons[3] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeReload(), false);

    // The R key also uses a press edge.
    h.keys.R.isDown = true;
    let keyReloads = 0;
    for (let frame = 0; frame < 10; frame++) {
        input.update();
        if (input.consumeReload()) keyReloads++;
    }
    assert.equal(keyReloads, 1);
});

test('InputManager: R2 огонь по порогу 0.4 и мышь, B рывок по фронту, D-pad prev/next по одному шагу', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    pad.buttons[7] = makeButton(false, 0.4);
    input.updateTrigger(false);
    assert.equal(input.trigger, true);

    pad.buttons[7] = makeButton(false, 0.39);
    input.updateTrigger(false);
    assert.equal(input.trigger, false);

    input.updateTrigger(true);
    assert.equal(input.trigger, true);

    input.updateTrigger(false);
    input.destroy();
    assert.equal(input.trigger, false);
    assert.equal(input.moveX, 0);

    // B (index 1) starts a dash on the press edge.
    pad.buttons[1] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeDash(), true);
    assert.equal(input.consumeDash(), false);
    input.update();
    assert.equal(input.consumeDash(), false);
    pad.buttons[1] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeDash(), false);
    pad.buttons[1] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeDash(), true);

    // D-pad 14 = prev (-1), 15 = next (+1), only on the press edge.
    pad.buttons[14] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeWeaponDelta(2), -1);
    assert.equal(input.consumeWeaponDelta(2), null);
    input.update();
    assert.equal(input.consumeWeaponDelta(2), null);

    pad.buttons[14] = makeButton(false, 0);
    pad.buttons[15] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeWeaponDelta(0), 1);
    input.update();
    assert.equal(input.consumeWeaponDelta(0), null);
});

test('InputManager: G и LB (кнопка 4) дают зарядку по уровню и старт/бросок по фронтам удержания/отпускания', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    input.update();
    assert.equal(input.grenadeHeld, false);
    assert.equal(input.consumeGrenadeStart(), false);
    assert.equal(input.consumeGrenadeEnd(), false);

    // Hold G for 20 frames: one grenadeStart, no grenadeEnd, grenadeHeld=true.
    h.keys.G.isDown = true;
    let starts = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeGrenadeStart()) starts += 1;
    }
    assert.equal(starts, 1);
    assert.equal(input.grenadeHeld, true);
    assert.equal(input.consumeGrenadeEnd(), false);

    // Adding LB while G is held creates no extra edges; releasing G while LB is held does not throw yet.
    pad.buttons[4] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeGrenadeStart(), false);
    h.keys.G.isDown = false;
    input.update();
    assert.equal(input.grenadeHeld, true);
    assert.equal(input.consumeGrenadeEnd(), false);

    // Releasing the last held button produces exactly one grenadeEnd and grenadeHeld=false.
    pad.buttons[4] = makeButton(false, 0);
    input.update();
    assert.equal(input.grenadeHeld, false);
    assert.equal(input.consumeGrenadeEnd(), true);
    assert.equal(input.consumeGrenadeEnd(), false);
    input.update();
    assert.equal(input.consumeGrenadeEnd(), false);

    // An independent press edge from LB alone.
    pad.buttons[4] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeGrenadeStart(), true);
    pad.buttons[4] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeGrenadeEnd(), true);

    h.keys.G.isDown = true;
    input.update();
    input.destroy();
    assert.equal(input.grenadeHeld, false);
});

test('InputManager: A кнопка и Enter клавиша дают consumeConfirm() ровно один раз на нажатие', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    pad.buttons[0] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeConfirm(), true);
    assert.equal(input.consumeConfirm(), false);
    input.update();
    assert.equal(input.consumeConfirm(), false);
    pad.buttons[0] = makeButton(false, 0);
    input.update();

    h.keys.ENTER.isDown = true;
    input.update();
    assert.equal(input.consumeConfirm(), true);
    input.update();
    assert.equal(input.consumeConfirm(), false);
});

test('InputManager: работа без scene.input.keyboard и при падающем getGamepads', () => {
    const noKb = makeFakeScene({ withKeyboard: false });
    const pad = makePad();
    const input = new InputManager(noKb.scene, () => [pad]);
    input.update();
    assert.equal(input.consumeConfirm(), false);
    assert.equal(input.moveX, 0);

    // Gamepad A still confirms without a keyboard.
    pad.buttons[0] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeConfirm(), true);
    input.update();
    assert.equal(input.consumeConfirm(), false);

    // A throwing gamepad provider is caught; the keyboard keeps working.
    const h = makeFakeScene();
    const resilient = new InputManager(h.scene, () => {
        throw new Error('gamepad api failed');
    });
    h.keys.A.isDown = true;
    assert.doesNotThrow(() => resilient.update());
    assert.equal(resilient.moveX, -1);
});

test('InputManager: клавиша E даёт ровно один consumeInteract() за 20 кадров удержания, повтор после отпускания', () => {
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => []);

    input.update();
    assert.equal(input.consumeInteract(), false);

    h.keys.E.isDown = true;
    let count = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeInteract()) count += 1;
        assert.equal(input.consumeInteract(), false, 'повторный consume в том же кадре — false');
    }
    assert.equal(count, 1, `удержание E 20 кадров дало ${count} фронтов вместо 1`);

    h.keys.E.isDown = false;
    input.update();
    assert.equal(input.consumeInteract(), false);

    h.keys.E.isDown = true;
    input.update();
    assert.equal(input.consumeInteract(), true);
    assert.equal(input.consumeInteract(), false);
});

test('InputManager: геймпад кнопка 2 (X / Square) без клавиатуры даёт consumeInteract() по одному фронту', () => {
    const pad = makePad();
    const h = makeFakeScene({ withKeyboard: false });
    const input = new InputManager(h.scene, () => [pad]);

    pad.buttons[2] = makeButton(true, 1);
    let count = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeInteract()) count += 1;
    }
    assert.equal(count, 1, `удержание кнопки 2 дало ${count} фронтов вместо 1`);

    pad.buttons[2] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeInteract(), false);

    pad.buttons[2] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeInteract(), true);
});

test('InputManager: одновременное E + кнопка 2 не даёт двойного фронта без отпускания, после отпускания фронт новый', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    h.keys.E.isDown = true;
    pad.buttons[2] = makeButton(true, 1);
    let count = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeInteract()) count += 1;
    }
    assert.equal(count, 1, `одновременное нажатие E + кнопка 2 дало ${count} фронтов вместо 1`);

    h.keys.E.isDown = false;
    pad.buttons[2] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeInteract(), false);

    h.keys.E.isDown = true;
    pad.buttons[2] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeInteract(), true);
    assert.equal(input.consumeInteract(), false);
});

test('InputManager: клавиша O даёт ровно один consumeCheatMenuToggle за удержание, не трогает движение/оружие, сбрасывается destroy()', () => {
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => []);

    input.update();
    assert.equal(input.consumeCheatMenuToggle(), false);

    h.keys.O.isDown = true;
    let count = 0;
    for (let frame = 0; frame < 20; frame++) {
        input.update();
        if (input.consumeCheatMenuToggle()) count += 1;
        assert.equal(input.consumeCheatMenuToggle(), false, 'повторный consume в том же кадре — false');
        assert.equal(input.moveX, 0, 'O не даёт движение по X');
        assert.equal(input.moveY, 0, 'O не даёт движение по Y');
        assert.equal(input.running, false, 'O не включает бег');
        assert.equal(input.weaponIdForSlot(input.getSelectedSlot()), 'rifle', 'O не меняет оружие');
    }
    assert.equal(count, 1, `удержание O 20 кадров дало ${count} фронтов вместо 1`);

    h.keys.O.isDown = false;
    input.update();
    assert.equal(input.consumeCheatMenuToggle(), false);

    h.keys.O.isDown = true;
    input.update();
    assert.equal(input.consumeCheatMenuToggle(), true, 'повторное нажатие после отпускания даёт новый фронт');

    // destroy() clears an unconsumed O press edge.
    const h2 = makeFakeScene();
    const byKey = new InputManager(h2.scene, () => []);
    h2.keys.O.isDown = true;
    byKey.update();
    byKey.destroy();
    assert.equal(byKey.consumeCheatMenuToggle(), false, 'после destroy() фронт O сброшен');
});

test('InputManager: destroy() сбрасывает непотреблённый фронт interact (и с клавиши E, и с кнопки 2)', () => {
    const h = makeFakeScene();
    const byKey = new InputManager(h.scene, () => []);
    h.keys.E.isDown = true;
    byKey.update();
    byKey.destroy();
    assert.equal(byKey.consumeInteract(), false, 'после destroy() непотреблённый фронт E сброшен');

    const pad = makePad();
    pad.buttons[2] = makeButton(true, 1);
    const byPad = new InputManager(h.scene, () => [pad]);
    byPad.update();
    byPad.destroy();
    assert.equal(byPad.consumeInteract(), false, 'после destroy() непотреблённый фронт кнопки 2 сброшен');
});

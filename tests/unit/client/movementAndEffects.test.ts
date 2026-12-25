import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import type { HudProgressPayload, HudWeaponPayload } from '../../../src/core/events.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const effects = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');
const heroFrame = await loadSrcModule<typeof import('../../../src/player/heroFrame.ts')>('src/player/heroFrame.ts');
const iconLayout = await loadSrcModule<typeof import('../../../src/view/iconLayout.ts')>('src/view/iconLayout.ts');
const events = await loadSrcModule<typeof import('../../../src/core/events.ts')>('src/core/events.ts');

test('computeShotVolume: 1 на нуле, 0.5 на 1100, обрезка по min(2200, interestRadius) и порогу 0.05', () => {
    const { computeShotVolume } = effects;
    assert.equal(computeShotVolume(0, 2715), 1);
    assert.equal(computeShotVolume(1100, 2715), 0.5);
    assert.ok(Math.abs(computeShotVolume(550, 2715) - 0.75) < 1e-12);
    assert.equal(computeShotVolume(2200, 2715), 0);
    assert.equal(computeShotVolume(3000, 2715), 0);

    // interestRadius меньше дальности слышимости — звук обрезается раньше.
    assert.equal(computeShotVolume(1500, 1400), 0);
    assert.equal(computeShotVolume(1399, 1400) > 0, true);

    // volume = 1 - d/2200 < 0.05 уже при d >= 2100.
    assert.equal(computeShotVolume(2100, 2715), 0);
    assert.equal(computeShotVolume(2180, 2715), 0);
    assert.ok(computeShotVolume(2000, 2715) >= 0.05);

    assert.equal(computeShotVolume(-10, 2715), 0);
    assert.equal(computeShotVolume(NaN, 2715), 0);
    assert.equal(computeShotVolume(Infinity, 2715), 0);
});

test('computeExplosionFeedback: d=0 даёт volume=1 и shake=0.008, offscreen без тряски, границы 2500/1800/0.05', () => {
    const { computeExplosionFeedback } = effects;
    assert.deepEqual(computeExplosionFeedback(0, true), {
        play: true,
        volume: 1,
        shakeIntensity: 0.008,
        shakeMs: 400
    });

    const onScreen = computeExplosionFeedback(500, true);
    const offScreen = computeExplosionFeedback(500, false);
    assert.equal(offScreen.shakeIntensity, 0);
    assert.equal(offScreen.play, onScreen.play);
    assert.equal(offScreen.volume, onScreen.volume);
    assert.ok(Math.abs(onScreen.volume - (1 - 500 / 2500)) < 1e-12);

    for (const d of [1800, 1801, 2000, 2499]) {
        const fb = computeExplosionFeedback(d, true);
        assert.equal(fb.shakeIntensity, 0, `shake at d=${d}`);
        if (d < 2375) assert.equal(fb.play, true);
    }
    assert.ok(computeExplosionFeedback(1799, true).shakeIntensity > 0);

    for (const d of [2500, 3000]) {
        const fb = computeExplosionFeedback(d, true);
        assert.equal(fb.play, false);
        assert.equal(fb.volume, 0);
    }

    // Граница минимальной громкости 0.05: d = 2380 даёт сырое volume 0.048 < 0.05 -> не играем.
    const quiet = computeExplosionFeedback(2380, true);
    assert.equal(quiet.play, false);
    assert.equal(quiet.volume, 0);
    // Узкий interestRadius также ограничивает воспроизведение.
    assert.equal(computeExplosionFeedback(1200, true, 1000).play, false);
});

test('heroFrame: HERO_ORIGIN/HERO_DEAD_ORIGIN, computeHeroOrigin и стабильность мирового якоря', () => {
    const { HERO_ORIGIN, HERO_DEAD_ORIGIN, computeHeroOrigin } = heroFrame;
    assert.ok(Math.abs(HERO_ORIGIN.x - 95 / 212) < 1e-15 && HERO_ORIGIN.y === 0.5);
    assert.deepEqual(computeHeroOrigin(false), HERO_ORIGIN);
    assert.deepEqual(computeHeroOrigin(true), HERO_DEAD_ORIGIN);

    assert.ok(Math.abs(HERO_ORIGIN.x * 212 - 95) < 1e-9 && Math.abs(HERO_ORIGIN.y * 152 - 76) < 1e-9);
    assert.ok(Math.abs(HERO_DEAD_ORIGIN.x * 256 - 46) < 1e-9 && Math.abs(HERO_DEAD_ORIGIN.y * 187 - 89) < 1e-9);

    // Мировая точка якоря (пиксель тела на спрайте) совпадает с (spriteX, spriteY) в обоих кадрах.
    const spritePos = { x: 777, y: 888 };
    const aliveAnchorWorld = {
        x: spritePos.x + (95 - HERO_ORIGIN.x * 212),
        y: spritePos.y + (76 - HERO_ORIGIN.y * 152)
    };
    const deadAnchorWorld = {
        x: spritePos.x + (46 - HERO_DEAD_ORIGIN.x * 256),
        y: spritePos.y + (89 - HERO_DEAD_ORIGIN.y * 187)
    };
    assert.ok(Math.hypot(aliveAnchorWorld.x - spritePos.x, aliveAnchorWorld.y - spritePos.y) < 1e-9);
    assert.ok(Math.hypot(deadAnchorWorld.x - spritePos.x, deadAnchorWorld.y - spritePos.y) < 1e-9);

    const custom = computeHeroOrigin(false, { hero: { w: 424, h: 304 }, dead: { w: 512, h: 374 } });
    assert.ok(Math.abs(custom.x - 95 / 424) < 1e-12 && Math.abs(custom.y - 0.25) < 1e-12);
    const customDead = computeHeroOrigin(true, { hero: { w: 424, h: 304 }, dead: { w: 512, h: 374 } });
    assert.ok(Math.abs(customDead.x - 46 / 512) < 1e-12 && Math.abs(customDead.y - 89 / 374) < 1e-12);
});

test('setHeroFrame: чинит origin при совпадающем frame.name, идемпотентен и корректно переключает кадры', () => {
    const { setHeroFrame, HERO_ORIGIN, HERO_DEAD_ORIGIN } = heroFrame;
    const sprite = {
        frame: { name: 'hero' },
        originX: 0.5,
        originY: 0.5,
        frameCalls: [] as string[],
        originCalls: [] as Array<[number, number]>,
        setFrame(key: string): unknown {
            this.frameCalls.push(key);
            this.frame.name = key;
            return this;
        },
        setOrigin(x: number, y: number): unknown {
            this.originCalls.push([x, y]);
            this.originX = x;
            this.originY = y;
            return this;
        }
    };

    // Имя кадра уже 'hero', но origin неверный -> setFrame не нужен, setOrigin вызывается.
    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0);
    assert.deepEqual(sprite.originCalls, [[HERO_ORIGIN.x, HERO_ORIGIN.y]]);
    assert.equal(sprite.originX, HERO_ORIGIN.x);
    assert.equal(sprite.originY, HERO_ORIGIN.y);

    // Повторный вызов без изменений — ни setFrame, ни setOrigin.
    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0);
    assert.equal(sprite.originCalls.length, 1);

    // Смерть -> hero_dead + HERO_DEAD_ORIGIN.
    setHeroFrame(sprite, { isDead: true });
    assert.deepEqual(sprite.frameCalls, ['hero_dead']);
    assert.equal(sprite.originCalls.length, 2);
    assert.equal(sprite.originX, HERO_DEAD_ORIGIN.x);
    assert.equal(sprite.originY, HERO_DEAD_ORIGIN.y);

    setHeroFrame(sprite, { isDead: true });
    assert.equal(sprite.frameCalls.length, 1);
    assert.equal(sprite.originCalls.length, 2);

    // Обратно в живой кадр.
    setHeroFrame(sprite, { isDead: false });
    assert.deepEqual(sprite.frameCalls, ['hero_dead', 'hero']);
    assert.equal(sprite.originX, HERO_ORIGIN.x);
    assert.equal(sprite.originY, HERO_ORIGIN.y);
});

test('computeIconScale: широкий rifle, квадрат, узкий кадр вписаны в 140x44 без искажения пропорций', () => {
    const { ICON_DISPLAY_BOX, computeIconScale } = iconLayout;
    assert.deepEqual(ICON_DISPLAY_BOX, { w: 140, h: 44 });

    assert.equal(computeIconScale(200, 80), Math.min(140 / 200, 44 / 80));
    for (const [w, h] of [
        [200, 80],
        [100, 100],
        [20, 120],
        [300, 10],
        [10, 300],
        [140, 44],
        [1400, 440]
    ]) {
        const s = computeIconScale(w, h);
        assert.ok(Number.isFinite(s) && s > 0);
        assert.ok(w * s <= 140 + 1e-9, `w overflow for ${w}x${h}: ${w * s}`);
        assert.ok(h * s <= 44 + 1e-9, `h overflow for ${w}x${h}: ${h * s}`);
        assert.ok(Math.abs((w * s) / (h * s) - w / h) < 1e-12, 'пропорции кадра сохраняются');
    }

    assert.equal(computeIconScale(0, 80), 1);
    assert.equal(computeIconScale(80, 0), 1);
    assert.equal(computeIconScale(-10, -20), 1);
    assert.equal(computeIconScale(200, 80, 100, 50), 0.5);
});

type Listener = (payload: unknown) => void;

function makeFakeGame() {
    const map = new Map<string, Set<Listener>>();
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const emitter = {
        on(name: string, fn: Listener) {
            let set = map.get(name);
            if (!set) {
                set = new Set();
                map.set(name, set);
            }
            set.add(fn);
            return emitter;
        },
        off(name: string, fn: Listener) {
            map.get(name)?.delete(fn);
            return emitter;
        },
        emit(name: string, payload?: unknown): boolean {
            emitted.push({ name, payload });
            for (const fn of map.get(name) ?? []) fn(payload);
            return true;
        }
    };
    const game = { events: emitter } as unknown as Phaser.Game;
    return { game, emitted };
}

test('events.ts: HUD-события эмитятся по типизированным именам, подписка снимается возвращённой функцией', () => {
    const { game, emitted } = makeFakeGame();
    const weaponPayload: HudWeaponPayload = { weaponId: 'rifle', iconFrame: 'rifle', ammo: 5 };
    const progress: HudProgressPayload = {
        reloadRemainingMs: 100,
        reloadTotalMs: 2700,
        switchRemainingMs: 0,
        switchTotalMs: 250
    };

    const gotWeapons: HudWeaponPayload[] = [];
    const offWeapon = events.onHudWeapon(game, (p: HudWeaponPayload) => gotWeapons.push(p));
    events.emitHudWeapon(game, weaponPayload);
    assert.deepEqual(gotWeapons, [weaponPayload]);
    offWeapon();
    events.emitHudWeapon(game, { ...weaponPayload, ammo: 4 });
    assert.equal(gotWeapons.length, 1, 'после отписки слушатель не вызывается');

    const namesSeen: string[] = [];
    const names = [
        events.HUD_EVENTS.hudHealth,
        events.HUD_EVENTS.hudStamina,
        events.HUD_EVENTS.hudProgress,
        events.HUD_EVENTS.uiOverlay,
        events.HUD_EVENTS.uiReady
    ];
    for (const name of names) {
        game.events.on(name, () => namesSeen.push(name));
    }

    events.emitHudHealth(game, { hp: 75 });
    events.emitHudStamina(game, { stamina: 40 });
    events.emitHudProgress(game, progress);
    events.emitUiOverlay(game, { text: 'test', visible: true });
    events.emitUiReady(game);

    assert.deepEqual(namesSeen, names);
    assert.equal(emitted.length, 7);
    assert.equal(emitted[0].name, events.HUD_EVENTS.hudWeapon);
});

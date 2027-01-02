import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent, PlayerState, SelfState } from '../../../shared/protocol.ts';
import { WEAPONS } from '../../../shared/weapons.ts';
import type { HudProgressPayload, HudWeaponPayload } from '../../../src/core/events.ts';
import type { FlashManager } from '../../../src/core/FlashManager.ts';
import type { ReloadSoundState } from '../../../src/view/effects.ts';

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

    // interestRadius is smaller than hearing range, so sound cuts off earlier.
    assert.equal(computeShotVolume(1500, 1400), 0);
    assert.equal(computeShotVolume(1399, 1400) > 0, true);

    // volume = 1 - d/2200 < 0.05 already at d >= 2100.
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

    // Minimum volume boundary 0.05: d = 2380 gives raw volume 0.048 < 0.05 -> do not play.
    const quiet = computeExplosionFeedback(2380, true);
    assert.equal(quiet.play, false);
    assert.equal(quiet.volume, 0);
    // A narrow interestRadius also limits playback.
    assert.equal(computeExplosionFeedback(1200, true, 1000).play, false);
});

function makeReloadSoundSelf(patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 100,
        y: 100,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 4,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

test('stepReloadSound: серверный старт/цикл/рестарт shotgun/отмена/смерть/офлайн/baseline без фантомов', () => {
    const { stepReloadSound } = effects;
    let prev: ReloadSoundState | null = null;
    // The first snapshot and baseline with a reload already in progress do not play a catch-up sound.
    let r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2000 }), true, true);
    assert.deepEqual([r.play, r.stop], [false, false]);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 1900 }), true, false);
    assert.deepEqual([r.play, r.stop], [false, false], 'после baseline звук из середины цикла сам не стартует');

    // New cycle after zero: 0 -> 2700 -> 2667 -> 0 (natural end without cutting off the clip).
    prev = null;
    r = stepReloadSound(prev, makeReloadSoundSelf(), true, true);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2700 }), true, false);
    assert.deepEqual([r.play, r.stop], [true, false]);
    prev = r.state;
    for (const ms of [2600, 1500, 20]) {
        r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: ms }), true, false);
        assert.deepEqual([r.play, r.stop, r.state.playing], [false, false, true]);
        prev = r.state;
    }
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 0, ammo: 5 }), true, false);
    assert.deepEqual([r.play, r.stop, r.state.playing], [false, false, false], 'финальный хвост клипа не обрезается');
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 0, ammo: 5 }), true, false);
    assert.deepEqual([r.play, r.stop], [false, false]);
    prev = r.state;

    // Shotgun with held trigger restarts the cycle without an intermediate 0 (remaining time increased).
    r = stepReloadSound(prev, makeReloadSoundSelf({ weaponId: 'shotgun', reloadRemainingMs: 12 }), true, false);
    assert.equal(r.play, true);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ weaponId: 'shotgun', reloadRemainingMs: 2683 }), true, false);
    assert.deepEqual([r.play, r.stop], [true, true], 'рестарт цикла заменяет старый клип новым');
    prev = r.state;

    // Cancelling by switching to a full weapon slot and death each stop the sound once.
    r = stepReloadSound(prev, makeReloadSoundSelf({ weaponId: 'rifle', reloadRemainingMs: 0, ammo: 4 }), true, false);
    assert.deepEqual([r.play, r.stop, r.state.playing], [false, true, false]);
    prev = r.state;

    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2500 }), true, false);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 0, isDead: true, hp: 0 }), true, false);
    assert.deepEqual([r.play, r.stop], [false, true]);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 0, isDead: true, hp: 0 }), true, false);
    assert.deepEqual([r.play, r.stop], [false, false], 'повторные кадры смерти не шлют лишний stop');

    // Connection loss stops the active clip; an offline frame without ready does not restart it.
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2500, teleportSeq: 1 }), true, false);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2500, teleportSeq: 1 }), false, false);
    assert.deepEqual([r.play, r.stop], [false, true]);
    prev = r.state;
    r = stepReloadSound(prev, makeReloadSoundSelf({ reloadRemainingMs: 2450, teleportSeq: 1 }), true, false);
    assert.deepEqual([r.play, r.stop], [false, false]);

    // A different/new session id does not carry over the old hero’s sound.
    r = stepReloadSound(
        { ...prev, playing: true },
        makeReloadSoundSelf({ id: 'p2', reloadRemainingMs: 2000 }),
        true,
        false
    );
    assert.deepEqual([r.play, r.stop], [false, true]);
});

function makeSoundPlayer(id: string, isDead: boolean, x = 0, y = 0): PlayerState {
    return { id, x, y, vx: 0, vy: 0, rotation: 0, hp: isDead ? 0 : 100, isDead, teleportSeq: 0 };
}

function makeDamageEvent(id: string, x: number, y: number): GameEvent {
    return { type: 'playerDamaged', id, damage: 10, x, y };
}

test('Звуки урона: свой урон volume=1, чужой по дистанции, throttle интервала и молчание мёртвого', () => {
    const { computeDamageSoundVolume, stepDamageSound, DAMAGE_SOUND_INTERVAL_MS } = effects;
    const heroPos = { x: 1000, y: 1000 };
    const dmg = makeDamageEvent;

    assert.equal(computeDamageSoundVolume([], heroPos, 'me'), 0);
    assert.equal(computeDamageSoundVolume([dmg('me', 9000, 9000)], heroPos, 'me'), 1, 'свой урон всегда volume=1');
    const farOther = dmg('enemy', 1000 + 2000, 1000);
    assert.ok(computeDamageSoundVolume([farOther], heroPos, 'me') > 0);
    assert.ok(computeDamageSoundVolume([farOther], heroPos, 'me') < 1);
    assert.equal(
        computeDamageSoundVolume([dmg('enemy', 1000 + 2200, 1000)], heroPos, 'me'),
        0,
        'дальний чужой урон вне радиуса слышимости молчит'
    );
    assert.equal(
        computeDamageSoundVolume([farOther, dmg('me', 500, 500)], heroPos, 'me'),
        1,
        'при пачке событий побеждает громкость своего урона'
    );

    const manySelf = Array.from({ length: 20 }, () => dmg('me', heroPos.x, heroPos.y));
    let r = stepDamageSound(Number.NEGATIVE_INFINITY, 1000, manySelf, heroPos, 'me', false);
    assert.deepEqual(r, { play: true, volume: 1, lastPlayedAtMs: 1000 }, 'залп дроби из 20 попаданий даёт 1 звук');
    for (let t = 1010; t < 1000 + DAMAGE_SOUND_INTERVAL_MS; t += 10) {
        const next = stepDamageSound(r.lastPlayedAtMs, t, manySelf, heroPos, 'me', false);
        assert.equal(next.play, false, `в окне throttle (${t}) повторный звук урона подавлен`);
        assert.equal(next.lastPlayedAtMs, 1000);
    }
    r = stepDamageSound(r.lastPlayedAtMs, 1000 + DAMAGE_SOUND_INTERVAL_MS, manySelf, heroPos, 'me', false);
    assert.equal(r.play, true, 'после интервала throttle звук снова разрешён');
    const dead = stepDamageSound(r.lastPlayedAtMs, 5000, manySelf, heroPos, 'me', true);
    assert.deepEqual(dead, { play: false, volume: 0, lastPlayedAtMs: r.lastPlayedAtMs }, 'мёртвый урон-звук не играет');
});

test('Звуки смерти: один раз на переход в смерть, соседние по дистанции, без догоняния на baseline/появлении трупа', () => {
    const { stepDeathSounds, computeShotVolume } = effects;
    const heroPos = { x: 1000, y: 1000 };
    const deadEnemy = makeSoundPlayer('e1', true, 1300, 1000);

    // The first snapshot and baseline synchronize state silently (already-dead players make no sound).
    let prev = { selfDead: null as boolean | null, remoteDead: new Map<string, boolean>() };
    let r = stepDeathSounds(prev, 'me', true, [deadEnemy], [], true, heroPos);
    assert.equal(r.volume, 0);
    assert.equal(r.state.selfDead, true);
    assert.equal(r.state.remoteDead.get('e1'), true);

    // Local hero respawns without baseline, then dies again -> volume=1 exactly once.
    r = stepDeathSounds(r.state, 'me', false, [], [], false, heroPos);
    assert.equal(r.volume, 0);
    r = stepDeathSounds(r.state, 'me', true, [], [], false, heroPos);
    assert.equal(r.volume, 1);
    for (let i = 0; i < 20; i++) {
        const next = stepDeathSounds(r.state, 'me', true, [], [], false, heroPos);
        assert.equal(next.volume, 0);
        r = next;
    }

    // An already-dead player enters view outside baseline (wasDead === undefined): no sound.
    r = stepDeathSounds(r.state, 'me', true, [deadEnemy], [], false, heroPos);
    assert.equal(r.volume, 0, 'появление уже мёртвого в снапшоте не вызывает звук смерти');
    // Removing a player from the snapshot clears the map entry.
    r = stepDeathSounds(r.state, 'me', true, [], ['e1'], false, heroPos);
    assert.equal(r.state.remoteDead.has('e1'), false);

    // A nearby living enemy dies -> audible at distance-based volume; a distant one (>2100 px) is not audible.
    prev = r.state;
    const e2 = makeSoundPlayer('e2', false, 1300, 1000);
    r = stepDeathSounds(prev, 'me', true, [e2], [], false, heroPos);
    assert.equal(r.volume, 0);
    r = stepDeathSounds(r.state, 'me', true, [makeSoundPlayer('e2', true, 1300, 1000)], [], false, heroPos);
    assert.ok(Math.abs(r.volume - computeShotVolume(300, 2715)) < 1e-12);

    prev = r.state;
    r = stepDeathSounds(prev, 'me', true, [makeSoundPlayer('e3', false, 3300, 1000)], [], false, heroPos);
    r = stepDeathSounds(r.state, 'me', true, [makeSoundPlayer('e3', true, 3300, 1000)], [], false, heroPos);
    assert.equal(r.volume, 0, 'смерть далёкого игрока вне радиуса слышимости не озвучивается');
});

test('Звуки смерти: переход зомби-босса BOSS_ID isDead false→true при горении молчит, человек рядом озвучивается', () => {
    const { stepDeathSounds, computeShotVolume } = effects;
    const heroPos = { x: 1000, y: 1000 };
    const bossAlive = makeSoundPlayer(BOSS_ID, false, 1100, 1000);
    const bossBurning = { ...makeSoundPlayer(BOSS_ID, true, 1100, 1000), hp: 0, bossKind: 'zombie' as const };
    const humanAlive = makeSoundPlayer('p2', false, 1200, 1000);

    const prev = { selfDead: null as boolean | null, remoteDead: new Map<string, boolean>() };
    // First snapshot without baseline (prev.selfDead === null): silent initialization; BOSS_ID is excluded from remoteDead.
    let r = stepDeathSounds(prev, 'me', false, [bossAlive, humanAlive], [], false, heroPos);
    assert.equal(r.volume, 0);
    assert.equal(r.state.remoteDead.has(BOSS_ID), false, 'BOSS_ID не отслеживается в remoteDead');

    // A burning zombie boss (isDead: true) and a robot at BOSS_ID (isDead: true) do not play the human death sound.
    r = stepDeathSounds(r.state, 'me', false, [bossBurning, humanAlive], [], false, heroPos);
    assert.equal(r.volume, 0, 'горящий зомби-босс не играет человеческий death');
    r = stepDeathSounds(r.state, 'me', false, [makeSoundPlayer(BOSS_ID, true, 1100, 1000)], [], false, heroPos);
    assert.equal(r.volume, 0, 'переход робота BOSS_ID в isDead тоже молчит');

    // Baseline initialization also excludes BOSS_ID and stays silent.
    r = stepDeathSounds(prev, 'me', false, [bossBurning], [], true, heroPos);
    assert.equal(r.volume, 0);
    assert.equal(r.state.remoteDead.has(BOSS_ID), false);

    // A nearby human player’s death still plays a sound.
    r = stepDeathSounds(r.state, 'me', false, [bossBurning, humanAlive], [], false, heroPos);
    assert.equal(r.volume, 0);
    r = stepDeathSounds(
        r.state,
        'me',
        false,
        [bossBurning, makeSoundPlayer('p2', true, 1200, 1000)],
        [],
        false,
        heroPos
    );
    assert.ok(
        Math.abs(r.volume - computeShotVolume(200, 2715)) < 1e-12 && r.volume > 0,
        `смерть p2 рядом слышна (volume=${r.volume})`
    );
});

test('heroFrame: HERO_ORIGIN/HERO_DEAD_ORIGIN, computeHeroOrigin и стабильность мирового якоря', () => {
    const { HERO_ORIGIN, HERO_DEAD_ORIGIN, computeHeroOrigin } = heroFrame;
    assert.ok(Math.abs(HERO_ORIGIN.x - 95 / 212) < 1e-15 && HERO_ORIGIN.y === 0.5);
    assert.deepEqual(computeHeroOrigin(false), HERO_ORIGIN);
    assert.deepEqual(computeHeroOrigin(true), HERO_DEAD_ORIGIN);

    assert.ok(Math.abs(HERO_ORIGIN.x * 212 - 95) < 1e-9 && Math.abs(HERO_ORIGIN.y * 152 - 76) < 1e-9);
    assert.ok(Math.abs(HERO_DEAD_ORIGIN.x * 256 - 46) < 1e-9 && Math.abs(HERO_DEAD_ORIGIN.y * 187 - 89) < 1e-9);

    // The world anchor point (body pixel on the sprite) matches (spriteX, spriteY) in both frames.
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

    // The frame is already named 'hero', but origin is wrong -> no setFrame needed, call setOrigin.
    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0);
    assert.deepEqual(sprite.originCalls, [[HERO_ORIGIN.x, HERO_ORIGIN.y]]);
    assert.equal(sprite.originX, HERO_ORIGIN.x);
    assert.equal(sprite.originY, HERO_ORIGIN.y);

    // A repeated call without changes uses neither setFrame nor setOrigin.
    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0);
    assert.equal(sprite.originCalls.length, 1);

    // Death -> hero_dead + HERO_DEAD_ORIGIN.
    setHeroFrame(sprite, { isDead: true });
    assert.deepEqual(sprite.frameCalls, ['hero_dead']);
    assert.equal(sprite.originCalls.length, 2);
    assert.equal(sprite.originX, HERO_DEAD_ORIGIN.x);
    assert.equal(sprite.originY, HERO_DEAD_ORIGIN.y);

    setHeroFrame(sprite, { isDead: true });
    assert.equal(sprite.frameCalls.length, 1);
    assert.equal(sprite.originCalls.length, 2);

    // Back to the living frame.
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
        events.HUD_EVENTS.hudGrenades,
        events.HUD_EVENTS.uiOverlay,
        events.HUD_EVENTS.uiReady
    ];
    for (const name of names) {
        game.events.on(name, () => namesSeen.push(name));
    }

    events.emitHudHealth(game, { hp: 75 });
    events.emitHudStamina(game, { stamina: 40 });
    events.emitHudProgress(game, progress);
    events.emitHudGrenades(game, { grenadeAmmo: 2 });
    events.emitUiOverlay(game, { text: 'test', visible: true });
    events.emitUiReady(game);

    assert.deepEqual(namesSeen, names);
    assert.equal(emitted.length, 8);
    assert.equal(emitted[0].name, events.HUD_EVENTS.hudWeapon);
});

function feedbackShot(x: number, y: number, weaponId: 'rifle' | 'assaultRifle' = 'rifle'): GameEvent {
    return { type: 'playerShot', playerId: 'enemy', weaponId, x, y, angle: 0 };
}

function feedbackExplosion(id: string, x: number, y: number, radius: number): GameEvent {
    return { type: 'explosion', id, kind: 'barrel', x, y, radius };
}

function makeFeedbackScene(worldView?: unknown, omitCameras = false) {
    const flashes: number[][] = [];
    const sprites: number[][] = [];
    const sounds: string[] = [];
    const shakes: number[][] = [];
    const mainCam: Record<string, unknown> = {
        shake: (...args: number[]) => {
            shakes.push(args);
        }
    };
    if (worldView !== undefined) mainCam.worldView = worldView;
    const scene = {
        cameras: omitCameras ? undefined : { main: mainCam },
        sound: {
            play: (key: string) => {
                sounds.push(key);
                return true;
            }
        },
        add: {
            sprite: (x: number, y: number) => {
                sprites.push([x, y]);
                const s = {
                    setScale: () => s,
                    setDepth: () => s,
                    once: () => s,
                    play: () => s,
                    destroy: () => {}
                };
                return s;
            }
        }
    } as unknown as Phaser.Scene;
    const flashManager = {
        createShotFlash: (x: number, y: number) => {
            flashes.push([x, y]);
        }
    } as unknown as FlashManager;
    return { scene, flashManager, flashes, sprites, sounds, shakes };
}

test('playServerEventsFeedback: внеэкранные вспышка и спрайт взрыва отсекаются по worldView + flashRadius/radius, звук и тряска сохранены', () => {
    assert.equal(WEAPONS.rifle.flashRadius, 500);
    assert.equal(WEAPONS.assaultRifle.flashRadius, 200);

    const worldView = {
        x: 0,
        y: 0,
        width: 2000,
        height: 1000,
        contains: (x: number, y: number) => x >= 0 && x <= 2000 && y >= 0 && y <= 1000
    };
    const h = makeFeedbackScene(worldView);
    const heroPos = { x: 1000, y: 900 };

    effects.playServerEventsFeedback(
        h.scene,
        [
            feedbackShot(800, 5200, 'rifle'),
            feedbackShot(1000, 500, 'assaultRifle'),
            feedbackShot(1000, 1200, 'assaultRifle'),
            feedbackShot(1000, 1250, 'assaultRifle'),
            feedbackShot(2450, 500, 'rifle'),
            feedbackShot(2550, 500, 'rifle'),
            feedbackExplosion('b-in', 1000, 500, 300),
            feedbackExplosion('b-pad', 1000, 1250, 300),
            feedbackExplosion('b-far-audible', 1000, 2400, 200),
            feedbackExplosion('b-far-silent', 1000, 5000, 300)
        ],
        heroPos,
        'p1',
        h.flashManager,
        () => assert.fail('self не получал playerDamaged')
    );

    assert.deepEqual(
        h.flashes,
        [
            [1000, 500],
            [1000, 1200],
            [2450, 500]
        ],
        'отсекается выстрел далеко за экраном и за пределами flashRadius, а на экране/внутри flashRadius остаётся (пад AR=200, винтовки=500)'
    );
    assert.deepEqual(
        h.sprites,
        [
            [1000, 500],
            [1000, 1250]
        ],
        'спрайт взрыва не создаётся вне worldView + radius, но создаётся внутри worldView и полосы radius'
    );
    const barrelSounds = h.sounds.filter((k) => k === 'barrel_explosion');
    assert.equal(
        barrelSounds.length,
        3,
        'звук всех слышимых взрывов (b-in, b-pad и b-far-audible за краем экрана) играет, дальний b-far-silent молчит'
    );
    assert.equal(h.shakes.length, 1, 'тряска только от взрыва внутри экрана (b-in), у offscreen-взрывов тряски нет');
});

test('playServerEventsFeedback: без валидного worldView (отсутствует или нечисловые поля) события не отсекаются', () => {
    const heroPos = { x: 800, y: 5200 };
    const shot = feedbackShot(800, 5200);
    const boom = feedbackExplosion('x1', 800, 5200, 300);

    const noView = makeFeedbackScene(undefined);
    effects.playServerEventsFeedback(noView.scene, [shot], heroPos, 'p1', noView.flashManager, () => {});
    assert.deepEqual(noView.flashes, [[800, 5200]], 'без cameras.main.worldView вспышка создаётся как раньше');

    const noCam = makeFeedbackScene(undefined, true);
    effects.playServerEventsFeedback(noCam.scene, [shot], heroPos, 'p1', noCam.flashManager, () => {});
    assert.deepEqual(noCam.flashes, [[800, 5200]], 'без scene.cameras вспышка создаётся без падения');

    const nonNumeric = makeFeedbackScene({ contains: () => false });
    effects.playServerEventsFeedback(nonNumeric.scene, [shot, boom], heroPos, 'p1', nonNumeric.flashManager, () => {});
    assert.deepEqual(nonNumeric.flashes, [[800, 5200]], 'worldView без числовых x/y/width/height не отсекает вспышку');
    assert.deepEqual(
        nonNumeric.sprites,
        [[800, 5200]],
        'worldView без числовых x/y/width/height не отсекает спрайт взрыва'
    );

    const nanRect = makeFeedbackScene({ x: NaN, y: 0, width: 2000, height: 1000, contains: () => false });
    effects.playServerEventsFeedback(nanRect.scene, [shot, boom], heroPos, 'p1', nanRect.flashManager, () => {});
    assert.deepEqual(nanRect.flashes, [[800, 5200]], 'NaN в координатах worldView → фолбэк «не отсекать»');
    assert.deepEqual(nanRect.sprites, [[800, 5200]], 'NaN в worldView → спрайт взрыва создаётся');
});

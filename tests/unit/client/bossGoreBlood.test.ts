import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BUNKER_SIZE, BOSS_ID, THIN_WALL_SEGMENT_SIZE, WALL_THICKNESS, WORLD_SIZE } from '../../../shared/constants.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import type { GameEvent } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const mod = await loadSrcModule<typeof import('../../../src/view/bloodFx.ts')>('src/view/bloodFx.ts');
const effectsMod = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
const { ZB_ARM_LOWER_LAYER, ZB_ARM_UPPER_LAYER, ZB_HEAD_LAYER, ZB_TORSO_LAYER } =
    await loadSrcModule<typeof import('../../../src/view/zombieBossArt.ts')>('src/view/zombieBossArt.ts');

const level1Json = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url)), 'utf8')
) as { frames: Record<string, { frame: { w: number; h: number } }> };

const STANDALONE_SIZES: Record<string, { w: number; h: number }> = {
    [ZB_HEAD_LAYER.textureKey]: { w: ZB_HEAD_LAYER.width, h: ZB_HEAD_LAYER.height },
    [ZB_ARM_UPPER_LAYER.textureKey]: { w: ZB_ARM_UPPER_LAYER.width, h: ZB_ARM_UPPER_LAYER.height },
    [ZB_ARM_LOWER_LAYER.textureKey]: { w: ZB_ARM_LOWER_LAYER.width, h: ZB_ARM_LOWER_LAYER.height }
};

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    name: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    depth: number;
    visible: boolean;
    active: boolean;
    destroyCount: number;
    setTintCalls: number;
    readonly displayWidth: number;
    setTexture(key: string, frame?: string): MockImage;
    setOrigin(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    setTint(): MockImage;
    destroy(): void;
}

function frameSize(texture: string, frameName: string): { realWidth: number; realHeight: number } {
    if (frameName === '__BASE' && STANDALONE_SIZES[texture]) {
        const s = STANDALONE_SIZES[texture];
        return { realWidth: s.w, realHeight: s.h };
    }
    const f = level1Json.frames[frameName]?.frame;
    return f ? { realWidth: f.w, realHeight: f.h } : { realWidth: 64, realHeight: 64 };
}

function makeMockScene() {
    const images: MockImage[] = [];
    const scene = {
        textures: {
            exists: (key: string) => key === 'level1-objects'
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string): MockImage {
                const fn = frame ?? '__BASE';
                const img: MockImage = {
                    texture,
                    frame: { name: fn, ...frameSize(texture, fn) },
                    name: '',
                    x,
                    y,
                    rotation: 0,
                    originX: 0.5,
                    originY: 0.5,
                    scaleX: 1,
                    scaleY: 1,
                    alpha: 1,
                    depth: 0,
                    visible: true,
                    active: true,
                    destroyCount: 0,
                    setTintCalls: 0,
                    get displayWidth() {
                        return this.scaleX * this.frame.realWidth;
                    },
                    setTexture(key, f) {
                        this.texture = key;
                        const n = f ?? '__BASE';
                        this.frame = { name: n, ...frameSize(key, n) };
                        return this;
                    },
                    setOrigin(px, py = px) {
                        this.originX = px;
                        this.originY = py;
                        return this;
                    },
                    setPosition(px, py) {
                        this.x = px;
                        this.y = py;
                        return this;
                    },
                    setRotation(r) {
                        this.rotation = r;
                        return this;
                    },
                    setScale(sx, sy = sx) {
                        this.scaleX = sx;
                        this.scaleY = sy;
                        return this;
                    },
                    setAlpha(a) {
                        this.alpha = a;
                        return this;
                    },
                    setVisible(v) {
                        this.visible = v;
                        return this;
                    },
                    setActive(v) {
                        this.active = v;
                        return this;
                    },
                    setDepth(d) {
                        this.depth = d;
                        return this;
                    },
                    setName(n) {
                        this.name = n;
                        return this;
                    },
                    setTint() {
                        this.setTintCalls += 1;
                        return this;
                    },
                    destroy() {
                        this.destroyCount += 1;
                    }
                };
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as never, images };
}

function bossImpact(damage?: number, x = 1000, y = 2000): GameEvent {
    return {
        type: 'impact',
        id: BOSS_ID,
        x,
        y,
        surface: 'flesh',
        ...(damage !== undefined ? { damage } : {})
    };
}

test('planBossHitBlood: число и ширина капель и лужа монотонно растут с уроном (ПП 10/15 vs винтовка 55/120), детерминизм', () => {
    const smg = mod.planBossHitBlood(10, 1000, 2000, 0);
    const smgUp = mod.planBossHitBlood(15, 1000, 2000, 0);
    const rifle = mod.planBossHitBlood(55, 1000, 2000, 0);
    const rifleUp = mod.planBossHitBlood(120, 1000, 2000, 0);

    assert.equal(smg.drops.length, 1, 'ПП (10) → ровно 1 капля');
    assert.ok(Math.abs(smg.drops[0].width - 16) < 1e-9, `ПП капля 16 px (факт ${smg.drops[0].width})`);
    assert.equal(smg.pool, null, 'ПП не делает лужу');

    assert.equal(smgUp.drops.length, 1, 'ПП+ (15) → ровно 1 капля');
    assert.ok(Math.abs(smgUp.drops[0].width - 17) < 1e-9, `ПП+ капля 17 px (факт ${smgUp.drops[0].width})`);
    assert.equal(smgUp.pool, null, 'ПП+ не делает лужу');

    assert.equal(rifle.drops.length, 4, 'винтовка (55) → 4 капли');
    for (const d of rifle.drops) assert.ok(Math.abs(d.width - 25) < 1e-9, `винтовка капля 25 px (факт ${d.width})`);
    assert.ok(rifle.pool !== null && rifle.pool.width >= 50, `винтовка даёт лужу (факт ${rifle.pool?.width})`);

    assert.equal(rifleUp.drops.length, 9, 'винтовка+ (120) → 9 капель');
    for (const d of rifleUp.drops) assert.ok(Math.abs(d.width - 38) < 1e-9, `винтовка+ капля 38 px (факт ${d.width})`);
    assert.ok(rifleUp.pool !== null, 'винтовка+ даёт лужу');

    assert.ok(smg.drops[0].width < smgUp.drops[0].width);
    assert.ok(smgUp.drops[0].width < rifle.drops[0].width);
    assert.ok(rifle.drops[0].width < rifleUp.drops[0].width);
    assert.ok(rifle.pool && rifleUp.pool && rifle.pool.width < rifleUp.pool.width);

    // Droplets scatter in different directions, with a wider spread for heavy damage than for the SMG.
    const angles = rifleUp.drops.map((d) => d.angle);
    assert.ok(new Set(angles.map((a) => a.toFixed(3))).size === angles.length, 'капли летят в разные стороны');
    assert.ok(Math.max(...angles) - Math.min(...angles) > 5, 'направления капель покрывают почти весь круг 360°');
    const smgTravel = mod.bossBloodDropletTravel(smg.drops[0].v0, 5000, mod.BOSS_BLOOD_DROP_DRAG);
    const rifleMaxTravel = Math.max(
        ...rifleUp.drops.map((d) => mod.bossBloodDropletTravel(d.v0, 5000, mod.BOSS_BLOOD_DROP_DRAG))
    );
    assert.ok(smgTravel > 8 && smgTravel < 30, `капля ПП падает рядом с боссом (${smgTravel.toFixed(1)} px)`);
    assert.ok(rifleMaxTravel > smgTravel * 2, `разлёт винтовки+ заметно шире (${rifleMaxTravel.toFixed(1)} px)`);

    assert.deepEqual(
        mod.planBossHitBlood(55, 123.4, 567.8, 3),
        mod.planBossHitBlood(55, 123.4, 567.8, 3),
        'бит-в-бит детерминизм при одинаковых (damage, x, y, salt)'
    );
    assert.notDeepEqual(
        mod.planBossHitBlood(55, 1000, 2000, 0).drops.map((d) => d.angle),
        mod.planBossHitBlood(55, 1000, 2000, 1).drops.map((d) => d.angle),
        'разный salt меняет раскладку'
    );
});

test('BloodFxManager.handleEvents: капли/лужи от damage на BOSS_ID (без EffectsManager — low графика), TTL на земле, удар босса без damage молчит по крови', () => {
    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene); // directly, without EffectsManager
    const t0 = 10_000;

    fx.handleEvents([bossImpact(10, 1000, 2000)], t0);
    let visibleDrops = images.filter((i) => i.name === 'bossHitDrop' && i.visible);
    assert.equal(visibleDrops.length, 1, 'damage 10 порождает ровно 1 видимую каплю');
    assert.equal(images.filter((i) => i.name === 'bossHitPool' && i.visible).length, 0, 'damage 10 без лужи');
    assert.ok(Math.abs(visibleDrops[0].displayWidth - 16) < 1e-9);
    assert.equal(visibleDrops[0].depth, DEPTHS.bloodSplatter);

    fx.handleEvents([bossImpact(120, 1000, 2000)], t0 + 10);
    visibleDrops = images.filter((i) => i.name === 'bossHitDrop' && i.visible);
    assert.equal(visibleDrops.length, 10, '1 (ПП) + 9 (винтовка+) = 10 активных капель');
    const hitPools = images.filter((i) => i.name === 'bossHitPool');
    assert.equal(hitPools.filter((i) => i.visible).length, 1, 'damage 120 даёт 1 лужу');
    assert.equal(hitPools[0].depth, DEPTHS.bloodPool);
    assert.ok(Math.abs(hitPools[0].displayWidth - 90) < 1e-6);
    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'ни одного setTint'
    );

    // Droplets land and remain in place at their own size and alpha=0.95.
    fx.update(t0 + 2000, []);
    const landedPos = images
        .filter((i) => i.name === 'bossHitDrop')
        .map((i) => ({ img: i, x: i.x, y: i.y, w: i.displayWidth }));
    fx.update(t0 + 8000, []);
    for (const p of landedPos) {
        assert.ok(p.img.visible && p.img.active, 'капля лежит на земле на 8-й секунде');
        assert.ok(Math.abs(p.img.x - p.x) < 1e-3 && Math.abs(p.img.y - p.y) < 1e-3, 'лежачая капля не дрейфует');
        assert.ok(Math.abs(p.img.displayWidth - p.w) < 1e-9, 'размер капли на земле не уменьшается');
        assert.ok(Math.abs(p.img.alpha - mod.BOSS_HIT_DROP_ALPHA) < 1e-9, 'alpha капли 0.95 вне окна затухания');
    }

    // The damage pool lasts 12 s (2.5 s fade): still visible and fading at 11 s, hidden after 12 s.
    fx.update(t0 + 11_000, []);
    assert.ok(hitPools[0].visible && hitPools[0].alpha < mod.BOSS_HIT_POOL_ALPHA && hitPools[0].alpha > 0);
    fx.update(t0 + mod.BOSS_HIT_DROP_TTL_MS + 100, []);
    assert.ok(
        images.filter((i) => i.name === 'bossHitDrop').every((d) => !d.visible && !d.active),
        'после 10 с капли урона скрыты'
    );
    fx.update(t0 + mod.BOSS_HIT_POOL_TTL_MS + 100, []);
    assert.ok(
        hitPools.every((p) => !p.visible && !p.active),
        'после 12 с лужи урона скрыты'
    );

    // The boss hitting a player (impact id BOSS_ID without damage) creates NO droplets on the boss or piercing sprays/stains.
    const { scene: sStrike, images: strikeImages } = makeMockScene();
    const fxStrike = new mod.BloodFxManager(sStrike);
    fxStrike.handleEvents(
        [
            bossImpact(undefined, 500, 500),
            { type: 'impact', id: BOSS_ID, x: 510, y: 500, surface: 'flesh', angle: 0.3 },
            bossImpact(0, 520, 500),
            bossImpact(-5, 530, 500),
            bossImpact(Number.NaN, 540, 500)
        ],
        t0
    );
    assert.equal(strikeImages.length, 0, 'удар босса и невалидный урон не создают ни одного Image крови');

    // Piercing caps (8 sprays / 12 stains) do NOT consume boss droplets later in the same call’s event array.
    const { scene: sMix, images: mixImages } = makeMockScene();
    const fxMix = new mod.BloodFxManager(sMix);
    const manyPierce: GameEvent[] = Array.from({ length: 20 }, (_, i) => ({
        type: 'impact',
        id: `pierce-target-${i}`,
        x: 2000 + i * 10,
        y: 3000,
        surface: 'flesh',
        pierce: true,
        angle: 0.1
    }));
    fxMix.handleEvents([...manyPierce, bossImpact(120, 777, 888)], t0);
    assert.equal(mixImages.filter((i) => i.name === 'bloodPierce' && i.visible).length, 8, 'предел струй пробития 8');
    assert.equal(
        mixImages.filter((i) => i.name === 'bossHitDrop' && i.visible).length,
        9,
        'все 9 капель босса в конце массива созданы несмотря на 20 pierce-событий выше'
    );
    assert.equal(mixImages.filter((i) => i.name === 'bossHitPool' && i.visible).length, 1);

    // Separate per-call limits: ≤ 32 droplets and ≤ 8 damage pools; ring sizes are bounded.
    const { scene: sCap, images: capImages } = makeMockScene();
    const fxCap = new mod.BloodFxManager(sCap);
    fxCap.handleEvents(
        Array.from({ length: 10 }, (_, i) => bossImpact(50, 1000 + i * 40, 2000)),
        t0
    );
    assert.equal(mixCount(capImages, 'bossHitDrop'), mod.MAX_BOSS_HIT_DROPS_PER_CALL);
    assert.equal(mixCount(capImages, 'bossHitPool'), mod.MAX_BOSS_HIT_POOLS_PER_CALL);
    for (let batch = 0; batch < 40; batch++) {
        fxCap.handleEvents(
            Array.from({ length: 6 }, (_, i) => bossImpact(50, 1000 + i * 40 + batch * 3, 2000)),
            t0 + batch
        );
    }
    assert.ok(capImages.filter((i) => i.name === 'bossHitDrop').length <= mod.BOSS_HIT_DROP_RING_SIZE);
    assert.ok(capImages.filter((i) => i.name === 'bossHitPool').length <= mod.BOSS_HIT_POOL_RING_SIZE);

    fxCap.destroy();
    fxCap.destroy();
    assert.ok(
        capImages.every((i) => i.destroyCount === 1),
        'destroy идемпотентен и уничтожает каждый Image ровно 1 раз'
    );
});

function mixCount(images: MockImage[], name: string): number {
    return images.filter((i) => i.name === name && i.visible).length;
}

function pairwiseDistances(specs: Array<{ landX: number; landY: number }>): number[] {
    const out: number[] = [];
    for (let i = 0; i < specs.length; i++) {
        for (let j = i + 1; j < specs.length; j++) {
            out.push(Math.hypot(specs[i].landX - specs[j].landX, specs[i].landY - specs[j].landY));
        }
    }
    return out.toSorted((a, b) => a - b);
}

test('stepImpactSounds: удар босса impact с id BOSS_ID без damage озвучивается impact_flesh и жертве, и соседям', () => {
    const strike: GameEvent[] = [{ type: 'impact', id: BOSS_ID, x: 1000, y: 1000, surface: 'flesh' }];

    const victimCalls: Array<{ key: string; volume: number; rate: number }> = [];
    effectsMod.stepImpactSounds(strike, 'p1', 1000, 1000, 10_000, effectsMod.initialImpactSoundState(), (k, v, r) =>
        victimCalls.push({ key: k, volume: v, rate: r })
    );
    assert.equal(victimCalls.length, 1);
    assert.equal(victimCalls[0].key, 'impact_flesh');
    assert.ok(
        victimCalls[0].volume > 0.5,
        `жертва слышит удар босса громко (volume=${victimCalls[0].volume.toFixed(3)})`
    );

    const neighborCalls: Array<{ key: string; volume: number; rate: number }> = [];
    effectsMod.stepImpactSounds(strike, 'p3', 1200, 1000, 10_000, effectsMod.initialImpactSoundState(), (k, v, r) =>
        neighborCalls.push({ key: k, volume: v, rate: r })
    );
    assert.equal(neighborCalls.length, 1, 'сосед в 200 px тоже слышит удар босса');
    assert.ok(neighborCalls[0].volume > 0.5);

    // A direct bullet hit on the local hero (id === selfId) uses the selfBullet sound channel, not the boss strike channel.
    const selfBulletState = effectsMod.initialImpactSoundState();
    const selfBulletCalls: Array<{ key: string; volume: number }> = [];
    effectsMod.stepImpactSounds(
        [{ type: 'impact', id: 'p1', x: 1000, y: 1000, surface: 'flesh' }],
        'p1',
        1000,
        1000,
        10_000,
        selfBulletState,
        (k, v) => selfBulletCalls.push({ key: k, volume: v })
    );
    assert.equal(selfBulletCalls.length, 1, 'попадание пули в своего героя даёт ровно 1 звук');
    assert.equal(selfBulletCalls[0].key, 'impact_flesh');
    assert.ok(
        selfBulletCalls[0].volume > 0.5,
        `попадание по нам звучит громко (volume=${selfBulletCalls[0].volume.toFixed(3)})`
    );
    assert.equal(selfBulletState.selfBulletAtMs, 10_000, 'таймер selfBulletAtMs обновился');
    assert.equal(
        selfBulletState.bossStrikeAtMs,
        Number.NEGATIVE_INFINITY,
        'пульный impact по нам не притворяется ударом босса (bossStrikeAtMs остался -Infinity)'
    );
});

test('computeBossDeathLimbs / computeBossDeathLimbPose: 3 части в 3 стороны, инвариант вращения, ≥300 px разнос, точная посадка без дрейфа', () => {
    const base = mod.computeBossDeathLimbs(2000, 3000, 0);
    assert.deepEqual(mod.computeBossDeathLimbs(2000, 3000, 0), base, 'детерминизм по (x, y, angle)');
    assert.deepEqual(
        base.map((l) => l.part),
        ['head', 'armL', 'armR']
    );
    assert.deepEqual(
        base.map((l) => l.textureKey),
        ['zombie-boss-head', 'zombie-boss-arm-u', 'zombie-boss-arm-l']
    );

    for (const [cx, cy] of [
        [2000, 3000],
        [500.3, 4200.7],
        [5900, 800]
    ]) {
        const ref = mod.computeBossDeathLimbs(cx, cy, 0);
        const refPair = pairwiseDistances(ref);
        const refRadial = ref.map((l) => Math.hypot(l.landX - cx, l.landY - cy)).toSorted((a, b) => a - b);
        assert.ok(
            refPair.every((d) => d >= 300),
            `попарные дистанции посадки ≥ 300 px (факт ${refPair.join(', ')})`
        );
        for (const d of refRadial) assert.ok(d >= 240 - 1e-9 && d <= 310 + 1e-9, `дистанция от центра ${d} в 240..310`);

        for (const angle of [0, 0.9, -2.3]) {
            const limbs = mod.computeBossDeathLimbs(cx, cy, angle);
            const pair = pairwiseDistances(limbs);
            const radial = limbs.map((l) => Math.hypot(l.landX - cx, l.landY - cy)).toSorted((a, b) => a - b);
            for (let i = 0; i < 3; i++) {
                assert.ok(Math.abs(pair[i] - refPair[i]) < 1e-9, 'попарные дистанции инвариантны к повороту angle');
                assert.ok(Math.abs(radial[i] - refRadial[i]) < 1e-9, 'радиусы посадки инвариантны к повороту angle');
                assert.ok(limbs[i].flightMs >= 620 && limbs[i].flightMs <= 800);
                assert.ok(limbs[i].startX !== limbs[i].landX || limbs[i].startY !== limbs[i].landY);
            }
        }
    }

    for (const spec of base) {
        assert.ok(spec.flightMs >= 620 && spec.flightMs <= 800);
        assert.equal(spec.groundScale, mod.BOSS_GORE_LIMB_SCALE);
        assert.ok(spec.groundScale < ZB_HEAD_LAYER.scale && spec.groundScale < ZB_ARM_UPPER_LAYER.scale);
        if (spec.part === 'head') {
            assert.ok(spec.poolWidth >= 155 && spec.poolWidth <= 175);
        } else {
            assert.ok(
                spec.poolWidth >= mod.BOSS_GORE_LIMB_SCALE * ZB_ARM_UPPER_LAYER.width,
                `лужа руки шире её лежащей длины ${Math.round(mod.BOSS_GORE_LIMB_SCALE * ZB_ARM_UPPER_LAYER.width)} px`
            );
        }

        const p0 = mod.computeBossDeathLimbPose(spec, 0);
        assert.equal(p0.landed, false);
        assert.equal(p0.x, spec.startX);
        assert.equal(p0.y, spec.startY);
        assert.equal(p0.rotation, spec.startRot);
        assert.equal(p0.scale, spec.groundScale);

        const mid = mod.computeBossDeathLimbPose(spec, spec.flightMs / 2);
        assert.equal(mid.landed, false);
        assert.ok(
            Math.hypot(mid.x - spec.landX, mid.y - spec.landY) <
                Math.hypot(spec.startX - spec.landX, spec.startY - spec.landY)
        );
        assert.ok(mid.scale > spec.groundScale, 'в середине полёта часть подбрасывает (scale больше наземного)');
        const aliveScale =
            spec.part === 'head'
                ? ZB_HEAD_LAYER.scale
                : spec.part === 'armL'
                  ? ZB_ARM_UPPER_LAYER.scale
                  : ZB_ARM_LOWER_LAYER.scale;
        assert.ok(
            spec.groundScale * 1.4 < aliveScale,
            'максимум масштаба в полёте строго меньше масштаба на живом боссе'
        );
        assert.ok(mid.scale < aliveScale, `масштаб части ${spec.part} в пике полёта меньше живого босса`);

        const nearLand = mod.computeBossDeathLimbPose(spec, spec.flightMs - 0.01);
        assert.ok(Math.hypot(nearLand.x - spec.landX, nearLand.y - spec.landY) < 1e-4, 'перед посадкой плавно у цели');

        for (const age of [spec.flightMs, spec.flightMs + 5000, 60_000]) {
            const p = mod.computeBossDeathLimbPose(spec, age);
            assert.equal(p.landed, true);
            assert.equal(p.x, spec.landX);
            assert.equal(p.y, spec.landY);
            assert.equal(p.rotation, spec.landRot);
            assert.equal(p.scale, spec.groundScale);
        }

        const nanPose = mod.computeBossDeathLimbPose(spec, Number.NaN);
        assert.equal(nanPose.landed, false);
        assert.equal(nanPose.x, spec.startX);
    }

    // Ground proportions: the separate head frame is noticeably narrower and shorter than the torso (at most 65% of its width).
    const headGroundW = ZB_HEAD_LAYER.width * mod.BOSS_GORE_LIMB_SCALE;
    const headGroundH = ZB_HEAD_LAYER.height * mod.BOSS_GORE_LIMB_SCALE;
    assert.ok(
        headGroundW < ZB_TORSO_LAYER.width * ZB_TORSO_LAYER.scale * 0.65,
        `ширина головы на земле ${headGroundW} < 65% ширины торса (${ZB_TORSO_LAYER.width})`
    );
    assert.ok(
        headGroundH < ZB_TORSO_LAYER.width * ZB_TORSO_LAYER.scale * 0.65,
        `высота головы на земле ${headGroundH} < 65% ширины торса (${ZB_TORSO_LAYER.width})`
    );
});

test('spawnBossBurst: 3 части летят и лежат на своих лужах на bossGorePart 28 с с синхронным затуханием; струи разлетаются наружу', () => {
    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene);
    const t0 = 100_000;
    const x = 3000;
    const y = 4000;
    const angle = 0.5;
    const specs = mod.computeBossDeathLimbs(x, y, angle);

    fx.spawnBossBurst(x, y, t0, angle);
    fx.update(t0, []);

    const limbImgs = images.filter((i) => i.name === 'bossGoreLimb');
    const poolImgs = images.filter((i) => i.name === 'bossGoreLimbPool');
    assert.equal(limbImgs.length, 3);
    assert.equal(poolImgs.length, 3, 'у каждой части есть отдельная собственная лужа');
    assert.deepEqual(
        limbImgs.map((i) => i.texture).toSorted(),
        ['zombie-boss-arm-l', 'zombie-boss-arm-u', 'zombie-boss-head'],
        'части ставятся setTexture по своим ключам текстур, а не в атлас level1'
    );
    assert.ok(
        limbImgs.every((i) => i.visible && i.depth === DEPTHS.fxDebris),
        'в полёте части на DEPTHS.fxDebris'
    );
    assert.ok(poolImgs.every((i) => i.depth === DEPTHS.bloodPool && i.depth < DEPTHS.bossGorePart));

    const findLimbFor = (textureKey: string): MockImage => {
        const found = limbImgs.find((i) => i.texture === textureKey);
        assert.ok(found, `Image части ${textureKey} существует`);
        return found;
    };

    fx.update(t0 + 150, []);
    const posAt150 = limbImgs.map((i) => ({ x: i.x, y: i.y }));
    fx.update(t0 + 300, []);
    limbImgs.forEach((img, idx) => {
        assert.ok(
            Math.hypot(img.x - posAt150[idx].x, img.y - posAt150[idx].y) > 1,
            `часть #${idx} движется в полёте (разные позиции на 150 и 300 мс)`
        );
    });

    // Sprays actually travel outward from the center in different directions using blood_pierce_* frames.
    const sprays = images.filter((i) => i.name === 'bossBloodSpray');
    assert.equal(sprays.length, mod.BOSS_BLOOD_SPRAY_COUNT);
    fx.update(t0 + 250, []);
    assert.ok(
        sprays.every((s) => Math.hypot(s.x - x, s.y - y) > 20),
        'все 24 струи взрыва сместились наружу от центра (> 20 px)'
    );

    // After landing: parts are at their positions on bossGorePart, with their pools directly underneath and wider than the parts.
    fx.update(t0 + 1200, []);
    for (const spec of specs) {
        const limbImg = findLimbFor(spec.textureKey);
        assert.ok(limbImg.visible && limbImg.active);
        assert.equal(limbImg.depth, DEPTHS.bossGorePart);
        assert.ok(Math.hypot(limbImg.x - spec.landX, limbImg.y - spec.landY) < 1e-9, 'часть лежит ровно в landX/landY');
        assert.ok(Math.abs(limbImg.rotation - spec.landRot) < 1e-9);
        assert.ok(Math.abs(limbImg.scaleX - spec.groundScale) < 1e-9);

        const poolImg = poolImgs.find((p) => Math.hypot(p.x - spec.landX, p.y - spec.landY) < 1e-6);
        assert.ok(poolImg, 'собственная лужа части стоит в точке её посадки');
        assert.ok(poolImg.visible && poolImg.alpha > 0.9, `лужа видна с alpha=${poolImg.alpha}`);
        assert.ok(poolImg.depth < limbImg.depth, 'глубина лужи строго ниже глубины части');
        assert.ok(Math.abs(poolImg.displayWidth - spec.poolWidth) < 1e-6);
        const minPoolW = spec.part === 'head' ? 140 : mod.BOSS_GORE_LIMB_SCALE * ZB_ARM_UPPER_LAYER.width;
        assert.ok(
            poolImg.displayWidth >= minPoolW,
            `ширина лужи ${poolImg.displayWidth} покрывает часть (≥ ${minPoolW})`
        );
        assert.ok(
            poolImg.displayWidth >= limbImg.displayWidth - 1e-6,
            `отрисованная лужа (${poolImg.displayWidth.toFixed(1)}) покрывает отрисованную ширину части (${limbImg.displayWidth.toFixed(1)})`
        );
    }

    // At 25 s the 18 general pools have faded (18 s TTL), but each part still lies on its OWN pool (28 s TTL)!
    fx.update(t0 + 25_000, []);
    for (const spec of specs) {
        const limbImg = findLimbFor(spec.textureKey);
        const poolImg = poolImgs.find((p) => Math.abs(p.x - spec.landX) < 1e-6 && Math.abs(p.y - spec.landY) < 1e-6);
        assert.ok(limbImg.visible && limbImg.alpha > 0.9, 'часть на 25 с всё ещё видна');
        assert.ok(
            poolImg && poolImg.visible && poolImg.alpha > 0.8,
            'её собственная лужа на 25 с тоже видна (alpha > 0.8)'
        );
    }

    // At 26 s (2 s remaining of a 3 s fade → factor ≈ 0.67), both layers fade synchronously with the same factor.
    fx.update(t0 + 26_000, []);
    const expectedFade = (mod.BOSS_GORE_LIMB_TTL_MS - 26_000) / mod.BOSS_GORE_LIMB_FADE_MS;
    for (const spec of specs) {
        const limbImg = findLimbFor(spec.textureKey);
        const poolImg = poolImgs.find((p) => Math.abs(p.x - spec.landX) < 1e-6 && Math.abs(p.y - spec.landY) < 1e-6);
        assert.ok(poolImg);
        assert.ok(Math.abs(limbImg.alpha - expectedFade) < 1e-9, 'img.alpha равен общему fade');
        assert.ok(
            Math.abs(poolImg.alpha / mod.BOSS_BLOOD_POOL_ALPHA - limbImg.alpha) < 1e-9,
            'poolImg.alpha пропорционален img.alpha с тем же fade'
        );
    }

    // After the 28 s TTL both pairs are hidden and inactive.
    fx.update(t0 + mod.BOSS_GORE_LIMB_TTL_MS + 100, []);
    assert.ok(limbImgs.every((i) => !i.visible && !i.active));
    assert.ok(poolImgs.every((p) => !p.visible && !p.active));

    // destroy() idempotently destroys all created Images; nothing is created afterward.
    fx.destroy();
    fx.destroy();
    assert.ok(
        images.every((i) => i.destroyCount === 1),
        'все Image частей, луж, струй и капель уничтожены ровно 1 раз'
    );
    const countAfterDestroy = images.length;
    fx.spawnBossBurst(x, y, t0 + 30_000, 0);
    fx.update(t0 + 30_100, []);
    assert.equal(images.length, countAfterDestroy);
    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'без setTint на всём жизненном цикле'
    );
});

function boxCollider(id: string, x: number, y: number, halfSize: number, angle: number): ColliderShape {
    return { id, kind: 'box', x, y, halfW: halfSize, halfH: halfSize, angle, r: 0 };
}

// Signed clearance from a circle of radius r to an OBB: < 0 intersects, >= 0 is outside (as in the review).
function circleObbClearance(px: number, py: number, radius: number, s: ColliderShape): number {
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const dx = px - s.x;
    const dy = py - s.y;
    const lx = dx * c + dy * sn;
    const ly = -dx * sn + dy * c;
    const qx = Math.max(-s.halfW, Math.min(s.halfW, lx));
    const qy = Math.max(-s.halfH, Math.min(s.halfH, ly));
    if (qx !== lx || qy !== ly) return Math.hypot(lx - qx, ly - qy) - radius;
    return -Math.min(s.halfW - Math.abs(lx), s.halfH - Math.abs(ly)) - radius;
}

test('P2-1 clampBossDeathLimbsToGround: части не падают в стены периметра и OBB укрытия, не липнут друг к другу и не мутируют вход', () => {
    for (const angle of [0, Math.PI]) {
        const raw = mod.computeBossDeathLimbs(230, 3072, angle);
        const snapshot = JSON.stringify(raw);
        // Boss near the left wall (WALL_THICKNESS = 128, center x = 230): without protection at least one part lands in the wall.
        assert.ok(
            raw.some((l) => l.landX < WALL_THICKNESS + 36),
            `исходная раскладка angle=${angle} действительно направляет часть в зону стены (landX=${raw.map((l) => l.landX.toFixed(1))})`
        );
        const clamped = mod.clampBossDeathLimbsToGround(raw, [], WORLD_SIZE);
        assert.equal(JSON.stringify(raw), snapshot, 'входной массив и спеки не мутируются');
        assert.notEqual(clamped, raw);
        for (let i = 0; i < clamped.length; i++) {
            assert.notEqual(clamped[i], raw[i], 'каждый элемент — копия');
            assert.equal(clamped[i].startX, raw[i].startX, 'startX неизменен');
            assert.equal(clamped[i].startY, raw[i].startY, 'startY неизменен');
            assert.equal(clamped[i].landRot, raw[i].landRot, 'landRot неизменен');
            assert.ok(
                clamped[i].landX >= WALL_THICKNESS + mod.LIMB_LAND_RADIUS_PX - 1e-6,
                `landX=${clamped[i].landX.toFixed(2)} внутри игрового контура ≥ ${WALL_THICKNESS + mod.LIMB_LAND_RADIUS_PX}`
            );
            assert.ok(
                clamped[i].landY >= WALL_THICKNESS + mod.LIMB_LAND_RADIUS_PX - 1e-6 &&
                    clamped[i].landY <= WORLD_SIZE - WALL_THICKNESS - mod.LIMB_LAND_RADIUS_PX + 1e-6
            );
        }
        const pair = pairwiseDistances(clamped);
        assert.ok(
            pair.every((d) => d > 60),
            `части не слиплись у стены: попарные дистанции ${pair.map((d) => d.toFixed(1))}`
        );
    }

    // In open space without colliders and away from walls, landing points do not change at all.
    const openRaw = mod.computeBossDeathLimbs(2000, 3000, 0.7);
    const openClamped = mod.clampBossDeathLimbsToGround(openRaw, [], WORLD_SIZE);
    assert.deepEqual(
        openClamped.map((l) => [l.landX, l.landY]),
        openRaw.map((l) => [l.landX, l.landY]),
        'на открытой земле посадка остаётся прежней'
    );

    // Real OBB cover directly under the original landing points of two parts.
    const rawObb = mod.computeBossDeathLimbs(3000, 3072, 0.3);
    const colliders: ColliderShape[] = [
        boxCollider('bunker-test', rawObb[0].landX, rawObb[0].landY, BUNKER_SIZE / 2, 0.37),
        boxCollider('thinWall-test', rawObb[1].landX, rawObb[1].landY, THIN_WALL_SEGMENT_SIZE / 2, 0.41)
    ];
    assert.ok(circleObbClearance(rawObb[0].landX, rawObb[0].landY, mod.LIMB_LAND_RADIUS_PX, colliders[0]) < 0);
    assert.ok(circleObbClearance(rawObb[1].landX, rawObb[1].landY, mod.LIMB_LAND_RADIUS_PX, colliders[1]) < 0);

    const clampedObb = mod.clampBossDeathLimbsToGround(rawObb, colliders, WORLD_SIZE);
    for (const l of clampedObb) {
        for (const c of colliders) {
            const clr = circleObbClearance(l.landX, l.landY, mod.LIMB_LAND_RADIUS_PX, c);
            assert.ok(clr >= -1e-4, `часть ${l.part} вне коллайдера ${c.id} (clearance=${clr.toFixed(4)})`);
        }
    }
    assert.ok(
        pairwiseDistances(clampedObb).every((d) => d > 60),
        'части у укрытий разнесены > 60 px'
    );
});

test('P2-1 spawnBossBurst(x, y, now, angle, colliders): части летят и 28 с лежат на открытой земле вместе со своими лужами', () => {
    const bx = 230;
    const by = 3072;
    const angle = 0;
    const t0 = 500_000;
    const raw = mod.computeBossDeathLimbs(bx, by, angle);
    // Bunker at the right arm’s original landing point (it flies right from the left wall), plus the left arena wall for the others.
    const colliders: ColliderShape[] = [
        boxCollider('bunker-ground-test', raw[2].landX, raw[2].landY, BUNKER_SIZE / 2, 0.2)
    ];
    const expected = mod.clampBossDeathLimbsToGround(raw, colliders, WORLD_SIZE);
    assert.ok(
        raw[2].landX !== expected[2].landX || raw[2].landY !== expected[2].landY,
        'исходная точка правой руки реально сдвинута за пределы бункера'
    );

    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene);
    fx.spawnBossBurst(bx, by, t0, angle, colliders);

    for (const ageMs of [1200, 5000, 15_000, 25_000]) {
        fx.update(t0 + ageMs, []);
        for (const spec of expected) {
            const limb = images.find((i) => i.name === 'bossGoreLimb' && i.texture === spec.textureKey);
            assert.ok(limb, `Image части ${spec.part} существует`);
            assert.ok(limb.visible && limb.active, `${spec.part} видна на ${ageMs} мс`);
            assert.equal(limb.depth, DEPTHS.bossGorePart);
            assert.ok(
                Math.hypot(limb.x - spec.landX, limb.y - spec.landY) < 1e-9,
                `${spec.part} лежит на скорректированной точке (landX, landY) на ${ageMs} мс`
            );
            assert.ok(
                limb.x >= WALL_THICKNESS + mod.LIMB_LAND_RADIUS_PX - 1e-4,
                `${spec.part} не под стеной периметра (x=${limb.x.toFixed(2)})`
            );
            for (const c of colliders) {
                assert.ok(
                    circleObbClearance(limb.x, limb.y, mod.LIMB_LAND_RADIUS_PX, c) >= -1e-4,
                    `${spec.part} не под коллайдером ${c.id}`
                );
            }

            const pool = images.find(
                (i) => i.name === 'bossGoreLimbPool' && Math.hypot(i.x - spec.landX, i.y - spec.landY) < 1e-6
            );
            assert.ok(pool, `собственная лужа ${spec.part} стоит в тех же скорректированных координатах`);
            assert.ok(pool.visible && pool.alpha > 0.9 && pool.depth < limb.depth, 'лужа видна под частью');
        }
    }

    fx.update(t0 + mod.BOSS_GORE_LIMB_TTL_MS + 50, []);
    assert.ok(
        images.filter((i) => i.name === 'bossGoreLimb').every((i) => !i.visible && !i.active),
        'после 28 с скрыты'
    );
    fx.destroy();
});

test('DEPTHS.bossGorePart: на земле выше луж и трупов зомби, ниже стен периметра, ящиков и живых тел', () => {
    assert.equal(DEPTHS.bossGorePart, 0.78);
    assert.ok(DEPTHS.bloodPool < DEPTHS.bossGorePart);
    assert.ok(DEPTHS.zombieCorpse < DEPTHS.bossGorePart);
    assert.ok(DEPTHS.bossGorePart < DEPTHS.perimeterWall);
    assert.ok(DEPTHS.bossGorePart < DEPTHS.worldObject);
    assert.ok(DEPTHS.bossGorePart < DEPTHS.heroAndProjectile);
});

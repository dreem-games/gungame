import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type Phaser from 'phaser';

import { checkZombieVariantTextures } from '../../../scripts/pack_zombie_variants_textures.mjs';
import {
    INTERP_DELAY_MS,
    WALL_THICKNESS,
    WORLD_SIZE,
    ZOMBIE_CORPSE_SCALE,
    ZOMBIE_RADIUS
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    colliderFromState,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    resolveCircle,
    type ColliderShape,
    type Point
} from '../../../shared/geometry.ts';
import { RemoteInterpolator } from '../../../shared/interpolator.ts';
import type { GameEvent, PlayerState } from '../../../shared/protocol.ts';
import type * as BipedGaitModule from '../../../src/view/bipedGait.ts';
import { DEPTHS } from '../../../src/view/depths.ts';
import type * as ZombieAnimModule from '../../../src/view/zombieAnim.ts';
import type * as ZombieVariantsModule from '../../../src/view/zombieVariants.ts';
import type { ZombieView, ZombieViewDeps } from '../../../src/view/zombieView.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const variants = await loadSrcModule<typeof ZombieVariantsModule>('src/view/zombieVariants.ts');
const animMod = await loadSrcModule<typeof ZombieAnimModule>('src/view/zombieAnim.ts');
const { ZombieView: ZombieViewClass } =
    await loadSrcModule<typeof import('../../../src/view/zombieView.ts')>('src/view/zombieView.ts');
const { GameScene: GameSceneClass } =
    await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
const biped = await loadSrcModule<typeof BipedGaitModule>('src/view/bipedGait.ts');

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));

// ---------- Minimal Image/ZombieView mock ----------

interface MockImage {
    texture: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    displayWidth: number;
    displayHeight: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    visible: boolean;
    flipY: boolean;
    flipX: boolean;
    depth: number;
    name: string;
    destroyed: boolean;
    destroyCalls: number;
    setOrigin(x: number, y: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setScale(s: number): MockImage;
    setTexture(key: string): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setFlipY(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    destroy(): void;
}

function makeImage(texture: string): MockImage {
    const img: MockImage = {
        texture,
        x: 0,
        y: 0,
        rotation: 0,
        originX: 0.5,
        originY: 0.5,
        displayWidth: 0,
        displayHeight: 0,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        visible: true,
        flipY: false,
        flipX: false,
        depth: 0,
        name: '',
        destroyed: false,
        destroyCalls: 0,
        setOrigin(x, y) {
            img.originX = x;
            img.originY = y;
            return img;
        },
        setDisplaySize(w, h) {
            img.displayWidth = w;
            img.displayHeight = h;
            return img;
        },
        setScale(s) {
            img.scaleX = s;
            img.scaleY = s;
            return img;
        },
        setTexture(key) {
            img.texture = key;
            return img;
        },
        setPosition(x, y) {
            img.x = x;
            img.y = y;
            return img;
        },
        setRotation(r) {
            img.rotation = r;
            return img;
        },
        setAlpha(a) {
            img.alpha = a;
            return img;
        },
        setVisible(v) {
            img.visible = v;
            return img;
        },
        setFlipY(v) {
            img.flipY = v;
            return img;
        },
        setDepth(d) {
            img.depth = d;
            return img;
        },
        setName(n) {
            img.name = n;
            return img;
        },
        destroy() {
            img.destroyed = true;
            img.destroyCalls += 1;
        }
    };
    return img;
}

function makeView(id: string, depsExtra: Partial<ZombieViewDeps> = {}) {
    const images: MockImage[] = [];
    const scene = {
        add: {
            image(_x: number, _y: number, texture: string) {
                const img = makeImage(texture);
                images.push(img);
                return img;
            }
        }
    };
    const blood: GameEvent[][] = [];
    const sounds: string[] = [];
    const view: ZombieView = new ZombieViewClass(scene as unknown as Phaser.Scene, id, {
        playSound: (key) => {
            sounds.push(key);
        },
        getHeroPos: () => ({ x: 3000, y: 3000 }),
        getSelfId: () => 'p1',
        getColliders: () => [],
        ...depsExtra,
        effects: {
            handleEvents(evs: readonly GameEvent[]) {
                blood.push(evs.map((e) => ({ ...e })));
            }
        } as unknown as ZombieViewDeps['effects']
    });
    return { view, images, blood, sounds };
}

function makePlayerState(id: string, x: number, y: number, teleportSeq: number, isDead = false): PlayerState {
    return { id, x, y, vx: 0, vy: 0, rotation: 0, hp: isDead ? 0 : 100, isDead, teleportSeq };
}

function footPixelOfImage(leg: MockImage): Point {
    return {
        x: leg.x + 66 * leg.scaleX * Math.cos(leg.rotation),
        y: leg.y + 66 * leg.scaleX * Math.sin(leg.rotation)
    };
}

// ---------- 1. Parity with manifest.json and --check ----------

test('zombieVariants: паритет всех спек/размеров/origin/scale с manifest.json строго ===, check и CLI --check при PATH=""', () => {
    const manifest = JSON.parse(
        fs.readFileSync(
            fileURLToPath(new URL('../../../tools/zombie-variants-src/manifest.json', import.meta.url)),
            'utf8'
        )
    ) as {
        corpseTargetLengthPx: number;
        canonicalPivots: Record<string, number[]>;
        specs: Array<Record<string, unknown> & { key: string }>;
    };
    assert.equal(manifest.corpseTargetLengthPx, variants.ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX);
    assert.equal(variants.ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX, 202.5);
    assert.equal(manifest.canonicalPivots.torso[0], 479.5);
    assert.equal(manifest.canonicalPivots.torso[1], 1023);

    const byKey = new Map(manifest.specs.map((s) => [s.key, s]));
    const livingSpecs = [
        variants.ZOMBIE_VARIANT_LIVING_PARTS.b.armU,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.b.armL,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.b.torso,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.b.head,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.cHelmet.armU,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.cHelmet.armL,
        variants.ZOMBIE_VARIANT_LIVING_PARTS.cHelmet.torso,
        variants.ZOMBIE_C_HEAD_SPECS.a,
        variants.ZOMBIE_C_HEAD_SPECS.b,
        variants.ZOMBIE_C_HEAD_SPECS.h
    ];
    assert.equal(livingSpecs.length, 10, '4 живых слоя b + 3 общих слоя c + 3 головы c = 10 спек вариантов b/c');
    for (const spec of livingSpecs) {
        const m = byKey.get(spec.textureKey);
        assert.ok(m, `манифест содержит ${spec.textureKey}`);
        assert.equal(spec.originX, m.originX, `${spec.textureKey} originX === manifest double`);
        assert.equal(spec.originY, m.originY, `${spec.textureKey} originY === manifest double`);
        assert.equal(spec.displayWidth, m.displayWidth, `${spec.textureKey} displayWidth ===`);
        assert.equal(spec.displayHeight, m.displayHeight, `${spec.textureKey} displayHeight ===`);
        assert.equal(spec.localX, m.localX, `${spec.textureKey} localX ===`);
        assert.equal(spec.localY, m.localY, `${spec.textureKey} localY ===`);
        assert.ok(spec.originX > 0 && spec.originX < 1 && spec.originY > 0 && spec.originY < 1);
    }
    // Separately check the corrected actual c-arm-l originY and corpse pose bodyWidthPx.
    const cArmL = byKey.get('zombie-c-arm-l');
    assert.equal(variants.ZOMBIE_VARIANT_LIVING_PARTS.cBare.armL.originY, 211 / 468);
    assert.equal(variants.ZOMBIE_VARIANT_LIVING_PARTS.cBare.armL.originY, cArmL?.originY);
    assert.deepEqual(
        variants.ZOMBIE_VARIANT_LIVING_PARTS.a,
        animMod.ZOMBIE_PART_LAYOUT,
        'вариант a переиспользует ZOMBIE_PART_LAYOUT как есть'
    );

    for (const [key, bodyWidthPx] of Object.entries(variants.ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX)) {
        const m = byKey.get(key);
        assert.ok(m, `манифест содержит труп ${key}`);
        assert.equal(bodyWidthPx, m.bodyWidthPx, `${key} bodyWidthPx ===`);
        assert.equal(
            variants.ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / bodyWidthPx,
            m.corpseScale,
            `${key} corpseScale формулой ===`
        );
        assert.equal(m.originX, 0.5);
        assert.equal(m.originY, 0.5);
    }
    assert.equal(variants.ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX['zombie-b-corpse-1'], 471);
    assert.equal(variants.ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX['zombie-b-corpse-2'], 494);
    assert.equal(variants.ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX['zombie-c-corpse-1'], 494);
    assert.equal(variants.ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX['zombie-c-corpse-2'], 415);

    const legM = byKey.get('zombie-leg');
    assert.ok(legM);
    assert.equal(variants.ZOMBIE_LEG_SPEC.originX, legM.originX);
    assert.equal(variants.ZOMBIE_LEG_SPEC.originY, legM.originY);
    assert.equal(variants.ZOMBIE_LEG_SPEC.footLength, legM.footLength);
    assert.equal(variants.ZOMBIE_LEG_SPEC.width, legM.width);
    assert.equal(variants.ZOMBIE_LEG_SPEC.height, legM.height);
    const pivot = legM.pivot as number[];
    const footPoint = legM.footPoint as number[];
    assert.equal(pivot[0] / Number(legM.width), variants.ZOMBIE_LEG_SPEC.originX);
    assert.equal(footPoint[0] - pivot[0], variants.ZOMBIE_LEG_SPEC.footLength, 'точка (82,20) на 66 px от origin');

    const hatM = byKey.get('zombie-helmet');
    assert.ok(hatM);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.originX, hatM.originX);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.originY, hatM.originY);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.groundScale, hatM.groundScale);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.width, hatM.width);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.height, hatM.height);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.displayWidth, hatM.displayWidth);
    assert.equal(variants.ZOMBIE_HELMET_SPEC.displayHeight, hatM.displayHeight);

    // corpseScale for each actual computeZombieVariantCorpse result matches the manifest scale.
    for (let n = 1; n <= 16; n++) {
        for (let seq = 0; seq < 8; seq++) {
            const c = variants.computeZombieVariantCorpse(`zombie-${n}`, seq);
            if (c.textureKey === 'zombie-corpse-1' || c.textureKey === 'zombie-corpse-2') {
                assert.equal(c.scale, ZOMBIE_CORPSE_SCALE);
            } else {
                const m = byKey.get(c.textureKey);
                assert.ok(m);
                assert.equal(c.scale, m.corpseScale);
            }
        }
    }

    const check = checkZombieVariantTextures(rootDir);
    assert.equal(check.ok, true, check.errors.join('; '));
    const cli = spawnSync(process.execPath, ['scripts/pack_zombie_variants_textures.mjs', '--check'], {
        cwd: rootDir,
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(cli.status, 0, `CLI --check при PATH="" должен завершиться 0: ${cli.stderr || cli.stdout}`);
});

// ---------- 2. 56×8 variants, corpse poses and cBare heads ----------

test('zombieVariants: 56×8 детерминизм, распределение по слотам, смена варианта на +1 и позы на +4, обе головы cBare', () => {
    const ids = variants.ZOMBIE_VARIANT_IDS;
    assert.deepEqual([...ids], ['a', 'b', 'cBare', 'cHelmet']);
    const poseByVariant = new Map<string, Set<number>>(ids.map((v) => [v, new Set<number>()]));
    const cHeadTextures = new Set<string>();

    for (const seq of [0, 1, 2, 3, 4, 5, 6, 7]) {
        const counts: Record<string, number> = { a: 0, b: 0, cBare: 0, cHelmet: 0 };
        for (let n = 1; n <= 56; n++) {
            const id = `zombie-${n}`;
            const v = variants.pickZombieVariantId(id, seq);
            assert.equal(v, variants.pickZombieVariantId(id, seq), 'повторяемость выбора варианта');
            assert.ok(ids.includes(v));
            counts[v] += 1;

            const nextV = variants.pickZombieVariantId(id, seq + 1);
            assert.notEqual(nextV, v, `+1 seq меняет вариант слота ${id}`);
            const vPlus4 = variants.pickZombieVariantId(id, seq + 4);
            assert.equal(vPlus4, v, '+4 seq возвращает тот же вариант (цикл из 4 видов)');

            const corpse = variants.computeZombieVariantCorpse(id, seq);
            const corpsePlus4 = variants.computeZombieVariantCorpse(id, seq + 4);
            assert.deepEqual(corpse, variants.computeZombieVariantCorpse(id, seq));
            assert.ok(corpse.poseIndex === 0 || corpse.poseIndex === 1);
            const expectedCycle = Math.floor((n - 1 + seq) / 4);
            assert.equal(corpse.poseIndex, ((expectedCycle % 2) + 2) % 2, 'poseIndex = mod(cycle, 2)');
            assert.equal(corpsePlus4.poseIndex, 1 - corpse.poseIndex, 'на +4 меняется индекс позы трупа');
            // Within one cycle (starting at (n−1+seq)%4 === 0), 4 lives yield 4 distinct variants with one corpse pose.
            if ((n - 1 + seq) % 4 === 0) {
                const cycleVariants = [0, 1, 2, 3].map((k) => variants.pickZombieVariantId(id, seq + k));
                assert.equal(new Set(cycleVariants).size, 4, '4 соседние жизни цикла дают все 4 разных варианта');
                for (let k = 1; k < 4; k++) {
                    assert.equal(
                        variants.computeZombieVariantCorpse(id, seq + k).poseIndex,
                        corpse.poseIndex,
                        'в пределах цикла поза трупа одна, вариант меняется'
                    );
                }
            }
            poseByVariant.get(v)?.add(corpse.poseIndex);

            const legacy = animMod.computeZombieCorpsePose(id, seq);
            assert.equal(corpse.flipY, legacy.flipY);
            assert.equal(corpse.angleOffsetRad, legacy.angleOffsetRad);
            assert.equal(corpse.originX, 0.5);
            assert.equal(corpse.originY, 0.5);
            assert.ok(Math.abs(corpse.angleOffsetRad) <= 0.18 + 1e-12);

            if (v === 'a') {
                assert.equal(corpse.textureKey, `zombie-corpse-${corpse.poseIndex + 1}`);
                assert.equal(corpse.scale, ZOMBIE_CORPSE_SCALE);
            } else if (v === 'b') {
                assert.equal(corpse.textureKey, `zombie-b-corpse-${corpse.poseIndex + 1}`);
                const bw = corpse.poseIndex === 0 ? 471 : 494;
                assert.equal(corpse.scale, 202.5 / bw);
            } else {
                assert.equal(corpse.textureKey, `zombie-c-corpse-${corpse.poseIndex + 1}`);
                const bw = corpse.poseIndex === 0 ? 494 : 415;
                assert.equal(corpse.scale, 202.5 / bw);
            }

            const parts = variants.computeZombieVariantLivingParts(id, seq);
            if (v === 'a') assert.equal(parts.head.textureKey, 'zombie-head');
            else if (v === 'b') assert.equal(parts.head.textureKey, 'zombie-b-head');
            else if (v === 'cHelmet') assert.equal(parts.head.textureKey, 'zombie-c-head-h');
            else {
                const seqInt = seq;
                const cycle = Math.floor((n - 1 + seqInt) / 4);
                const expectedHead =
                    ((Math.floor(cycle / 2) % 2) + 2) % 2 === 0 ? 'zombie-c-head-a' : 'zombie-c-head-b';
                assert.equal(parts.head.textureKey, expectedHead);
                cHeadTextures.add(parts.head.textureKey);
            }
            // localX/localY pivots match across all variants (canonical pivots).
            assert.equal(parts.head.localX, -7.125);
            assert.equal(parts.torso.localX, -11.447);
        }
        assert.deepEqual(counts, { a: 14, b: 14, cBare: 14, cHelmet: 14 }, `при общем seq=${seq} ровно по 14 видов`);
    }

    for (const v of ids) {
        assert.deepEqual([...(poseByVariant.get(v) ?? [])].toSorted(), [0, 1], `вариант ${v} получает обе позы трупа`);
    }
    assert.deepEqual([...cHeadTextures].toSorted(), ['zombie-c-head-a', 'zombie-c-head-b'], 'у cBare обе головы');

    // Mixed seq and nonnumeric/zero suffixes: valid deterministic variant without requiring equal proportions.
    for (const id of ['zombie-7', 'zombie-abc', 'zombie-0', 'zombie-', 'other']) {
        for (const seq of [-5, -1, 0, 1, 2.7, Number.NaN]) {
            const v = variants.pickZombieVariantId(id, seq);
            assert.ok(ids.includes(v), `id=${id}, seq=${seq} → допустимый вариант ${v}`);
            assert.equal(v, variants.pickZombieVariantId(id, seq));
        }
    }
});

// ---------- 3. ZombieView lifecycle matrix and 56-record budget ----------

test('ZombieView матрица alive/dead (same/diff/decreasing seq), поздний обзор, net-switch сброс impact/таймеров и 56 записей', () => {
    // lastImpact and helmet timers do not survive a life change/decreased seq, even within 250 ms.
    {
        const { view, images } = makeView('zombie-1');
        const rAlive = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 }; // cHelmet
        view.update(rAlive, 1 / 60, 900);
        // Record an impact along +X (dir = (1, 0)) from the left edge.
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makePlayerState('zombie-1', 3000, 3000, 3)],
            1000
        );
        view.update(rAlive, 1 / 60, 1001);
        // Change seq 3 → 7 (also cHelmet!) 10 ms after impact: the life change must clear lastImpact.
        const rNext = { ...rAlive, teleportSeq: 7 };
        view.update({ ...rNext, hp: 0, isDead: true }, 1 / 60, 1010);
        assert.equal(view.helmet.visible, true);
        view.update({ ...rNext, hp: 0, isDead: true }, 1 / 60, 1010 + 800);
        // Expected land from the deterministic fallback angle for seq=7 (not impact angle 0):
        const fbAngle = variants.zombieHelmetFallbackAngle('zombie-1', 7, 0);
        const expectedSpec = variants.computeZombieHelmetSpec({
            start: { x: 3000, y: 3000 },
            center: { x: 3000, y: 3000 },
            dirAngle: fbAngle,
            startRot: 0,
            colliders: []
        });
        assert.ok(expectedSpec);
        assert.ok(Math.hypot(view.helmet.x - expectedSpec.land.x, view.helmet.y - expectedSpec.land.y) < 1e-6);
        assert.ok(
            Math.hypot(view.helmet.x - (3000 + 165), view.helmet.y - 3000) > 20,
            'посадка идёт по запасному углу жизни, а не по lastImpact (+X) старой жизни'
        );
        view.destroy();
        assert.ok(images.every((i) => i.destroyed));
    }

    // Actual world-source net change through GameScene (syncRemotePlayers → syncZombieViewsSource):
    // on netA the zombie accumulated lastImpact and a flying helmet; switching to netB destroys the old view,
    // and a new ZombieView for the same (id, teleportSeq) starts with clean lastImpact and timers for the dead zombie.
    {
        const sceneImages: MockImage[] = [];
        const gameSounds: string[] = [];
        const deadZombieState = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 };
        const aliveZombieState = { ...deadZombieState, hp: 100, isDead: false };
        const netAPlayers: Array<typeof deadZombieState> = [aliveZombieState];
        const netBPlayers: Array<typeof deadZombieState> = [deadZombieState];
        const makeNetSource = (playerId: string, playersRef: Array<typeof deadZombieState>) => ({
            playerId,
            self: { id: playerId, x: 2800, y: 3000 },
            isReady: () => true,
            getSnapshotAgeMs: () => 10,
            getNowMs: () => 10_000,
            objects: new Map(),
            getRemotePlayers: () => playersRef
        });
        const netA = makeNetSource('p1', netAPlayers);
        const netB = makeNetSource('p2', netBPlayers);

        const gs = Object.assign(Object.create(GameSceneClass.prototype), {
            network: netA,
            extraLocalSlots: [],
            localHero: { predictor: { visual: () => ({ x: 3000, y: 3000 }) } },
            effects: null,
            sound: { removeByKey() {}, play: () => true },
            playSfx: (key: string) => {
                gameSounds.push(key);
                return true;
            },
            add: {
                image: (_x: number, _y: number, texture: string) => {
                    const img = makeImage(texture);
                    sceneImages.push(img);
                    return img;
                }
            },
            zombieViews: new Map<string, ZombieView>(),
            zombieViewsNet: null,
            bossView: null,
            zombieBossView: null,
            remoteSprites: new Map(),
            prevMap: new Map(),
            colliders: [] as ColliderShape[]
        });
        const syncRemote = (
            GameSceneClass.prototype as unknown as {
                syncRemotePlayers(delta?: number, net?: unknown): unknown[];
            }
        ).syncRemotePlayers;
        type HelmetInternals = {
            lastImpact: unknown;
            helmetFlightEnabled: boolean;
            helmetLandedDone: boolean;
            helmetStartAtMs: number;
            helmetSearchBase: { dirAngle: number } | null;
        };
        const internals = (v: ZombieView): HelmetInternals => v as unknown as HelmetInternals;
        const viewImages = (v: ZombieView): MockImage[] =>
            [v.armU, v.armL, v.torso, v.head, v.corpse, v.legL, v.legR, v.helmet] as unknown as MockImage[];

        try {
            // netA: living zombie is visible, receives a fresh impact (+X), then dies in view; flight and timers are active.
            syncRemote.call(gs, 16, netA);
            const viewA = gs.zombieViews.get('zombie-1');
            assert.ok(viewA, 'на netA создан ZombieView для zombie-1');
            const nowA = performance.now();
            viewA.noteImpact(
                { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
                [makePlayerState('zombie-1', 3000, 3000, 3)],
                nowA
            );
            assert.notEqual(internals(viewA).lastImpact, null, 'на netA сохранён lastImpact');
            netAPlayers[0] = deadZombieState;
            syncRemote.call(gs, 16, netA);

            assert.equal(viewA.helmet.visible, true);
            assert.equal(viewA.helmet.depth, DEPTHS.fxDebris, 'на netA каска реально летит');
            assert.equal(internals(viewA).helmetFlightEnabled, true);
            assert.equal(internals(viewA).helmetLandedDone, false);
            assert.ok(internals(viewA).helmetStartAtMs > 0, 'таймер полёта старого источника идёт');
            assert.ok(
                Math.abs(internals(viewA).helmetSearchBase?.dirAngle ?? -1) < 1e-9,
                'на netA использован dir impact (+X)'
            );
            const screamsOnNetA = gameSounds.filter((k) => k === 'zombie_scream').length;
            assert.equal(screamsOnNetA, 1, 'на виденной смерти netA прозвучал один scream');

            // Switch world source to netB: GameScene destroys viewA and creates a new view for the same (id, teleportSeq).
            gs.network = netB;
            const tBeforeSwitch = performance.now();
            syncRemote.call(gs, 16, netB);
            const tAfterSwitch = performance.now();
            const viewB = gs.zombieViews.get('zombie-1');
            assert.ok(viewB && viewB !== viewA, 'на netB создан новый экземпляр ZombieView');
            assert.ok(
                viewImages(viewA).every((im) => im.destroyed && im.destroyCalls === 1),
                'все 8 Image старого view от netA уничтожены ровно по одному разу'
            );
            assert.equal(viewA.helmet.visible, true, 'старый view после destroy() не получает новых изменений');

            // A late impact from the old source to the already-destroyed view is ignored.
            viewA.noteImpact(
                { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
                [makePlayerState('zombie-1', 3000, 3000, 3)],
                performance.now()
            );
            viewA.update(deadZombieState, 1 / 60, performance.now());
            assert.equal(
                internals(viewA).lastImpact,
                null,
                'уничтоженный view от старого источника не принимает impact'
            );

            // New view from netB: old source lastImpact and timers are absent; flight has not started.
            assert.equal(internals(viewB).lastImpact, null, 'у нового view нет lastImpact прошлого источника');
            assert.equal(
                internals(viewB).helmetFlightEnabled,
                false,
                'helmetFlightEnabled сброшен (полёт не повторяется)'
            );
            assert.equal(internals(viewB).helmetLandedDone, true, 'каска сразу считается устоявшейся на земле');
            // Flight timer is inactive (helmetLandedDone=true with helmetFlightEnabled=false, so age is always final),
            // and helmetStartAtMs belongs to the fresh netB frame, not the old netA flight time.
            assert.ok(
                internals(viewB).helmetStartAtMs >= tBeforeSwitch && internals(viewB).helmetStartAtMs <= tAfterSwitch,
                'метка времени каски — от текущего кадра netB, старый таймер полёта не перенесён'
            );

            assert.equal(viewB.corpse.visible, true);
            assert.equal(viewB.helmet.visible, true);
            assert.equal(
                viewB.helmet.depth,
                DEPTHS.zombieHelmet,
                'мёртвый cHelmet сразу показывает каску на DEPTHS.zombieHelmet'
            );
            assert.equal(viewB.helmet.scaleX, 0.5);
            assert.equal(viewB.helmet.scaleY, 0.5);
            assert.equal(
                gameSounds.filter((k) => k === 'zombie_scream').length,
                screamsOnNetA,
                'на netB крик смерти не повторяется'
            );

            // Helmet rests at the new life fallback angle (2.6656 rad, left), not netA’s lastImpact +X.
            const fbAngle = variants.zombieHelmetFallbackAngle('zombie-1', 3, 0);
            const expectedNetB = variants.computeZombieHelmetSpec({
                start: { x: 3000, y: 3000 },
                center: { x: 3000, y: 3000 },
                dirAngle: fbAngle,
                startRot: 0,
                colliders: []
            });
            assert.ok(expectedNetB);
            assert.ok(Math.hypot(viewB.helmet.x - expectedNetB.land.x, viewB.helmet.y - expectedNetB.land.y) < 1e-6);
            assert.ok(viewB.helmet.x < 3000 - 100, 'каска от netB лежит не в стороне старого impact +X');

            // Later frames from the new source neither restart flight nor move the resting helmet.
            for (let i = 0; i < 5; i++) syncRemote.call(gs, 16, netB);
            assert.equal(viewB.helmet.x, expectedNetB.land.x);
            assert.equal(viewB.helmet.y, expectedNetB.land.y);
            assert.equal(viewB.helmet.depth, DEPTHS.zombieHelmet);

            viewB.destroy();
            assert.equal(sceneImages.length, 16, 'на два источника последовательно создано ровно 2 × 8 Image');
        } finally {
            for (const v of (gs.zombieViews as Map<string, ZombieView>).values()) v.destroy();
        }
    }

    // Systematic transition matrix for variants a/b/cBare/cHelmet.
    const cases: Array<[string, number]> = [
        ['a', 0], // zombie-1 seq=0 → a
        ['b', 1], // zombie-1 seq=1 → b
        ['cBare', 2], // zombie-1 seq=2 → cBare
        ['cHelmet', 3] // zombie-1 seq=3 → cHelmet
    ];
    for (const [variant, seq] of cases) {
        const { view, blood, sounds } = makeView('zombie-1');
        const base = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0.2, hp: 100, isDead: false, teleportSeq: seq };
        assert.equal(variants.pickZombieVariantId('zombie-1', seq), variant);

        // alive → alive
        view.update(base, 1 / 60, 1000);
        view.update({ ...base, x: 3010 }, 1 / 60, 1016);
        assert.equal(blood.length, 0);
        assert.equal(sounds.length, 0);

        // alive → dead (observed, same seq)
        view.update({ ...base, hp: 0, isDead: true }, 1 / 60, 1020);
        assert.equal(sounds.filter((s) => s === 'zombie_scream').length, 1);
        assert.equal(blood.length, 1);
        assert.equal(view.corpse.visible, true);
        assert.equal(view.helmet.visible, variant === 'cHelmet');

        // dead → dead with the same seq
        view.update({ ...base, hp: 0, isDead: true }, 1 / 60, 2000);
        assert.equal(sounds.filter((s) => s === 'zombie_scream').length, 1);
        assert.equal(blood.length, 1);

        // dead → alive with another seq → alive → dead (observed) → dead → alive same seq
        const nextLife = { ...base, teleportSeq: seq + 1, x: 3200, y: 3100, hp: 100, isDead: false };
        view.update(nextLife, 1 / 60, 3000);
        assert.equal(view.corpse.visible, false);
        assert.equal(view.helmet.visible, false);
        assert.equal(blood.length, 1, 'нет фантомной крови на респавне');
        assert.equal(sounds.filter((s) => s === 'zombie_scream').length, 1);

        view.update({ ...nextLife, hp: 0, isDead: true }, 1 / 60, 3100);
        assert.equal(sounds.filter((s) => s === 'zombie_scream').length, 2);
        assert.equal(blood.length, 2);
        // dead → alive same seq
        view.update({ ...nextLife, hp: 100, isDead: false }, 1 / 60, 3200);
        assert.equal(view.corpse.visible, false);
        assert.equal(view.helmet.visible, false);
        assert.equal(blood.length, 2);

        // dead → dead with decreased seq (new life by seq): no sound or blood
        view.update({ ...nextLife, hp: 0, isDead: true }, 1 / 60, 3300);
        const screamsBefore = sounds.filter((s) => s === 'zombie_scream').length;
        const bloodBefore = blood.length;
        view.update({ ...base, teleportSeq: 0, hp: 0, isDead: true }, 1 / 60, 3400);
        assert.equal(
            sounds.filter((s) => s === 'zombie_scream').length,
            screamsBefore,
            'уменьшение seq dead→dead без крика'
        );
        assert.equal(blood.length, bloodBefore, 'уменьшение seq dead→dead без крови');
        assert.equal(view.corpse.visible, true);
        view.destroy();
    }

    // Late view of each variant: immediately a corpse, helmet only for cHelmet and already resting (depth zombieHelmet), no scream/blood.
    for (const [variant, seq] of cases) {
        const { view, blood, sounds } = makeView('zombie-1');
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0.5, hp: 0, isDead: true, teleportSeq: seq },
            1 / 60,
            5000
        );
        assert.equal(sounds.length, 0, `поздний ${variant} без звука`);
        assert.equal(blood.length, 0, `поздний ${variant} без крови`);
        assert.equal(view.corpse.visible, true);
        assert.equal(view.helmet.visible, variant === 'cHelmet', `поздний ${variant} видимость каски`);
        if (variant === 'cHelmet') assert.equal(view.helmet.depth, DEPTHS.zombieHelmet, 'каска сразу на земле');
        view.destroy();
    }

    // 56 records: 448 Images created, 336 visible when all alive; dead zombies have 1 or 2 visible.
    const all: Array<ReturnType<typeof makeView>> = [];
    let createdTotal = 0;
    let aliveVisibleTotal = 0;
    for (let n = 1; n <= 56; n++) {
        const item = makeView(`zombie-${n}`);
        item.view.update(
            { id: `zombie-${n}`, x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
            1 / 60,
            1000
        );
        createdTotal += item.images.length;
        aliveVisibleTotal += item.images.filter((i) => i.visible).length;
        all.push(item);
    }
    assert.equal(createdTotal, 448, '56 слотов × 8 Image = 448 созданных');
    assert.equal(aliveVisibleTotal, 336, '56 живых × 6 видимых = 336 видимых');
    for (const item of all) item.view.destroy();
    assert.ok(
        all.every((item) => item.images.every((i) => i.destroyed && i.destroyCalls === 1)),
        'каждый Image уничтожен ровно 1 раз'
    );
});

// ---------- 4. Legs: table II.3, RemoteInterpolator, non-slip, rest and ZombieView ----------

function footOfLegPose(leg: { hipWorld: Point; angle: number; scale: number }, heading: number): Point {
    const rot = heading + leg.angle;
    return { x: leg.hipWorld.x + 66 * leg.scale * Math.cos(rot), y: leg.hipWorld.y + 66 * leg.scale * Math.sin(rot) };
}

function runBipedScenario(label: string, v: number, Hz: number, interpolator: boolean) {
    const st = biped.createBipedState();
    const poses: Array<ReturnType<typeof biped.stepBipedGait>> = [];
    let x = 0;
    let y = 0;
    let nextServerMs = 0;
    const interp = new RemoteInterpolator();

    for (let k = 0; k <= 6 * Hz; k++) {
        if (!interpolator) {
            if (k > 0) {
                let angle = 0;
                let speed = v;
                if (label === 'zig') angle = (Math.floor((2 * k) / Hz) % 2 === 0 ? 1 : -1) * ((50 * Math.PI) / 180);
                else if (label === 'rev') angle = Math.floor((2 * k) / Hz) % 2 === 0 ? 0 : Math.PI;
                else if (label === 'stop') speed = k < 3 * Hz ? v : 0;
                x += (speed / Hz) * Math.cos(angle);
                y += (speed / Hz) * Math.sin(angle);
            }
            poses.push(
                biped.stepBipedGait(
                    st,
                    { x, y, rotation: 0, teleportSeq: 1, dtSec: 1 / Hz },
                    variants.ZOMBIE_LEG_GAIT,
                    variants.ZOMBIE_LEG_TUNE
                )
            );
        } else {
            const renderServerMs = k * (1000 / Hz) - INTERP_DELAY_MS;
            const serverNowMs = k * (1000 / Hz);
            while (nextServerMs <= serverNowMs) {
                interp.push('z', nextServerMs, {
                    x: (v * nextServerMs) / 1000,
                    y: 0,
                    vx: v,
                    vy: 0,
                    rotation: 0,
                    hp: 100,
                    isDead: false,
                    teleportSeq: 1
                });
                nextServerMs += 1000 / 30;
            }
            const smp = interp.sample('z', renderServerMs);
            assert.ok(smp);
            poses.push(
                biped.stepBipedGait(
                    st,
                    { x: smp.x, y: smp.y, rotation: 0, teleportSeq: 1, dtSec: 1 / Hz },
                    variants.ZOMBIE_LEG_GAIT,
                    variants.ZOMBIE_LEG_TUNE
                )
            );
        }
    }
    return poses;
}

test('Zombie ноги top-down: ZOMBIE_LEG_DRAW_SCALE=0.62, fxOffset вперёд и постоянный scale спрайта 0.62', () => {
    assert.equal((variants as Record<string, unknown>).ZOMBIE_LEG_DRAW_SCALE, 0.62);
    assert.ok(variants.ZOMBIE_LEG_GAIT.fxOffset > 0, `fxOffset > 0, получено ${variants.ZOMBIE_LEG_GAIT.fxOffset}`);
    const { view, images } = makeView('zombie-1');
    try {
        let x = 3000;
        for (let k = 0; k < 120; k++) {
            if (k > 30) x += 315 / 60;
            view.update(
                { id: 'zombie-1', x, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
                1 / 60,
                1000 + k * (1000 / 60)
            );
            for (const leg of [images[5], images[6]]) {
                assert.ok(
                    leg.scaleX === 0.62 && leg.scaleY === 0.62,
                    `scale спрайта ноги постоянный 0.62, получено ${leg.scaleX}/${leg.scaleY}`
                );
            }
        }
    } finally {
        view.destroy();
    }
});

test('Zombie ноги top-down: toeDir вперёд в покое и ходе, центр берца (82,20) на footWorld без скольжения', () => {
    const { view, images } = makeView('zombie-1');
    try {
        const bipedSt = biped.createBipedState();
        const prevAnch = [false, false];
        const prevBootPx: Point[] = [
            { x: 0, y: 0 },
            { x: 0, y: 0 }
        ];
        let heldPairs = 0;
        for (let k = 0; k < 240; k++) {
            const moving = k >= 120;
            const x = 3000 + (moving ? ((k - 120) * 315) / 60 : 0);
            view.update(
                { id: 'zombie-1', x, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
                1 / 60,
                1000 + k * (1000 / 60)
            );
            const bp = biped.stepBipedGait(
                bipedSt,
                { x, y: 3000, rotation: 0, teleportSeq: 1, dtSec: 1 / 60 },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
            for (let i = 0; i < 2; i++) {
                const legImg = i === 0 ? images[5] : images[6];
                const toeDirDeg = (biped.angleDiffRad(0, legImg.rotation) * 180) / Math.PI;
                assert.ok(Math.abs(toeDirDeg) < 35, `k=${k} toeDir=${toeDirDeg.toFixed(1)}° должен быть вперёд (<35°)`);
                const bootPx = footPixelOfImage(legImg);
                assert.ok(
                    Math.hypot(bootPx.x - bp.legs[i].footWorld.x, bootPx.y - bp.legs[i].footWorld.y) < 1e-7,
                    `k=${k} нога ${i}: мировой центр берца (82,20) совпадает с footWorld`
                );
                if (bp.legs[i].anchored && prevAnch[i]) {
                    const slip = Math.hypot(bootPx.x - prevBootPx[i].x, bootPx.y - prevBootPx[i].y);
                    assert.ok(slip < 1e-7, `k=${k} нога ${i}: берец не скользит на опоре (${slip})`);
                    heldPairs++;
                }
                prevBootPx[i] = bootPx;
                prevAnch[i] = bp.legs[i].anchored;
            }
        }
        assert.ok(heldPairs > 20, `есть удержанные опоры (${heldPairs})`);
    } finally {
        view.destroy();
    }
});

test('Zombie ноги: прогоны II.3 и RemoteInterpolator (315/500/630), пиксель (82,20) non-slip <1e-7, scale, maxMove и пороги прямой 630', () => {
    assert.deepEqual(variants.ZOMBIE_LEG_GAIT, {
        strideHalf: 18,
        fxOffset: 50,
        fyStance: 12,
        footLength: 66,
        splayBoost: 2,
        liftScaleAmp: 0.03
    });
    assert.equal(variants.ZOMBIE_LEG_TUNE.hipX, -40);
    assert.equal(variants.ZOMBIE_LEG_TUNE.hipAbsY, 14);
    assert.equal(variants.ZOMBIE_LEG_TUNE.minScale, 0.45);
    assert.equal(variants.ZOMBIE_LEG_TUNE.maxScale, 1.3);
    assert.equal(variants.ZOMBIE_LEG_TUNE.headingTurnRate, 10);
    assert.equal(variants.ZOMBIE_LEG_TUNE.swingMaxStepSpeed, 2100);
    assert.equal(variants.ZOMBIE_LEG_TUNE.maxAnchorSpeed, Number.POSITIVE_INFINITY);
    assert.equal(variants.ZOMBIE_LEG_DRAW_SCALE, 0.62);

    const table: Array<[string, number]> = [
        ['straight', 315],
        ['straight', 630],
        ['rev', 630],
        ['stop', 630],
        ['zig', 500]
    ];
    for (const Hz of [60, 30, 20]) {
        const hzIdx = Hz === 60 ? 0 : Hz === 30 ? 1 : 2;
        for (const [mode, speed] of table) {
            const poses = runBipedScenario(mode, speed, Hz, false);
            let pairs = 0;
            let entered = 0;
            let forced = 0;
            let maxMove = 0;
            let worstSlip = 0;
            for (let k = 0; k < poses.length; k++) {
                const p = poses[k];
                if (p.forcedRelease) forced++;
                p.legs.forEach((leg, i) => {
                    assert.ok(
                        leg.scale >= variants.ZOMBIE_LEG_TUNE.minScale - 1e-9 &&
                            leg.scale <= variants.ZOMBIE_LEG_TUNE.maxScale + 1e-9,
                        `scale ${leg.scale} в [${variants.ZOMBIE_LEG_TUNE.minScale}, ${variants.ZOMBIE_LEG_TUNE.maxScale}]`
                    );
                    if (p.stanceEntered[i]) entered++;
                    const foot = footOfLegPose(leg, p.legHeading);
                    // Check pixel (82,20) from origin (16,20): matches footWorld within < 1e-9.
                    assert.ok(Math.hypot(foot.x - leg.footWorld.x, foot.y - leg.footWorld.y) < 1e-9);
                    if (k > 0) {
                        const prevLeg = poses[k - 1].legs[i];
                        const prevFoot = footOfLegPose(prevLeg, poses[k - 1].legHeading);
                        const move = Math.hypot(foot.x - prevFoot.x, foot.y - prevFoot.y);
                        maxMove = Math.max(maxMove, move);
                        if (leg.anchored && prevLeg.anchored) {
                            pairs++;
                            worstSlip = Math.max(worstSlip, move);
                        }
                    }
                });
            }
            assert.ok(maxMove <= 2100 / Hz + 1e-6, `${mode} ${speed} Hz=${Hz}: maxMove ${maxMove} <= 2100/Hz`);
            assert.ok(worstSlip < 1e-7, `${mode} ${speed} Hz=${Hz}: slip опоры ${worstSlip} < 1e-7`);
            assert.ok(pairs > 0, 'выборка удержанных пар непустая');
            assert.equal(forced, 0, `${mode} ${speed} Hz=${Hz}: ни одного forcedRelease`);

            if (mode === 'straight' && speed === 630) {
                assert.equal(entered, 105, `прямая 630 Hz=${Hz}: все 105 входов`);
                // Actual pairs 253 / 74 / 15 at 60/30/20 Hz; thresholds have margin.
                const minPairs = [245, 70, 13][hzIdx];
                assert.ok(pairs >= minPairs, `прямая 630 Hz=${Hz}: пар ${pairs} >= ${minPairs}`);
            }
        }

        // Also test 315/500/630 via RemoteInterpolator (30 Hz snapshots → render Hz).
        for (const speed of [315, 500, 630]) {
            const poses = runBipedScenario('straight', speed, Hz, true);
            let maxMove = 0;
            let worstSlip = 0;
            let pairs = 0;
            for (let k = 0; k < poses.length; k++) {
                poses[k].legs.forEach((leg, i) => {
                    assert.ok(
                        leg.scale >= variants.ZOMBIE_LEG_TUNE.minScale - 1e-9 &&
                            leg.scale <= variants.ZOMBIE_LEG_TUNE.maxScale + 1e-9
                    );
                    if (k > 0) {
                        const foot = footOfLegPose(leg, poses[k].legHeading);
                        const prev = footOfLegPose(poses[k - 1].legs[i], poses[k - 1].legHeading);
                        const mv = Math.hypot(foot.x - prev.x, foot.y - prev.y);
                        maxMove = Math.max(maxMove, mv);
                        if (leg.anchored && poses[k - 1].legs[i].anchored) {
                            pairs++;
                            worstSlip = Math.max(worstSlip, mv);
                        }
                    }
                });
            }
            assert.ok(maxMove <= 2100 / Hz + 1e-6, `interp ${speed} Hz=${Hz}: maxMove ${maxMove} <= 2100/Hz`);
            assert.ok(worstSlip < 1e-7, `interp ${speed} Hz=${Hz}: slip ${worstSlip} < 1e-7`);
            // Actual minima across speeds 315/500/630: 250 / 74 / 15 at 60/30/20 Hz; thresholds have margin.
            const minInterpPairs = [240, 70, 12][hzIdx];
            assert.ok(
                pairs >= minInterpPairs,
                `interp ${speed} Hz=${Hz}: удержанные пары ${pairs} >= ${minInterpPairs}`
            );
        }
    }

    // Pause mid-swing, rotate body in place (4π), then restart quickly: resting feet stay still and scale stays bounded.
    {
        const st = biped.createBipedState();
        let x = 0;
        const dt = 1 / 60;
        // Walk until leg 0 enters swing.
        let pose = biped.stepBipedGait(
            st,
            { x: 0, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt },
            variants.ZOMBIE_LEG_GAIT,
            variants.ZOMBIE_LEG_TUNE
        );
        for (let k = 1; k < 200 && pose.legs[0].inStance; k++) {
            x += 315 * dt;
            pose = biped.stepBipedGait(
                st,
                { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
        }
        assert.equal(pose.legs[0].inStance, false, 'поймали фазу маха ноги 0 для паузы посреди маха');
        // Pause 0.6 s: feet remain within reach.
        for (let k = 0; k < 36; k++) {
            pose = biped.stepBipedGait(
                st,
                { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
        }
        const restFeet = pose.legs.map((l) => ({ ...l.footWorld }));
        // Rotate 4π in place: phase/heading are frozen, feet do not move in world space.
        for (let k = 0; k < 120; k++) {
            pose = biped.stepBipedGait(
                st,
                { x, y: 0, rotation: (k / 30) * Math.PI * 2, teleportSeq: 1, dtSec: dt },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
            pose.legs.forEach((l, i) => {
                assert.ok(
                    Math.hypot(l.footWorld.x - restFeet[i].x, l.footWorld.y - restFeet[i].y) < 1e-7,
                    'стопы в покое неподвижны при вращении'
                );
            });
        }
        // Fast restart at 630 px/s: internal reach-scale in [0.45,1.3], foot movement bounded, no release on a straight path.
        for (let k = 0; k < 120; k++) {
            const prevX = x;
            x += 630 * dt;
            pose = biped.stepBipedGait(
                st,
                { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
            assert.ok(x > prevX);
            for (const l of pose.legs) {
                assert.ok(
                    l.scale >= variants.ZOMBIE_LEG_TUNE.minScale - 1e-9 &&
                        l.scale <= variants.ZOMBIE_LEG_TUNE.maxScale + 1e-9
                );
            }
            assert.equal(pose.forcedRelease, false);
        }
    }

    // Leg integration in ZombieView: actual shin pixel (82,20) sits on footWorld with non-slip stance, scale = 0.62.
    {
        const { view, images } = makeView('zombie-1'); // seq 1 → b
        const legImgs = [images[5], images[6]];
        const bipedSt = biped.createBipedState();
        const prevAnch = [false, false];
        let heldChecked = 0;
        let prevFeet: Point[] | null = null;
        let x = 3000;
        for (let k = 0; k < 180; k++) {
            if (k > 0) x += 315 / 60;
            view.update(
                { id: 'zombie-1', x, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
                1 / 60,
                1000 + k * (1000 / 60)
            );
            const bp = biped.stepBipedGait(
                bipedSt,
                { x, y: 3000, rotation: 0, teleportSeq: 1, dtSec: 1 / 60 },
                variants.ZOMBIE_LEG_GAIT,
                variants.ZOMBIE_LEG_TUNE
            );
            assert.equal(legImgs[0].visible, true);
            assert.equal(legImgs[1].visible, true);
            assert.equal(legImgs[0].texture, 'zombie-leg');
            assert.equal(legImgs[0].originX, 0.125);
            assert.equal(legImgs[0].originY, 0.5);
            const feet = legImgs.map(footPixelOfImage);
            for (let i = 0; i < 2; i++) {
                assert.equal(legImgs[i].scaleX, variants.ZOMBIE_LEG_DRAW_SCALE);
                assert.equal(legImgs[i].scaleY, variants.ZOMBIE_LEG_DRAW_SCALE);
                assert.ok(
                    Math.hypot(feet[i].x - bp.legs[i].footWorld.x, feet[i].y - bp.legs[i].footWorld.y) < 1e-7,
                    `k=${k} нога ${i}: пиксель (82,20) на мировом footWorld`
                );
                if (bp.legs[i].anchored && prevAnch[i]) {
                    assert.ok(
                        Math.hypot(feet[i].x - (prevFeet?.[i].x ?? 0), feet[i].y - (prevFeet?.[i].y ?? 0)) < 1e-7,
                        `k=${k} нога ${i}: берец не скользит на опоре`
                    );
                }
            }
            // A foot stationary between frames (< 1e-7) genuinely holds a world-space point.
            if (prevFeet) {
                for (let i = 0; i < 2; i++) {
                    const d = Math.hypot(feet[i].x - prevFeet[i].x, feet[i].y - prevFeet[i].y);
                    if (d < 1e-7) heldChecked++;
                }
            }
            prevFeet = feet;
            prevAnch[0] = bp.legs[0].anchored;
            prevAnch[1] = bp.legs[1].anchored;
        }
        assert.ok(heldChecked > 20, `у ZombieView есть настоящие удержанные опоры (${heldChecked})`);
        view.update({ id: 'zombie-1', x, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 1 }, 1 / 60, 4000);
        assert.equal(view.torso.visible, false);
        assert.equal(legImgs[0].visible, false, 'левая нога скрыта вместе с торсом');
        assert.equal(legImgs[1].visible, false, 'правая нога скрыта вместе с торсом');
        view.destroy();
    }
});

function makeCornerPocket(ringR: number, half: number, rotOff: number, cx = 1084, cy = 1084): ColliderShape[] {
    const out: ColliderShape[] = [makeBoxShape('box-main', 1000, 1000, 64, 64)];
    for (let k = 0; k < 6; k++) {
        const a = rotOff + (k * 2 * Math.PI) / 6;
        out.push(makeBoxShape(`ring-${k}`, cx + ringR * Math.cos(a), cy + ringR * Math.sin(a), half, half, a));
    }
    return out;
}

test('Каска единый предикат: computeZombieHelmetSpec возвращает только маршрут-проверенный spec или null (угол бокса, fallback и карманы)', () => {
    const box = makeBoxShape('corner-box', 1000, 1000, 64, 64);
    // Review point: Euclidean-clear, but inside the L∞ expansion of a zero-length segment.
    const reviewerPoint = { x: 1083.1, y: 1083.1 };
    assert.equal(variants.isZombieHelmetLandingClear(reviewerPoint, [box]), true, 'точка евклидово свободна');
    assert.equal(
        variants.isZombieHelmetRouteClear({ land: reviewerPoint, touch: reviewerPoint }, [box]),
        false,
        'нулевой сегмент при touch === land по единому предикату маршрута не чист'
    );
    const livelockLayout = makeCornerPocket(80, 50, 0);
    const livelockSpec = variants.computeZombieHelmetSpec({
        start: { x: 1084, y: 1084 },
        center: { x: 1084, y: 1084 },
        dirAngle: 0,
        colliders: livelockLayout
    });
    assert.ok(livelockSpec !== null, 'на раскладке старого лайвлока есть валидное проверенное место');
    assert.ok(
        variants.isZombieHelmetRouteClear(livelockSpec, livelockLayout),
        'возвращённый spec проходит единый маршрут-предикат'
    );

    // Sweep many corner layouts (4 corners of axis-aligned and rotated boxes plus bunker with crate), pockets, and fan angles.
    const baseShapes: ColliderShape[] = [
        makeBoxShape('b-axis', 1000, 1000, 64, 64),
        makeBoxShape('b-rot', 1000, 1000, 64, 64, 0.4),
        makeBoxShape('bunker-c', 1000, 1000, 64, 64, 0.7),
        makeBoxShape('b-extra', 1000, 1000, 48, 48, -0.3)
    ];
    let checks = 0;
    let nonNullCount = 0;
    let nullCount = 0;
    for (const base of baseShapes) {
        const shapes = base.id === 'b-extra' ? [baseShapes[0], base] : [base];
        const hw = 64;
        const corners: Array<[number, number]> = [
            [hw, hw],
            [-hw, -hw],
            [hw, -hw],
            [-hw, hw]
        ];
        for (const [qx, qy] of corners) {
            const wx = base.x + qx * Math.cos(base.angle) - qy * Math.sin(base.angle);
            const wy = base.y + qx * Math.sin(base.angle) + qy * Math.cos(base.angle);
            for (let dOff = -8; dOff <= 20; dOff += 8) {
                for (let sOff = -24; sOff <= 24; sOff += 12) {
                    const center = {
                        x: wx + (sOff + 26) * (qx > base.x ? 1 : -1),
                        y: wy + (26 - dOff) * (qy > base.y ? 1 : -1)
                    };
                    for (const ring of [null, { r: 80, half: 50 }]) {
                        const colliders = ring
                            ? makeCornerPocket(ring.r, ring.half, 0.2, center.x, center.y).map((s, i) =>
                                  i === 0 ? base : s
                              )
                            : shapes;
                        for (let deg = 0; deg < 360; deg += 45) {
                            const spec = variants.computeZombieHelmetSpec({
                                start: center,
                                center,
                                dirAngle: (deg * Math.PI) / 180,
                                colliders
                            });
                            checks++;
                            if (spec === null) {
                                nullCount++;
                                continue;
                            }
                            nonNullCount++;
                            assert.ok(
                                variants.isZombieHelmetRouteClear(spec, colliders, WORLD_SIZE) === true,
                                `spec обязан проходить isZombieHelmetRouteClear на тех же colliders (base=${base.id}, deg=${deg})`
                            );
                            assert.ok(Math.hypot(spec.land.x - center.x, spec.land.y - center.y) <= 210 + 1e-5);
                        }
                    }
                }
            }
        }
    }
    assert.ok(checks > 3000, `свип покрывает много раскладок (${checks})`);
    assert.ok(nonNullCount > 1000, `непустая выборка валидных spec (${nonNullCount})`);
    // Even a fully enclosed area yields valid null (“either a verified route or null”) without breaking the invariant.
    const sealed = makeBoxShape('sealed', 500, 500, 400, 400);
    const sealedSpec = variants.computeZombieHelmetSpec({
        start: { x: 500, y: 500 },
        center: { x: 500, y: 500 },
        dirAngle: 0,
        colliders: [sealed]
    });
    assert.equal(sealedSpec, null);
    assert.ok(nullCount >= 0, `null встречается в свипе только как честный отказ (${nullCount})`);
});

// ---------- 5. Helmet: directions, freshness, seq, fallback angle and C0 ----------

test('Каска: направление hit/pierce, свежесть 250 мс и seq, отсутствие/потеря связи impact, C0 стыки и финал без TTL', () => {
    const center = { x: 3000, y: 3000 };

    // Normal hit from the left: dir points exactly right (+1,0); in open space radius 165 follows dir exactly.
    const hitFromLeft = { x: 2970, y: 3000, surface: 'flesh' as const };
    const dirLeft = variants.computeZombieImpactDirection(hitFromLeft, center);
    assert.ok(dirLeft);
    assert.ok(Math.hypot(dirLeft.x - 1, dirLeft.y) < 1e-12);
    const specLeft = variants.computeZombieHelmetSpec({
        start: { x: 3000, y: 3000 },
        center,
        dirAngle: Math.atan2(dirLeft.y, dirLeft.x),
        startRot: 0.25,
        colliders: []
    });
    assert.ok(specLeft);
    assert.ok(
        Math.abs(Math.hypot(specLeft.land.x - center.x, specLeft.land.y - center.y) - 165) < 1e-6,
        'в свободном поле радиус 165'
    );
    assert.ok(Math.hypot(specLeft.land.x - (center.x + 165), specLeft.land.y - center.y) < 1e-6, 'строго по dir');
    assert.ok(
        Math.abs(Math.hypot(specLeft.touch.x - center.x, specLeft.touch.y - center.y) - 132) < 1e-6,
        'touch = center + 0.8*(land-center)'
    );

    // C0 position at 0, 480±1e-5, 760±1e-5 and constant final position at 30000 ms.
    const p0 = variants.computeZombieHelmetPose(specLeft, 0);
    assert.equal(p0.x, specLeft.start.x);
    assert.equal(p0.y, specLeft.start.y);
    assert.equal(p0.depth, DEPTHS.fxDebris);
    const p480m = variants.computeZombieHelmetPose(specLeft, 480 - 1e-5);
    const p480p = variants.computeZombieHelmetPose(specLeft, 480 + 1e-5);
    assert.ok(
        Math.hypot(p480m.x - p480p.x, p480m.y - p480p.y) < 1e-3,
        `C0 на 480 мс: ${Math.hypot(p480m.x - p480p.x, p480m.y - p480p.y)}`
    );
    const p760m = variants.computeZombieHelmetPose(specLeft, 760 - 1e-5);
    const p760p = variants.computeZombieHelmetPose(specLeft, 760 + 1e-5);
    assert.ok(
        Math.hypot(p760m.x - p760p.x, p760m.y - p760p.y) < 1e-3,
        `C0 на 760 мс: ${Math.hypot(p760m.x - p760p.x, p760m.y - p760p.y)}`
    );
    const finalPose = variants.computeZombieHelmetPose(specLeft, 760);
    assert.deepEqual(variants.computeZombieHelmetPose(specLeft, 30000), finalPose, 'конечная поза постоянна и без TTL');
    assert.deepEqual(variants.computeZombieHelmetPose(specLeft, 760 + 1e-5), finalPose);
    assert.equal(finalPose.x, specLeft.land.x);
    assert.equal(finalPose.y, specLeft.land.y);
    assert.equal(finalPose.scale, 0.5);
    assert.equal(finalPose.depth, DEPTHS.zombieHelmet);
    assert.equal(DEPTHS.zombieHelmet, 0.76);
    assert.equal(DEPTHS.fxDebris, 2.6);

    // pierce with explicit angle uses the flight angle, not the center − hit vector.
    const pierceEv = {
        type: 'impact' as const,
        id: 'zombie-1',
        x: 2950,
        y: 3050,
        surface: 'flesh' as const,
        pierce: true as const,
        angle: 1.1
    };
    const dirPierce = variants.computeZombieImpactDirection(pierceEv, center);
    assert.ok(dirPierce);
    assert.ok(Math.abs(dirPierce.x - Math.cos(1.1)) < 1e-12 && Math.abs(dirPierce.y - Math.sin(1.1)) < 1e-12);

    // Integration through ZombieView.noteImpact + update.
    // 1) Fresh normal hit (20 ms < 250 ms, same seq from msg.players): helmet flies along +X.
    {
        const { view } = makeView('zombie-1');
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            990
        );
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makePlayerState('zombie-1', 3000, 3000, 3)],
            1000
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1020
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1820
        );
        assert.ok(
            Math.hypot(view.helmet.x - 3165, view.helmet.y - 3000) < 1e-5,
            `hit слева отбрасывает каску вправо на 165: (${view.helmet.x}, ${view.helmet.y})`
        );
        view.destroy();
    }

    // 2) Fresh pierce with angle=1.1: helmet flies at angle 1.1.
    {
        const { view } = makeView('zombie-1');
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            990
        );
        view.noteImpact(pierceEv, [makePlayerState('zombie-1', 3000, 3000, 3)], 1000);
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1010
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1810
        );
        assert.ok(Math.abs(Math.atan2(view.helmet.y - 3000, view.helmet.x - 3000) - 1.1) < 1e-6);
        view.destroy();
    }

    // 3) Stale hit (251 ms > 250 ms) and seq mismatch are ignored; landing uses the fallback angle.
    for (const scenario of ['stale', 'seqMismatch'] as const) {
        const { view } = makeView('zombie-1');
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            990
        );
        const playersSeq = scenario === 'seqMismatch' ? 99 : 3;
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makePlayerState('zombie-1', 3000, 3000, playersSeq)],
            1000
        );
        const deathT = scenario === 'stale' ? 1251 : 1010;
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            deathT
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            deathT + 800
        );
        const fbAngle = variants.zombieHelmetFallbackAngle('zombie-1', 3, 0);
        const expected = variants.computeZombieHelmetSpec({
            start: { x: 3000, y: 3000 },
            center: { x: 3000, y: 3000 },
            dirAngle: fbAngle,
            startRot: view.helmet.rotation, // pose is compared by land coordinates
            colliders: []
        });
        assert.ok(expected);
        assert.ok(
            Math.hypot(view.helmet.x - expected.land.x, view.helmet.y - expected.land.y) < 1e-6,
            `${scenario}: каска использует запасной угол, а не hit`
        );
        view.destroy();
    }

    // 4) Life association without a msg.players entry uses the last pose of the same life.
    {
        const { view } = makeView('zombie-1');
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            990
        );
        view.update(
            { id: 'zombie-1', x: 3010, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            995
        );
        view.noteImpact({ type: 'impact', id: 'zombie-1', x: 2950, y: 3000, surface: 'flesh' }, [], 1000); // players without the zombie
        view.update(
            { id: 'zombie-1', x: 3010, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1010
        );
        view.update(
            { id: 'zombie-1', x: 3010, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1810
        );
        assert.ok(
            Math.hypot(view.helmet.x - (3010 + 165), view.helmet.y - 3000) < 1e-5,
            'последняя известная поза жизни дала dir (+1,0)'
        );
        view.destroy();
    }

    // 5) Cannot associate with a life (absent from msg.players and view has not seen zombie): impact is skipped.
    {
        const { view } = makeView('zombie-1');
        view.noteImpact({ type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' }, [], 1000);
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
            1 / 60,
            1005
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1010
        );
        view.update(
            { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
            1 / 60,
            1810
        );
        const fbAngle = variants.zombieHelmetFallbackAngle('zombie-1', 3, 0);
        const expected = variants.computeZombieHelmetSpec({
            start: { x: 3000, y: 3000 }, // start affects only flight, not land
            center: { x: 3000, y: 3000 },
            dirAngle: fbAngle,
            colliders: []
        });
        assert.ok(expected);
        assert.ok(
            Math.hypot(view.helmet.x - expected.land.x, view.helmet.y - expected.land.y) < 1e-6,
            'несвязанный impact проигнорирован'
        );
        view.destroy();
    }

    // 6) Missing impact (event dropped due to 12/tick limit): deterministic landing across two independent clients.
    {
        const a = makeView('zombie-1');
        const b = makeView('zombie-1');
        for (const v of [a.view, b.view]) {
            v.update(
                { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 },
                1 / 60,
                1000
            );
            v.update(
                { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
                1 / 60,
                1020
            );
            v.update(
                { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 0, isDead: true, teleportSeq: 3 },
                1 / 60,
                1820
            );
        }
        assert.equal(a.view.helmet.x, b.view.helmet.x);
        assert.equal(a.view.helmet.y, b.view.helmet.y);
        assert.equal(a.view.helmet.rotation, b.view.helmet.rotation);
        a.view.destroy();
        b.view.destroy();
    }
});

// ---------- 6. Helmet: obstacles, perimeter, moving barrel, enclosed area, lost id ----------

function hatOverlapAny(p: Point, shapes: readonly ColliderShape[]): boolean {
    const hat = makeCircleShape('hat', p.x, p.y, 27 - 1e-5);
    return shapes.some((s) => collidersOverlap(hat, s));
}

test('Каска: свободная посадка вне укрытий всех типов и у периметра (collidersOverlap + border), ящики (1079,1000), бочка, закрытая область и TTL', () => {
    // All cover types through colliderFromState (box, bunker, thinWall, weaponBench, barrel, oilTank).
    const obstacleStates = [
        { id: 'box-1', type: 'box', x: 3120, y: 3000, rotation: 0.3, radius: 64 },
        { id: 'bunker-1', type: 'bunker', x: 2880, y: 3000, rotation: 0.5, radius: 64 },
        { id: 'thinWall-1', type: 'thinWall', x: 3000, y: 3140, rotation: 0.2, radius: 16 },
        { id: 'bench-1', type: 'weaponBench', x: 3000, y: 2860, rotation: 0.4, radius: 96 },
        { id: 'barrel-1', type: 'barrel', x: 3100, y: 3120, rotation: 0, radius: 64 },
        { id: 'tank-1', type: 'oilTank', x: 2860, y: 2880, rotation: 0, radius: 110 }
    ];
    const colliders = obstacleStates.map((o) => colliderFromState(o)).filter((c): c is ColliderShape => c !== null);
    assert.equal(colliders.length, 6, 'все 6 типов укрытий дают ColliderShape');
    for (let deg = 0; deg < 360; deg += 15) {
        const center = { x: 3000, y: 3000 };
        const dirAngle = (deg * Math.PI) / 180;
        const spec = variants.computeZombieHelmetSpec({
            start: { x: 3000, y: 3000 },
            center,
            dirAngle,
            colliders
        });
        assert.ok(spec, `при препятствиях вокруг трупа найдено место для dir=${deg}°`);
        assert.ok(!hatOverlapAny(spec.land, colliders), `land не пересекается с укрытиями при dir=${deg}°`);
        const all = [...colliders, ...borderWallShapes()];
        assert.ok(!hatOverlapAny(spec.land, all), `land не пересекается ни с чем, включая border, при dir=${deg}°`);
        assert.ok(Math.hypot(spec.land.x - center.x, spec.land.y - center.y) <= 210 + 1e-6);
    }

    // Perimeter corners and cuts: actual traversable corpse centers (resolveCircle with zombie radius 28) along all 4 corners and walls.
    const border = borderWallShapes();
    const nearPerimeterPoints: Point[] = [];
    for (let d = 10; d <= 150; d += 35) {
        for (const [rx, ry] of [
            [WALL_THICKNESS + d, WALL_THICKNESS + d],
            [WORLD_SIZE - WALL_THICKNESS - d, WALL_THICKNESS + d],
            [WALL_THICKNESS + d, WORLD_SIZE - WALL_THICKNESS - d],
            [WORLD_SIZE - WALL_THICKNESS - d, WORLD_SIZE - WALL_THICKNESS - d],
            [WALL_THICKNESS + d, 3000],
            [WORLD_SIZE - WALL_THICKNESS - d, 3000],
            [3000, WALL_THICKNESS + d],
            [3000, WORLD_SIZE - WALL_THICKNESS - d]
        ]) {
            const c = resolveCircle(rx, ry, ZOMBIE_RADIUS, border, WORLD_SIZE);
            nearPerimeterPoints.push(c);
        }
    }
    for (const c of nearPerimeterPoints) {
        for (let deg = 0; deg < 360; deg += 60) {
            const spec = variants.computeZombieHelmetSpec({
                start: c,
                center: c,
                dirAngle: (deg * Math.PI) / 180,
                colliders: []
            });
            assert.ok(spec, `у периметра (${c.x.toFixed(1)},${c.y.toFixed(1)}) dir=${deg}° найдено место`);
            assert.ok(
                !hatOverlapAny(spec.land, border),
                `у периметра land не пересекает border/sрезы (${spec.land.x},${spec.land.y})`
            );
            assert.ok(
                variants.isZombieHelmetPointClear(
                    spec.land,
                    variants.zombieHelmetCheckShapes([], WORLD_SIZE),
                    WORLD_SIZE
                )
            );
        }
    }

    // Control case with two crates from the plan: (1000,1000) and (1158,1000), halfW=halfH=64.
    const b1 = makeBoxShape('box-a', 1000, 1000, 64, 64);
    const b2 = makeBoxShape('box-b', 1158, 1000, 64, 64);
    const twoBoxesAll = [b1, b2, ...borderWallShapes()];
    assert.equal(
        variants.isZombieHelmetPointClear({ x: 1079, y: 1000 }, twoBoxesAll, WORLD_SIZE),
        false,
        'точка (1079,1000) недопустима'
    );
    const twoSpec = variants.computeZombieHelmetSpec({
        start: { x: 1079, y: 1000 },
        center: { x: 1079, y: 1000 },
        dirAngle: 0,
        colliders: [b1, b2]
    });
    assert.ok(twoSpec, 'для двух ящиков найдено видимое место');
    assert.ok(Math.abs(twoSpec.land.x - 1195.672619) < 1e-4, `land.x ${twoSpec.land.x}`);
    assert.ok(Math.abs(twoSpec.land.y - 1116.672619) < 1e-4, `land.y ${twoSpec.land.y}`);
    assert.ok(variants.isZombieHelmetPointClear(twoSpec.touch, twoBoxesAll, WORLD_SIZE), 'touch также свободна');
    assert.ok(
        !hatOverlapAny(twoSpec.land, twoBoxesAll),
        'collidersOverlap круга 27−1e−5 по каждому s плюс border = false'
    );
    for (const s of twoBoxesAll) {
        assert.equal(collidersOverlap(makeCircleShape('hat', twoSpec.land.x, twoSpec.land.y, 27 - 1e-5), s), false);
    }

    // Moving barrel enters the landing point: helmet finds another clear point and rests without TTL; it hides when blocked and returns.
    {
        const collidersRef: { current: ColliderShape[] } = { current: [] };
        const { view } = makeView('zombie-1', { getColliders: () => collidersRef.current });
        const alive = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 };
        const dead = { ...alive, hp: 0, isDead: true };
        view.update(alive, 1 / 60, 1000);
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makePlayerState('zombie-1', 3000, 3000, 3)],
            1000
        );
        view.update(dead, 1 / 60, 1020);
        view.update(dead, 1 / 60, 1820); // landed at (3165, 3000)
        const land0 = { x: view.helmet.x, y: view.helmet.y };
        assert.equal(view.helmet.visible, true);
        assert.ok(Math.hypot(land0.x - 3165, land0.y - 3000) < 1e-5);

        const barrel = colliderFromState({
            id: 'barrel-dyn',
            type: 'barrel',
            x: land0.x,
            y: land0.y,
            rotation: 0,
            radius: 64
        });
        assert.ok(barrel);
        collidersRef.current = [barrel];
        view.update(dead, 1 / 60, 1900); // barrel covers land; before 760 ms? Already landed → immediately find a new point.
        assert.equal(view.helmet.visible, true, 'при наезде бочки каска переехала на другое свободное место');
        assert.equal(
            collidersOverlap(makeCircleShape('hat', view.helmet.x, view.helmet.y, 27 - 1e-5), barrel),
            false,
            'новая точка вне бочки'
        );
        const land1 = { x: view.helmet.x, y: view.helmet.y };
        view.update(dead, 1 / 60, 1900 + 120_000);
        assert.equal(view.helmet.visible, true, 'без TTL каска лежит сколь угодно долго');
        assert.equal(view.helmet.x, land1.x);
        assert.equal(view.helmet.y, land1.y);

        // Fully enclosed area (solid block covers the entire available fan): helmet hides instead of showing an unchecked landing.
        const sealed = makeBoxShape('sealed', land1.x, land1.y, 400, 400);
        collidersRef.current = [sealed];
        view.update(dead, 1 / 60, 122_100);
        assert.equal(view.helmet.visible, false, 'при полностью закрытой области каска скрыта');
        assert.equal(view.corpse.visible, true, 'сам труп продолжает лежать');
        // Opening the area makes the helmet reappear at a verified resting point.
        collidersRef.current = [];
        view.update(dead, 1 / 60, 122_200);
        assert.equal(view.helmet.visible, true, 'после открытия окружения каска появилась снова');
        assert.equal(view.helmet.depth, 0.76);

        // Lost id → destroy(): helmet and corpse disappear with ZombieView; repeated update/noteImpact calls are safe.
        const allImgs = [view.armU, view.armL, view.torso, view.head, view.corpse, view.legL, view.legR, view.helmet];
        view.destroy();
        assert.ok(allImgs.every((i) => (i as unknown as MockImage).destroyed));
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 0, y: 0, surface: 'flesh' },
            [makePlayerState('zombie-1', 0, 0, 3)],
            123_000
        );
        view.update(dead, 1 / 60, 123_100);
        assert.ok(allImgs.every((i) => (i as unknown as MockImage).destroyed));
        assert.equal((view.helmet as unknown as MockImage).destroyCalls, 1, 'helmet уничтожен ровно один раз');
    }
});

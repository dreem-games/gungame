import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { WEAPON_IDS } from '../../../shared/weapons.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const heroFrame = await loadSrcModule<typeof import('../../../src/player/heroFrame.ts')>('src/player/heroFrame.ts');
const rigMod = await loadSrcModule<typeof import('../../../src/player/rigAnim.ts')>('src/player/rigAnim.ts');
const bulletMod =
    await loadSrcModule<typeof import('../../../src/view/bulletUpTexture.ts')>('src/view/bulletUpTexture.ts');

type GradientStop = { offset: number; color: string };

class FakeGradient {
    readonly stops: GradientStop[] = [];
    addColorStop(offset: number, color: string): void {
        this.stops.push({ offset, color });
    }
}

function makeFakeContext() {
    const calls: string[] = [];
    const fillStyles: Array<string | FakeGradient> = [];
    const gradients: FakeGradient[] = [];
    let currentFill: string | FakeGradient = '#000000';
    const ctx = {
        get fillStyle() {
            return currentFill;
        },
        set fillStyle(v: string | FakeGradient) {
            currentFill = v;
        },
        lineCap: 'butt',
        lineJoin: 'miter',
        lineWidth: 1,
        strokeStyle: '#000000',
        globalAlpha: 1,
        calls,
        fillStyles,
        gradients,
        fillRect(x: number, y: number, w: number, h: number) {
            calls.push(`fillRect:${x},${y},${w},${h}`);
            fillStyles.push(currentFill);
        },
        createRadialGradient(..._args: number[]) {
            const g = new FakeGradient();
            gradients.push(g);
            calls.push('createRadialGradient');
            return g;
        },
        createLinearGradient(..._args: number[]) {
            const g = new FakeGradient();
            gradients.push(g);
            calls.push('createLinearGradient');
            return g;
        },
        beginPath() {
            calls.push('beginPath');
        },
        closePath() {
            calls.push('closePath');
        },
        moveTo(x: number, y: number) {
            calls.push(`moveTo:${x},${y}`);
        },
        lineTo(x: number, y: number) {
            calls.push(`lineTo:${x},${y}`);
        },
        arc(x: number, y: number, r: number) {
            calls.push(`arc:${x},${y},${r}`);
        },
        ellipse(x: number, y: number, rx: number, ry: number) {
            calls.push(`ellipse:${x},${y},${rx},${ry}`);
        },
        fill() {
            calls.push('fill');
            fillStyles.push(currentFill);
        }
    };
    return ctx;
}

type FakeCtx = ReturnType<typeof makeFakeContext>;

type FakeCanvasEntry = {
    width: number;
    height: number;
    ctx: FakeCtx;
    nativeCtx: CanvasRenderingContext2D;
    refreshCount: number;
};

function makeFakeTextureManager(returnNullOnCreate = false) {
    const entries = new Map<string, FakeCanvasEntry>();
    const createCalls: string[] = [];
    const tm: import('../../../src/view/bulletUpTexture.ts').TextureManagerLike = {
        exists(key: string): boolean {
            return entries.has(key);
        },
        createCanvas(key: string, width: number, height: number) {
            createCalls.push(key);
            if (returnNullOnCreate) return null;
            const ctx = makeFakeContext();
            const entry: FakeCanvasEntry = {
                width,
                height,
                ctx,
                nativeCtx: ctx as unknown as CanvasRenderingContext2D,
                refreshCount: 0
            };
            entries.set(key, entry);
            return {
                context: entry.nativeCtx,
                refresh() {
                    entry.refreshCount += 1;
                }
            };
        }
    };
    return { tm, entries, createCalls };
}

type MockLayer = {
    frame: { name: string };
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    scaleCalls: number;
    visible: boolean;
    x: number;
    y: number;
    rotation: number;
    frameCalls: string[];
    setFrame(key: string): MockLayer;
    setOrigin(x: number, y: number): MockLayer;
    setPosition(x: number, y: number): MockLayer;
    setRotation(r: number): MockLayer;
    setVisible(v: boolean): MockLayer;
    setScale(x: number, y: number): MockLayer;
};

function makeLayer(name: string): MockLayer {
    const s: MockLayer = {
        frame: { name },
        originX: 0.5,
        originY: 0.5,
        scaleX: 1,
        scaleY: 1,
        scaleCalls: 0,
        visible: true,
        x: 0,
        y: 0,
        rotation: 0,
        frameCalls: [],
        setFrame(key) {
            s.frameCalls.push(key);
            s.frame = { name: key };
            return s;
        },
        setOrigin(x, y) {
            s.originX = x;
            s.originY = y;
            return s;
        },
        setPosition(x, y) {
            s.x = x;
            s.y = y;
            return s;
        },
        setRotation(r) {
            s.rotation = r;
            return s;
        },
        setVisible(v) {
            s.visible = v;
            return s;
        },
        setScale(x, y) {
            s.scaleCalls += 1;
            s.scaleX = x;
            s.scaleY = y;
            return s;
        }
    };
    return s;
}

function makeRig() {
    return {
        base: makeLayer('hero'),
        weapon: makeLayer('weapon_rifle'),
        armU: makeLayer('hero_arm_u'),
        armB: makeLayer('hero_arm_b'),
        gloves: makeLayer('hero_gloves'),
        legL: makeLayer('leg'),
        legR: makeLayer('leg')
    };
}

test('weaponFrameKey: базовые 3 кадра без изменений, улучшенные weapon_*_up существуют в hero.json 212×152 рядом со старыми 27', () => {
    const baseMap: Record<WeaponId, string> = {
        rifle: 'weapon_rifle',
        assaultRifle: 'weapon_assaultRifle',
        shotgun: 'weapon_shotgun'
    };
    const upMap: Record<WeaponId, string> = {
        rifle: 'weapon_rifle_up',
        assaultRifle: 'weapon_assaultRifle_up',
        shotgun: 'weapon_shotgun_up'
    };

    for (const id of WEAPON_IDS) {
        assert.equal(heroFrame.weaponFrameKey(id), baseMap[id]);
        assert.equal(heroFrame.weaponFrameKey(id, false), baseMap[id]);
        assert.equal(heroFrame.weaponFrameKey(id, true), upMap[id]);
    }
    assert.equal(new Set(WEAPON_IDS.map((id) => heroFrame.weaponFrameKey(id, true))).size, 3);

    const json = JSON.parse(
        readFileSync(new URL('../../../public/assets/texture/hero.json', import.meta.url), 'utf8')
    ) as { frames: Record<string, { frame: { w: number; h: number } }> };
    assert.equal(Object.keys(json.frames).length, 30);
    for (const id of WEAPON_IDS) {
        const upFrame = json.frames[upMap[id]];
        assert.ok(upFrame, `кадр ${upMap[id]} есть в hero.json`);
        assert.equal(upFrame.frame.w, 212);
        assert.equal(upFrame.frame.h, 152);
        const baseFrame = json.frames[baseMap[id]];
        assert.ok(baseFrame, `старый кадр ${baseMap[id]} на месте`);
        assert.equal(baseFrame.frame.w, 212);
        assert.equal(baseFrame.frame.h, 152);
    }
});

test('applyRigPose с weaponUpgraded: true ставит кадр weapon_*_up без setScale и с прежним origin; false/undefined — базу', () => {
    const expectedUp: Record<WeaponId, string> = {
        rifle: 'weapon_rifle_up',
        assaultRifle: 'weapon_assaultRifle_up',
        shotgun: 'weapon_shotgun_up'
    };
    const expectedBase: Record<WeaponId, string> = {
        rifle: 'weapon_rifle',
        assaultRifle: 'weapon_assaultRifle',
        shotgun: 'weapon_shotgun'
    };
    for (const id of WEAPON_IDS) {
        const rigUp = makeRig();
        rigMod.applyRigPose(rigUp, { x: 100, y: 200, angle: 0.3, isDead: false, weaponId: id, weaponUpgraded: true });
        assert.equal(rigUp.weapon.frame.name, expectedUp[id]);
        assert.equal(rigUp.weapon.scaleCalls, 0, 'applyRigPose не вызывает setScale');
        assert.equal(rigUp.weapon.scaleX, 1);
        assert.equal(rigUp.weapon.scaleY, 1);
        assert.equal(rigUp.weapon.originX, heroFrame.HERO_ORIGIN.x);
        assert.equal(rigUp.weapon.originY, heroFrame.HERO_ORIGIN.y);

        for (const flag of [false, undefined] as const) {
            const rigBase = makeRig();
            rigBase.weapon.setFrame(heroFrame.weaponFrameKey(id, true));
            rigMod.applyRigPose(rigBase, {
                x: 100,
                y: 200,
                angle: 0.3,
                isDead: false,
                weaponId: id,
                weaponUpgraded: flag
            });
            assert.equal(rigBase.weapon.frame.name, expectedBase[id], `weaponUpgraded=${flag} → базовый кадр`);
            assert.equal(rigBase.weapon.scaleCalls, 0);
        }
    }
});

test('upgradedBulletTextureKey: cyan-текстуры только для пуль rifle+ и ПП+, дробовик+ и база → null', () => {
    const { upgradedBulletTextureKey } = bulletMod;
    assert.equal(
        upgradedBulletTextureKey({ type: 'projectile', upgraded: true, weaponId: 'rifle' }),
        'bullet-up-rifle'
    );
    assert.equal(
        upgradedBulletTextureKey({ type: 'projectile', upgraded: true, weaponId: 'assaultRifle' }),
        'bullet-up-smg'
    );
    assert.equal(upgradedBulletTextureKey({ type: 'projectile', upgraded: true, weaponId: 'shotgun' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'projectile', upgraded: false, weaponId: 'rifle' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'projectile', weaponId: 'rifle' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'projectile' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'projectile', weaponId: 'shotgun' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'box', upgraded: true, weaponId: 'rifle' }), null);
    assert.equal(upgradedBulletTextureKey({ type: 'grenade', upgraded: true, weaponId: 'assaultRifle' }), null);
});

test('ensureUpgradedBulletTextures: создаёт 72×18 и 48×14 один раз, рисует циановое тело и белое ядро, refresh по 1 разу', () => {
    const { tm, entries, createCalls } = makeFakeTextureManager();
    bulletMod.ensureUpgradedBulletTextures(tm);

    assert.equal(createCalls.length, 2);
    assert.deepEqual(createCalls.toSorted(), ['bullet-up-rifle', 'bullet-up-smg']);

    const rifle = entries.get('bullet-up-rifle');
    const smg = entries.get('bullet-up-smg');
    assert.ok(rifle && smg);
    assert.deepEqual([rifle.width, rifle.height], [72, 18]);
    assert.deepEqual([smg.width, smg.height], [48, 14]);
    assert.equal(rifle.refreshCount, 1);
    assert.equal(smg.refreshCount, 1);

    for (const entry of [rifle, smg]) {
        assert.ok(entry.ctx.calls.length > 0, 'на текстуре выполнены команды отрисовки');
        assert.ok(
            entry.ctx.gradients.some((g) => g.stops.length >= 2),
            'ореол рисуется градиентом с цветовыми остановками'
        );
        const styleList = entry.ctx.fillStyles.flatMap((s) =>
            typeof s === 'string' ? [s] : s.stops.map((st) => st.color)
        );
        const hasCyanBody = styleList.some((c) => c.includes('220,255') || c.includes('205,255'));
        const hasWhiteCore = styleList.some((c) => c.includes('245,255,255') || c.includes('255,255,255'));
        const hasSoftHalo = entry.ctx.gradients.some((g) => g.stops.some((st) => st.color.endsWith(',0)')));
        assert.ok(hasCyanBody, 'есть насыщенное циановое тело пули');
        assert.ok(hasWhiteCore, 'есть белое ядро пули');
        assert.ok(hasSoftHalo, 'есть мягкий градиентный ореол с плавным затуханием в прозрачность');
    }

    // Повторные вызовы (имитация 50 перезапусков сцен) ничего не пересоздают и не перерисовывают.
    for (let i = 0; i < 50; i++) bulletMod.ensureUpgradedBulletTextures(tm);
    assert.equal(createCalls.length, 2, 'при exists === true createCanvas больше не вызывается');
    assert.equal(rifle.refreshCount, 1);
    assert.equal(smg.refreshCount, 1);

    // Если createCanvas вернул null — не падаем и не вызываем refresh на несуществующей текстуре.
    const nullTm = makeFakeTextureManager(true);
    assert.doesNotThrow(() => bulletMod.ensureUpgradedBulletTextures(nullTm.tm));
    assert.equal(nullTm.entries.size, 0);
});

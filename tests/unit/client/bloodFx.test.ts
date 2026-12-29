import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const mod = await loadSrcModule<typeof import('../../../src/view/bloodFx.ts')>('src/view/bloodFx.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

const level1Path = fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url));
const level1Json = JSON.parse(fs.readFileSync(level1Path, 'utf8')) as {
    frames: Record<string, { frame: { w: number; h: number } }>;
};

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    visible: boolean;
    active: boolean;
    depth: number;
    name: string;
    destroyed: boolean;
    readonly displayWidth: number;
    readonly displayHeight: number;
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
    destroy(): void;
}

function frameSize(frameName: string): { realWidth: number; realHeight: number } {
    const f = level1Json.frames[frameName]?.frame;
    if (!f) return { realWidth: 64, realHeight: 64 };
    return { realWidth: f.w, realHeight: f.h };
}

function makeMockScene() {
    const images: MockImage[] = [];
    const scene = {
        textures: {
            exists: (key: string) => key === 'level1-objects'
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string) {
                const frameName = frame ?? '__BASE';
                const img: MockImage = {
                    texture,
                    frame: { name: frameName, ...frameSize(frameName) },
                    x,
                    y,
                    rotation: 0,
                    originX: 0.5,
                    originY: 0.5,
                    scaleX: 1,
                    scaleY: 1,
                    alpha: 1,
                    visible: true,
                    active: true,
                    depth: 0,
                    name: '',
                    destroyed: false,
                    get displayWidth() {
                        return this.scaleX * this.frame.realWidth;
                    },
                    get displayHeight() {
                        return this.scaleY * this.frame.realHeight;
                    },
                    setTexture(key, f) {
                        img.texture = key;
                        const name = f ?? '__BASE';
                        img.frame = { name, ...frameSize(name) };
                        return img;
                    },
                    setOrigin(px, py = px) {
                        img.originX = px;
                        img.originY = py;
                        return img;
                    },
                    setPosition(px, py) {
                        img.x = px;
                        img.y = py;
                        return img;
                    },
                    setRotation(r) {
                        img.rotation = r;
                        return img;
                    },
                    setScale(sx, sy = sx) {
                        img.scaleX = sx;
                        img.scaleY = sy;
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
                    setActive(v) {
                        img.active = v;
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
                        img.visible = false;
                        img.active = false;
                    }
                };
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as never, images };
}

test('кровь: чистые хелперы shouldDripBlood (<10%), детерминизм луж и маппинг левый=игрок / правый=зомби', () => {
    assert.equal(mod.shouldDripBlood(false, 9.9), true);
    assert.equal(mod.shouldDripBlood(false, 1), true);
    assert.equal(mod.shouldDripBlood(false, 10), false, 'ровно 10% ещё не капает («менее 10%»)');
    assert.equal(mod.shouldDripBlood(false, 0), false);
    assert.equal(mod.shouldDripBlood(true, 5), false, 'мёртвый не капает');
    assert.equal(mod.shouldDripBlood(false, Number.NaN), false);

    for (const id of ['p1', 'p2', 'zombie-1', 'zombie-2']) {
        const f = mod.bloodPoolFrameFor(id, 3);
        assert.ok(mod.BLOOD_POOL_FRAMES.includes(f as (typeof mod.BLOOD_POOL_FRAMES)[number]));
        assert.equal(mod.bloodPoolFrameFor(id, 3), f, 'вариант лужи детерминирован по id и жизни');
    }
    assert.equal(mod.bloodPierceFrameForTarget('p42'), 'blood_pierce_player', 'по персонажу — левый кадр ряда 2');
    assert.equal(mod.bloodPierceFrameForTarget('zombie-7'), 'blood_pierce_zombie', 'по зомби — правый кадр ряда 2');
});

test('лужи крови под телами: у игроков и трупов зомби, строго под телом/трупом, живут пока лежит тело и тают после', () => {
    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene);
    const t0 = 10_000;

    fx.update(t0, [
        { id: 'p-dead', x: 100, y: 200, isDead: true, hp: 0, teleportSeq: 1 },
        { id: 'zombie-1', x: 300, y: 400, isDead: true, hp: 0, teleportSeq: 2 },
        { id: 'p-alive', x: 500, y: 600, isDead: false, hp: 50, teleportSeq: 1 },
        { id: BOSS_ID, x: 700, y: 800, isDead: false, hp: 50, teleportSeq: 1 }
    ]);
    assert.equal(fx.poolCount, 2, 'лужи только под мёртвыми игроком и зомби (не под живым и не под боссом)');
    const pools = images.filter((i) => i.name === 'bloodPool');
    assert.equal(pools.length, 2);
    for (const p of pools) {
        assert.equal(p.visible, true);
        assert.equal(p.originX, 0.5);
        assert.equal(p.originY, 0.5);
        assert.ok(
            mod.BLOOD_POOL_FRAMES.includes(p.frame.name as (typeof mod.BLOOD_POOL_FRAMES)[number]),
            `кадр лужи ${p.frame.name} из первого ряда`
        );
        assert.ok(
            p.depth > DEPTHS.oilPuddle &&
                p.depth < DEPTHS.zombieCorpse &&
                p.depth < DEPTHS.shell &&
                p.depth < DEPTHS.heroAndProjectile,
            `глубина лужи ${p.depth} на земле строго под трупом (0.75), гильзами (1.5) и телом (2)`
        );
        assert.ok(
            p.displayWidth >= mod.BLOOD_POOL_WIDTH_MIN - 1e-6 && p.displayWidth <= mod.BLOOD_POOL_WIDTH_MAX + 1e-6
        );
        assert.ok(Math.abs(p.scaleX - p.scaleY) < 1e-12, 'равномерный масштаб без искажения лужи');
    }
    assert.equal(pools[0].x, 100);
    assert.equal(pools[0].y, 200);

    // После 2 с трупы всё ещё лежат — лужи не исчезают сами по таймеру.
    fx.update(t0 + 2000, [
        { id: 'p-dead', x: 100, y: 200, isDead: true, hp: 0, teleportSeq: 1 },
        { id: 'zombie-1', x: 300, y: 400, isDead: true, hp: 0, teleportSeq: 2 }
    ]);
    assert.equal(fx.poolCount, 2, 'без клиентского TTL лужи живут ровно пока лежат тела');
    assert.ok(pools.every((p) => Math.abs(p.alpha - mod.BLOOD_POOL_ALPHA) < 1e-9));

    // Один персонаж воскрес — его лужа плавно тает и удаляется через BLOOD_POOL_FADE_OUT_MS, вторая остаётся.
    fx.update(t0 + 2100, [
        { id: 'p-dead', x: 100, y: 200, isDead: false, hp: 100, teleportSeq: 2 },
        { id: 'zombie-1', x: 300, y: 400, isDead: true, hp: 0, teleportSeq: 2 }
    ]);
    fx.update(t0 + 2100 + mod.BLOOD_POOL_FADE_OUT_MS / 2, [
        { id: 'zombie-1', x: 300, y: 400, isDead: true, hp: 0, teleportSeq: 2 }
    ]);
    assert.ok(pools[0].alpha < mod.BLOOD_POOL_ALPHA * 0.6 && pools[0].alpha > 0, 'после респавна лужа тает по alpha');
    assert.equal(pools[0].destroyed, false, 'во время затухания ещё не уничтожена');
    fx.update(t0 + 2100 + mod.BLOOD_POOL_FADE_OUT_MS + 10, [
        { id: 'zombie-1', x: 300, y: 400, isDead: true, hp: 0, teleportSeq: 2 }
    ]);
    assert.equal(pools[0].destroyed, true, 'после полного затухания лужа респавнувшегося уничтожена');
    assert.equal(pools[1].destroyed, false, 'лужа лежащего трупа зомби не тронута');
    assert.equal(fx.poolCount, 1);

    fx.destroy();
    assert.ok(images.every((i) => i.destroyed));
    fx.destroy();
});

function dripEntity(hp: number, x = 1000, y = 2000) {
    return { id: 'hero-1', x, y, isDead: false, hp, teleportSeq: 1 };
}

test('капли при HP < 10%: только живым персонажам, маленькие на земле под ними с интервалом и затуханием, не капают при ≥10%', () => {
    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene);
    const t0 = 50_000;

    fx.update(t0, [dripEntity(9)]);
    const drops = images.filter((i) => i.name === 'bloodDrip');
    assert.equal(drops.length, 1, 'первая капля появляется сразу при падении ниже 10%');
    const d0 = drops[0];
    assert.ok(mod.BLOOD_DROP_FRAMES.includes(d0.frame.name as (typeof mod.BLOOD_DROP_FRAMES)[number]));
    assert.ok(
        d0.displayWidth >= mod.BLOOD_DRIP_WIDTH_MIN - 1e-6 && d0.displayWidth <= mod.BLOOD_DRIP_WIDTH_MAX + 1e-6,
        `капля маленькая (${d0.displayWidth.toFixed(1)} px из диапазона ${mod.BLOOD_DRIP_WIDTH_MIN}..${mod.BLOOD_DRIP_WIDTH_MAX})`
    );
    assert.ok(Math.abs(d0.scaleX - d0.scaleY) < 1e-12, 'равномерный масштаб капли');
    assert.equal(d0.depth, DEPTHS.bloodDrip);
    assert.ok(DEPTHS.bloodDrip < DEPTHS.bloodPool && DEPTHS.bloodDrip < DEPTHS.heroAndProjectile);
    assert.ok(Math.hypot(d0.x - 1000, d0.y - 2000) <= mod.BLOOD_DRIP_JITTER_PX * 1.42 + 1e-9, 'капля под персонажем');

    // До истечения интервала повторных капель нет, на границе 10% — тоже нет.
    fx.update(t0 + mod.BLOOD_DRIP_INTERVAL_MS - 10, [dripEntity(5, 1010, 2000)]);
    assert.equal(images.filter((i) => i.name === 'bloodDrip').length, 1, 'не чаще одной капли за интервал');
    fx.update(t0 + mod.BLOOD_DRIP_INTERVAL_MS + 100, [dripEntity(10, 1010, 2000)]);
    assert.equal(images.filter((i) => i.name === 'bloodDrip').length, 1, 'при ровно 10% новые капли не идут');

    // Живой зомби с малым hp не капает (требование — «под персонажем»).
    fx.update(t0 + 2000, [{ id: 'zombie-1', x: 1000, y: 2000, isDead: false, hp: 2, teleportSeq: 1 }]);
    assert.equal(images.filter((i) => i.name === 'bloodDrip').length, 1, 'зомби не капает кровью по HP%');

    // След капель при движении: через несколько интервалов капли лежат по маршруту на разных местах.
    for (let k = 1; k <= 5; k++) {
        fx.update(t0 + k * (mod.BLOOD_DRIP_INTERVAL_MS + 5), [dripEntity(6, 1000 + k * 40, 2000)]);
    }
    const activeDrops = images.filter((i) => i.name === 'bloodDrip' && i.visible);
    assert.ok(activeDrops.length >= 5, `капли накапливаются в след (${activeDrops.length} активных)`);
    const xs = new Set(activeDrops.map((d) => Math.round(d.x)));
    assert.ok(xs.size >= 4, 'капли остаются на земле по разным позициям маршрута, а не двигаются за телом');

    // По истечении TTL все капли (включая последнюю в цикле) гаснут и скрываются.
    const lastSpawnAtMs = t0 + 5 * (mod.BLOOD_DRIP_INTERVAL_MS + 5);
    fx.update(lastSpawnAtMs + mod.BLOOD_DRIP_TTL_MS + 50, []);
    assert.ok(
        images.filter((i) => i.name === 'bloodDrip').every((d) => !d.visible && !d.active),
        'старые капли погасли'
    );
});

test('струи крови при пробитии винтовкой+: только impact с pierce:true и surface flesh, угол пули, лимит на вызов и TTL', () => {
    const { scene, images } = makeMockScene();
    const fx = new mod.BloodFxManager(scene);
    const t0 = 100_000;

    const events: GameEvent[] = [
        { type: 'impact', id: 'p1', x: 500, y: 600, surface: 'flesh', pierce: true, angle: 0.75 },
        { type: 'impact', id: 'zombie-3', x: 800, y: 900, surface: 'flesh', pierce: true, angle: -1.2 },
        // Не должны рисовать струю пробития:
        { type: 'impact', id: 'p2', x: 510, y: 610, surface: 'flesh' },
        { type: 'impact', id: 'p3', x: 520, y: 620, surface: 'metal', pierce: true, angle: 0.1 },
        { type: 'impact', id: 'b', x: 530, y: 630, surface: 'flesh', angle: 0.4 }
    ];
    fx.handleEvents(events, t0);
    const bursts = images.filter((i) => i.name === 'bloodPierce');
    assert.equal(bursts.length, 2, 'ровно 2 струи по двум пробитым целям');

    const onPlayer = bursts.find((b) => b.frame.name === 'blood_pierce_player');
    const onZombie = bursts.find((b) => b.frame.name === 'blood_pierce_zombie');
    assert.ok(onPlayer && onZombie, 'по игроку кадр blood_pierce_player, по зомби — blood_pierce_zombie');
    assert.equal(onPlayer.x, 500);
    assert.equal(onPlayer.y, 600);
    assert.equal(onPlayer.rotation, 0.75, 'поворот струи равен углу полёта пули');
    assert.equal(onZombie.rotation, -1.2);
    assert.ok(onPlayer.originX > 0 && onPlayer.originX <= 0.15, 'origin у узкого кончика раны');
    assert.equal(onPlayer.originY, 0.5);
    assert.ok(onPlayer.depth > DEPTHS.heroGlove, 'струя видна поверх тела в момент пробития');
    assert.ok(onPlayer.displayWidth > 100, `размах струи ${onPlayer.displayWidth} заметный`);
    assert.ok(Math.abs(onPlayer.scaleX - onPlayer.scaleY) < 1e-12);

    // Лимит за один вызов ≤ 8: к 2 уже видимым струям добавляется ровно 8 новых, а не все 30.
    const many: GameEvent[] = Array.from({ length: 30 }, (_, i) => ({
        type: 'impact',
        id: `zombie-${i}`,
        x: 1000 + i,
        y: 2000,
        surface: 'flesh',
        pierce: true,
        angle: 0
    }));
    fx.handleEvents(many, t0 + 10);
    assert.equal(
        images.filter((i) => i.name === 'bloodPierce' && i.visible).length,
        10,
        'за вызов спавнится не больше 8 новых струй (2 старых ещё в TTL + 8 новых)'
    );
    assert.equal(
        images.filter((i) => i.name === 'bloodPierce').length,
        10,
        'лишние Image для отклонённых лимитом событий не создаются'
    );

    // Wrap-around кольца струй (> 32 спавнов): Image переиспользуются, общее число Image не растёт выше размера кольца 32.
    let lastBurstAtMs = t0;
    for (let batch = 0; batch < 20; batch++) {
        lastBurstAtMs = t0 + 20 + batch;
        fx.handleEvents(many.slice(0, 8), lastBurstAtMs);
    }
    const pierceImages = images.filter((i) => i.name === 'bloodPierce');
    assert.ok(pierceImages.length <= 32, `кольцо струй ограничено 32 Image, фактически ${pierceImages.length}`);
    assert.ok(pierceImages.length < 170, 'кольцо переиспользует слоты при > 170 спавнах, а не создаёт новые Image');

    // TTL струй проверяется ДО destroy(): по истечении TTL последних струй все слоты струй гаснут по age >= ttlMs.
    fx.update(lastBurstAtMs + mod.BLOOD_PIERCE_TTL_MS - 10, []);
    assert.ok(
        pierceImages.some((b) => b.visible),
        'до истечения TTL последняя волна струй ещё видна'
    );
    fx.update(lastBurstAtMs + mod.BLOOD_PIERCE_TTL_MS + 10, []);
    assert.ok(
        pierceImages.every((b) => !b.visible && !b.active),
        'струи крови исчезают после TTL (проверено на живом менеджере до destroy)'
    );

    // Wrap-around кольца капель (> 96 спавнов) за много секунд кровотечения: Image капель переиспользуются, ≤ 96.
    const fxDrip = new mod.BloodFxManager(scene);
    for (let t = 0; t < 90_000; t += 100) {
        fxDrip.update(200_000 + t, [{ id: 'bleeder', x: 500, y: 500, isDead: false, hp: 4, teleportSeq: 1 }]);
    }
    const dripImages = images.filter((i) => i.name === 'bloodDrip');
    assert.ok(
        dripImages.length <= 96 && dripImages.length > 10,
        `кольцо капель ≤ 96 Image, фактически ${dripImages.length}`
    );

    // destroy() — последний блок: уничтожает всё, идемпотентен, после него ни update, ни handleEvents не создают Image.
    const beforeDestroyCount = images.length;
    fx.destroy();
    fx.handleEvents(many, lastBurstAtMs + 500);
    fx.update(lastBurstAtMs + 500, [{ id: 'p9', x: 1, y: 1, isDead: true, hp: 0, teleportSeq: 1 }]);
    fxDrip.destroy();
    fxDrip.update(400_000, [{ id: 'bleeder', x: 1, y: 1, isDead: false, hp: 2, teleportSeq: 1 }]);
    assert.equal(
        images.length,
        beforeDestroyCount,
        'после destroy() ни update, ни handleEvents не создают новых Image'
    );
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerProjectile } from '../../../server/World.ts';
import {
    BARREL_RADIUS,
    BULLET_RADIUS,
    BUNKER_SIZE,
    BOX_SIZE,
    BOSS_RADIUS,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    ZOMBIE_RADIUS,
    STEP_SECONDS,
    THIN_WALL_SEGMENT_SIZE,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH
} from '../../../shared/constants.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { borderWallShapes, segmentBoxT, segmentCircleT, segmentShapeT } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

import { injectBullet, placePlayerWithViewRadius, runTicks } from './worldTestUtils.ts';

interface HitLike {
    targetId: string;
    t: number;
    kind: string;
}

interface BulletHitsProbe {
    collectBulletHits(
        bullet: ServerProjectile,
        nx: number,
        ny: number,
        tStartFrac: number,
        nowMs: number,
        prevPositions: Map<number, { x: number; y: number }>
    ): HitLike[];
}

// Независимый эталон narrowphase без broadphase: точные те же формы и параметры, что у intersectLocalShape в World.ts.
function refObjectT(x0: number, y0: number, x1: number, y1: number, type: string, angle: number): number | null {
    if (type === 'box') return segmentBoxT(x0, y0, x1, y1, 0, 0, BOX_SIZE / 2, BOX_SIZE / 2, BULLET_RADIUS, angle);
    if (type === 'bunker')
        return segmentBoxT(x0, y0, x1, y1, 0, 0, BUNKER_SIZE / 2, BUNKER_SIZE / 2, BULLET_RADIUS, angle);
    if (type === 'weaponBench')
        return segmentBoxT(x0, y0, x1, y1, 0, 0, WEAPON_BENCH_WIDTH / 2, WEAPON_BENCH_HEIGHT / 2, BULLET_RADIUS, angle);
    if (type === 'grenadeBox')
        return segmentBoxT(x0, y0, x1, y1, 0, 0, GRENADE_BOX_WIDTH / 2, GRENADE_BOX_HEIGHT / 2, BULLET_RADIUS, angle);
    if (type === 'thinWall')
        return segmentBoxT(
            x0,
            y0,
            x1,
            y1,
            0,
            0,
            THIN_WALL_SEGMENT_SIZE / 2,
            THIN_WALL_SEGMENT_SIZE / 2,
            BULLET_RADIUS,
            angle
        );
    const radius = type === 'barrel' ? BARREL_RADIUS : OIL_TANK_RADIUS;
    return segmentCircleT(x0, y0, x1, y1, 0, 0, radius + BULLET_RADIUS);
}

const mkBullet = (x: number, y: number, id: string): ServerProjectile => ({
    id,
    ownerId: 'shooter',
    weaponId: 'rifle',
    x,
    y,
    dirX: 1,
    dirY: 0,
    speedPxPerSec: 2400,
    damage: 10,
    piercing: false,
    ttlSec: 3,
    hitIds: new Set<string>()
});

test('collectBulletHits broadphase: не пропускает срез у вершины повёрнутого на 45° бункера/ящика', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const bunker = [...world.worldObjects.values()].find((o) => o.type === 'bunker');
    assert.ok(bunker !== undefined);
    for (const id of world.worldObjects.keys()) {
        if (id !== bunker.id) world.removeWorldObjectNow(id);
    }
    world.respawning.clear();
    Matter.Body.setPosition(bunker.body, { x: 3000, y: 3000 });
    Matter.Body.setAngle(bunker.body, Math.PI / 4);
    runTicks(world, 2, 0);
    world.drainEvents();

    const probe = world as unknown as BulletHitsProbe;
    // Отрезок ревьюера: снаружи ромба в начале, пересекает вершину раздутого квадрата (narrow t = 0.72246).
    const narrowT = segmentBoxT(
        95.0,
        1.6,
        95.8,
        0.2,
        0,
        0,
        BUNKER_SIZE / 2,
        BUNKER_SIZE / 2,
        BULLET_RADIUS,
        Math.PI / 4
    );
    assert.ok(narrowT !== null, 'контроль: точный segmentBoxT видит пересечение у вершины');
    const h1 = probe.collectBulletHits(
        mkBullet(3000 + 95.0, 3000 + 1.6, 'cb-1'),
        3000 + 95.8,
        3000 + 0.2,
        0,
        10,
        new Map()
    );
    assert.ok(
        h1.some((h) => h.targetId === bunker.id),
        'collectBulletHits обязан вернуть бункер на скользящем отрезке у вершины (не отсекать broadphase)'
    );

    const pointT = segmentBoxT(95.2, 0, 95.2, 0, 0, 0, BUNKER_SIZE / 2, BUNKER_SIZE / 2, BULLET_RADIUS, Math.PI / 4);
    assert.equal(pointT, 0, 'контроль: точка внутри полосы вершины внутри раздутого квадрата');
    const hPoint = probe.collectBulletHits(mkBullet(3000 + 95.2, 3000, 'cb-2'), 3000 + 95.2, 3000, 0, 10, new Map());
    assert.ok(
        hPoint.some((h) => h.targetId === bunker.id),
        'точка на пересечении с углом не теряется в broadphase'
    );

    // Сквозной шаг World.step с реальной пулей (без рикошета): попадание в угол останавливает пулю и даёт impact metal.
    const b = injectBullet(world, {
        x: 3000 + 95.0,
        y: 3000 + 1.6,
        dirX: 0.8,
        dirY: -1.4,
        speedPxPerSec: Math.hypot(0.8, 1.4) * 60,
        damage: 10,
        ownerId: 'shooter',
        weaponId: 'rifle'
    });
    const nowAfter = world.lastNowMs + 1000 / 60;
    world.step(STEP_SECONDS, nowAfter);
    assert.equal(
        world.projectiles.has(b.id),
        false,
        'пуля реально остановлена углом бункера, а не пролетает сквозь него'
    );
    assert.ok(
        world.drainEvents().some((e) => e.type === 'impact' && e.id === bunker.id && e.surface === 'metal'),
        'штатное событие impact metal от угла бункера присутствует'
    );

    // Все 4 типа боксов: точка строго внутри раздутого локального бокса у максимальной вершины сегмента по X,
    // её мировой сдвиг по X превосходит старый ошибочный радиус hypot(hw, hh) + pad — старый broadphase отсекал такой отрезок.
    const dims: Array<[string, number, number]> = [
        ['box', BOX_SIZE / 2, BOX_SIZE / 2],
        ['bunker', BUNKER_SIZE / 2, BUNKER_SIZE / 2],
        ['thinWall', THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2],
        ['weaponBench', WEAPON_BENCH_WIDTH / 2, WEAPON_BENCH_HEIGHT / 2]
    ];
    for (const [type, hw, hh] of dims) {
        const w = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
        const target = [...w.worldObjects.values()].find((o) => o.type === type);
        assert.ok(target !== undefined, `на карте есть объект типа ${type}`);
        for (const id of w.worldObjects.keys()) {
            if (id !== target.id) w.removeWorldObjectNow(id);
        }
        w.respawning.clear();
        const pad = BULLET_RADIUS;
        const angleOpt = Math.atan2(hh + pad, hw + pad);
        Matter.Body.setPosition(target.body, { x: 3000, y: 3000 });
        Matter.Body.setAngle(target.body, angleOpt);
        runTicks(w, 2, 0);

        const lx = hw + pad - 0.05;
        const ly = -(hh + pad - 0.05);
        const c = Math.cos(angleOpt);
        const s = Math.sin(angleOpt);
        const dxOff = lx * c - ly * s;
        const dyOff = lx * s + ly * c;
        assert.ok(
            dxOff > Math.hypot(hw, hh) + pad + 0.1,
            `${type}: контроль — точка лежит в полосе старого слепого пятна (${dxOff.toFixed(2)} > ${(Math.hypot(hw, hh) + pad).toFixed(2)})`
        );
        const sx = 3000 + dxOff;
        const y1 = 3000 + dyOff - 0.01;
        const y2 = 3000 + dyOff + 0.01;
        const refT = refObjectT(sx - 3000, y1 - 3000, sx - 3000, y2 - 3000, type, angleOpt);
        assert.ok(refT !== null, `${type}: эталон narrowphase видит попадание сегмента в угол`);
        const hits = (w as unknown as BulletHitsProbe).collectBulletHits(
            mkBullet(sx, y1, `corner-${type}`),
            sx,
            y2,
            0,
            10,
            new Map()
        );
        assert.ok(
            hits.some((h) => h.targetId === target.id),
            `${type}: collectBulletHits не пропускает попадание у вершины (${dxOff.toFixed(2)} px)`
        );
    }
});

test('collectBulletHits broadphase ≡ эталон без broadphase на случайных swept-отрезках, движении и tStartFrac', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 1, zombieCount: 4 });
    const players = [
        placePlayerWithViewRadius(world, 'p1', 2500, 3000),
        placePlayerWithViewRadius(world, 'p2', 3400, 3100)
    ];
    runTicks(world, 5, 0);
    world.drainEvents();
    assert.equal(world.grenades.size, 0, 'гранат в этом тесте нет — эталон без гранат точен');
    assert.ok(players.length === 2);

    // Задаём укрытиям небольшие и диагональные углы, чтобы покрыть повёрнутые грани и вершины.
    const objs = [...world.worldObjects.values()].filter((o) => o.inWorld);
    for (const obj of objs) {
        if (obj.type === 'box' || obj.type === 'bunker' || obj.type === 'thinWall') {
            obj.body.angle = (obj.id.length * 0.37) % Math.PI;
        }
    }

    const borderWalls: readonly ColliderShape[] = borderWallShapes(world.worldSize);
    const prevPositions = new Map<number, { x: number; y: number }>();
    const rng = mulberry32(987654321);
    const probe = world as unknown as BulletHitsProbe;
    let totalHitListsNonEmpty = 0;
    let totalHitsSum = 0;
    const N = 40_000;

    for (let iter = 0; iter < N; iter++) {
        // Строим prevPositions: реальные позиции + небольшое смещение «было», отличное от next.
        prevPositions.clear();
        for (const obj of objs) {
            prevPositions.set(obj.body.id, { x: obj.body.position.x - 4 + (iter % 3), y: obj.body.position.y + 3 });
        }
        for (const p of world.players.values()) {
            prevPositions.set(p.body.id, { x: p.body.position.x - 2, y: p.body.position.y + 2 });
        }
        for (const z of world.zombies) {
            prevPositions.set(z.body.id, { x: z.body.position.x + 3, y: z.body.position.y - 2 });
        }
        if (world.boss?.body) {
            prevPositions.set(world.boss.body.id, {
                x: world.boss.body.position.x - 3,
                y: world.boss.body.position.y - 3
            });
        }

        const tStartFrac = [0, 0.25, 0.5, 0.75, 1][iter % 5];
        let sx: number;
        let sy: number;
        if (iter % 3 === 0 && objs.length > 0) {
            // Половина сегментов начинается прямо рядом с выбранным объектом — максимум граничных случаев у граней.
            const obj = objs[iter % objs.length];
            sx = obj.body.position.x + (rng() - 0.5) * 160;
            sy = obj.body.position.y + (rng() - 0.5) * 160;
        } else {
            sx = 300 + rng() * (world.worldSize - 600);
            sy = 300 + rng() * (world.worldSize - 600);
        }
        const len = iter % 4 === 0 ? rng() * 4 : 5 + rng() * 110;
        const ang = rng() * Math.PI * 2;
        const nx = sx + Math.cos(ang) * len;
        const ny = sy + Math.sin(ang) * len;

        const bullet: ServerProjectile = {
            id: `fuzz-b-${iter}`,
            ownerId: iter % 7 === 0 ? 'p1' : 'external-owner',
            weaponId: iter % 2 === 0 ? 'rifle' : 'shotgun',
            x: sx,
            y: sy,
            dirX: Math.cos(ang),
            dirY: Math.sin(ang),
            speedPxPerSec: len * 60,
            damage: 10,
            piercing: iter % 6 === 0,
            ttlSec: 3,
            hitIds: new Set<string>(iter % 5 === 0 && objs.length > 0 ? [objs[iter % objs.length].id] : []),
            ...(iter % 4 === 0 && objs.length > 0
                ? { ignoreIds: new Set<string>([objs[(iter + 3) % objs.length].id]) }
                : {})
        };

        const expected: Array<[string, number]> = [];
        for (const wall of borderWalls) {
            const t = segmentShapeT(wall, bullet.x, bullet.y, nx, ny, BULLET_RADIUS);
            if (t !== null) expected.push([wall.id, t]);
        }
        for (const obj of objs) {
            if (!obj.inWorld) continue;
            if (bullet.ignoreIds?.has(obj.id)) continue;
            if (bullet.piercing && obj.type === 'thinWall' && bullet.hitIds.has(obj.id)) continue;
            const basePrev = prevPositions.get(obj.body.id) ?? obj.body.position;
            const next = obj.body.position;
            const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
            const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
            const t = refObjectT(
                bullet.x - prevX,
                bullet.y - prevY,
                nx - next.x,
                ny - next.y,
                obj.type,
                obj.body.angle
            );
            if (t !== null) expected.push([obj.id, t]);
        }
        for (const player of world.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld || player.id === bullet.ownerId) continue;
            const basePrev = prevPositions.get(player.body.id) ?? player.body.position;
            const next = player.body.position;
            const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
            const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
            const t = segmentCircleT(
                bullet.x - prevX,
                bullet.y - prevY,
                nx - next.x,
                ny - next.y,
                0,
                0,
                PLAYER_RADIUS + BULLET_RADIUS
            );
            if (t !== null) expected.push([player.id, t]);
        }
        if (world.boss && world.boss.inWorld && bullet.ownerId !== 'boss') {
            const boss = world.boss;
            const basePrev = prevPositions.get(boss.body.id) ?? boss.body.position;
            const next = boss.body.position;
            const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
            const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
            const t = segmentCircleT(
                bullet.x - prevX,
                bullet.y - prevY,
                nx - next.x,
                ny - next.y,
                0,
                0,
                BOSS_RADIUS + BULLET_RADIUS
            );
            if (t !== null) expected.push([boss.id, t]);
        }
        for (const z of world.zombies) {
            if (!z.inWorld || z.hp <= 0 || z.id === bullet.ownerId) continue;
            const basePrev = prevPositions.get(z.body.id) ?? z.body.position;
            const next = z.body.position;
            const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
            const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
            const t = segmentCircleT(
                bullet.x - prevX,
                bullet.y - prevY,
                nx - next.x,
                ny - next.y,
                0,
                0,
                ZOMBIE_RADIUS + BULLET_RADIUS
            );
            if (t !== null) expected.push([z.id, t]);
        }

        const actual = probe
            .collectBulletHits(bullet, nx, ny, tStartFrac, world.lastNowMs, prevPositions)
            .map((h) => [h.targetId, h.t] as [string, number]);
        if (expected.length > 0) totalHitListsNonEmpty++;
        totalHitsSum += expected.length;
        assert.deepEqual(actual, expected, `совпадение множества и порядка хитов на iter=${iter}`);
    }
    assert.ok(
        totalHitListsNonEmpty > 2000 && totalHitsSum > 4000,
        `выборка не пустая (${totalHitListsNonEmpty}/${totalHitsSum})`
    );
});

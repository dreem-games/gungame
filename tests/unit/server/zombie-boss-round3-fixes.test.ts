import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSegmentBlocked } from '../../../server/bossAi.ts';
import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput, ObjectEntry } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerBoss, ServerPlayer } from '../../../server/World.ts';
import { createZombieBossAiState } from '../../../server/zombieBossAi.ts';
import {
    BOSS_RADIUS,
    CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS,
    HEALTH_MAX,
    MAX_OBJECTS_PER_SNAPSHOT,
    PLAYER_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    ZB_MELEE_DAMAGE,
    ZB_MELEE_RANGE,
    ZOMBIE_BOSS_FIRE_DAMAGE,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_MAX_HP,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import type { ObjectState } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

import { baseInput, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function pinBody(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function spawnZombieBossAt(world: World, x: number, y: number, hpRatio = 1): ServerBoss {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount: 1');
    boss.kind = 'zombie';
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
    }
    boss.everSpawned = true;
    pinBody(boss.body, x, y);
    Matter.Body.setAngle(boss.body, 0);
    boss.knockback = { x: 0, y: 0 };
    boss.hp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(1) * hpRatio;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    return boss;
}

// Знаковое расстояние от точки до OBB/круга коллайдера: >= 0 снаружи, < 0 внутри.
function shapeSignedDistance(s: ColliderShape, x: number, y: number): number {
    if (s.kind !== 'box') return Math.hypot(x - s.x, y - s.y) - s.r;
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const dx = x - s.x;
    const dy = y - s.y;
    const lx = Math.abs(dx * c + dy * sn) - s.halfW;
    const ly = Math.abs(-dx * sn + dy * c) - s.halfH;
    return Math.hypot(Math.max(lx, 0), Math.max(ly, 0)) + Math.min(Math.max(lx, ly), 0);
}

function minBossClearance(shapes: readonly ColliderShape[], x: number, y: number, ignoreBoxes = false): number {
    let minD = Infinity;
    for (const s of shapes) {
        if (ignoreBoxes && s.id.startsWith('box-')) continue;
        const reach = s.kind === 'box' ? Math.hypot(s.halfW, s.halfH) : s.r;
        if (Math.hypot(s.x - x, s.y - y) - reach > minD + 20) continue;
        const d = shapeSignedDistance(s, x, y);
        if (d < minD) minD = d;
    }
    return minD;
}

interface ChaseRunResult {
    firstDamageTick: number;
    damageEvents: number;
    minClearance: number;
    losClearAtFirstDamage: boolean;
    maxDistFromStart: number;
    ticksRun: number;
}

// Реальные World.step тики со стационарным живым игроком и честным nowMs += STEP_MS.
// Останавливается на первом melee-уроне (ZB_MELEE_DAMAGE), проверяя каждый тик, что корпус не входит в укрытия.
function runMeleeChase(
    world: World,
    p: ServerPlayer,
    boss: ServerBoss,
    maxTicks = 1800,
    ignoreBoxes = false
): ChaseRunResult {
    const sx = boss.body.position.x;
    const sy = boss.body.position.y;
    let now = world.lastNowMs;
    let firstDamageTick = -1;
    let damageEvents = 0;
    let minClearance = Infinity;
    let losClearAtFirstDamage = false;
    let maxDistFromStart = 0;
    let ticksRun = 0;

    for (let t = 1; t <= maxTicks; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        ticksRun = t;
        // Актуальные позиции коллайдеров каждого тика: расталкиваемые бочки уезжают с исходных точек.
        const shapes = world.physicalColliderShapes();
        const bx = boss.body.position.x;
        const by = boss.body.position.y;
        const clear = minBossClearance(shapes, bx, by, ignoreBoxes);
        if (clear < minClearance) minClearance = clear;
        assert.ok(
            clear >= BOSS_RADIUS - 2,
            `тик ${t}: корпус босса не заходит в укрытия (clearance ${clear.toFixed(2)} >= ${BOSS_RADIUS - 2})`
        );
        const dStart = Math.hypot(bx - sx, by - sy);
        if (dStart > maxDistFromStart) maxDistFromStart = dStart;

        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE) {
                damageEvents += 1;
                if (firstDamageTick < 0) {
                    firstDamageTick = t;
                    // Паритет с melee LOS в World: удар проходит рядом с box/barrel, но блокируется стенами, бункерами и периметром.
                    const meleeLosShapes = shapes.filter(
                        (s) => !s.id.startsWith('box-') && !s.id.startsWith('barrel-')
                    );
                    losClearAtFirstDamage = !isSegmentBlocked(
                        bx,
                        by,
                        p.body.position.x,
                        p.body.position.y,
                        meleeLosShapes,
                        2
                    );
                }
            }
        }
        if (firstDamageTick > 0) break;
    }
    return {
        firstDamageTick,
        damageEvents,
        minClearance,
        losClearAtFirstDamage,
        maxDistFromStart,
        ticksRun
    };
}

function makeStationaryPlayer(world: World, x: number, y: number): ServerPlayer {
    const p = placePlayer(world, 'p1', x, y);
    world.applyInput(p, baseInput({ seq: 0, moveX: 0, moveY: 0, running: false, trigger: false, dash: false }));
    return p;
}

test('P1-A Round-3: точные репродукции ревьюера bunker-12 (дефолтная карта 42), bunker-16/22 и seed-7 thinWall бьют в melee за <= 1800 тиков', () => {
    const cases: Array<{
        label: string;
        mapSeed: number;
        bx: number;
        by: number;
        px: number;
        py: number;
        seed7Wall?: boolean;
    }> = [
        {
            label: 'bunker-12 exact reviewer',
            mapSeed: 42,
            bx: 841.609,
            by: 5282.947,
            px: 770.892,
            py: 5671.565
        },
        {
            label: 'bunker-16 reviewer-pocket',
            mapSeed: 42,
            bx: 2718.701,
            by: 4787.701,
            px: 2450,
            py: 4519
        },
        {
            label: 'bunker-22 reviewer-pocket',
            mapSeed: 42,
            bx: 4014,
            by: 1625,
            px: 3694,
            py: 1625
        },
        {
            label: 'seed-7 thinWall-123 oscillation',
            mapSeed: 7,
            bx: 1984,
            by: 0, // заполняется от реальной координаты стены ниже
            px: 2010,
            py: 0,
            seed7Wall: true
        }
    ];

    const measured: string[] = [];
    for (const c of cases) {
        const world = new World({ seed: 7, mapSeed: c.mapSeed, bossCount: 1, zombieCount: 0 });
        let bx = c.bx;
        let by = c.by;
        let px = c.px;
        let py = c.py;
        if (c.seed7Wall) {
            const wall = world.worldObjects.get('thinWall-123');
            assert.ok(wall && wall.type === 'thinWall', 'на seed 7 существует thinWall-123');
            const wallY = wall.body.position.y;
            bx = 1984;
            by = wallY - 200; // ровно 200 px выше стены
            px = 2010;
            py = wallY + 150; // чистая точка за стеной: до правки босс бесконечно осциллировал у (1984, 1472), HP игрока 100
        }
        const shapes = world.physicalColliderShapes();
        assert.ok(!isSegmentBlocked(px, py, px, py, shapes, PLAYER_RADIUS), `${c.label}: игрок на чистой точке`);
        assert.ok(!isSegmentBlocked(bx, by, bx, by, shapes, BOSS_RADIUS), `${c.label}: босс стартует вне укрытий`);

        const p = makeStationaryPlayer(world, px, py);
        const boss = spawnZombieBossAt(world, bx, by, 1); // стадия 1: без ланса/быка
        const r = runMeleeChase(world, p, boss, 1800);
        assert.ok(
            r.firstDamageTick > 0 && r.firstDamageTick <= 1800,
            `${c.label}: первый melee-урон получен в пределах 1800 тиков (факт ${r.firstDamageTick})`
        );
        assert.ok(r.damageEvents >= 1, `${c.label}: есть событие playerDamaged melee`);
        assert.ok(p.hp < HEALTH_MAX, `${c.label}: HP игрока снизилось (${p.hp})`);
        assert.equal(r.losClearAtFirstDamage, true, `${c.label}: первый урон при чистом melee LOS (не сквозь стену)`);
        if (c.seed7Wall) {
            assert.ok(r.maxDistFromStart > 200, `${c.label}: босс ушёл от точки старта обхода, а не стоял у стены`);
        }
        measured.push(
            `${c.label}: firstDamageTick=${r.firstDamageTick} minClearance=${r.minClearance.toFixed(2)} maxDistFromStart=${r.maxDistFromStart.toFixed(1)}`
        );
    }
    console.log(`[P1-A repro measured] ${measured.join(' | ')}`);
});

// Независимый BFS на сетке 24 px с точными slab-проверками сегментов на BOSS_RADIUS (без Matter и без часов):
// находит хотя бы одну физически достижимую от старта босса точку в радиусе замаха ZB_MELEE_RANGE с melee LOS до цели.
function hasReachableMeleeSpot(
    shapes: readonly ColliderShape[],
    bx: number,
    by: number,
    px: number,
    py: number
): boolean {
    const step = 24;
    const half = Math.ceil(2300 / step);
    const n = half * 2 + 1;
    const total = n * n;
    const cx0 = Math.round(bx / step);
    const cy0 = Math.round(by / step);
    const gx0 = cx0 - half;
    const gy0 = cy0 - half;
    const memo = new Int8Array(total); // 0 неизвестно, 1 свободна, -1 занята
    const isFree = (ix: number, iy: number): boolean => {
        if (ix < gx0 || iy < gy0 || ix >= gx0 + n || iy >= gy0 + n) return false;
        const k = (iy - gy0) * n + (ix - gx0);
        if (memo[k] !== 0) return memo[k] === 1;
        const x = ix * step;
        const y = iy * step;
        const free = !isSegmentBlocked(x, y, x, y, shapes, BOSS_RADIUS);
        memo[k] = free ? 1 : -1;
        return free;
    };
    const queue = new Int32Array(total); // локальные индексы 0..total-1 внутри окна [gx0, gy0]
    const seen = new Uint8Array(total);
    let head = 0;
    let tail = 0;
    const startLocal = half * n + half; // (cx0 - gx0, cy0 - gy0) = (half, half)
    queue[tail++] = startLocal;
    seen[startLocal] = 1;
    const DX = [1, -1, 0, 0, 1, 1, -1, -1];
    const DY = [0, 0, 1, -1, 1, -1, 1, -1];
    const meleeRangeSq = (ZB_MELEE_RANGE - 2) * (ZB_MELEE_RANGE - 2);

    while (head < tail) {
        const cur = queue[head++];
        const lx = cur % n;
        const ly = Math.floor(cur / n);
        const x = (lx + gx0) * step;
        const y = (ly + gy0) * step;
        const ddx = x - px;
        const ddy = y - py;
        if (ddx * ddx + ddy * ddy <= meleeRangeSq && !isSegmentBlocked(x, y, px, py, shapes, 2)) {
            return true;
        }
        for (let d = 0; d < 8; d++) {
            const nlx = lx + DX[d];
            const nly = ly + DY[d];
            if (nlx < 0 || nly < 0 || nlx >= n || nly >= n) continue;
            const nLocal = nly * n + nlx;
            if (seen[nLocal]) continue;
            if (!isFree(nlx + gx0, nly + gy0)) continue;
            if (isSegmentBlocked(x, y, (nlx + gx0) * step, (nly + gy0) * step, shapes, BOSS_RADIUS)) continue;
            seen[nLocal] = 1;
            queue[tail++] = nLocal;
        }
    }
    return false;
}

interface SweepPlacement {
    mapSeed: number;
    anchorId: string;
    kind: string;
    bx: number;
    by: number;
    px: number;
    py: number;
}

test('P1-A Round-3: широкий свип по бункерам и thinWall на сидах 42, 7, 123, 555 — 100% достижимых стендов бьют в melee (стадия 1 и стадия 2)', () => {
    const placements: SweepPlacement[] = [];
    const t0 = Date.now();

    for (const mapSeed of [42, 7, 123, 555]) {
        const probe = new World({ seed: 7, mapSeed, bossCount: 1, zombieCount: 0 });
        const shapes = probe.physicalColliderShapes();
        const allBunkers = [...probe.worldObjects.values()]
            .filter((o) => o.type === 'bunker')
            .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const allWalls = [...probe.worldObjects.values()]
            .filter((o) => o.type === 'thinWall')
            .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        const bunkers: typeof allBunkers = [];
        if (mapSeed === 42) {
            for (const id of ['bunker-12', 'bunker-16', 'bunker-22']) {
                const b = probe.worldObjects.get(id);
                assert.ok(b, `на карте 42 есть ${id}`);
                bunkers.push(b);
            }
        }
        for (const b of allBunkers) {
            if (bunkers.length >= (mapSeed === 42 ? 10 : 5)) break;
            if (!bunkers.includes(b)) bunkers.push(b);
        }
        const walls: typeof allWalls = [];
        for (let i = 0; i < allWalls.length && walls.length < 4; i += 2) walls.push(allWalls[i]);

        for (const obj of [
            ...bunkers.map((b) => ({ obj: b, kind: 'bunker' })),
            ...walls.map((w) => ({ obj: w, kind: 'thinWall' }))
        ]) {
            const ox = obj.obj.body.position.x;
            const oy = obj.obj.body.position.y;
            let perAnchor = 0;
            for (const pDeg of [0, 45, 90, 135, 180, 225, 270, 315]) {
                if (perAnchor >= 6) break;
                const pa = (pDeg * Math.PI) / 180;
                const px = ox + Math.cos(pa) * 150;
                const py = oy + Math.sin(pa) * 150;
                if (px < 280 || py < 280 || px > probe.worldSize - 280 || py > probe.worldSize - 280) continue;
                if (isSegmentBlocked(px, py, px, py, shapes, PLAYER_RADIUS + 6)) continue;
                for (const bDeg of [0, 90, 180, 270, 45, 135, 225, 315]) {
                    if (perAnchor >= 6) break;
                    const ba = (bDeg * Math.PI) / 180;
                    const bDist = bDeg % 90 === 0 ? 280 : 360;
                    const bx = px + Math.cos(ba) * bDist;
                    const by = py + Math.sin(ba) * bDist;
                    if (bx < 280 || by < 280 || bx > probe.worldSize - 280 || by > probe.worldSize - 280) continue;
                    if (isSegmentBlocked(bx, by, bx, by, shapes, BOSS_RADIUS + 2)) continue;
                    if (!hasReachableMeleeSpot(shapes, bx, by, px, py)) continue;
                    placements.push({ mapSeed, anchorId: obj.obj.id, kind: obj.kind, bx, by, px, py });
                    perAnchor += 1;
                }
            }
        }
    }

    assert.ok(placements.length >= 48, `собрано >= 48 валидных достижимых раскладок (факт ${placements.length})`);
    const ids42 = new Set(placements.filter((p) => p.mapSeed === 42).map((p) => p.anchorId));
    for (const required of ['bunker-12', 'bunker-16', 'bunker-22']) {
        assert.ok(ids42.has(required), `в свипе seed 42 присутствует ${required}`);
    }
    assert.ok(
        placements.some((p) => p.kind === 'thinWall'),
        'в свипе есть thinWall'
    );

    const failures: string[] = [];
    let maxFirstDamageTick = 0;
    for (const p of placements) {
        const world = new World({ seed: 7, mapSeed: p.mapSeed, bossCount: 1, zombieCount: 0 });
        const player = makeStationaryPlayer(world, p.px, p.py);
        const boss = spawnZombieBossAt(world, p.bx, p.by, 1);
        const r = runMeleeChase(world, player, boss, 1800);
        if (r.firstDamageTick < 0)
            failures.push(`${p.mapSeed}/${p.anchorId} boss(${p.bx.toFixed(0)},${p.by.toFixed(0)})`);
        else if (r.firstDamageTick > maxFirstDamageTick) maxFirstDamageTick = r.firstDamageTick;
    }

    // Небольшой контроль стадии 2 (погоня 460 + burst, без боксов в obstacles).
    const stage2Sample = placements.filter((_, i) => i % 5 === 0).slice(0, 24);
    let stage2Ok = 0;
    for (const p of stage2Sample) {
        const world = new World({ seed: 7, mapSeed: p.mapSeed, bossCount: 1, zombieCount: 0 });
        const player = makeStationaryPlayer(world, p.px, p.py);
        const boss = spawnZombieBossAt(world, p.bx, p.by, 0.6);
        // В стадии 2 босс разбрасывает ящики box сквозь себя (scatterZombieBossBoxes) и не считает их укрытиями,
        // поэтому корпусную непроницаемость проверяем по устойчивым препятствиям (bunker/thinWall/barrel/border и т.д.).
        const r = runMeleeChase(world, player, boss, 1800, true);
        if (r.firstDamageTick > 0) stage2Ok += 1;
    }

    console.log(
        `[P1-A sweep measured] stage1: ${placements.length - failures.length}/${placements.length} валидных раскладок за <=1800 тиков, maxFirstDamageTick=${maxFirstDamageTick}, wallMs=${Date.now() - t0}; stage2: ${stage2Ok}/${stage2Sample.length}`
    );
    assert.deepEqual(failures, [], `все ${placements.length} валидных раскладок бьют игрока (0 зависаний)`);
    assert.ok(stage2Sample.length >= 12, `стадия 2 проверена минимум на 12 раскладках (${stage2Sample.length})`);
    assert.equal(stage2Ok, stage2Sample.length, 'стадия 2 chase также доходит до урона на всех проверенных раскладках');
});

function makeObjectState(id: string, type: ObjectState['type'], x: number, y: number): ObjectState {
    return {
        id,
        type,
        x,
        y,
        vx: 0,
        vy: 0,
        rotation: 0,
        ...(type === 'fire' || type === 'scorch' || type === 'oilPuddle' ? { radius: 60 } : {})
    };
}

function toObjectEntry(o: ObjectState): ObjectEntry {
    return { id: o.id, json: JSON.stringify(o), x: o.x, y: o.y };
}

function makeDeltaInput(
    self: ReturnType<World['buildSelfState']>,
    objects: ObjectEntry[],
    tick: number,
    nowMs: number,
    centerX: number,
    centerY: number,
    radius: number
): DeltaBuildInput {
    return {
        self,
        centerX,
        centerY,
        radius,
        players: [],
        objects,
        events: [],
        tick,
        serverTimeMs: nowMs
    };
}

test('P1-B Round-3 delta unit: пули не вытесняют grenade/fire/scorch/объекты мира, buildJson/commitAfterSend/prevObjects/removedObjects согласованы', () => {
    const world = makeCleanWorld(7, 42);
    const p = placePlayer(world, 'p1', 3000, 3000);
    const self = world.buildSelfState(p, 0);
    const delta = new RecipientDelta();
    const client = new Map<string, ObjectState>();
    const applySnapshot = (rawJson: string) => {
        const parsed = parseServerMessage(JSON.parse(rawJson));
        assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок принят parseServerMessage');
        for (const o of parsed.objects) client.set(o.id, o);
        for (const id of parsed.removedObjects) client.delete(id);
        return parsed;
    };

    // 1) 2200 пуль первыми (как при переполнении) и важные объекты в конце, как grenades/fires в buildObjectStates.
    const important: ObjectState[] = [
        makeObjectState('world-box-1', 'box', 3020, 3000),
        makeObjectState('world-bunker-1', 'bunker', 3100, 3000),
        makeObjectState('g-important', 'grenade', 3050, 3010),
        makeObjectState('fire-important', 'fire', 2900, 3050),
        makeObjectState('scorch-important', 'scorch', 2950, 3100),
        makeObjectState('oil-important', 'oilPuddle', 2980, 3120)
    ];
    const bullets1: ObjectState[] = [];
    for (let i = 0; i < 2200; i++) bullets1.push(makeObjectState(`s${i + 1}`, 'projectile', 3000 + (i % 100), 2950));
    const in1 = makeDeltaInput(
        self,
        [...bullets1.map(toObjectEntry), ...important.map(toObjectEntry)],
        1,
        100,
        3000,
        3000,
        1400
    );
    const b1 = delta.buildJson(in1);
    assert.ok(b1 && b1.isBaseline);
    const m1 = applySnapshot(b1.json);
    assert.equal(m1.objects.length, MAX_OBJECTS_PER_SNAPSHOT, 'objects ровно MAX_OBJECTS_PER_SNAPSHOT');
    for (const o of important) assert.ok(client.has(o.id), `важный объект ${o.id} не вытеснен пулями`);
    delta.commitAfterSend(in1);
    assert.equal(client.size, delta.prevObjects.size, 'после commit prevObjects равен набору у клиента');
    for (const id of client.keys()) assert.ok(delta.prevObjects.has(id), `prevObjects содержит ${id}`);

    // 2) Часть пуль сдвинулась (изменился JSON) + часть ушла за viewRadius + новые объекты: non-baseline дельта.
    const bullets2: ObjectState[] = [];
    for (let i = 200; i < 2400; i++) bullets2.push(makeObjectState(`s${i + 1}`, 'projectile', 3000 + (i % 100), 2950));
    const farBox = makeObjectState('far-box', 'box', 3000 + 5000, 3000); // вне radius
    const in2 = makeDeltaInput(
        self,
        [...bullets2.map(toObjectEntry), ...important.map(toObjectEntry), toObjectEntry(farBox)],
        2,
        200,
        3000,
        3000,
        1400
    );
    const b2 = delta.buildJson(in2);
    assert.ok(b2 && !b2.isBaseline, 'кадр 2 — non-baseline дельта');
    const m2 = applySnapshot(b2.json);
    delta.commitAfterSend(in2);
    assert.ok(m2.removedObjects.length > 0, 'вытесненные/ушедшие пули пришли в removedObjects');
    assert.ok(!client.has('s1'), 'первые пули удалены у клиента через removedObjects');
    assert.ok(!client.has('far-box'), 'объект вне viewRadius не пришёл клиенту');
    assert.equal(client.size, delta.prevObjects.size, 'после non-baseline commit client и prevObjects одного размера');
    for (const id of client.keys()) {
        assert.ok(delta.prevObjects.has(id), `prevObjects синхронен по ключу ${id}`);
    }
    for (const o of important) assert.ok(client.has(o.id), `важный ${o.id} остаётся у клиента после дельты`);

    // 3) Пост-насыщение: пули исчезли -> небыло-sent ранее объекты доставляются дельтой, никаких призраков пуль.
    const newBox = makeObjectState('late-box', 'box', 3050, 3050);
    const in3 = makeDeltaInput(
        self,
        [...important.map(toObjectEntry), toObjectEntry(newBox)],
        3,
        300,
        3000,
        3000,
        1400
    );
    const b3 = delta.buildJson(in3);
    assert.ok(b3 && !b3.isBaseline);
    const m3 = applySnapshot(b3.json);
    delta.commitAfterSend(in3);
    for (const o of m3.objects) assert.notEqual(o.type, 'projectile', 'пустой пульный поток не присылает пули');
    assert.equal(client.size, important.length + 1, 'у клиента ровно все не-пулевые объекты и ни одного призрака пули');
    assert.equal(delta.prevObjects.size, important.length + 1, 'prevObjects тоже очищен от пуль');

    // 4) Вытесненные бюджетом не-пулевые объекты НЕ помечаются отправленными в prevObjects и доходят позже дельтой,
    // когда освобождается место (не коммитятся «отправленными» то, что реально не вошло в JSON).
    const d2 = new RecipientDelta();
    const manyBoxes: ObjectState[] = [];
    for (let i = 0; i < MAX_OBJECTS_PER_SNAPSHOT + 25; i++)
        manyBoxes.push(makeObjectState(`b-${i}`, 'box', 3000 + (i % 50), 3000));
    const f1 = makeDeltaInput(self, manyBoxes.map(toObjectEntry), 1, 10, 3000, 3000, 1400);
    const r1 = d2.buildJson(f1);
    assert.ok(r1);
    const parsedR1 = parseServerMessage(JSON.parse(r1.json));
    assert.ok(parsedR1 && parsedR1.type === 'snapshot');
    d2.commitAfterSend(f1);
    assert.equal(d2.prevObjects.size, MAX_OBJECTS_PER_SNAPSHOT);
    assert.equal(
        d2.prevObjects.has('b-2000'),
        false,
        'невошедший в бюджет b-2000 НЕ записан в prevObjects как отправленный'
    );

    const remainingBoxes = manyBoxes.slice(25); // первые 25 уничтожены — b-2000..b-2024 теперь входят в бюджет
    const f2 = makeDeltaInput(self, remainingBoxes.map(toObjectEntry), 2, 20, 3000, 3000, 1400);
    const r2 = d2.buildJson(f2);
    assert.ok(r2 && !r2.isBaseline);
    const parsedR2 = parseServerMessage(JSON.parse(r2.json));
    assert.ok(parsedR2 && parsedR2.type === 'snapshot');
    const ids2 = new Set(parsedR2.objects.map((o) => o.id));
    for (let i = 2000; i < MAX_OBJECTS_PER_SNAPSHOT + 25; i++) {
        assert.ok(ids2.has(`b-${i}`), `ранее вытесненный b-${i} доставлен в non-baseline objects дельты`);
    }
    for (let i = 0; i < 25; i++)
        assert.ok(parsedR2.removedObjects.includes(`b-${i}`), `уничтоженный b-${i} в removedObjects`);
    d2.commitAfterSend(f2);
    assert.equal(d2.prevObjects.size, remainingBoxes.length);
});

test('P1-B Round-3 World: 8 игроков с infiniteAmmo базовым дробовиком (>2900 пуль) — grenade, fire и worldObjects в снимке 2000 и доставлены в post-delta', () => {
    const world = makeCleanWorld(7, 42);
    const cx = 3072;
    const cy = 3072;
    const rec = placePlayer(world, 'recipient', cx, cy);
    world.applyInput(rec, baseInput({ seq: 0, viewRadius: 3600 }));
    rec.viewRadius = 3600;

    const bunkerObj = world.spawnObject('bunker', cx - 320, cy + 260, 0);
    const boxObj = world.spawnObject('box', cx + 320, cy + 250, 0);
    const benchObj = world.spawnObject('weaponBench', cx, cy - 340, 0);
    world.step(STEP_SECONDS, STEP_MS);

    const ringR = 850;
    for (let i = 0; i < 8; i++) {
        const a = (2 * Math.PI * i) / 8;
        const sx = cx + Math.cos(a) * ringR;
        const sy = cy + Math.sin(a) * ringR;
        const sp = placePlayer(world, `shooter-${i}`, sx, sy);
        sp.selectedWeapon = 'shotgun';
        sp.upgradedByWeapon.shotgun = false;
        sp.ammoByWeapon.shotgun = WEAPONS.shotgun.maxAmmo;
        world.queueCheat(sp, 'infiniteAmmo', true);
        world.applyInput(sp, baseInput({ seq: 0, trigger: true, aimAngle: a + Math.PI / 2 }));
    }

    let now = world.lastNowMs;
    let maxProjectiles = 0;
    const clientMid = new Map<string, ObjectState>();
    const deltaMid = new RecipientDelta();
    for (let t = 1; t <= 240; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
        if (world.projectiles.size > maxProjectiles) maxProjectiles = world.projectiles.size;
        if (t === 120 || t === 180) {
            // Non-baseline кадры прямо в разгар насыщения: вытесненные пули уходят через removedObjects, не-пулевые не дребезжат.
            const objsMid = world.buildObjectStates().map(toObjectEntry);
            const inMid = makeDeltaInput(world.buildSelfState(rec, now), objsMid, world.tick, now, cx, cy, 3600);
            const builtMid = deltaMid.buildJson(inMid);
            assert.ok(builtMid !== null);
            const msgMid = parseServerMessage(JSON.parse(builtMid.json));
            assert.ok(msgMid !== null && msgMid.type === 'snapshot');
            assert.ok(msgMid.objects.length <= MAX_OBJECTS_PER_SNAPSHOT);
            for (const o of msgMid.objects) clientMid.set(o.id, o);
            for (const id of msgMid.removedObjects) {
                clientMid.delete(id);
                assert.notEqual(id, bunkerObj.id, 'bunker не удаляется при насыщении');
                assert.notEqual(id, boxObj.id, 'box не удаляется при насыщении');
            }
            deltaMid.commitAfterSend(inMid);
            assert.equal(clientMid.size, deltaMid.prevObjects.size, 'mid-saturation client и prevObjects синхронны');
        }
    }
    assert.ok(
        world.projectiles.size > MAX_OBJECTS_PER_SNAPSHOT,
        `активных пуль > 2000 (факт ${world.projectiles.size})`
    );
    assert.equal(rec.hp, HEALTH_MAX, 'касательная стрельба не задевает центрального получателя пулями');

    // Огонь прямо под получателем (1 тик огня = -7 HP, как у ревьюера 100 -> 93) и настоящий бросок гранаты командой.
    const fireId = 'sat-fire-under-recipient';
    world.fires.set(fireId, { id: fireId, x: cx, y: cy, radius: ZOMBIE_BOSS_FIRE_RADIUS, expiresAtMs: now + 120_000 });
    world.queueGrenadeStart(rec);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    world.queueGrenadeEnd(rec);
    for (let k = 0; k < 4; k++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    const grenadeIds = [...world.grenades.keys()];
    assert.equal(grenadeIds.length, 1, 'граната реально брошена и летит в мире');
    assert.equal(
        rec.hp,
        HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE,
        'огонь под игроком снял HP (проверяем, что он виден в снимке)'
    );
    assert.equal(world.projectiles.size > MAX_OBJECTS_PER_SNAPSHOT, true, 'на момент снимка пуль всё ещё > 2000');

    const objects = world.buildObjectStates().map(toObjectEntry);
    const visibleBullets = objects.filter(
        (e) => e.json.includes('"type":"projectile"') && Math.hypot(e.x - cx, e.y - cy) <= rec.viewRadius
    ).length;
    assert.ok(
        visibleBullets > MAX_OBJECTS_PER_SNAPSHOT,
        `пуль внутри viewRadius получателя > 2000 (факт ${visibleBullets})`
    );

    const delta = new RecipientDelta();
    const self = world.buildSelfState(rec, now);
    const input = makeDeltaInput(self, objects, world.tick, now, cx, cy, rec.viewRadius);
    const built = delta.buildJson(input);
    assert.ok(built && built.isBaseline);
    const parsed = parseServerMessage(JSON.parse(built.json));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'переполненный снимок принят валидатором');
    assert.ok(parsed.objects.length <= MAX_OBJECTS_PER_SNAPSHOT, `objects.length ${parsed.objects.length} <= 2000`);
    assert.equal(parsed.objects.length, MAX_OBJECTS_PER_SNAPSHOT, 'бюджет полностью добит пулями после не-пульевых');
    const ids = new Set(parsed.objects.map((o) => o.id));
    assert.ok(ids.has(fireId), `fire ${fireId} присутствует в снимке`);
    for (const gid of grenadeIds) assert.ok(ids.has(gid), `grenade ${gid} присутствует в снимке`);
    for (const id of [bunkerObj.id, boxObj.id, benchObj.id])
        assert.ok(ids.has(id), `worldObject ${id} присутствует в снимке`);
    delta.commitAfterSend(input);
    assert.equal(delta.prevObjects.size, MAX_OBJECTS_PER_SNAPSHOT);
    for (const o of parsed.objects) assert.ok(delta.prevObjects.has(o.id), `prevObjects содержит отправленный ${o.id}`);

    // Клиентское зеркало объектов: проверяем отсутствие призраков и потерь через всю последовательность commitAfterSend.
    const client = new Map<string, ObjectState>();
    for (const o of parsed.objects) client.set(o.id, o);

    // Прекращаем огонь: ждём естественного TTL пуль до < 50 активных, затем отправляем non-baseline дельту.
    world.queueCheat(rec, 'invincible', true); // получатель не умирает от огня за время догорания пуль
    for (const sp of world.players.values()) {
        if (sp.id !== rec.id) world.applyInput(sp, baseInput({ seq: 5, trigger: false, aimAngle: sp.input.aimAngle }));
    }
    let postParsed: Extract<ReturnType<typeof parseServerMessage>, { type: 'snapshot' }> | null = null;
    let postRaw = '';
    let ticksAfterStop = 0;
    for (let t = 0; t < 300; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
        ticksAfterStop += 1;
        if (world.projectiles.size < 50 && !world.grenades.has(grenadeIds[0])) {
            const objsNow = world.buildObjectStates().map(toObjectEntry);
            const inAfter = makeDeltaInput(
                world.buildSelfState(rec, now),
                objsNow,
                world.tick,
                now,
                rec.body.position.x,
                rec.body.position.y,
                rec.viewRadius
            );
            const bAfter = delta.buildJson(inAfter);
            assert.ok(bAfter && !bAfter.isBaseline, 'после насыщения идёт именно non-baseline дельта');
            postRaw = bAfter.json;
            const pAfter = parseServerMessage(JSON.parse(bAfter.json));
            assert.ok(pAfter !== null && pAfter.type === 'snapshot');
            postParsed = pAfter;
            for (const o of pAfter.objects) client.set(o.id, o);
            for (const id of pAfter.removedObjects) client.delete(id);
            delta.commitAfterSend(inAfter);
            break;
        }
    }
    assert.ok(postParsed !== null, 'дождались окончания насыщения за разумное число тиков');
    assert.equal(postParsed.baseline, false);
    assert.ok(
        postParsed.removedObjects.length > 1500,
        `removedObjects удалил старые пули (${postParsed.removedObjects.length})`
    );

    // Ни одной застрявшей пули-призрака у клиента, все живые persistent объекты и огонь на месте, prevObjects == client.
    for (const o of client.values()) {
        assert.notEqual(o.type, 'projectile', `у клиента не осталось пули ${o.id} после окончания насыщения`);
    }
    assert.ok(client.has(fireId), 'огонь остаётся у клиента после post-saturation дельты');
    assert.ok(
        client.has(bunkerObj.id) && client.has(boxObj.id) && client.has(benchObj.id),
        'worldObjects остаются у клиента'
    );
    assert.equal(
        client.size,
        delta.prevObjects.size,
        'client map и prevObjects полностью синхронны после post-saturation'
    );
    assert.ok(delta.prevObjects.has(fireId), 'prevObjects содержит огонь');
    assert.ok(postRaw.length > 0);

    console.log(
        `[P1-B measured] projectilesAfter4s=${visibleBullets}+visible totalActiveAtSnap=${objects.filter((o) => o.json.includes('"type":"projectile"')).length} maxProjectiles=${maxProjectiles} snapshotObjects=${parsed.objects.length} postDeltaObjects=${postParsed.objects.length} postRemoved=${postParsed.removedObjects.length} ticksAfterStop=${ticksAfterStop}`
    );
});

test('P2 Round-3 infiniteAmmo off->on: перезарядка отменяется, но интервал 250 мс от ЛЮБОГО последнего выстрела держится', () => {
    assert.equal(CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS, 250);
    assert.equal(WEAPONS.shotgun.fireIntervalMs, 0);
    const world = makeCleanWorld(7, 42);
    const p = placePlayer(world, 'p1', 1500, 3072);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = false;
    p.ammoByWeapon.shotgun = WEAPONS.shotgun.maxAmmo;
    world.applyInput(p, baseInput({ seq: 0, trigger: true, aimAngle: 0 }));
    assert.equal(p.lastShotAtMs, -Infinity, 'до первого выстрела lastShotAtMs = -Infinity');
    assert.equal('lastShotAtMs' in world.buildSelfState(p, 0), false, 'lastShotAtMs не сериализуется в self');

    let now = world.lastNowMs;
    const volleyTicks: number[] = [];
    const drainShots = (tickNum: number) => {
        let n = 0;
        for (const e of world.drainEvents()) {
            if (e.type === 'playerShot' && e.playerId === p.id) n += 1;
        }
        assert.ok(n <= 1, `не больше одного залпа за тик (тик ${tickNum}: ${n})`);
        for (let i = 0; i < n; i++) volleyTicks.push(tickNum);
    };
    let tickNum = 0;
    const stepOnce = () => {
        tickNum += 1;
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        drainShots(tickNum);
    };

    // 1) Ровно кейс ревьюера: обычный залп на тике 1, включение чита на тике 2 -> второй залп НЕ раньше чем через 15 тиков (250 мс).
    stepOnce(); // тик 1: обычный выстрел дробовика
    assert.deepEqual(volleyTicks, [1], 'тик 1 — первый обычный залп');
    world.queueCheat(p, 'infiniteAmmo', true);
    stepOnce(); // тик 2: infiniteAmmo включён, релоад отменён, но кулдаун 250 от lastShotAtMs держит
    assert.equal(volleyTicks.length, 1, 'тик 2 НЕ даёт второй залп на следующий тик после обычного');
    assert.equal(p.reloadUntilMs, 0, 'infiniteAmmo по-прежнему мгновенно отменяет перезарядку');
    assert.equal(p.ammoByWeapon.shotgun, WEAPONS.shotgun.maxAmmo, 'магазин полон от чита');
    for (let k = 0; k < 20 && volleyTicks.length < 2; k++) stepOnce();
    assert.equal(volleyTicks.length, 2, 'следующий залп состоялся после отработки интервала');
    assert.ok(
        volleyTicks[1] - volleyTicks[0] >= 15,
        `интервал между обычным и чит-залпом >= 15 тиков (250 мс): факт ${volleyTicks[1] - volleyTicks[0]} тиков`
    );

    // 2) 30 быстрых циклов off->on длительностью 1..6 тиков (с периодическими паузами 170 тиков, чтобы успевал обычный релоад и обычный залп).
    for (let c = 0; c < 30; c++) {
        world.queueCheat(p, 'infiniteAmmo', true);
        const onTicks = 1 + (c % 4);
        for (let k = 0; k < onTicks; k++) stepOnce();
        world.queueCheat(p, 'infiniteAmmo', false);
        const offTicks = c % 5 === 4 ? 170 : 1 + ((c * 3) % 6);
        for (let k = 0; k < offTicks; k++) stepOnce();
    }
    assert.ok(
        volleyTicks.length >= 20,
        `за серию из 30 переключений выпущено не меньше 20 залпов: ${volleyTicks.length}`
    );

    let minGapTicks = Infinity;
    for (let i = 1; i < volleyTicks.length; i++) {
        const gap = volleyTicks[i] - volleyTicks[i - 1];
        if (gap < minGapTicks) minGapTicks = gap;
    }
    assert.ok(minGapTicks >= 15, `ВСЕ соседние залпы разнесены минимум на 250 мс (15 тиков): minGap=${minGapTicks}`);
    assert.equal(minGapTicks, 15, 'ограничитель не пере-душит стрельбу: минимальный интервал ровно 15 тиков (250 мс)');
    assert.equal(Object.keys(world.buildSelfState(p, now)).length, 16, 'self остаётся прежними 16 ключами');

    // 3) После простоя > 250 мс первое включение чита стреляет немедленно; setConnected сбрасывает lastShotAtMs.
    world.applyInput(p, baseInput({ seq: 50, trigger: false, aimAngle: 0 }));
    for (let k = 0; k < 30; k++) stepOnce();
    const beforeIdleEnable = volleyTicks.length;
    world.queueCheat(p, 'infiniteAmmo', true);
    world.applyInput(p, baseInput({ seq: 51, trigger: true, aimAngle: 0 }));
    stepOnce();
    assert.equal(volleyTicks.length, beforeIdleEnable + 1, 'после паузы включение infiniteAmmo стреляет в тот же тик');

    world.setConnected(p, false);
    assert.equal(p.lastShotAtMs, -Infinity, 'setConnected сбрасывает lastShotAtMs');
    world.setConnected(p, true);
    assert.ok(world.buildSelfState(p, now));

    console.log(
        `[P2 measured] volleys=${volleyTicks.length} minGapTicks=${minGapTicks} minGapMs=${(minGapTicks * STEP_MS).toFixed(2)} firstPairGapTicks=${volleyTicks[1] - volleyTicks[0]}`
    );
});

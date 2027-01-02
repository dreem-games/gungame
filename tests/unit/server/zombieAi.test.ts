import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSegmentBlocked } from '../../../server/bossAi.ts';
import { createZombieAiState, stepZombieAi } from '../../../server/zombieAi.ts';
import {
    BOSS_ID,
    ZOMBIE_ATTACK_RANGE,
    ZOMBIE_GUNSHOT_HEARING_RANGE,
    ZOMBIE_MEMORY_ARRIVE_RADIUS,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_RADIUS,
    ZOMBIE_REPATH_MS,
    ZOMBIE_TARGET_MEMORY_MS,
    ZOMBIE_TURN_RAD_PER_SEC,
    ZOMBIE_VISION_RANGE
} from '../../../shared/constants.ts';
import { makeBoxShape, resolveCircle } from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';

const STEP = 1 / 60;

test('zombieAi: в открытом поле преследует ближайшую видимую цель на скорости ZOMBIE_MOVE_SPEED и плавно поворачивает корпус', () => {
    const ai = createZombieAiState(0);
    const first = stepZombieAi(ai, {
        x: 3000,
        y: 3000,
        rotation: Math.PI / 2,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 3400, y: 3000 }]
    });
    assert.ok(
        Math.abs(Math.PI / 2 - first.rotation) <= ZOMBIE_TURN_RAD_PER_SEC * STEP + 1e-9,
        'поворот ограничен скоростью turnTowards'
    );
    assert.ok(Math.abs(first.rotation) < Math.PI / 2, 'корпус начал доворачиваться к цели');

    let x = 3000;
    let y = 3000;
    let rot = 0;
    for (let i = 1; i <= 60; i++) {
        const d = stepZombieAi(ai, {
            x,
            y,
            rotation: rot,
            nowMs: i * (1000 / 60),
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles: [],
            targets: [
                { id: 'far', x: 5000, y: 3000 },
                { id: 'p1', x: 3400, y: 3000 }
            ]
        });
        assert.ok(Math.abs(Math.hypot(d.vx, d.vy) - ZOMBIE_MOVE_SPEED) < 1e-6);
        x += d.vx * STEP;
        y += d.vy * STEP;
        rot = d.rotation;
    }
    assert.ok(x > 3000 + 250, `зомби приблизился к цели по X: ${x}`);
    assert.ok(Math.abs(y - 3000) < 2, `не ушёл в сторону от ближайшей цели: y=${y}`);
    assert.equal(ai.targetId, 'p1');
});

test('zombieAi: на дистанции удара останавливается, без целей стоит, переключает цель с гистерезисом', () => {
    const ai = createZombieAiState(0);
    const stand = stepZombieAi(ai, {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 3000 + ZOMBIE_ATTACK_RANGE * 0.5, y: 3000 }]
    });
    assert.deepEqual(stand, { vx: 0, vy: 0, rotation: 0 });

    const idle = stepZombieAi(ai, {
        x: 3000,
        y: 3000,
        rotation: 0.4,
        nowMs: 10,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: []
    });
    assert.equal(idle.vx, 0);
    assert.equal(idle.vy, 0);
    assert.equal(ai.targetId, null);

    const tieA = stepZombieAi(createZombieAiState(0), {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [
            { id: 'p2', x: 3000 + ZOMBIE_ATTACK_RANGE * 4, y: 3000 },
            { id: 'p1', x: 3000 - ZOMBIE_ATTACK_RANGE * 4, y: 3000 }
        ]
    });
    assert.ok(tieA.vx < 0, 'при равной дистанции детерминированный tie-break по меньшему id');
});

test('zombieAi: зрение работает только на дистанции ≤ ZOMBIE_VISION_RANGE и при прямой видимости (LOS)', () => {
    const farDist = ZOMBIE_VISION_RANGE + 300;
    const farAi = createZombieAiState(0);
    const far = stepZombieAi(farAi, {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 3000 + farDist, y: 3000 }]
    });
    assert.deepEqual(far, { vx: 0, vy: 0, rotation: 0 }, 'игрок дальше зрения и без выстрела не виден — зомби стоит');
    assert.equal(farAi.targetId, null);

    const wall = makeBoxShape('wall', 3300, 3000, 30, 400, 0);
    const blindAi = createZombieAiState(0);
    const hidden = stepZombieAi(blindAi, {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [wall],
        targets: [{ id: 'p1', x: 3600, y: 3000 }] // 600 px < VISION_RANGE, but behind the wall
    });
    assert.equal(hidden.vx, 0);
    assert.equal(hidden.vy, 0);
    assert.equal(blindAi.targetId, null, 'сквозь стену на дистанции зрения игрок не воспринимается');

    const losAi = createZombieAiState(0);
    const seen = stepZombieAi(losAi, {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: 16,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [wall],
        targets: [{ id: 'p1', x: 3200, y: 3550 }] // beside the wall on the zombie side: clear LOS, distance < VISION_RANGE
    });
    assert.ok(Math.hypot(seen.vx, seen.vy) > 0, 'тот же игрок при открытом LOS сразу преследуется');
});

test('zombieAi: слух на реальный выстрел в радиусе слуха ведёт к позиции выстрела, далёкие/чужие звуки игнорируются', () => {
    const wall = makeBoxShape('wall', 3000, 3000, 30, 500, 0);
    const shotX = 2000 + ZOMBIE_GUNSHOT_HEARING_RANGE - 100;
    const heardAi = createZombieAiState(0);
    const heard = stepZombieAi(heardAi, {
        x: 2000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [wall],
        targets: [{ id: 'p1', x: shotX, y: 3000 }],
        gunshots: [{ playerId: 'p1', x: shotX, y: 3000 }]
    });
    assert.ok(heard.vx > 0, 'выстрел в радиусе слуха за стеной привлекает зомби (идёт вправо к точке выстрела)');
    assert.equal(heardAi.targetId, 'p1');
    assert.equal(heardAi.lastKnownX, shotX);

    const outOfHearAi = createZombieAiState(0);
    const farShotX = 2000 + ZOMBIE_GUNSHOT_HEARING_RANGE + 50;
    const outOfHear = stepZombieAi(outOfHearAi, {
        x: 2000,
        y: 3000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: farShotX, y: 3000 }],
        gunshots: [{ playerId: 'p1', x: farShotX, y: 3000 }]
    });
    assert.equal(outOfHear.vx, 0, 'выстрел за пределами ZOMBIE_GUNSHOT_HEARING_RANGE не слышен');
    assert.equal(outOfHearAi.targetId, null);
});

test('zombieAi: босс и зомби никогда не становятся целью ни через targets, ни через слух от выстрелов босса', () => {
    const ai = createZombieAiState(0);
    for (let tick = 0; tick < 60; tick++) {
        const d = stepZombieAi(ai, {
            x: 3000,
            y: 3000,
            rotation: 0,
            nowMs: tick * STEP * 1000,
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles: [],
            targets: [
                { id: BOSS_ID, x: 3200, y: 3000 },
                { id: 'zombie-2', x: 2800, y: 3000 }
            ],
            gunshots: [{ playerId: BOSS_ID, x: 3100, y: 3000 }]
        });
        assert.equal(d.vx, 0);
        assert.equal(d.vy, 0);
        assert.equal(ai.targetId, null);
    }
});

test('zombieAi: честная память — после потери LOS идёт к последней известной точке, не следит за скрытым игроком и останавливается', () => {
    const openFieldAi = createZombieAiState(0);
    // First tick: the player is visible in the open and updates lastKnown.
    stepZombieAi(openFieldAi, {
        x: 2000,
        y: 2000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 2600, y: 2000 }]
    });
    // Place cover directly between zombie and player, then move the player behind it along an arc outside LOS.
    const cover = makeBoxShape('cover', 2300, 2000, 80, 500, 0);
    const hideTargets = [{ id: 'p1', x: 2450, y: 2350 }]; // beyond the cover edge: LOS from (2000, 2000) is blocked
    assert.ok(isSegmentBlocked(2000, 2000, hideTargets[0].x, hideTargets[0].y, [cover], 2), 'проверка: LOS закрыт');
    let px = 2000;
    let py = 2000;
    for (let t = 1; t <= 45; t++) {
        const d = stepZombieAi(openFieldAi, {
            x: px,
            y: py,
            rotation: 0,
            nowMs: t * (1000 / 60),
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles: [cover],
            targets: hideTargets
        });
        px += d.vx * STEP;
        py += d.vy * STEP;
        if (isSegmentBlocked(px, py, hideTargets[0].x, hideTargets[0].y, [cover], 2)) {
            assert.equal(
                openFieldAi.lastKnownX,
                2600,
                'lastKnownX остался последней виденной точкой 2600, а не скрытым 2450'
            );
            assert.equal(openFieldAi.lastKnownY, 2000, 'lastKnownY остался 2000, а не скрытым 2350');
        }
    }

    // 3. After ZOMBIE_TARGET_MEMORY_MS without renewed sight/shots, the target is cleared and the zombie stops.
    const expired = stepZombieAi(openFieldAi, {
        x: px,
        y: py,
        rotation: 0.3,
        nowMs: ZOMBIE_TARGET_MEMORY_MS + 100,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [cover],
        targets: hideTargets
    });
    assert.equal(expired.vx, 0);
    assert.equal(expired.vy, 0);
    assert.ok(Math.abs(expired.rotation - 0.3) < 1e-9);
    assert.equal(openFieldAi.targetId, null);

    // 4. Reaching within ZOMBIE_MEMORY_ARRIVE_RADIUS of the remembered point without LOS also clears the target and stops the zombie.
    const arriveAi = createZombieAiState(0);
    stepZombieAi(arriveAi, {
        x: 2000,
        y: 2000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 2500, y: 2000 }]
    });
    const arrive = stepZombieAi(arriveAi, {
        x: 2500 - ZOMBIE_MEMORY_ARRIVE_RADIUS * 0.5,
        y: 2000,
        rotation: 0,
        nowMs: 200,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [makeBoxShape('box', 2460, 2000, 10, 60, 0)],
        targets: [{ id: 'p1', x: 2600, y: 2000 }] // nearby, but behind a box without LOS
    });
    assert.equal(arrive.vx, 0, 'дойдя до точки памяти, зомби не идёт сквозь препятствие вслед за невидимым игроком');
    assert.equal(arriveAi.targetId, null);

    // 5. Another shot by this player within hearing range updates the point and wakes the zombie again.
    const wake = stepZombieAi(arriveAi, {
        x: 2464,
        y: 2000,
        rotation: 0,
        nowMs: 400,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [makeBoxShape('box', 2560, 2000, 10, 60, 0)],
        targets: [{ id: 'p1', x: 2900, y: 2000 }],
        gunshots: [{ playerId: 'p1', x: 2900, y: 2000 }]
    });
    assert.ok(wake.vx > 0, 'новый выстрел снова задаёт направление к позиции выстрела');
    assert.equal(arriveAi.lastKnownX, 2900);
});

test('zombieAi: A* и локальный обход ведут зомби вокруг длинной стены к точке выстрела/видимой цели без прохода сквозь препятствие', () => {
    const obstacles: ColliderShape[] = [];
    for (let y = 2400; y <= 3600; y += 64) {
        obstacles.push(makeBoxShape(`wall-${y}`, 3250, y, 32, 32, 0));
    }
    const target = { id: 'p1', x: 3600, y: 3000 };
    const ai = createZombieAiState(0);
    let x = 2900;
    let y = 3000;
    let rotation = 0;
    let nowMs = 0;

    for (let tick = 1; tick <= 60 * 20; tick++) {
        nowMs = tick * (1000 / 60);
        const d = stepZombieAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles,
            targets: [target],
            // The player fires periodically until the zombie sees them directly around the wall.
            gunshots: tick % 30 === 1 ? [{ playerId: 'p1', x: target.x, y: target.y }] : []
        });
        rotation = d.rotation;
        const nx = x + d.vx * STEP;
        const ny = y + d.vy * STEP;
        const res = resolveCircle(nx, ny, ZOMBIE_RADIUS, obstacles, 6144);
        x = res.x;
        y = res.y;
        for (const w of obstacles) {
            assert.ok(
                Math.hypot(x - w.x, y - w.y) > ZOMBIE_RADIUS + 10,
                `зомби не залез внутрь блока стены (${x.toFixed(1)}, ${y.toFixed(1)})`
            );
        }
        const dist = Math.hypot(target.x - x, target.y - y);
        if (dist <= ZOMBIE_ATTACK_RANGE * 0.85) break;
    }

    assert.ok(
        Math.hypot(target.x - x, target.y - y) <= ZOMBIE_ATTACK_RANGE,
        `зомби обошёл стену и дошёл до игрока: dist=${Math.hypot(target.x - x, target.y - y).toFixed(1)}`
    );
});

test('zombieAi: остановка для удара требует прострела — за углом бункера зомби не замирает, а выходит на чистый удар', () => {
    const obstacles: ColliderShape[] = [makeBoxShape('bunker', 3200, 3000, 64, 64, 0.6)];
    const target = { id: 'p1', x: 3115, y: 3056 };
    let x = 3102;
    let y = 2980;
    const dist = Math.hypot(target.x - x, target.y - y);
    assert.ok(dist < ZOMBIE_ATTACK_RANGE * 0.9, `старт ближе дистанции останова: ${dist}`);
    assert.ok(isSegmentBlocked(x, y, target.x, target.y, obstacles, 2), 'на старте сегмент удара закрыт укрытием');

    const ai = createZombieAiState(0);
    let nowMs = 0;
    let reachedClearHit = false;
    for (let tick = 1; tick <= 300; tick++) {
        nowMs = tick * (1000 / 60);
        const d = stepZombieAi(ai, {
            x,
            y,
            rotation: 0,
            nowMs,
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles,
            targets: [target],
            gunshots: tick === 1 ? [{ playerId: 'p1', x: target.x, y: target.y }] : []
        });
        const res = resolveCircle(x + d.vx * STEP, y + d.vy * STEP, ZOMBIE_RADIUS, obstacles, 6144);
        x = res.x;
        y = res.y;
        const clearDist = Math.hypot(target.x - x, target.y - y);
        if (clearDist <= ZOMBIE_ATTACK_RANGE && !isSegmentBlocked(x, y, target.x, target.y, obstacles, 2)) {
            reachedClearHit = true;
            break;
        }
    }
    assert.ok(reachedClearHit, 'зомби обошёл угол укрытия и встал в точку чистого melee-удара за ≤ 5 с');

    const clearStop = stepZombieAi(createZombieAiState(0), {
        x: 3000,
        y: 3000,
        rotation: 0,
        nowMs: nowMs + 16,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles: [],
        targets: [{ id: 'p1', x: 3040, y: 3000 }]
    });
    assert.deepEqual(clearStop, { vx: 0, vy: 0, rotation: 0 }, 'при чистом простреле на близкой дистанции зомби стоит');
});

test('zombieAi: перестроение A* не чаще ZOMBIE_REPATH_MS и с учётом staggerMs, даже при спаме выстрелов и пустом пути', () => {
    // A sealed ring around the target: findBossPath returns [], so the path is empty on every tick.
    const obstacles: ColliderShape[] = [];
    for (let i = 0; i < 40; i++) {
        const a = (i / 40) * Math.PI * 2;
        obstacles.push(makeBoxShape(`ring-${i}`, 3000 + Math.cos(a) * 200, 3000 + Math.sin(a) * 200, 60, 60, a));
    }
    const target = { id: 'p1', x: 3000, y: 3000 };
    const ai = createZombieAiState(0, 173);
    const baseInput = {
        x: 2500,
        y: 3000,
        rotation: 0,
        dtSeconds: STEP,
        worldSize: 6144,
        obstacles,
        targets: [target],
        gunshots: [{ playerId: 'p1', x: 3000, y: 3000 }]
    };

    stepZombieAi(ai, { ...baseInput, nowMs: 50 });
    assert.equal(ai.repathAtMs, 173, 'до истечения staggerMs путь не перестраивается раньше времени');
    assert.equal(ai.path.length, 0);

    stepZombieAi(ai, { ...baseInput, nowMs: 200 });
    assert.equal(ai.path.length, 0, 'цель внутри герметичного кольца недостижима');
    assert.equal(ai.repathAtMs, 200 + ZOMBIE_REPATH_MS);

    for (const t of [250, 400, 850]) {
        stepZombieAi(ai, { ...baseInput, nowMs: t });
        assert.equal(ai.repathAtMs, 200 + ZOMBIE_REPATH_MS, `пустой путь не вызывает A* повторно на тике ${t} мс`);
    }

    stepZombieAi(ai, { ...baseInput, nowMs: 901 });
    assert.equal(ai.repathAtMs, 901 + ZOMBIE_REPATH_MS, 'после ZOMBIE_REPATH_MS поиск пути повторяется');
});

function runDeterministicPath() {
    const ai = createZombieAiState(0, 137);
    const out = [];
    let x = 2000;
    let y = 2200;
    for (let i = 1; i <= 120; i++) {
        const d = stepZombieAi(ai, {
            x,
            y,
            rotation: i * 0.02,
            nowMs: i * (1000 / 60),
            dtSeconds: STEP,
            worldSize: 6144,
            obstacles: [makeBoxShape('b1', 2300, 2300, 64, 64, 0.2)],
            targets: [{ id: 'p1', x: 2700, y: 2500 }],
            gunshots: i % 20 === 0 ? [{ playerId: 'p1', x: 2700, y: 2500 }] : []
        });
        x += d.vx * STEP;
        y += d.vy * STEP;
        out.push(d);
    }
    return out;
}

test('zombieAi: детерминизм при одинаковой последовательности входов', () => {
    assert.deepEqual(runDeterministicPath(), runDeterministicPath());
});

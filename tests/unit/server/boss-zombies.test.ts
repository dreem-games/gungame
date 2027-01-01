import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { createBossAiState, hasBossLineOfSight, retargetBossOnHit, stepBossAi } from '../../../server/bossAi.ts';
import type { BossTargetState } from '../../../server/bossAi.ts';
import { World } from '../../../server/World.ts';
import {
    BOSS_FIRE_RANGE,
    BOSS_ID,
    BOSS_ZOMBIE_AGGRO_RANGE,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE,
    isZombieId
} from '../../../shared/constants.ts';
import { bossArmMuzzlePosition, borderWallShapes, makeBoxShape } from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

import { placePlayerWithViewRadius } from './worldTestUtils.ts';

const baseTargets = () => borderWallShapes(WORLD_SIZE);

function meanDirY(list: { shot: { dirY: number } | null }[]): number {
    const shots = list.map((d) => d.shot).filter((s) => s !== null);
    assert.ok(shots.length >= 4, 'достаточно выстрелов для проверки среднего упреждения');
    return shots.reduce((acc, s) => acc + s.dirY, 0) / shots.length;
}

function runStationaryBoss(opts: {
    bossX: number;
    bossY: number;
    ticks: number;
    obstacles?: readonly ColliderShape[];
    humans: () => BossTargetState[];
    zombies: () => BossTargetState[];
}) {
    const ai = createBossAiState(0);
    const obstacles = opts.obstacles ?? baseTargets();
    const rng = mulberry32(5);
    let rotation = 0;
    const decisions = [];
    for (let i = 1; i <= opts.ticks; i++) {
        const d = stepBossAi(ai, {
            x: opts.bossX,
            y: opts.bossY,
            rotation,
            nowMs: i * 16.6667,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: opts.humans(),
            zombies: opts.zombies(),
            rng
        });
        rotation = d.rotation;
        decisions.push({ ...d, rotation });
    }
    return { ai, decisions };
}

test('bossAi против зомби: близкий видимый зомби получает огонь с прострелом дул и упреждением скорости цели', () => {
    const bx = 3000;
    const by = 3000;
    const dist = 500; // внутри BOSS_ZOMBIE_AGGRO_RANGE (1200) и BOSS_FIRE_RANGE (1250)
    assert.ok(dist < BOSS_ZOMBIE_AGGRO_RANGE && dist < BOSS_FIRE_RANGE);

    const moving = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 120,
        humans: () => [],
        zombies: () => [{ id: 'zombie-1', x: bx + dist, y: by, vx: 0, vy: 300 }]
    });
    assert.equal(moving.ai.targetId, 'zombie-1');
    const movingShots = moving.decisions.filter((d) => d.shot !== null);
    assert.ok(movingShots.length >= 4, `босс реально стреляет по зомби (выстрелов ${movingShots.length})`);

    // Каждый shot рождается ровно из одного из двух дул в момент выстрела.
    for (const d of movingShots) {
        const s = d.shot;
        assert.ok(s);
        const mt = bossArmMuzzlePosition(bx, by, d.rotation, d.armAngles[0], -1);
        const mb = bossArmMuzzlePosition(bx, by, d.rotation, d.armAngles[1], 1);
        const nearMuzzle = Math.min(Math.hypot(s.x - mt.x, s.y - mt.y), Math.hypot(s.x - mb.x, s.y - mb.y));
        assert.ok(nearMuzzle < 1e-6, `выстрел рождается строго в дуле (отклонение ${nearMuzzle})`);
        assert.ok(Math.abs(Math.hypot(s.dirX, s.dirY) - 1) < 1e-9, 'направление выстрела нормализовано');
    }
    // Упреждение: чередование верхнего/нижнего дула гасит боковой сдвиг дул в среднем по знаку dirY,
    // поэтому средний dirY у движущегося поперёк зомби (vy=+300) заметно больше, чем у неподвижного.
    const still = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 120,
        humans: () => [],
        zombies: () => [{ id: 'zombie-1', x: bx + dist, y: by, vx: 0, vy: 0 }]
    });
    const meanMoving = meanDirY(movingShots);
    const meanStill = meanDirY(still.decisions);
    assert.ok(
        Math.abs(meanStill) < 0.02,
        `по неподвижному зомби средний вертикальный угол близок к нулю: ${meanStill}`
    );
    assert.ok(
        meanMoving > meanStill + 0.02,
        `упреждение скорости зомби смещает средний угол вперёд: ${meanMoving} > ${meanStill}`
    );

    // Честное доказательство попаданий: в реальном World с настоящими телами и пулями зомби получает урон от огня босса.
    {
        const world = new World({ seed: 5, mapSeed: 42, bossCount: 1, zombieCount: 2 });
        for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
        world.respawning.clear();
        world.drainEvents();
        placePlayerWithViewRadius(world, 'p1', 500, 500);
        let nowMs = 0;
        for (let i = 0; i < 2; i++) {
            nowMs += STEP_MS;
            world.step(STEP_SECONDS, nowMs);
            world.drainEvents();
        }
        const boss = world.boss;
        assert.ok(boss && boss.inWorld);
        Matter.Body.setPosition(boss.body, { x: bx, y: by });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        Matter.Body.setAngle(boss.body, 0);
        const zb = world.zombies.find((z) => z.inWorld);
        assert.ok(zb && zb.inWorld, 'живой зомби в физическом мире для проверки урона');
        Matter.Body.setPosition(zb.body, { x: bx + dist, y: by });
        Matter.Body.setVelocity(zb.body, { x: 0, y: 0 });
        for (const z of world.zombies) {
            if (z !== zb && z.inWorld) Matter.Body.setPosition(z.body, { x: 5000, y: 5000 });
        }
        world.drainEvents();
        const hpStart = zb.hp;
        let hurtAtMs = -1;
        let worldShots = 0;
        for (let t = 1; t <= 360; t++) {
            nowMs += STEP_MS;
            world.step(STEP_SECONDS, nowMs);
            for (const ev of world.drainEvents()) {
                if (ev.type === 'playerShot' && ev.playerId === BOSS_ID) worldShots += 1;
            }
            if (zb.hp < hpStart && hurtAtMs < 0) hurtAtMs = t * STEP_MS;
        }
        assert.ok(worldShots > 0, `в World босс стреляет по зомби (playerShot=${worldShots})`);
        assert.ok(
            hurtAtMs > 0 && hurtAtMs <= 3000,
            `пули босса реально наносят урон зомби в World: первый урон на ${hurtAtMs.toFixed(1)} мс (≤ 3000), hp ${hpStart} → ${zb.hp}`
        );
    }
});

test('bossAi против зомби: далёкий (> BOSS_ZOMBIE_AGGRO_RANGE) или скрытый укрытием зомби игнорируется без охоты и выстрелов', () => {
    const bx = 3000;
    const by = 3000;
    const far = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 120,
        humans: () => [],
        zombies: () => [{ id: 'zombie-far', x: bx + BOSS_ZOMBIE_AGGRO_RANGE + 200, y: by, vx: 0, vy: 0 }]
    });
    for (const d of far.decisions) {
        assert.equal(d.mode, 'idle', 'по далёкому зомби босс остаётся в idle, не переходит в hunt/flush/engage');
        assert.equal(d.vx, 0);
        assert.equal(d.vy, 0);
        assert.equal(d.shot, null);
    }
    assert.equal(far.ai.targetId, null);

    // Близкий по дистанции зомби, но за широким укрытием — босс не видит и не ходит в обход на него.
    const wall = makeBoxShape('bunker-wall', bx + 150, by, 60, 400, 0);
    assert.ok(!hasBossLineOfSight(bx, by, bx + 400, by, [wall, ...baseTargets()]));
    const covered = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 120,
        obstacles: [wall, ...baseTargets()],
        humans: () => [],
        zombies: () => [{ id: 'zombie-hidden', x: bx + 400, y: by, vx: 0, vy: 0 }]
    });
    assert.equal(covered.ai.targetId, null);
    assert.ok(covered.decisions.every((d) => d.mode === 'idle' && d.shot === null));
});

test('bossAi против зомби: выбор по близости видимых целей, удержание ближнего человека и мгновенный сброс зомби при потере LOS', () => {
    const bx = 3000;
    const by = 3000;

    // Ближний зомби (500) против дальнего видимого человека (1800) — цель зомби.
    const zCloser = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 10,
        humans: () => [{ id: 'p1', x: bx + 1800, y: by, vx: 0, vy: 0 }],
        zombies: () => [{ id: 'zombie-1', x: bx, y: by + 500, vx: 0, vy: 0 }]
    });
    assert.equal(zCloser.ai.targetId, 'zombie-1', 'ближний видимый зомби перехватывает огонь у дальнего человека');

    // Ближний видимый человек (300) против зомби (800) — человек удерживается.
    const hCloser = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 20,
        humans: () => [{ id: 'p1', x: bx + 300, y: by, vx: 0, vy: 0 }],
        zombies: () => [{ id: 'zombie-1', x: bx, y: by + 800, vx: 0, vy: 0 }]
    });
    assert.equal(hCloser.ai.targetId, 'p1', 'более близкий видимый человек приоритетнее зомби');

    // Человек за стеной (нет LOS), зомби на LOS рядом — босс ведёт огонь по зомби, а не бежит в hunt к человеку.
    const wall = makeBoxShape('h-cover', bx + 600, by, 50, 500, 0);
    const hiddenHuman = runStationaryBoss({
        bossX: bx,
        bossY: by,
        ticks: 10,
        obstacles: [wall, ...baseTargets()],
        humans: () => [{ id: 'p1', x: bx + 1500, y: by, vx: 0, vy: 0 }],
        zombies: () => [{ id: 'zombie-1', x: bx, y: by + 500, vx: 0, vy: 0 }]
    });
    assert.equal(hiddenHuman.ai.targetId, 'zombie-1');

    // Зомби цель отпускается в тот же тик при потере LOS (без hunt), и целью становится видимый человек.
    const ai = createBossAiState(0);
    const obstacles = [...baseTargets()];
    const t0 = 100;
    stepBossAi(ai, {
        x: bx,
        y: by,
        rotation: 0,
        nowMs: t0,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: [{ id: 'p1', x: bx + 900, y: by, vx: 0, vy: 0 }],
        zombies: [{ id: 'zombie-1', x: bx, y: by + 400, vx: 0, vy: 0 }],
        rng: mulberry32(1)
    });
    assert.equal(ai.targetId, 'zombie-1');

    obstacles.push(makeBoxShape('z-cover', bx, by + 200, 80, 30, 0));
    const after = stepBossAi(ai, {
        x: bx,
        y: by,
        rotation: 0,
        nowMs: t0 + 20, // меньше BOSS_THINK_INTERVAL_MS — сброс должен произойти вне тика think
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: [{ id: 'p1', x: bx + 900, y: by, vx: 0, vy: 0 }],
        zombies: [{ id: 'zombie-1', x: bx, y: by + 400, vx: 0, vy: 0 }],
        rng: mulberry32(1)
    });
    const currentId: string | null = ai.targetId;
    assert.notEqual(currentId, 'zombie-1', 'при потере LOS на зомби цель зомби сброшена сразу, без погони');
    assert.equal(after.mode === 'engage', true, 'босс переходит к ближнему видимому человеку в режиме engage');
});

test('retargetBossOnHit: попадание пули игрока переключает только на игроков и никогда на зомби', () => {
    const ai = createBossAiState(0);
    ai.targetId = 'zombie-1';
    const bx = 3000;
    const by = 3000;

    // Стрелок с id зомби игнорируется полностью.
    const fromZombie = retargetBossOnHit(ai, 1000, bx, by, 1, 0, 'zombie-9', [
        { id: 'zombie-9', x: bx - 300, y: by, vx: 0, vy: 0 },
        { id: 'p2', x: bx - 600, y: by, vx: 0, vy: 0 }
    ]);
    assert.equal(fromZombie, false);
    assert.equal(ai.targetId, 'zombie-1');

    // Пуля игрока p2 с запада (летит на восток dirX=1): конус прилёта на западе. Рядом на западе стоит зомби-ловушка
    // (в 100 px — ближе любого человека), но retarget обязан выбрать именно человека p2, а не ближнего зомби.
    const fromPlayer = retargetBossOnHit(ai, 1000, bx, by, 1, 0, 'p2', [
        { id: 'zombie-1', x: bx + 400, y: by, vx: 0, vy: 0 },
        { id: 'zombie-trap', x: bx - 100, y: by, vx: 0, vy: 0 },
        { id: 'p2', x: bx - 700, y: by, vx: 0, vy: 0 }
    ]);
    assert.equal(fromPlayer, true);
    assert.equal(ai.targetId, 'p2');
    assert.ok(!isZombieId(ai.targetId ?? ''));
});

import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerBoss } from '../../../server/World.ts';
import { createZombieBossAiState } from '../../../server/zombieBossAi.ts';
import {
    BOSS_ID,
    KNOCKBACK_DECAY_PER_SEC,
    PLAYER_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    THIN_WALL_SEGMENT_SIZE,
    ZB_BULL_KNOCKBACK_SPEED,
    ZB_BULL_HIT_DAMAGE,
    ZB_LUNGE_KNOCKBACK_SPEED,
    ZB_LUNGE_DAMAGE,
    ZB_MELEE_KNOCKBACK_SPEED,
    ZOMBIE_BOSS_MAX_HP,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';

import { baseInput, connectedPlayerCount, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function pin(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function spawnZombieBossAt(world: World, x: number, y: number, hpRatio: number): ServerBoss {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount: 1');
    boss.kind = 'zombie';
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
    }
    boss.everSpawned = true;
    pin(boss.body, x, y);
    Matter.Body.setAngle(boss.body, 0);
    boss.knockback = { x: 0, y: 0 };
    boss.zbDeathExplodeAtMs = 0;
    boss.hp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(connectedPlayerCount(world)) * hpRatio;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    boss.teleportSeq += 1;
    world.drainEvents();
    return boss;
}

function traceThinWallKnockback(
    ks: number,
    run: boolean,
    d: number,
    angDeg: number
): { minProj: number; crossed: boolean } {
    const world = makeCleanWorld(7);
    const cx = 3072;
    const cy = 3072;
    const a = (angDeg * Math.PI) / 180;
    const nX = Math.sin(a);
    const nY = -Math.cos(a);
    const offset = THIN_WALL_SEGMENT_SIZE / 2 + d + PLAYER_RADIUS;
    for (let i = -12; i <= 12; i++) {
        world.spawnObject('thinWall', cx + Math.cos(a) * i * 32, cy + Math.sin(a) * i * 32, a);
    }
    const p = placePlayer(world, 'victim', cx + nX * offset, cy + nY * offset);
    p.cheats.invincible = true;
    p.knockback.x = -nX * ks;
    p.knockback.y = -nY * ks;

    let minProj = offset;
    for (let t = 1; t <= 30; t++) {
        world.applyInput(
            p,
            baseInput({
                seq: t,
                moveX: run ? -nX : 0,
                moveY: run ? -nY : 0,
                aimAngle: Math.atan2(-nY, -nX),
                running: run
            })
        );
        world.step(STEP_SECONDS, 1000 + t * STEP_MS);
        const pos = p.body.position;
        const projN = (pos.x - cx) * nX + (pos.y - cy) * nY;
        if (projN < minProj) minProj = projN;
        assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y), 'позиция игрока конечна');
    }
    return { minProj, crossed: minProj < -(THIN_WALL_SEGMENT_SIZE / 2 + PLAYER_RADIUS) };
}

test('P1-1 отброс босса (2000/2400/2600 px/s) с бегом и без пробивает thinWall: swept-стоп держит игрока на своей стороне', () => {
    const cases: Array<[number, boolean, string]> = [
        [ZB_MELEE_KNOCKBACK_SPEED, true, 'melee kb + run'],
        [ZB_LUNGE_KNOCKBACK_SPEED, true, 'lunge kb + run'],
        [ZB_BULL_KNOCKBACK_SPEED, true, 'bull kb + run'],
        [ZB_LUNGE_KNOCKBACK_SPEED, false, 'lunge kb only'],
        [ZB_BULL_KNOCKBACK_SPEED, false, 'bull kb only']
    ];
    for (const [ks, run, label] of cases) {
        let crossedCount = 0;
        let minProjOverall = Number.POSITIVE_INFINITY;
        for (const ang of [0, 15, 30, 45, 60, 75]) {
            for (const d of [5, 20, 40, 60, 100]) {
                const r = traceThinWallKnockback(ks, run, d, ang);
                if (r.crossed) crossedCount += 1;
                minProjOverall = Math.min(minProjOverall, r.minProj);
            }
        }
        assert.equal(crossedCount, 0, `${label}: ни одного перескока через thinWall (crossed=${crossedCount}/30)`);
        assert.ok(
            minProjOverall > PLAYER_RADIUS,
            `${label}: центр игрока остаётся на своей стороне стены с зазором (minProj=${minProjOverall.toFixed(2)})`
        );
    }
});

test('P1-1 реальный удар lunge/bull зомби-босса у thinWall отбрасывает в стену, но не насквозь сквозь неё', () => {
    for (const kind of ['lunge', 'bull'] as const) {
        const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
        for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
        world.respawning.clear();
        world.drainEvents();

        // Vertical wall of 41 thinWall segments at x = 3072 (±640 px along Y).
        const wallX = 3072;
        const lineY = 3072;
        for (let i = -20; i <= 20; i++) {
            world.spawnObject('thinWall', wallX, lineY + i * 32, 0);
        }
        // Player between boss (left) and wall (right). For lunge, put the wall beyond the boss's isCirclePathClear corridor
        // so the real AI chooses lunge and knockback points into the wall; for bull, place it nearer the face.
        const d = kind === 'lunge' ? 150 : 60;
        const startX = wallX - (THIN_WALL_SEGMENT_SIZE / 2 + d + PLAYER_RADIUS);
        const p = placePlayer(world, 'victim', startX, lineY);
        world.step(STEP_SECONDS, STEP_MS);

        // Boss left of the player faces +X (wall behind the player, boss→player LOS clear).
        const bossDist = kind === 'lunge' ? 300 : 600;
        spawnZombieBossAt(world, startX - bossDist, lineY, kind === 'lunge' ? 0.4 : 0.2);

        let now = world.lastNowMs;
        let hit = false;
        for (let i = 0; i < 240 && !hit; i++) {
            pin(p.body, startX, lineY);
            now += STEP_MS;
            world.step(STEP_SECONDS, now);
            p.hp = 100;
            const dmg = kind === 'lunge' ? ZB_LUNGE_DAMAGE : ZB_BULL_HIT_DAMAGE;
            if (world.drainEvents().some((e) => e.type === 'playerDamaged' && e.id === p.id && e.damage === dmg)) {
                hit = true;
            }
        }
        assert.ok(hit, `${kind}: зомби-босс реально попал по игроку у стены`);

        // For 30 ticks after the real hit, run along knockback (+X) into the wall, maintaining HP against fire/repeated hits.
        let maxRelToWall = Number.NEGATIVE_INFINITY;
        let crossed = 0;
        for (let t = 1; t <= 30; t++) {
            p.hp = 100;
            world.applyInput(p, baseInput({ seq: t, moveX: 1, moveY: 0, aimAngle: 0, running: true }));
            now += STEP_MS;
            world.step(STEP_SECONDS, now);
            const projFromLine = p.body.position.x - wallX;
            maxRelToWall = Math.max(maxRelToWall, projFromLine);
            if (projFromLine > THIN_WALL_SEGMENT_SIZE / 2 + PLAYER_RADIUS) crossed += 1;
        }
        assert.equal(crossed, 0, `${kind}: 0 тиков на дальней стороне стены после реального удара`);
        assert.ok(
            maxRelToWall < -PLAYER_RADIUS,
            `${kind}: игрок остался по исходную сторону стены (maxPos−wallX=${maxRelToWall.toFixed(2)} px)`
        );
    }
});

test('P1-1 прижатие вплотную к thinWall: реальные удары босса melee/lunge/bull без инъекций knockback не пробивают стену', () => {
    for (const kindTarget of ['jab/melee', 'lunge', 'bull'] as const) {
        let crossCount = 0;
        let hitRuns = 0;
        let contactAtHitRuns = 0;
        for (let i = 0; i < 40; i++) {
            const w = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
            for (const id of w.worldObjects.keys()) w.removeWorldObjectNow(id);
            w.respawning.clear();
            w.drainEvents();
            const wallX = 3072;
            const segCount = kindTarget === 'lunge' ? 25 : 15;
            for (let k = -segCount; k <= segCount; k++) w.spawnObject('thinWall', wallX, 3072 + k * 32, 0);
            // nSign points from the wall axis toward the player; lunge runs into the wall from -X (an angled lunge catches them there).
            const nSign = kindTarget === 'lunge' ? -1 : 1;
            const startX =
                kindTarget === 'lunge'
                    ? wallX + nSign * (THIN_WALL_SEGMENT_SIZE / 2 + PLAYER_RADIUS + 120 + (i % 4) * 30)
                    : wallX + nSign * 50;
            const py = kindTarget === 'lunge' ? 3072 + ((i * 41) % 200) - 100 : 3072 + ((i * 37) % 500) - 250;
            const p = placePlayer(w, 'v', startX, py);
            p.cheats.invincible = true;
            p.nextRegenAtMs = Infinity;
            p.viewRadius = 2715;
            const boss = w.boss;
            assert.ok(boss, 'мир с боссом');
            boss.kind = 'zombie';
            if (!boss.inWorld) {
                Matter.Composite.add(w.engine.world, boss.body);
                boss.inWorld = true;
            }
            boss.everSpawned = true;
            const hpRatio = kindTarget === 'jab/melee' ? 1 : kindTarget === 'lunge' ? 0.4 : 0.15;
            const scaledHp = ZOMBIE_BOSS_MAX_HP * hpRatio;
            boss.hp = scaledHp;
            const startDist =
                kindTarget === 'jab/melee' ? 130 + (i % 4) * 10 : kindTarget === 'lunge' ? 320 : 300 + (i % 5) * 40;
            const bLat = kindTarget === 'lunge' ? ((i % 9) - 4) * 50 : 0;
            pin(boss.body, startX + nSign * startDist, py + bLat);
            boss.zbAi = createZombieBossAiState(0, boss.body.position.x, py + bLat);

            let lastAtkKind: string | null = null;
            let hitTick = -1;
            let crossed = false;
            // No player-body pinning or knockback injection: the player runs into the wall and keeps running for 30 ticks after the hit.
            for (let t = 1; t <= 900; t++) {
                w.applyInput(
                    p,
                    baseInput({
                        seq: t,
                        moveX: -nSign,
                        moveY: 0,
                        aimAngle: nSign > 0 ? Math.PI : 0,
                        running: true,
                        viewRadius: 2715
                    })
                );
                const preProjN = (p.body.position.x - wallX) * nSign;
                w.step(STEP_SECONDS, t * (1000 / 60));
                boss.hp = scaledHp;
                for (const ev of w.drainEvents()) {
                    if (ev.type === 'zombieAttack' && ev.id === BOSS_ID) lastAtkKind = ev.attackKind ?? null;
                    if (
                        ev.type === 'impact' &&
                        ev.id === BOSS_ID &&
                        ev.surface === 'flesh' &&
                        ev.damage === undefined
                    ) {
                        const isMeleeKind =
                            lastAtkKind === 'jabR' ||
                            lastAtkKind === 'jabL' ||
                            lastAtkKind === 'hookL' ||
                            lastAtkKind === 'hookR';
                        if (
                            (kindTarget === 'jab/melee' && isMeleeKind) ||
                            (kindTarget === 'lunge' && lastAtkKind === 'lunge') ||
                            (kindTarget === 'bull' && lastAtkKind === 'bull')
                        ) {
                            if (hitTick < 0) {
                                hitTick = t;
                                if (preProjN < 46) contactAtHitRuns += 1;
                            }
                        }
                    }
                }
                const projN = (p.body.position.x - wallX) * nSign;
                if (projN < -46) crossed = true;
                if (hitTick >= 0 && t - hitTick >= 30) break;
            }
            if (hitTick >= 0) hitRuns += 1;
            if (crossed) crossCount += 1;
        }
        assert.equal(hitRuns, 40, `${kindTarget}: реальный удар целевого вида в 40/40 раскладках`);
        assert.equal(
            contactAtHitRuns,
            40,
            `${kindTarget}: во всех 40 попаданиях игрок уже в естественном прижатии к стене (preProjN < 46)`
        );
        assert.equal(
            crossCount,
            0,
            `${kindTarget} из прижатия к стене: crossed=${crossCount} (реальных попаданий ${hitRuns}/40)`
        );
    }
});

test('P1-1 старт в естественном контакте с thinWall (projN < 46) под отбросом 2000/2400/2600 + бег не перескакивает стену под углами', () => {
    for (const ks of [ZB_MELEE_KNOCKBACK_SPEED, ZB_LUNGE_KNOCKBACK_SPEED, ZB_BULL_KNOCKBACK_SPEED]) {
        let minProjOverall = Number.POSITIVE_INFINITY;
        for (const angDeg of [0, 15, 30, 45, 60, 75]) {
            for (const startGap of [5, 25, 60]) {
                const world = makeCleanWorld(7);
                const cx = 3072;
                const cy = 3072;
                const a = (angDeg * Math.PI) / 180;
                const nX = Math.sin(a);
                const nY = -Math.cos(a);
                for (let i = -15; i <= 15; i++) {
                    world.spawnObject('thinWall', cx + Math.cos(a) * i * 32, cy + Math.sin(a) * i * 32, a);
                }
                const offset = THIN_WALL_SEGMENT_SIZE / 2 + startGap + PLAYER_RADIUS;
                const p = placePlayer(world, 'victim', cx + nX * offset, cy + nY * offset);
                p.cheats.invincible = true;
                // First run naturally into contact for 25 ticks, without pinning or manual knockback.
                for (let t = 1; t <= 25; t++) {
                    world.applyInput(
                        p,
                        baseInput({
                            seq: t,
                            moveX: -nX,
                            moveY: -nY,
                            aimAngle: Math.atan2(-nY, -nX),
                            running: true
                        })
                    );
                    world.step(STEP_SECONDS, 1000 + t * STEP_MS);
                }
                const contactPos = p.body.position;
                const preN = (contactPos.x - cx) * nX + (contactPos.y - cy) * nY;
                assert.ok(preN < 46, `контакт установлен естественно: preN=${preN.toFixed(2)} < 46`);

                // Now apply strong knockback into the wall (no further teleports) and keep running into it for 30 ticks.
                p.knockback.x = -nX * ks;
                p.knockback.y = -nY * ks;
                let minProj = preN;
                for (let t = 1; t <= 30; t++) {
                    world.applyInput(
                        p,
                        baseInput({
                            seq: 100 + t,
                            moveX: -nX,
                            moveY: -nY,
                            aimAngle: Math.atan2(-nY, -nX),
                            running: true
                        })
                    );
                    world.step(STEP_SECONDS, 2000 + t * STEP_MS);
                    const pos = p.body.position;
                    const projN = (pos.x - cx) * nX + (pos.y - cy) * nY;
                    minProj = Math.min(minProj, projN);
                }
                minProjOverall = Math.min(minProjOverall, minProj);
            }
        }
        assert.ok(
            minProjOverall > PLAYER_RADIUS,
            `kb=${ks} из контакта: minProj=${minProjOverall.toFixed(2)} > ${PLAYER_RADIUS} (стена не пробита)`
        );
    }
});

test('P1-1 скольжение вдоль стены с периодическим knockback в стену не прилипает, а отбегание от стены не задерживается', () => {
    for (const wallAngDeg of [0, 35, 60]) {
        const world = makeCleanWorld(7);
        const cx = 3072;
        const cy = 3072;
        const a = (wallAngDeg * Math.PI) / 180;
        const tx = Math.cos(a);
        const ty = Math.sin(a);
        const nx = -ty;
        const ny = tx;
        // 81 segments (±1280 px) so 2 s of running alongside does not reach the wall's end.
        for (let i = -40; i <= 40; i++) {
            world.spawnObject('thinWall', cx + tx * i * 32, cy + ty * i * 32, a);
        }
        const startT = -300;
        const startN = 16 + 3 + PLAYER_RADIUS;
        const p = placePlayer(world, 'v', cx + tx * startT + nx * startN, cy + ty * startT + ny * startN);
        p.cheats.invincible = true;

        // Press against the wall for 5 ticks, then immediately slide along it with inward bumps every 12 ticks.
        let minN = startN;
        let maxN = startN;
        for (let t = 1; t <= 120; t++) {
            if (t % 12 === 1) {
                p.knockback.x += -nx * 350;
                p.knockback.y += -ny * 350;
            }
            const intoWall = t <= 5 ? 0.3 : 0;
            const moveX = tx - nx * intoWall;
            const moveY = ty - ny * intoWall;
            world.applyInput(p, baseInput({ seq: t, moveX, moveY, aimAngle: Math.atan2(moveY, moveX), running: true }));
            world.step(STEP_SECONDS, 1000 + t * STEP_MS);
            const pos = p.body.position;
            const projN = (pos.x - cx) * nx + (pos.y - cy) * ny;
            if (t >= 5) {
                minN = Math.min(minN, projN);
                maxN = Math.max(maxN, projN);
            }
        }
        const pos = p.body.position;
        const finalT = (pos.x - cx) * tx + (pos.y - cy) * ty;
        const movedAlong = finalT - startT;
        assert.ok(
            movedAlong > 500,
            `ang=${wallAngDeg}: сдвиг вдоль стены ${movedAlong.toFixed(1)} px за 2 с (> 500, нет прилипания)`
        );
        assert.ok(
            minN > 0 && maxN < 55,
            `ang=${wallAngDeg}: нормаль держится у стены (${minN.toFixed(2)}..${maxN.toFixed(2)})`
        );
    }

    // Reverse knockback AWAY from the wall: the pressed player moves outward freely and the clamp does not zero knockback.
    {
        const world = makeCleanWorld(7);
        const cx = 3072;
        for (let i = -12; i <= 12; i++) world.spawnObject('thinWall', cx, 3072 + i * 32, 0);
        const p = placePlayer(world, 'v', cx + 50, 3072);
        p.cheats.invincible = true;
        for (let t = 1; t <= 20; t++) {
            world.applyInput(p, baseInput({ seq: t, moveX: -1, moveY: 0, running: true }));
            world.step(STEP_SECONDS, 1000 + t * STEP_MS);
        }
        const contactX = p.body.position.x - cx;
        assert.ok(contactX < 46, `прижатие к стене установлено: relX=${contactX.toFixed(2)} < 46`);

        p.knockback = { x: ZB_LUNGE_KNOCKBACK_SPEED, y: 0 }; // knockback +X, outward AWAY from the wall
        world.applyInput(p, baseInput({ seq: 21, moveX: 0, moveY: 0, running: false }));
        world.step(STEP_SECONDS, 1000 + 21 * STEP_MS);
        const kbAfterTick1 = Math.hypot(p.knockback.x, p.knockback.y);
        assert.ok(
            kbAfterTick1 > 1500,
            `обратный knockback не погашен анти-туннелем (осталось ${kbAfterTick1.toFixed(0)} px/s)`
        );
        const xAfter1 = p.body.position.x;
        for (let t = 22; t <= 30; t++) {
            world.applyInput(p, baseInput({ seq: t, moveX: 0, moveY: 0, running: false }));
            world.step(STEP_SECONDS, 1000 + t * STEP_MS);
        }
        assert.ok(
            p.body.position.x - contactX > 100 && p.body.position.x > xAfter1,
            `игрок свободно отошёл от стены наружу: сдвиг ${(p.body.position.x - cx - contactX).toFixed(1)} px`
        );
    }
});

test('P1-1 в открытом поле отброс не ослаблен: стоящий игрок от kb=2000 уходит ≥ 180 px за 30 тиков', () => {
    for (const ks of [ZB_MELEE_KNOCKBACK_SPEED, ZB_LUNGE_KNOCKBACK_SPEED, ZB_BULL_KNOCKBACK_SPEED]) {
        const world = makeCleanWorld(7);
        const startX = 3000;
        const startY = 3000;
        const p = placePlayer(world, 'victim', startX, startY);
        p.cheats.invincible = true;
        p.knockback = { x: ks, y: 0 };

        for (let t = 1; t <= 30; t++) {
            world.applyInput(p, baseInput({ seq: t, moveX: 0, moveY: 0, running: false }));
            world.step(STEP_SECONDS, 1000 + t * STEP_MS);
        }
        const dx = p.body.position.x - startX;
        assert.ok(dx >= 180, `kb=${ks} в открытом поле сдвигает стоящего игрока на ${dx.toFixed(1)} px (≥ 180)`);
    }
});

test('P1-1 анти-туннель не срабатывает в дэше: дэш через грань thinWall не гасит knockback вручную', () => {
    const world = makeCleanWorld(7);
    const cx = 3072;
    const cy = 3072;
    for (let i = -12; i <= 12; i++) {
        world.spawnObject('thinWall', cx + i * 32, cy, 0);
    }
    const p = placePlayer(world, 'victim', cx, cy - 80);
    p.cheats.invincible = true;
    p.knockback = { x: 0, y: ZB_LUNGE_KNOCKBACK_SPEED };

    // First tick with dash:true is accepted; dash goes in +Y (up, across the wall line cy).
    world.applyInput(p, baseInput({ seq: 1, moveX: 0, moveY: 1, aimAngle: Math.PI / 2, running: false, dash: true }));
    world.step(STEP_SECONDS, 1000 + STEP_MS);
    assert.ok(p.dashUntilMs > 1000 + STEP_MS, 'дэш активен после стартового тика');
    // While dash is active, knockback decays only by normal exponential decay, not the wall anti-tunneling guard.
    let minKbRatio = Number.POSITIVE_INFINITY;
    let now = 1000 + STEP_MS;
    for (let t = 2; t <= 10; t++) {
        const kbBefore = Math.hypot(p.knockback.x, p.knockback.y);
        world.applyInput(
            p,
            baseInput({ seq: t, moveX: 0, moveY: 1, aimAngle: Math.PI / 2, running: false, dash: false })
        );
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (p.dashUntilMs > now && kbBefore > 100) {
            const ratio = Math.hypot(p.knockback.x, p.knockback.y) / kbBefore;
            minKbRatio = Math.min(minKbRatio, ratio);
        }
    }
    const decayRatio = Math.exp(-KNOCKBACK_DECAY_PER_SEC * STEP_SECONDS);
    assert.ok(Number.isFinite(minKbRatio), 'хотя бы один тик прошёл в активном дэше с заметным knockback');
    assert.ok(
        minKbRatio >= decayRatio - 1e-6,
        `во время дэша knockback меняется только штатным decay (${decayRatio.toFixed(4)}), не анти-туннелем (minRatio=${minKbRatio})`
    );
});

test('P1-1 двойные отбросы 2200–2600 с малым интервалом на швах thinWall не перескакивают стену и не клинят бег вдоль неё', () => {
    const halfContact = THIN_WALL_SEGMENT_SIZE / 2 + PLAYER_RADIUS;
    let crossedCenterTicks = 0;
    let crossedFarTicks = 0;
    let minSlideAfter = Number.POSITIVE_INFINITY;
    let caseIdx = 0;

    for (const seamOffset of [-16, -2, 0, 2, 16]) {
        for (const wallAng of [0, 45]) {
            for (const side of [1, -1]) {
                for (const startGap of [2, 8, 20]) {
                    for (const interval of [2, 4, 7]) {
                        const world = makeCleanWorld(7);
                        const a = (wallAng * Math.PI) / 180;
                        const tx = Math.cos(a);
                        const ty = Math.sin(a);
                        const nx = -ty * side;
                        const ny = tx * side;
                        // Segments are offset by half a step: the seam between neighbors passes exactly through (3072, 3072).
                        for (let k = -20; k < 20; k++) {
                            world.spawnObject('thinWall', 3072 + tx * (k + 0.5) * 32, 3072 + ty * (k + 0.5) * 32, a);
                        }
                        const startN = halfContact + startGap;
                        const p = placePlayer(
                            world,
                            'v',
                            3072 + tx * seamOffset + nx * startN,
                            3072 + ty * seamOffset + ny * startN
                        );
                        p.cheats.invincible = true;
                        const ksPairs = [
                            [2200, 2600],
                            [2600, 2400],
                            [2400, 2200]
                        ];
                        const pair = ksPairs[caseIdx % ksPairs.length];
                        caseIdx += 1;
                        let seq = 1;
                        let now = 1000;
                        const stepWithMove = (mx: number, my: number): void => {
                            world.applyInput(
                                p,
                                baseInput({
                                    seq: seq++,
                                    moveX: mx,
                                    moveY: my,
                                    aimAngle: Math.atan2(my, mx),
                                    running: true
                                })
                            );
                            now += STEP_MS;
                            world.step(STEP_SECONDS, now);
                            const projN = (p.body.position.x - 3072) * nx + (p.body.position.y - 3072) * ny;
                            if (projN < 0) crossedCenterTicks += 1;
                            if (projN < -halfContact) crossedFarTicks += 1;
                        };

                        // Two strong impulses into the wall interval ticks apart (2–7 ticks), followed by running along the wall.
                        p.knockback.x = -nx * pair[0];
                        p.knockback.y = -ny * pair[0];
                        for (let t = 0; t < interval; t++) stepWithMove(-nx * 0.8 + tx * 0.6, -ny * 0.8 + ty * 0.6);
                        p.knockback.x = -nx * pair[1];
                        p.knockback.y = -ny * pair[1];
                        for (let t = 0; t < 15; t++) stepWithMove(-nx * 0.5 + tx * 0.866, -ny * 0.5 + ty * 0.866);

                        const tBefore = (p.body.position.x - 3072) * tx + (p.body.position.y - 3072) * ty;
                        for (let t = 0; t < 30; t++) stepWithMove(tx, ty);
                        const tAfter = (p.body.position.x - 3072) * tx + (p.body.position.y - 3072) * ty;
                        minSlideAfter = Math.min(minSlideAfter, tAfter - tBefore);
                    }
                }
            }
        }
    }

    assert.equal(crossedCenterTicks, 0, `ни одного тика за центральной плоскостью стены (${caseIdx} раскладок)`);
    assert.equal(crossedFarTicks, 0, `crossed=${crossedFarTicks}: 0 тиков на дальней стороне стены`);
    assert.ok(
        minSlideAfter > 100,
        `после двойных отбросов бег вдоль стены не заблокирован: мин. сдвиг за 30 тиков = ${minSlideAfter.toFixed(1)} px (> 100)`
    );
});

test('P1-1 бег ровно по границе контакта thinWall (projN = 46) с периодическими отбросами скользит без прилипания', () => {
    const halfContact = THIN_WALL_SEGMENT_SIZE / 2 + PLAYER_RADIUS;
    for (const wallAngDeg of [0, 35, 45]) {
        for (const dir of [1, -1]) {
            const world = makeCleanWorld(7);
            const a = (wallAngDeg * Math.PI) / 180;
            const ux = Math.cos(a) * dir;
            const uy = Math.sin(a) * dir;
            const nx = -Math.sin(a);
            const ny = Math.cos(a);
            for (let i = -40; i <= 40; i++) {
                world.spawnObject('thinWall', 3072 + Math.cos(a) * i * 32, 3072 + Math.sin(a) * i * 32, a);
            }
            const startX = 3072 - ux * 300 + nx * halfContact;
            const startY = 3072 - uy * 300 + ny * halfContact;
            const p = placePlayer(world, 'v', startX, startY);
            p.cheats.invincible = true;

            let minN = Number.POSITIVE_INFINITY;
            let maxN = Number.NEGATIVE_INFINITY;
            for (let t = 1; t <= 120; t++) {
                if (t % 12 === 1) {
                    p.knockback.x += -nx * 350;
                    p.knockback.y += -ny * 350;
                }
                world.applyInput(
                    p,
                    baseInput({ seq: t, moveX: ux, moveY: uy, aimAngle: Math.atan2(uy, ux), running: true })
                );
                world.step(STEP_SECONDS, 1000 + t * STEP_MS);
                const projN = (p.body.position.x - 3072) * nx + (p.body.position.y - 3072) * ny;
                minN = Math.min(minN, projN);
                maxN = Math.max(maxN, projN);
            }
            const movedAlong = (p.body.position.x - startX) * ux + (p.body.position.y - startY) * uy;
            assert.ok(
                movedAlong > 900,
                `ang=${wallAngDeg}, dir=${dir}: сдвиг вдоль стены от точного контакта ${movedAlong.toFixed(1)} px за 2 с (> 900, нет прилипания t >= 0)`
            );
            assert.ok(
                minN > halfContact - 1 && maxN < 60,
                `ang=${wallAngDeg}, dir=${dir}: нормаль держится у грани (${minN.toFixed(2)}..${maxN.toFixed(2)})`
            );
        }
    }
});

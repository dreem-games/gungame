import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerPlayer, ServerProjectile } from '../../../server/World.ts';
import {
    BOSS_BULLET_DAMAGE,
    BOSS_BULLET_SPEED,
    BOSS_ID,
    BOSS_MAX_HP,
    BOX_HALF,
    BULLET_RADIUS,
    BUNKER_SIZE,
    PLAYER_RADIUS,
    RICOCHET_EPSILON_PX,
    RICOCHET_MAX_PLANE_SIN,
    STEP_MS,
    STEP_SECONDS,
    WEAPON_BENCH_HEIGHT
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    makeBoxShape,
    muzzlePosition,
    segmentBoxHitWithNormal,
    segmentCircleT,
    segmentShapeT
} from '../../../shared/geometry.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS } from '../../../shared/weapons.ts';

import { baseInput, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

const BX = 3200;
const BY = 3200;
const BUNKER_HALF = BUNKER_SIZE / 2;
const EXPANDED_TOP_Y = BY - (BUNKER_HALF + BULLET_RADIUS);
const RIFLE_PLUS_SPEED = UPGRADED_WEAPONS.rifle.speedPxPerSec;
const RIFLE_PLUS_DAMAGE = UPGRADED_WEAPONS.rifle.damage;

function deg(value: number): number {
    return (value * Math.PI) / 180;
}

function reflectUnit(dx: number, dy: number, nx: number, ny: number): { x: number; y: number } {
    const dDotN = dx * nx + dy * ny;
    const rx = dx - 2 * dDotN * nx;
    const ry = dy - 2 * dDotN * ny;
    const len = Math.hypot(rx, ry) || 1;
    return { x: rx / len, y: ry / len };
}

function assertDirNear(
    actualX: number,
    actualY: number,
    expectedX: number,
    expectedY: number,
    eps = 1e-6,
    label = ''
): void {
    assert.ok(
        Math.abs(actualX - expectedX) < eps && Math.abs(actualY - expectedY) < eps,
        `${label}: направление (${actualX}, ${actualY}) не совпадает с (${expectedX}, ${expectedY}) в допуске ${eps}`
    );
}

function injectRiflePlus(
    world: World,
    opts: { x: number; y: number; dirX: number; dirY: number; ownerId?: string; ttlSec?: number }
): ServerProjectile {
    const b = injectBullet(world, {
        x: opts.x,
        y: opts.y,
        dirX: opts.dirX,
        dirY: opts.dirY,
        speedPxPerSec: RIFLE_PLUS_SPEED,
        damage: RIFLE_PLUS_DAMAGE,
        piercing: true,
        weaponId: 'rifle',
        ...(opts.ownerId !== undefined ? { ownerId: opts.ownerId } : {}),
        ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {})
    });
    b.upgraded = true;
    b.ricochetsLeft = 1;
    return b;
}

// Пуля летит под углом betaDeg к горизонтальной плоскости верхней грани бункера и попадает в (BX, EXPANDED_TOP_Y).
function setupBunkerTopShot(world: World, betaDeg: number, beforeDistPx: number, impactOffsetX = 0) {
    const bunker = world.spawnObject('bunker', BX, BY, 0);
    const beta = deg(betaDeg);
    const dirX = Math.cos(beta);
    const dirY = Math.sin(beta);
    const impactX = BX + impactOffsetX;
    const impactY = EXPANDED_TOP_Y;
    const startX = impactX - dirX * beforeDistPx;
    const startY = impactY - dirY * beforeDistPx;
    const dirOut = reflectUnit(dirX, dirY, 0, -1);
    const bunkerShape = makeBoxShape(bunker.id, BX, BY, BUNKER_HALF, BUNKER_HALF, 0);
    const end0X = startX + dirX * RIFLE_PLUS_SPEED * STEP_SECONDS;
    const end0Y = startY + dirY * RIFLE_PLUS_SPEED * STEP_SECONDS;
    const tHit = segmentShapeT(bunkerShape, startX, startY, end0X, end0Y, BULLET_RADIUS);
    assert.ok(tHit !== null && tHit > 1e-6, `подготовка: пуля реально входит в бункер снаружи (t=${tHit})`);
    return { bunker, impactX, impactY, startX, startY, end0X, end0Y, dirX, dirY, dirOut, tHit, bunkerShape };
}

function makeBossCleanWorld(): World {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 1 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function placeBossAt(world: World, x: number, y: number): void {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount=1');
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
    }
    Matter.Body.setPosition(boss.body, { x, y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    boss.body.force.x = 0;
    boss.body.force.y = 0;
    boss.knockback = { x: 0, y: 0 };
    boss.hp = BOSS_MAX_HP;
}

function shootOnce(world: World, p: ServerPlayer, aimAngle: number, nowMs: number): void {
    world.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle, moveX: 0, moveY: 0 }));
    world.step(STEP_SECONDS, nowMs);
    world.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle, moveX: 0, moveY: 0 }));
}

// Проверяет, что ни одна пуля не меняет направление полёта и все перечисленные пули удаляются к maxTicks.
function assertStraightAndGone(
    world: World,
    ids: readonly string[],
    startNowMs: number,
    maxTicks: number,
    label: string
): void {
    const dirs = new Map<string, { x: number; y: number }>();
    for (const id of ids) {
        const b = world.projectiles.get(id);
        if (b) dirs.set(id, { x: b.dirX, y: b.dirY });
    }
    for (let i = 1; i <= maxTicks; i++) {
        world.step(STEP_SECONDS, startNowMs + i * STEP_MS);
        let anyAlive = false;
        for (const [id, d] of dirs) {
            const b = world.projectiles.get(id);
            if (!b) continue;
            anyAlive = true;
            assert.ok(
                Math.abs(b.dirX - d.x) < 1e-12 && Math.abs(b.dirY - d.y) < 1e-12,
                `${label}: пуля ${id} изменила направление без права на рикошет`
            );
        }
        if (!anyAlive) return;
    }
    for (const id of ids) {
        assert.ok(
            !world.projectiles.has(id),
            `${label}: пуля ${id} должна остановиться и удалиться за ${maxTicks} тиков`
        );
    }
}

test('Константы рикошета и спавн: винтовка+ даёт damage 110, speed 4500, ricochetsLeft 1; база, ПП+, дробовик+ — без ricochetsLeft', () => {
    assert.equal(RICOCHET_MAX_PLANE_SIN, 0.5);
    assert.equal(RICOCHET_EPSILON_PX, 1);

    const rw = makeCleanWorld(101);
    const rp = placePlayer(rw, 'shooter', 3000, 3000);
    rp.upgradedByWeapon.rifle = true;
    rp.selectedWeapon = 'rifle';
    rp.ammoByWeapon.rifle = UPGRADED_WEAPONS.rifle.maxAmmo;
    shootOnce(rw, rp, 0, STEP_MS);
    const rBullets = [...rw.projectiles.values()];
    assert.equal(rBullets.length, 1, 'винтовка+ выпускает 1 пулю');
    assert.equal(rBullets[0].damage, 110);
    assert.equal(rBullets[0].speedPxPerSec, 4500);
    assert.equal(rBullets[0].ricochetsLeft, 1);
    assert.equal(rBullets[0].upgraded, true);
    assert.equal(rBullets[0].piercing, true);

    const bw = makeCleanWorld(102);
    const bp = placePlayer(bw, 'shooter', 3000, 3000);
    bp.selectedWeapon = 'rifle';
    shootOnce(bw, bp, 0, STEP_MS);
    const bBullets = [...bw.projectiles.values()];
    assert.equal(bBullets.length, 1);
    assert.equal(bBullets[0].damage, 55);
    assert.equal(bBullets[0].ricochetsLeft, undefined);
    assert.equal('ricochetsLeft' in bBullets[0], false, 'у базовой винтовки нет поля ricochetsLeft');

    const aw = makeCleanWorld(103);
    const ap = placePlayer(aw, 'shooter', 3000, 3000);
    ap.upgradedByWeapon.assaultRifle = true;
    ap.selectedWeapon = 'assaultRifle';
    ap.ammoByWeapon.assaultRifle = UPGRADED_WEAPONS.assaultRifle.maxAmmo;
    shootOnce(aw, ap, 0, STEP_MS);
    const aBullets = [...aw.projectiles.values()];
    assert.equal(aBullets.length, 1);
    assert.equal(aBullets[0].ricochetsLeft, undefined);

    const sw = makeCleanWorld(104);
    const sp = placePlayer(sw, 'shooter', 3000, 3000);
    sp.upgradedByWeapon.shotgun = true;
    sp.selectedWeapon = 'shotgun';
    sp.ammoByWeapon.shotgun = UPGRADED_WEAPONS.shotgun.maxAmmo;
    shootOnce(sw, sp, 0, STEP_MS);
    const sBullets = [...sw.projectiles.values()];
    assert.equal(sBullets.length, UPGRADED_WEAPONS.shotgun.pellets);
    for (const b of sBullets) assert.equal(b.ricochetsLeft, undefined);
});

test('Матрица углов к плоскости bunker: 10°, 20°, 29° рикошетят; ровно 30°, 31°, 60°, 90° — стоп без отскока', () => {
    for (const betaDeg of [10, 20, 29]) {
        const w = makeCleanWorld(201);
        const { bunker, startX, startY, dirX, dirY, dirOut } = setupBunkerTopShot(w, betaDeg, 40);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);

        assert.equal(w.projectiles.has(b.id), true, `β=${betaDeg}°: пуля выживает после рикошета`);
        assertDirNear(b.dirX, b.dirY, dirOut.x, dirOut.y, 1e-6, `β=${betaDeg}° отражение`);
        assert.ok(b.dirY < 0, `β=${betaDeg}°: пуля летит обратно от верхней грани`);
        assert.equal(b.ricochetsLeft, 0, `β=${betaDeg}°: лимит рикошетов исчерпан`);
        assert.equal(b.speedPxPerSec, RIFLE_PLUS_SPEED, 'скорость после отскока не изменилась');
        assert.equal(b.damage, RIFLE_PLUS_DAMAGE, 'урон после отскока не изменился');
        assert.equal(b.ignoreIds?.has(bunker.id) ?? false, false, 'бункер не добавляется в ignoreIds');
    }

    for (const betaDeg of [30, 31, 60, 90]) {
        const w = makeCleanWorld(202);
        const { bunker, startX, startY, dirX, dirY } = setupBunkerTopShot(w, betaDeg, 40);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        if (betaDeg === 30) {
            // Точный sin(30°) = 0.5 без округления Math.sin (0.49999999999999994 < 0.5 в IEEE-754).
            b.dirX = Math.sqrt(0.75);
            b.dirY = 0.5;
            assert.equal(b.dirY, 0.5);
        }
        const origDirX = b.dirX;
        const origDirY = b.dirY;
        w.step(STEP_SECONDS, STEP_MS);

        assert.equal(w.projectiles.has(b.id), false, `β=${betaDeg}°: пуля останавливается и удаляется о бункер`);
        assert.equal(b.dirX, origDirX, `β=${betaDeg}°: dirX не отражён`);
        assert.equal(b.dirY, origDirY, `β=${betaDeg}°: dirY не отражён`);
        assert.equal(bunker.inWorld, true);
        assert.equal(bunker.health, Number.POSITIVE_INFINITY);
    }
});

test('Согласованность t и pad нормали рикошета с коллизией бункера (|Δt| < 1e-6)', () => {
    const w = makeCleanWorld(203);
    const { bunkerShape, startX, startY, dirX, dirY } = setupBunkerTopShot(w, 20, 40);
    const ex = startX + dirX * RIFLE_PLUS_SPEED * STEP_SECONDS;
    const ey = startY + dirY * RIFLE_PLUS_SPEED * STEP_SECONDS;
    const tShape = segmentShapeT(bunkerShape, startX, startY, ex, ey, BULLET_RADIUS);
    const withNormal = segmentBoxHitWithNormal(bunkerShape, startX, startY, ex, ey, BULLET_RADIUS);
    assert.ok(tShape !== null && withNormal !== null);
    assert.ok(Math.abs(withNormal.t - tShape) < 1e-6, `|Δt| = ${Math.abs(withNormal.t - tShape)} < 1e-6`);
    assert.ok(Math.abs(withNormal.nx - 0) < 1e-12 && Math.abs(withNormal.ny + 1) < 1e-12);
});

test('Повёрнутый bunker (angle=0.37), все border-cut-* и осевая border-left отражают по мировой нормали OBB', () => {
    // 1) Повёрнутый бункер по образцу реальных бункеров.
    {
        const w = makeCleanWorld(301);
        const angle = 0.37;
        const bunker = w.spawnObject('bunker', BX, BY, angle);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const nx = s; // локальная (0, -1), повёрнутая на +angle: (0*c - (-1)*s, 0*s + (-1)*c)
        const ny = -c;
        const impactX = BX + nx * (BUNKER_HALF + BULLET_RADIUS);
        const impactY = BY + ny * (BUNKER_HALF + BULLET_RADIUS);
        const beta = deg(15);
        const dirX = Math.cos(angle + beta);
        const dirY = Math.sin(angle + beta);
        const startX = impactX - dirX * 40;
        const startY = impactY - dirY * 40;
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);

        const expected = reflectUnit(dirX, dirY, nx, ny);
        assert.equal(w.projectiles.has(b.id), true, 'пуля рикошетит от повёрнутого бункера и выживает');
        assertDirNear(b.dirX, b.dirY, expected.x, expected.y, 1e-6, 'повёрнутый bunker мировая нормаль');
        assert.equal(b.ricochetsLeft, 0);
        assert.equal(bunker.health, Number.POSITIVE_INFINITY);
    }

    // 2) Все 4 наклонных среза периметра border-cut-*.
    for (const cut of borderWallShapes().filter((s) => s.id.startsWith('border-cut-'))) {
        const w = makeCleanWorld(302);
        const nx = Math.sin(cut.angle);
        const ny = -Math.cos(cut.angle);
        assert.ok(nx * (w.worldSize / 2 - cut.x) + ny * (w.worldSize / 2 - cut.y) > 0, 'нормаль смотрит внутрь арены');
        const tx = -ny;
        const ty = nx;
        const faceX = cut.x + nx * cut.halfH;
        const faceY = cut.y + ny * cut.halfH;
        const impactX = faceX + nx * BULLET_RADIUS;
        const impactY = faceY + ny * BULLET_RADIUS;
        const beta = deg(15);
        const dirX = tx * Math.cos(beta) - nx * Math.sin(beta);
        const dirY = ty * Math.cos(beta) - ny * Math.sin(beta);
        const startX = impactX - dirX * 40;
        const startY = impactY - dirY * 40;

        // Проверяем, что вход в срез идёт именно по его OBB с pad = BULLET_RADIUS.
        const endX = startX + dirX * RIFLE_PLUS_SPEED * STEP_SECONDS;
        const endY = startY + dirY * RIFLE_PLUS_SPEED * STEP_SECONDS;
        const tCut = segmentShapeT(cut, startX, startY, endX, endY, BULLET_RADIUS);
        assert.ok(tCut !== null && tCut > 1e-6, `${cut.id}: пуля пересекает срез на первом тике`);
        const tNorm = segmentBoxHitWithNormal(cut, startX, startY, endX, endY, BULLET_RADIUS);
        assert.ok(tNorm !== null && Math.abs(tNorm.t - tCut) < 1e-6);
        assertDirNear(tNorm.nx, tNorm.ny, nx, ny, 1e-6, `${cut.id} нормаль`);

        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);
        const expected = reflectUnit(dirX, dirY, nx, ny);
        assert.equal(w.projectiles.has(b.id), true, `${cut.id}: пуля отскочила от среза`);
        assertDirNear(b.dirX, b.dirY, expected.x, expected.y, 1e-6, `${cut.id} отражение`);
        assert.equal(b.ricochetsLeft, 0);
    }

    // 3) Осевая полоса border-left: выстрел изнутри арены под 15° к границе.
    {
        const w = makeCleanWorld(303);
        const beta = deg(15);
        const dirX = -Math.sin(beta);
        const dirY = Math.cos(beta);
        const startX = 128 + BULLET_RADIUS + 8;
        const startY = 3000;
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);
        const expected = reflectUnit(dirX, dirY, 1, 0);
        assert.equal(w.projectiles.has(b.id), true, 'пуля отскочила от левой осевой границы');
        assertDirNear(b.dirX, b.dirY, expected.x, expected.y, 1e-6, 'border-left отражение');
        assert.ok(b.x > 128 + BULLET_RADIUS, 'пуля движется обратно внутрь арены и не залипла в стене');
        assert.equal(b.ricochetsLeft, 0);
    }
});

test('Урон рикошетной пули ровно 110 до и после отскока: игрок гибнет в одном тике (~30 px от стены), босс получает ровно -110', () => {
    // Прямое попадание по игроку (контроль 110 до отскока).
    {
        const w = makeCleanWorld(401);
        const target = placePlayer(w, 'direct', 3260, 3000);
        const b = injectRiflePlus(w, { x: 3200, y: 3000, dirX: 1, dirY: 0 });
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(target.hp, 0);
        assert.equal(target.isDead, true);
        assert.equal(w.projectiles.has(b.id), false);
        const ev = w.drainEvents().filter((e) => e.type === 'playerDamaged' && e.id === target.id);
        assert.equal(ev.length, 1);
        assert.equal(ev[0].type === 'playerDamaged' && ev[0].damage, 110);
    }

    // Попадание по игроку на луче отражения в ~36 px от точки отскока (~30 px, внутри остатка шага) — уже после одного step.
    {
        const w = makeCleanWorld(402);
        const { startX, startY, end0X, end0Y, dirX, dirY, dirOut, impactX, impactY, tHit, bunker } = setupBunkerTopShot(
            w,
            10,
            20,
            60
        );
        const targetX = impactX + dirOut.x * 36;
        const targetY = impactY + dirOut.y * 36;
        // Цель вне корпуса бункера (не сдвигается физикой) и вне отрезка до стены (не может быть ранена до отскока).
        assert.ok(targetX - (BX + 64) > 30, 'предусловие: цель вне корпуса бункера и стоит неподвижно');
        const tTargetPass0 = segmentCircleT(
            startX - targetX,
            startY - targetY,
            end0X - targetX,
            end0Y - targetY,
            0,
            0,
            PLAYER_RADIUS + BULLET_RADIUS
        );
        assert.ok(
            tTargetPass0 === null || tTargetPass0 > tHit,
            'предусловие: бункер обрабатывается раньше цели на проходе 0 (цель не ранена до отскока)'
        );
        const target = placePlayer(w, 'after-bounce', targetX, targetY);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);

        assert.equal(target.isDead, true, 'цель в ~30–36 px от отскока поражена уже после одного тика');
        assert.equal(target.hp, 0);
        assert.equal(w.projectiles.has(b.id), false, 'пуля удалена после попадания в игрока');
        const ev = w.drainEvents().filter((e) => e.type === 'playerDamaged' && e.id === target.id);
        assert.equal(ev.length, 1);
        assert.equal(ev[0].type === 'playerDamaged' && ev[0].damage, 110, 'урон после отскока ровно 110, не ×4');
        assert.equal(bunker.health, Number.POSITIVE_INFINITY);
    }

    // Босс: прямое попадание и попадание после рикошета снимают ровно одинаковые 110 HP.
    const directWorld = makeBossCleanWorld();
    placeBossAt(directWorld, 2400, 3200);
    const directBullet = injectRiflePlus(directWorld, { x: 2340, y: 3200, dirX: 1, dirY: 0 });
    directWorld.step(STEP_SECONDS, STEP_MS);
    const directBoss = directWorld.boss;
    assert.ok(directBoss);
    assert.equal(directWorld.projectiles.has(directBullet.id), false);
    const directLoss = BOSS_MAX_HP - directBoss.hp;
    assert.equal(directLoss, 110, 'прямое попадание винтовки+ снимает боссу ровно 110');

    const bounceWorld = makeBossCleanWorld();
    bounceWorld.spawnObject('bunker', BX, BY, 0);
    const beta = deg(10);
    const dirInX = Math.cos(beta);
    const dirInY = Math.sin(beta);
    const startX = BX - dirInX * 40;
    const startY = EXPANDED_TOP_Y - dirInY * 40;
    const dirOut = reflectUnit(dirInX, dirInY, 0, -1);
    const bossX = BX + dirOut.x * 160;
    const bossY = EXPANDED_TOP_Y + dirOut.y * 160;
    placeBossAt(bounceWorld, bossX, bossY);
    const bounceBullet = injectRiflePlus(bounceWorld, { x: startX, y: startY, dirX: dirInX, dirY: dirInY });
    const boss = bounceWorld.boss;
    assert.ok(boss);
    for (let i = 1; i <= 8 && boss.hp === BOSS_MAX_HP; i++) {
        Matter.Body.setPosition(boss.body, { x: bossX, y: bossY });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        boss.knockback = { x: 0, y: 0 };
        bounceWorld.step(STEP_SECONDS, i * STEP_MS);
    }
    assert.equal(bounceWorld.projectiles.has(bounceBullet.id), false, 'отскочившая пуля попала в босса и удалилась');
    const bounceLoss = BOSS_MAX_HP - boss.hp;
    assert.equal(bounceLoss, 110, 'после рикошета урон по боссу ровно 110 (не 220 и не 55)');
    assert.equal(bounceLoss, directLoss);
});

test('Не-рикошетные поверхности под 10° к плоскости: box, weaponBench, oilTank, barrel останавливают пулю без отскока', () => {
    // box (подвижный, HP Infinity).
    {
        const w = makeCleanWorld(501);
        const box = w.spawnObject('box', BX, BY, 0);
        const { startX, startY, dirX, dirY } = setupBunkerTopShotForExistingTop(w, BOX_HALF + BULLET_RADIUS);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        const origDirX = b.dirX;
        const origDirY = b.dirY;
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'box останавливает пулю винтовки+ без рикошета');
        assert.equal(b.dirX, origDirX, 'dirX не отражён');
        assert.equal(b.dirY, origDirY, 'dirY не отражён');
        assert.ok(box.inWorld && box.health === Number.POSITIVE_INFINITY);
    }

    // weaponBench (станция неуязвима, останавливает пулю, стоит на месте).
    {
        const w = makeCleanWorld(502);
        const bench = w.spawnObject('weaponBench', BX, BY, 0);
        const halfExt = WEAPON_BENCH_HEIGHT / 2 + BULLET_RADIUS;
        const beta = deg(10);
        const dirX = Math.cos(beta);
        const dirY = Math.sin(beta);
        const startX = BX - dirX * 40;
        const startY = BY - halfExt - dirY * 40;
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        const origDirX = b.dirX;
        const origDirY = b.dirY;
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'weaponBench останавливает пулю винтовки+ без рикошета');
        assert.equal(b.dirX, origDirX, 'dirX не отражён от станка');
        assert.equal(b.dirY, origDirY, 'dirY не отражён от станка');
        assert.equal(bench.inWorld, true);
        assert.equal(w.worldObjects.has(bench.id), true);
        assert.equal(bench.health, Number.POSITIVE_INFINITY);
        assert.equal(bench.body.position.x, BX);
        assert.equal(bench.body.position.y, BY);
    }

    // oilTank: получает 110 урона (HP 100 → разрыв по штатному правилу в этот же тик), пуля удаляется и не летит дальше.
    {
        const w = makeCleanWorld(503);
        const tank = w.spawnObject('oilTank', BX, BY);
        const beta = deg(10);
        const dirX = Math.cos(beta);
        const dirY = Math.sin(beta);
        const startX = BX - dirX * 125;
        const startY = BY - dirY * 125;
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        const origDirX = b.dirX;
        const origDirY = b.dirY;
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'пуля удалена при попадании в масляный танк');
        assert.equal(b.dirX, origDirX, 'пуля не отскочила от танка по X');
        assert.equal(b.dirY, origDirY, 'пуля не отскочила от танка по Y');
        assert.equal(w.worldObjects.has(tank.id), false, 'танк разорван уроном 110 при 100 HP');
        assert.equal(w.puddles.size, 9, 'штатные 9 масляных луж от разрыва танка');
        assert.ok(
            w.drainEvents().some((e) => e.type === 'explosion' && e.kind === 'oilTank' && e.id === tank.id),
            'событие взрыва масляного танка эмитировано'
        );
    }

    // barrel: пуля останавливается, бочка уходит во взрыв по обычному правилу, рикошета нет.
    {
        const w = makeCleanWorld(504);
        const barrel = w.spawnObject('barrel', BX, BY);
        const beta = deg(10);
        const dirX = Math.cos(beta);
        const dirY = Math.sin(beta);
        const startX = BX - dirX * 125;
        const startY = BY - dirY * 125;
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        const origDirX = b.dirX;
        const origDirY = b.dirY;
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'пуля остановилась о бочку и удалена');
        assert.equal(b.dirX, origDirX, 'пуля не отскочила от бочки по X');
        assert.equal(b.dirY, origDirY, 'пуля не отскочила от бочки по Y');
        assert.equal(w.worldObjects.has(barrel.id), false, 'бочка взорвалась по штатному правилу');
        assert.ok(
            w.drainEvents().some((e) => e.type === 'explosion' && e.kind === 'barrel' && e.id === barrel.id),
            'событие взрыва бочки эмитировано'
        );
    }
});

function setupBunkerTopShotForExistingTop(world: World, halfExt: number) {
    const beta = deg(10);
    const dirX = Math.cos(beta);
    const dirY = Math.sin(beta);
    const startX = BX - dirX * 40;
    const startY = BY - halfExt - dirY * 40;
    // Контроль через существующий segmentShapeT, что сегмент первого тика пересекает плоскость поверхности.
    const tProbe = segmentShapeT(
        makeBoxShape('probe', BX, BY, halfExt, halfExt, 0),
        startX,
        startY,
        startX + dirX * RIFLE_PLUS_SPEED * STEP_SECONDS,
        startY + dirY * RIFLE_PLUS_SPEED * STEP_SECONDS,
        0
    );
    assert.ok(tProbe !== null && tProbe > 1e-6, 'стартовый отрезок гарантированно достигает поверхности в этот тик');
    assert.ok(world.projectiles.size === 0, 'нет посторонних пуль в подготовке');
    return { startX, startY, dirX, dirY };
}

test('thinWall пробивается piercing (110 урона, разрушение), ricochetsLeft остаётся 1 и дальше бункер рикошетит эту пулю', () => {
    const w = makeCleanWorld(505);
    const bunker = w.spawnObject('bunker', 3500, BY, 0);
    const topY = BY - (BUNKER_HALF + BULLET_RADIUS);
    const beta = deg(10);
    const dirX = Math.cos(beta);
    const dirY = Math.sin(beta);
    const impactX = 3500;
    const wallDistFromImpact = 60;
    const wallX = impactX - dirX * wallDistFromImpact;
    const wallY = topY - dirY * wallDistFromImpact;
    const wall = w.spawnObject('thinWall', wallX, wallY, 0);
    const startX = impactX - dirX * 120;
    const startY = topY - dirY * 120;
    const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });

    w.step(STEP_SECONDS, STEP_MS);
    assert.equal(w.worldObjects.has(wall.id), false, 'сегмент thinWall получил 110 урона (30 HP) и разрушен');
    assert.ok(w.projectiles.has(b.id), 'пробившая дерево пуля продолжает полёт');
    assert.equal(b.ricochetsLeft, 1, 'после пробития thinWall запас рикошета всё ещё 1');
    assert.ok(b.hitIds.has(wall.id), 'id пробитого сегмента записан в hitIds');
    assertDirNear(b.dirX, b.dirY, dirX, dirY, 1e-6, 'пробитие thinWall не меняет направление');

    w.step(STEP_SECONDS, 2 * STEP_MS);
    assert.ok(w.projectiles.has(b.id), 'дальше за деревом бункер рикошетит эту пулю');
    assert.equal(b.ricochetsLeft, 0, 'после рикошета лимит исчерпан');
    assert.ok(b.hitIds.has(wall.id), 'hitIds НЕ очищается при рикошете');
    assertDirNear(b.dirX, b.dirY, dirX, -dirY, 1e-6, 'отскок от бункера после пробития дерева');
    assert.equal(b.ignoreIds?.has(bunker.id) ?? false, false, 'отскочивший бункер не занесён в ignoreIds');
});

test('Реальный выстрел винтовки+ под 10°: muzzleIgnoreIds не содержит бункер, пуля рикошетит и не заносит бункер в ignoreIds', () => {
    const w = makeCleanWorld(204);
    const bunker = w.spawnObject('bunker', BX, BY, 0);
    const aim = deg(10);
    const offset = muzzlePosition(0, 0, aim);
    const mx = BX - Math.cos(aim) * 120;
    const my = EXPANDED_TOP_Y - Math.sin(aim) * 120;
    const p = placePlayer(w, 'shooter', mx - offset.x, my - offset.y);
    p.upgradedByWeapon.rifle = true;
    p.selectedWeapon = 'rifle';
    p.ammoByWeapon.rifle = UPGRADED_WEAPONS.rifle.maxAmmo;

    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: aim }));
    w.step(STEP_SECONDS, STEP_MS);
    w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: aim }));

    const bullets = [...w.projectiles.values()];
    assert.equal(bullets.length, 1, 'создана ровно одна пуля винтовки+');
    const b = bullets[0];
    assert.equal(b.damage, 110);
    assert.equal(b.speedPxPerSec, 4500);
    assert.equal(b.ricochetsLeft, 1, 'до контакта с бункером запас рикошета 1');
    assert.ok(b.ignoreIds, 'у реальной пули есть набор muzzleIgnoreIds');
    assert.equal(b.ignoreIds.has(bunker.id), false, 'бункер не попал под дуло и не в muzzleIgnoreIds');
    const preDirX = b.dirX;
    const preDirY = b.dirY;
    assert.ok(Math.hypot(preDirX, preDirY) - 1 < 1e-12);
    assert.ok(
        -preDirY < RICOCHET_MAX_PLANE_SIN,
        'фактический угол выстрела с разбросом всё ещё скользящий (< 30° к плоскости)'
    );

    w.step(STEP_SECONDS, 2 * STEP_MS);
    assert.ok(w.projectiles.has(b.id), 'реальная пуля винтовки+ отскочила от бункера и выжила');
    const expected = reflectUnit(preDirX, preDirY, 0, -1);
    assertDirNear(b.dirX, b.dirY, expected.x, expected.y, 1e-6, 'реальный выстрел винтовки+ отражение');
    assert.equal(b.ricochetsLeft, 0);
    assert.equal(b.damage, 110);
    assert.equal(b.speedPxPerSec, 4500);
    assert.equal(b.ignoreIds.has(bunker.id), false, 'отскочивший бункер не добавлен в muzzleIgnoreIds');
});

test('Ровно 1 рикошет за жизнь: вторая стена останавливает пулю и в том же тике, и в следующие тики', () => {
    // 1) Вторая стена ближе остатка шага (~40 px при remDist ~54 px) — удалена уже в этом тике без второго отскока.
    {
        const w = makeCleanWorld(601);
        w.spawnObject('bunker', BX, BY, 0);
        const beta = deg(10);
        const r = reflectUnit(Math.cos(beta), Math.sin(beta), 0, -1);
        const along = 40;
        const px = BX + r.x * along;
        const py = EXPANDED_TOP_Y + r.y * along;
        w.spawnObject('bunker', px + (BUNKER_HALF + BULLET_RADIUS), py, 0);
        const dirInX = Math.cos(beta);
        const dirInY = Math.sin(beta);
        const b = injectRiflePlus(w, {
            x: BX - dirInX * 20,
            y: EXPANDED_TOP_Y - dirInY * 20,
            dirX: dirInX,
            dirY: dirInY
        });
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'вторая стена в остатке шага останавливает пулю в этом же тике');
        assert.ok(b.dirX > 0.9, 'второго отскока не было (dirX остался направленным вперёд вдоль первого отражения)');
        assert.equal(b.ricochetsLeft, 0);
    }

    // 2) Вторая стена дальше остатка первого тика (~120 px при remDist ~54 px) — пуля летит следующие тики и гибнет о неё без второго отскока.
    {
        const w = makeCleanWorld(602);
        w.spawnObject('bunker', BX, BY, 0);
        const beta = deg(10);
        const r = reflectUnit(Math.cos(beta), Math.sin(beta), 0, -1);
        const along = 120;
        const px = BX + r.x * along;
        const py = EXPANDED_TOP_Y + r.y * along;
        w.spawnObject('bunker', px + (BUNKER_HALF + BULLET_RADIUS), py, 0);
        const dirInX = Math.cos(beta);
        const dirInY = Math.sin(beta);
        const b = injectRiflePlus(w, {
            x: BX - dirInX * 20,
            y: EXPANDED_TOP_Y - dirInY * 20,
            dirX: dirInX,
            dirY: dirInY
        });
        w.step(STEP_SECONDS, STEP_MS);
        assert.equal(w.projectiles.has(b.id), true, 'после первого тика пуля ещё летит по отражённому лучу');
        assertDirNear(b.dirX, b.dirY, r.x, r.y, 1e-6, 'направление после первого тика');
        assert.equal(b.ricochetsLeft, 0);

        w.step(STEP_SECONDS, 2 * STEP_MS);
        assert.equal(w.projectiles.has(b.id), false, 'на следующем тике вторая стена останавливает пулю без рикошета');
        assertDirNear(b.dirX, b.dirY, r.x, r.y, 1e-6, 'направление не изменилось перед остановкой о вторую стену');
    }
});

test('Swept-остаток шага: цель в ~60 px при remDist = 20 px не ранена в 1-й тик, пуля в конце остатка и долетает дальше', () => {
    const w = makeCleanWorld(603);
    const { startX, startY, dirX, dirY, dirOut, impactX, impactY, tHit } = setupBunkerTopShot(w, 10, 54, 60);
    const stepDist = RIFLE_PLUS_SPEED * STEP_SECONDS;
    const remDist = Math.max(0, (1 - tHit) * stepDist - RICOCHET_EPSILON_PX);
    assert.ok(Math.abs(remDist - 20) < 1e-6, `остаток пути около 20 px (≈${remDist})`);

    const nsx = impactX;
    const nsy = impactY - RICOCHET_EPSILON_PX;
    const expectedEndX = nsx + dirOut.x * remDist;
    const expectedEndY = nsy + dirOut.y * remDist;

    const targetX = impactX + dirOut.x * 60;
    const targetY = impactY + dirOut.y * 60;
    assert.ok(targetX - (BX + 64) > 30, 'предусловие: цель вне корпуса бункера и стоит неподвижно');
    assert.equal(
        segmentCircleT(
            nsx - targetX,
            nsy - targetY,
            expectedEndX - targetX,
            expectedEndY - targetY,
            0,
            0,
            PLAYER_RADIUS + BULLET_RADIUS
        ),
        null,
        'предусловие: сегмент остатка шага (remDist) ещё не достаёт до цели'
    );

    const target = placePlayer(w, 'far-after-bounce', targetX, targetY);
    const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
    w.step(STEP_SECONDS, STEP_MS);

    assert.equal(target.hp, 100, 'цель дальше остатка пути не получает урон в первом тике');
    assert.equal(target.isDead, false);
    const live = w.projectiles.get(b.id);
    assert.ok(live, 'пуля жива после прохода остатка шага');
    assert.ok(
        Math.hypot(live.x - expectedEndX, live.y - expectedEndY) < 0.05,
        `пуля в конце остатка (${live.x}, ${live.y}) ≈ (${expectedEndX}, ${expectedEndY})`
    );
    assert.ok(live.y < EXPANDED_TOP_Y - 0.5, 'пуля не залипла в стене');
    w.drainEvents();

    for (let i = 2; i <= 6 && target.hp === 100; i++) {
        w.step(STEP_SECONDS, i * STEP_MS);
    }
    const events = w.drainEvents().filter((e) => e.type === 'playerDamaged' && e.id === target.id);
    assert.equal(events.length, 1, 'на следующем тике пуля долетает и попадает в цель один раз');
    assert.equal(events[0].type === 'playerDamaged' && events[0].damage, 110, 'урон ровно 110');
    assert.equal(target.hp, 0);
    assert.equal(target.isDead, true);
    assert.equal(w.projectiles.has(b.id), false, 'пуля удалена после попадания в цель');
});

test('Иммунитет владельца после отскока (пуля пролетает сквозь стрелка без урона и остановки) и ровно один хит по игрокам', () => {
    // 1) Отскок направлен обратно точно в стрелка: луч проходит сквозь владельца внутри remDist.
    {
        const w = makeCleanWorld(701);
        const { startX, startY, dirX, dirY, dirOut, impactX, impactY } = setupBunkerTopShot(w, 10, 20, 64);
        const ownerX = impactX + dirOut.x * 44;
        const ownerY = impactY + dirOut.y * 44;
        assert.ok(ownerX - (BX + 64) > 30, 'предусловие: владелец вне корпуса бункера');
        const owner = placePlayer(w, 'owner', ownerX, ownerY);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY, ownerId: owner.id });
        w.step(STEP_SECONDS, STEP_MS);

        assert.ok(w.projectiles.has(b.id), 'своя отскочившая пуля НЕ останавливается на владельце');
        assert.equal(b.ricochetsLeft, 0, 'контроль: рикошет действительно состоялся');
        assert.equal(owner.hp, 100, 'владелец не получил урон от своей отскочившей пули');
        assert.equal(owner.isDead, false);
        for (let i = 2; i <= 4; i++) w.step(STEP_SECONDS, i * STEP_MS);
        assert.equal(owner.hp, 100);
        assert.equal(owner.isDead, false);
    }

    // 2) За первым игроком на одной линии стоит второй: пуля удаляется на первом, второй не ранен.
    {
        const w = makeCleanWorld(702);
        const { startX, startY, end0X, end0Y, dirX, dirY, dirOut, impactX, impactY, tHit } = setupBunkerTopShot(
            w,
            10,
            20,
            60
        );
        const x1 = impactX + dirOut.x * 40;
        const y1 = impactY + dirOut.y * 40;
        const x2 = impactX + dirOut.x * 104;
        const y2 = impactY + dirOut.y * 104;
        const t1Pass0 = segmentCircleT(
            startX - x1,
            startY - y1,
            end0X - x1,
            end0Y - y1,
            0,
            0,
            PLAYER_RADIUS + BULLET_RADIUS
        );
        assert.ok(t1Pass0 === null || t1Pass0 > tHit, 'предусловие: бункер на проходе 0 раньше первого игрока');
        assert.ok(Math.hypot(x2 - x1, y2 - y1) > 60, 'предусловие: тела игроков не пересекаются между собой');
        const t1 = placePlayer(w, 'first', x1, y1);
        const t2 = placePlayer(w, 'second', x2, y2);
        const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
        w.step(STEP_SECONDS, STEP_MS);

        assert.equal(t1.isDead, true, 'первый игрок на луче отражения убит отскочившей пулей');
        assert.equal(t1.hp, 0);
        assert.equal(t2.hp, 100, 'второй игрок за целью не получает урона — пуля не piercing по игрокам');
        assert.equal(t2.isDead, false);
        assert.equal(w.projectiles.has(b.id), false, 'пуля удалена сразу после первого попадания');
        const ev = w.drainEvents().filter((e) => e.type === 'playerDamaged');
        assert.equal(ev.length, 1);
        assert.equal(ev[0].type === 'playerDamaged' && ev[0].damage, 110);
    }
});

test('ttlSec при отскоке не сбрасывается и уменьшается ровно на dtSeconds один раз за тик', () => {
    const w = makeCleanWorld(801);
    w.spawnObject('bunker', BX, BY, 0);
    const beta = deg(10);
    const startX = BX - Math.cos(beta) * 20;
    const startY = EXPANDED_TOP_Y - Math.sin(beta) * 20;
    const bRic = injectRiflePlus(w, { x: startX, y: startY, dirX: Math.cos(beta), dirY: Math.sin(beta), ttlSec: 1.5 });
    const bFree = injectRiflePlus(w, { x: 1000, y: 3000, dirX: 1, dirY: 0, ttlSec: 1.5 });

    w.step(STEP_SECONDS, STEP_MS);
    assert.ok(w.projectiles.has(bRic.id), 'рикошетная пуля выжила на этом тике');
    assert.ok(w.projectiles.has(bFree.id), 'свободная пуля выжила на этом тике');
    assert.equal(bRic.ricochetsLeft, 0, 'контроль: рикошет действительно произошёл');
    assert.ok(Math.abs(bRic.ttlSec - bFree.ttlSec) < 1e-9, 'ttlSec обеих пуль после тика одинаков');
    assert.ok(Math.abs(bRic.ttlSec - (1.5 - STEP_SECONDS)) < 1e-12, 'ttlSec уменьшен ровно на dtSeconds один раз');
});

test('Сериализация после рикошета: rotation/vx/vy/upgraded из нового направления, полный снапшот проходит parseServerMessage', () => {
    const w = makeCleanWorld(901);
    const shooter = placePlayer(w, 'shooter', 2200, 2200);
    shooter.upgradedByWeapon.rifle = true;
    shooter.selectedWeapon = 'rifle';
    w.spawnObject('bunker', BX, BY, 0);
    const beta = deg(10);
    const dirInX = Math.cos(beta);
    const dirInY = Math.sin(beta);
    const b = injectRiflePlus(w, {
        x: BX - dirInX * 20,
        y: EXPANDED_TOP_Y - dirInY * 20,
        dirX: dirInX,
        dirY: dirInY,
        ownerId: shooter.id
    });
    const nowMs = STEP_MS;
    w.step(STEP_SECONDS, nowMs);
    assert.ok(w.projectiles.has(b.id), 'пуля выжила после рикошета');

    const dirOut = reflectUnit(dirInX, dirInY, 0, -1);
    const st = w.buildObjectStates().find((o) => o.id === b.id);
    assert.ok(st, 'пуля присутствует в buildObjectStates');
    assert.equal(st.type, 'projectile');
    assert.equal(st.upgraded, true);
    assert.equal(st.weaponId, 'rifle');
    assert.ok(
        Math.abs(st.rotation - Math.atan2(dirOut.y, dirOut.x)) <= 0.051,
        `rotation=${st.rotation} от отражённого угла`
    );
    const dotProd = st.vx * dirOut.x + st.vy * dirOut.y;
    assert.ok(dotProd > 0, '(vx, vy) сонаправлены отражённому направлению');
    assert.ok(Math.hypot(st.vx - dirOut.x * RIFLE_PLUS_SPEED, st.vy - dirOut.y * RIFLE_PLUS_SPEED) < 5);

    const snap: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: w.tick,
        serverTimeMs: nowMs,
        self: w.buildSelfState(shooter, nowMs),
        players: w.buildPlayerStates(),
        objects: w.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snap)));
    assert.ok(
        parsed !== null && parsed.type === 'snapshot',
        'снапшот после рикошета проходит parseServerMessage без null'
    );
});

test('Никаких рикошетов у других пуль: базовая винтовка (bunker и border), ПП+, дробовик+, пули босса', () => {
    // 1) Реальная базовая винтовка под 10° к плоскости бункера.
    {
        const w = makeCleanWorld(1001);
        const bunker = w.spawnObject('bunker', BX, BY, 0);
        const aim = deg(10);
        const offset = muzzlePosition(0, 0, aim);
        const mx = BX - Math.cos(aim) * 90;
        const my = EXPANDED_TOP_Y - Math.sin(aim) * 90;
        const p = placePlayer(w, 'base-rifle', mx - offset.x, my - offset.y);
        p.selectedWeapon = 'rifle';
        w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: aim }));
        w.step(STEP_SECONDS, STEP_MS);
        w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: aim }));
        const ids = [...w.projectiles.keys()];
        assert.equal(ids.length, 1, 'базовая винтовка выпустила 1 пулю');
        const b = w.projectiles.get(ids[0]);
        assert.ok(b);
        assert.equal(b.damage, 55);
        assert.equal(b.ricochetsLeft, undefined);
        assert.ok(!b.ignoreIds?.has(bunker.id), 'бункер не в muzzleIgnoreIds базовой винтовки');
        assertStraightAndGone(w, ids, STEP_MS, 8, 'базовая винтовка об bunker под 10°');
    }

    // 2) Реальная базовая винтовка под 10° к плоскости верхней грани border-top.
    {
        const w = makeCleanWorld(1002);
        const aim = deg(-10); // вверх-вправо почти вдоль верхней стены арены
        const offset = muzzlePosition(0, 0, aim);
        const p = placePlayer(w, 'base-border', 3000 - offset.x, 320 - offset.y);
        p.selectedWeapon = 'rifle';
        w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: aim }));
        w.step(STEP_SECONDS, STEP_MS);
        w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: aim }));
        const ids = [...w.projectiles.keys()];
        assert.equal(ids.length, 1);
        assertStraightAndGone(w, ids, STEP_MS, 40, 'базовая винтовка об border-top под 10°');
    }

    // 3) Реальный улучшенный ПП+ под 10° об bunker — не отскакивает.
    {
        const w = makeCleanWorld(1003);
        w.spawnObject('bunker', BX, BY, 0);
        const aim = deg(10);
        const offset = muzzlePosition(0, 0, aim);
        const mx = BX - Math.cos(aim) * 100;
        const my = EXPANDED_TOP_Y - Math.sin(aim) * 100;
        const p = placePlayer(w, 'ar-plus', mx - offset.x, my - offset.y);
        p.upgradedByWeapon.assaultRifle = true;
        p.selectedWeapon = 'assaultRifle';
        p.ammoByWeapon.assaultRifle = UPGRADED_WEAPONS.assaultRifle.maxAmmo;
        w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: aim }));
        w.step(STEP_SECONDS, STEP_MS);
        w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: aim }));
        const ids = [...w.projectiles.keys()];
        assert.equal(ids.length, 1);
        assert.ok(!ids.some((id) => w.projectiles.get(id)?.ricochetsLeft !== undefined));
        assertStraightAndGone(w, ids, STEP_MS, 10, 'ПП+ об bunker под 10°');
    }

    // 4) Реальный улучшенный дробовик+ под 10° об bunker — ни одна дробина не отскакивает, дробины бьют bunker и исчезают.
    {
        const w = makeCleanWorld(1004);
        w.spawnObject('bunker', BX, BY, 0);
        const aim = deg(10);
        const offset = muzzlePosition(0, 0, aim);
        const mx = BX - Math.cos(aim) * 110;
        const my = EXPANDED_TOP_Y - Math.sin(aim) * 110;
        const p = placePlayer(w, 'sg-plus', mx - offset.x, my - offset.y);
        p.upgradedByWeapon.shotgun = true;
        p.selectedWeapon = 'shotgun';
        p.ammoByWeapon.shotgun = UPGRADED_WEAPONS.shotgun.maxAmmo;
        w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: aim }));
        w.step(STEP_SECONDS, STEP_MS);
        w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: aim }));

        const spawned = [...w.projectiles.values()];
        assert.equal(spawned.length, UPGRADED_WEAPONS.shotgun.pellets);
        for (const b of spawned) assert.equal(b.ricochetsLeft, undefined);

        const dirs = new Map(spawned.map((b) => [b.id, { x: b.dirX, y: b.dirY }]));
        let now = STEP_MS;
        for (let i = 1; i <= 20; i++) {
            now = STEP_MS + i * STEP_MS;
            w.step(STEP_SECONDS, now);
            for (const [id, d] of dirs) {
                const b = w.projectiles.get(id);
                if (!b) continue;
                assert.ok(
                    Math.abs(b.dirX - d.x) < 1e-12 && Math.abs(b.dirY - d.y) < 1e-12,
                    'ни одна дробина дробовика+ не меняет направление (нет рикошета)'
                );
            }
        }
        assert.ok(w.projectiles.size < spawned.length, 'дробины дробовика+ долетели до бункера и остановились о него');
    }

    // 5) Пули босса (ownerId: BOSS_ID) под 10° об bunker и об border-top — не отскакивают.
    {
        const w = makeCleanWorld(1005);
        w.spawnObject('bunker', BX, BY, 0);
        const beta = deg(10);
        const bossB = injectBullet(w, {
            x: BX - Math.cos(beta) * 60,
            y: EXPANDED_TOP_Y - Math.sin(beta) * 60,
            dirX: Math.cos(beta),
            dirY: Math.sin(beta),
            speedPxPerSec: BOSS_BULLET_SPEED,
            damage: BOSS_BULLET_DAMAGE,
            ownerId: BOSS_ID,
            weaponId: 'assaultRifle',
            piercing: false
        });
        assertStraightAndGone(w, [bossB.id], 0, 6, 'пуля босса об bunker под 10°');
    }
    {
        const w = makeCleanWorld(1006);
        const beta = deg(10);
        const bossB = injectBullet(w, {
            x: 3000,
            y: 128 + BULLET_RADIUS + 6,
            dirX: Math.cos(beta),
            dirY: -Math.sin(beta),
            speedPxPerSec: BOSS_BULLET_SPEED,
            damage: BOSS_BULLET_DAMAGE,
            ownerId: BOSS_ID,
            weaponId: 'assaultRifle',
            piercing: false
        });
        assertStraightAndGone(w, [bossB.id], 0, 6, 'пуля босса об border-top под 10°');
    }
});

type TrigSurface = 'axis-bunker' | 'border-bottom' | 'rot-bunker';

function runExactTrigRicochetShot(surface: TrigSurface, beta: number): { survived: boolean; b: ServerProjectile } {
    const w = makeCleanWorld(410);
    const cosB = Math.cos(beta);
    const sinB = Math.sin(beta);
    let dirX = cosB;
    let dirY = sinB;
    let startX = 0;
    let startY = 0;

    if (surface === 'axis-bunker') {
        w.spawnObject('bunker', BX, BY, 0);
        const impactY = EXPANDED_TOP_Y;
        startX = BX - dirX * 40;
        startY = impactY - dirY * 40;
    } else if (surface === 'border-bottom') {
        const wall = borderWallShapes().find((s) => s.id === 'border-bottom');
        assert.ok(wall, 'border-bottom существует');
        const faceY = wall.y - wall.halfH + BULLET_RADIUS;
        startX = wall.x - dirX * 40;
        startY = faceY - dirY * 40;
    } else {
        const angle = 0.37;
        w.spawnObject('bunker', BX, BY, angle);
        const nx = Math.sin(angle);
        const ny = -Math.cos(angle);
        dirX = Math.cos(angle + beta);
        dirY = Math.sin(angle + beta);
        const impactX = BX + nx * (BUNKER_HALF + BULLET_RADIUS);
        const impactY = BY + ny * (BUNKER_HALF + BULLET_RADIUS);
        startX = impactX - dirX * 40;
        startY = impactY - dirY * 40;
    }

    const b = injectRiflePlus(w, { x: startX, y: startY, dirX, dirY });
    b.dirX = dirX;
    b.dirY = dirY;
    w.step(STEP_SECONDS, STEP_MS);
    return { survived: w.projectiles.has(b.id), b };
}

test('P2-2: честный Math.sin(Math.PI/6) при ровно 30° НЕ рикошетит (bunker ось/поворот и border), а 29° и 29.9° рикошетят', () => {
    const exact30 = Math.PI / 6;
    assert.ok(Math.sin(exact30) < RICOCHET_MAX_PLANE_SIN, 'предусловие IEEE-754: sin(π/6) = 0.49999999999999994 < 0.5');

    for (const surface of ['axis-bunker', 'border-bottom', 'rot-bunker'] as const) {
        const at30 = runExactTrigRicochetShot(surface, exact30);
        assert.equal(
            at30.survived,
            false,
            `${surface}: ровно 30° через Math.sin(Math.PI/6) останавливает пулю (не отскакивает)`
        );
        assert.equal(at30.b.ricochetsLeft, 1, `${surface}: 30° не тратит запас рикошета`);

        for (const beta of [(exact30 * 29) / 30, (exact30 * 29.9) / 30]) {
            const below = runExactTrigRicochetShot(surface, beta);
            assert.equal(below.survived, true, `${surface}: ${(beta * 180) / Math.PI}° скользящий удар рикошетит`);
            assert.equal(below.b.ricochetsLeft, 0, `${surface}: рикошет израсходован 1 раз`);
        }
    }
});

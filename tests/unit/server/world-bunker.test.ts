import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultRespawnMs } from '../../../server/mapGen.ts';
import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BUNKER_SIZE,
    PLAYER_RADIUS,
    STEP_SECONDS,
    THIN_WALL_HP
} from '../../../shared/constants.ts';
import {
    castRay,
    colliderFromRecord,
    colliderFromState,
    collidersOverlap,
    laserEndpoint,
    makeCircleShape
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import { PROTOCOL_VERSION, type ObjectState, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { bodyInEngine, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function bunkerShapeOf(obj: {
    id: string;
    type: string;
    body: { position: { x: number; y: number }; angle: number };
}): ColliderShape {
    const shape = colliderFromRecord({
        id: obj.id,
        type: obj.type,
        x: obj.body.position.x,
        y: obj.body.position.y,
        angle: obj.body.angle
    });
    assert.ok(shape !== null);
    return shape;
}

test('bunker: константы и шаблон — статическое тело BUNKER_SIZE в engine.world и worldObjects, без hp/radius в снапшоте', () => {
    assert.equal(BUNKER_SIZE, 128);
    assert.equal(defaultRespawnMs('bunker'), 0);
    assert.equal(PROTOCOL_VERSION, 3);

    const world = makeCleanWorld(7);
    const angle = 0.42;
    const b = world.spawnObject('bunker', 3000, 3100, angle);
    assert.equal(b.type, 'bunker');
    assert.equal(b.inWorld, true);
    assert.equal(b.body.isStatic, true);
    assert.equal(b.health, Number.POSITIVE_INFINITY);
    assert.equal(world.worldObjects.get(b.id), b);
    assert.equal(bodyInEngine(world, b.body), true);

    assert.equal(b.template.type, 'bunker');
    assert.equal(b.template.respawnMs, 0);
    assert.equal(b.template.segmentIndex, null);
    assert.equal(b.template.angle, angle);
    assert.ok(world.spawnTemplates.some((t) => t.id === b.id));

    const st = world.buildObjectStates().find((o) => o.id === b.id);
    assert.ok(st, 'бункер есть в buildObjectStates');
    assert.equal(st.type, 'bunker');
    assert.ok(Math.abs(st.x - 3000) <= 0.1 && Math.abs(st.y - 3100) <= 0.1);
    assert.ok(Math.abs(st.rotation - angle) <= 0.0011);
    assert.equal(st.vx, 0);
    assert.equal(st.vy, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(st, 'hp'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(st, 'health'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(st, 'radius'), false);
    assert.equal(st.radius, undefined);

    // Физическое тело повёрнутого квадрата совпадает с OBB по вершинам (4 вершины на расстоянии 64*sqrt(2) от центра).
    assert.equal(b.body.vertices.length, 4);
    for (const v of b.body.vertices) {
        const d = Math.hypot(v.x - b.body.position.x, v.y - b.body.position.y);
        assert.ok(Math.abs(d - (BUNKER_SIZE / 2) * Math.SQRT2) < 1e-6, `вершина на радиусе ${d}`);
    }

    const shape = bunkerShapeOf(b);
    assert.equal(shape.kind, 'box');
    assert.equal(shape.halfW, BUNKER_SIZE / 2);
    assert.equal(shape.halfH, BUNKER_SIZE / 2);
    assert.ok(Math.abs(shape.angle - angle) < 1e-9);
});

test('validators и parseServerMessage: принимают снапшот с bunker без radius, сохраняют type и отклоняют битые поля', () => {
    const world = makeCleanWorld(7);
    const b = world.spawnObject('bunker', 3050, 3020, 0.37);
    const rawObj = world.buildObjectStates().find((o) => o.id === b.id)!;
    const player = placePlayer(world, 'p-self', 2500, 3000);
    world.step(STEP_SECONDS, 16.7);
    const self = world.buildSelfState(player);

    const snapshot: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 10,
        serverTimeMs: 1000,
        self,
        players: [],
        objects: [rawObj],
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    const parsed = parseServerMessage(snapshot);
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(parsed.objects.length, 1);
    assert.equal(parsed.objects[0].type, 'bunker');
    assert.equal(parsed.objects[0].id, b.id);
    assert.equal(parsed.objects[0].radius, undefined);

    // Координаты чуть за пределами старого квадрата и обычные id bunker-N принимаются (isCoord / isIdString прежние).
    const edgeBunker: ObjectState = { ...rawObj, id: 'bunker-77', x: -500, y: 6800 };
    assert.notEqual(parseServerMessage({ ...snapshot, objects: [edgeBunker] }), null);

    const badList: Array<Record<string, unknown>> = [
        { ...rawObj, type: 'fortress' },
        { ...rawObj, id: '' },
        { ...rawObj, x: 1e9 },
        { ...rawObj, rotation: Number.NaN }
    ];
    for (const bad of badList) {
        assert.equal(parseServerMessage({ ...snapshot, objects: [bad] }), null);
    }
});

test('bunker блокирует движение игрока и предиктора (включая дэш и взрывной отброс) на статичном OBB', () => {
    // 1) Лобовое упорное движение в плоскую грань бункера без касательной скорости: ни сервер, ни предиктор не проходят грань.
    const headOn = makeCleanWorld(12);
    const hb = headOn.spawnObject('bunker', 3000, 3000, 0);
    const hp = placePlayer(headOn, 'head-on', 2650, 3000);
    const hpred = new LocalHeroPredictor({ x: 2650, y: 3000 }, 0);
    hpred.snapTo(2650, 3000);
    const hbState = headOn.buildObjectStates().find((o) => o.id === hb.id)!;
    const hbCollider = colliderFromState(hbState);
    assert.ok(hbCollider !== null);
    const hbShape = bunkerShapeOf(hb);
    for (let k = 1; k <= 120; k++) {
        headOn.applyInput(hp, {
            seq: k,
            moveX: 1,
            moveY: 0,
            aimAngle: 0,
            running: true,
            trigger: false,
            dash: k === 30
        });
        headOn.step(STEP_SECONDS, (k * 1000) / 60);
        hpred.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [hbCollider], 6144, true, k === 30);
        assert.equal(
            collidersOverlap(
                makeCircleShape('srv', hp.body.position.x, hp.body.position.y, PLAYER_RADIUS - 1.5),
                hbShape,
                0
            ),
            false
        );
        assert.equal(
            collidersOverlap(makeCircleShape('cli', hpred.simPos.x, hpred.simPos.y, PLAYER_RADIUS - 0.5), hbShape, 0),
            false
        );
    }
    // Ближняя грань бункера x = 2936, игрок радиуса 30 упирается в неё около x ≈ 2906 и не уходит дальше внутрь бункера.
    assert.ok(
        hp.body.position.x < 2915 && hp.body.position.x > 2870,
        `серверный игрок прижат к грани бункера: x=${hp.body.position.x}`
    );
    assert.ok(hpred.simPos.x < 2915 && hpred.simPos.x > 2870, `предиктор прижат к грани бункера: x=${hpred.simPos.x}`);
    assert.ok(Math.abs(hpred.simPos.y - 3000) < 1);

    // 2) Поворотный бункер + взрыв бочки рядом: при скольжении вдоль граней и отбросе тела ни на одном тике не пересекают OBB.
    const angle = 0.45;
    const world = makeCleanWorld(11);
    const b = world.spawnObject('bunker', 3000, 3000, angle);
    const bShape = bunkerShapeOf(b);
    const player = placePlayer(world, 'runner', 2600, 3000);
    const pred = new LocalHeroPredictor({ x: 2600, y: 3000 }, 0);
    pred.snapTo(2600, 3000);

    const barrel = world.spawnObject('barrel', 2700, 2920, 0);
    assert.ok(bodyInEngine(world, barrel.body));
    world.queueExplosion(barrel.id, 500);

    const bClient = colliderFromState({
        id: b.id,
        type: 'bunker',
        x: b.body.position.x,
        y: b.body.position.y,
        rotation: b.body.angle
    });
    assert.ok(bClient !== null);

    for (let k = 1; k <= 240; k++) {
        const nowMs = (k * 1000) / 60;
        const dash = k === 20 || k === 110 || k === 190;
        world.applyInput(player, {
            seq: k,
            moveX: 1,
            moveY: k > 120 ? 0.2 : 0,
            aimAngle: 0,
            running: true,
            trigger: false,
            dash
        });
        world.step(STEP_SECONDS, nowMs);

        assert.equal(
            collidersOverlap(
                makeCircleShape('srv', player.body.position.x, player.body.position.y, PLAYER_RADIUS - 1.5),
                bShape,
                0
            ),
            false,
            `серверное тело в бункере на шаге ${k}`
        );
        pred.advance(STEP_SECONDS, { x: 1, y: k > 120 ? 0.2 : 0 }, true, 0, [bClient], 6144, true, dash);
        assert.equal(
            collidersOverlap(makeCircleShape('cli', pred.simPos.x, pred.simPos.y, PLAYER_RADIUS - 0.5), bShape, 0),
            false,
            `предиктор в бункере на шаге ${k}`
        );
    }
    assert.ok(Math.abs(b.body.position.x - 3000) < 1e-9 && Math.abs(b.body.position.y - 3000) < 1e-9);
    assert.ok(Math.abs(b.body.angle - angle) < 1e-9);
});

test('bunker останавливает пули shotgun/assaultRifle/rifle (даже piercing=true), цель за бункером цела, дерево за бункером цело', () => {
    for (const weaponId of ['shotgun', 'assaultRifle', 'rifle'] as const) {
        for (const bunkerAngle of [0, 0.3]) {
            const world = makeCleanWorld(19);
            const bx = 3300;
            const by = 3000;
            const bunker = world.spawnObject('bunker', bx, by, bunkerAngle);
            // Деревянная стенка позади бункера: если бы пуля прошла бункер насквозь (особенно piercing rifle), она пробила бы её.
            const wallBehind = world.spawnObject('thinWall', 3500, by, 0, 0);
            const target = placePlayer(world, `target-${weaponId}-${bunkerAngle}`, 3750, by);
            // Дуло ровно на линии y = by: muzzlePosition(px, py, 0).y = py + BARREL_LOCAL_Y -> py = by - BARREL_LOCAL_Y.
            const shooter = placePlayer(world, `shooter-${weaponId}-${bunkerAngle}`, 2650, by - BARREL_LOCAL_Y);
            shooter.selectedWeapon = weaponId;
            shooter.ammoByWeapon[weaponId] = 40;

            let nowMs = 0;
            let seq = 0;
            const stepN = (n: number, trigger: boolean): void => {
                for (let i = 0; i < n; i++) {
                    nowMs += 1000 / 60;
                    seq += 1;
                    world.applyInput(shooter, {
                        seq,
                        moveX: 0,
                        moveY: 0,
                        aimAngle: 0,
                        running: false,
                        trigger,
                        dash: false
                    });
                    world.step(STEP_SECONDS, nowMs);
                }
            };
            // Перед реальной очередью убедимся, что дуло снаружи бункера и пуля бы долетела при отсутствии бункера (контроль в другом мире).
            const muzzleX = shooter.body.position.x + BARREL_LOCAL_X;
            assert.ok(muzzleX < 3050, `дуло снаружи бункера: ${muzzleX}`);

            stepN(12, true);
            stepN(90, false);
            assert.equal(shooter.ammoByWeapon[weaponId] < 40, true, `${weaponId} действительно стрелял`);
            assert.equal(target.hp, 100, `${weaponId} не нанёс урон цели за бункером (angle=${bunkerAngle})`);
            const wallObj = world.worldObjects.get(wallBehind.id);
            assert.ok(wallObj, `${weaponId} не уничтожил thinWall за бункером`);
            assert.equal(wallObj.health, THIN_WALL_HP, `${weaponId} не повредил thinWall за бункером`);
            assert.ok(world.worldObjects.has(bunker.id), 'бункер пережил все попадания');
            assert.equal(bunker.health, Number.POSITIVE_INFINITY);

            // Контроль: без бункера та же установка ранит цель / дерево (проверяем на чистом мире для точной линии y=by).
            const openWorld = makeCleanWorld(19);
            const openTarget = placePlayer(openWorld, 'open-target', 3750, by);
            const openShooter = placePlayer(openWorld, 'open-shooter', 2650, by - BARREL_LOCAL_Y);
            openShooter.selectedWeapon = weaponId;
            openShooter.ammoByWeapon[weaponId] = 40;
            let t2 = 0;
            let s2 = 0;
            for (let i = 0; i < 100; i++) {
                t2 += 1000 / 60;
                s2 += 1;
                openWorld.applyInput(openShooter, {
                    seq: s2,
                    moveX: 0,
                    moveY: 0,
                    aimAngle: 0,
                    running: false,
                    trigger: i < 12,
                    dash: false
                });
                openWorld.step(STEP_SECONDS, t2);
            }
            assert.ok(
                openTarget.hp < 100,
                `контроль: без бункера ${weaponId} обязан поражать цель на линии огня (hp=${openTarget.hp})`
            );
        }
    }

    // Точечный swept-контроль через injectBullet: пуля с piercing=true гаснет на бункере и не перелетает дальнюю грань.
    const world = makeCleanWorld(23);
    const bunker = world.spawnObject('bunker', 3000, 3000, 0.6);
    const target = placePlayer(world, 'behind', 3300, 3000);
    const b = injectBullet(world, {
        id: 'pierce-test',
        x: 2600,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 55,
        piercing: true,
        weaponId: 'rifle'
    });
    let farSeen = false;
    for (let k = 1; k <= 40; k++) {
        world.step(STEP_SECONDS, (k * 1000) / 60);
        const cur = world.projectiles.get(b.id);
        if (cur && cur.x > 3000) farSeen = true;
    }
    assert.equal(farSeen, false, 'piercing пуля не прошла за центр бункера');
    assert.equal(world.projectiles.has(b.id), false, 'piercing пуля удалена при столкновении с бункером');
    assert.equal(target.hp, 100);
    assert.ok(world.worldObjects.has(bunker.id));
});

test('bunker не получает урона и не сдвигается взрывами бочек рядом, не удаляется и не возрождается по nowMs', () => {
    const world = makeCleanWorld(31);
    const bx = 3200;
    const by = 3200;
    const angle = 0.37;
    const bunker = world.spawnObject('bunker', bx, by, angle);
    const barrel1 = world.spawnObject('barrel', bx - 170, by, 0);
    const barrel2 = world.spawnObject('barrel', bx, by + 180, 0);
    // Контрольный ящик рядом: он обязан получить отброс от взрыва, чтобы доказать мощность взрыва в этой точке.
    const controlBox = world.spawnObject('box', bx + 190, by + 20, 0);
    assert.equal(
        collidersOverlap(
            makeCircleShape('b1', barrel1.body.position.x, barrel1.body.position.y, 64),
            bunkerShapeOf(bunker),
            0
        ),
        false
    );

    const startX = bunker.body.position.x;
    const startY = bunker.body.position.y;
    const startAngle = bunker.body.angle;
    const boxStartX = controlBox.body.position.x;

    // Прямые попадания пуль в бункер (снаружи дула) не меняют его health и положение.
    for (let i = 0; i < 6; i++) {
        injectBullet(world, {
            x: bx - 400,
            y: by + i * 3 - 8,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3600,
            damage: 55,
            piercing: true
        });
    }
    for (let k = 1; k <= 20; k++) world.step(STEP_SECONDS, k * (1000 / 60));

    world.queueExplosion(barrel1.id, 1000);
    world.queueExplosion(barrel2.id, 1100);
    let nowMs = 1000;
    const advanceTo = (targetMs: number): void => {
        while (nowMs < targetMs - 1e-6) {
            nowMs = Math.min(targetMs, nowMs + 1000 / 60);
            world.step(STEP_SECONDS, nowMs);
        }
    };
    advanceTo(1500);
    const explosions = world.drainEvents().filter((e) => e.type === 'explosion');
    assert.ok(explosions.length >= 2, 'оба взрыва бочек реально произошли');
    assert.ok(Math.abs(controlBox.body.position.x - boxStartX) > 0.5, 'контрольный ящик отброшен взрывом');

    for (const t of [2000, 30_000, 60_000, 120_000, 600_000, 3_600_000]) {
        advanceTo(t);
        assert.equal(world.worldObjects.get(bunker.id), bunker, 'бункер остаётся тем же объектом в worldObjects');
        assert.equal(bunker.inWorld, true);
        assert.equal(bodyInEngine(world, bunker.body), true);
        assert.equal(bunker.health, Number.POSITIVE_INFINITY, 'бункер не получил урона');
        assert.ok(Math.abs(bunker.body.position.x - startX) < 1e-9, 'бункер не сдвинут по x');
        assert.ok(Math.abs(bunker.body.position.y - startY) < 1e-9, 'бункер не сдвинут по y');
        assert.ok(Math.abs(bunker.body.angle - startAngle) < 1e-9, 'бункер не повёрнут взрывом');
        assert.equal(world.respawning.has(bunker.id), false, 'бункер никогда не ставится в очередь респавна');
    }
});

test('bunker попадает в physicalColliderShapes, colliderFromState и останавливает castRay / laserEndpoint на своей грани', () => {
    const world = makeCleanWorld(41);
    const bx = 3400;
    const by = 2900;
    const angle = 0.5;
    const bunker = world.spawnObject('bunker', bx, by, angle);

    const phys = world.physicalColliderShapes();
    assert.ok(phys.some((s) => s.id === bunker.id && s.kind === 'box' && s.halfW === BUNKER_SIZE / 2));

    const st = world.buildObjectStates().find((o) => o.id === bunker.id)!;
    const fromState = colliderFromState(st);
    assert.ok(fromState !== null && fromState.kind === 'box');
    assert.equal(fromState.halfW, BUNKER_SIZE / 2);
    assert.equal(fromState.halfH, BUNKER_SIZE / 2);
    assert.equal(fromState.r, 0);

    const px = 2500;
    const py = by;
    const shapes = [fromState];
    const hit = castRay(px, py, 1, 0, 2000, shapes, 0);
    assert.ok(hit.hit !== null && hit.hit.id === bunker.id);
    assert.ok(hit.x < bx && hit.x > px + 500);

    // Точка попадания лежит на поверхности OBB (локальные координаты в пределах 64 и одна ось равна ±64).
    const dx = hit.x - fromState.x;
    const dy = hit.y - fromState.y;
    const c = Math.cos(fromState.angle);
    const s = Math.sin(fromState.angle);
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    const maxAbs = Math.max(Math.abs(lx), Math.abs(ly));
    assert.ok(Math.abs(maxAbs - BUNKER_SIZE / 2) < 1e-6, `луч остановился точно на грани бункера (maxAbs=${maxAbs})`);
    assert.ok(Math.abs(lx) <= BUNKER_SIZE / 2 + 1e-6 && Math.abs(ly) <= BUNKER_SIZE / 2 + 1e-6);

    const end = laserEndpoint(px, py, 0, 2400, shapes);
    assert.ok(Math.hypot(end.x - hit.x, end.y - hit.y) < 1e-9);

    // Луч насквозь вдоль диагонали повёрнутого бункера тоже не проходит за дальнюю грань.
    const diag = castRay(bx - 500, by - 500, 1, 1, 2000, shapes, 0);
    assert.ok(diag.hit !== null && diag.hit.id === bunker.id);
    assert.ok(diag.dist < 500 * Math.SQRT2);
});

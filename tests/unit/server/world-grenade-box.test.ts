import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput, ObjectEntry } from '../../../server/delta.ts';
import { defaultRespawnMs, generateMap, isSpawnAreaFree } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BARREL_RADIUS,
    BOSS_ID,
    GRENADE_AMMO_COUNT,
    GRENADE_BOX_COOLDOWN_MS,
    GRENADE_BOX_COUNT,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_INTERACT_RANGE,
    GRENADE_BOX_WIDTH,
    PLAYER_RADIUS,
    STEP_SECONDS,
    WALL_THICKNESS,
    WEAPON_BENCH_INTERACT_RANGE,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    castRay,
    colliderFromRecord,
    colliderFromState,
    collidersOverlap,
    laserEndpoint,
    makeCircleShape,
    muzzleIgnoreIds
} from '../../../shared/geometry.ts';
import { MAP_DATA } from '../../../shared/mapData.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import type { ObjectState } from '../../../shared/protocol.ts';
import { PROTOCOL_VERSION, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseObjectState, parseServerMessage } from '../../../shared/validators.ts';

import { bodyInEngine, injectBullet, makeCleanWorld, placePlayer, runTicks } from './worldTestUtils.ts';

function mapBoxObjectState(world: World, id: string): ObjectState {
    const st = world.buildObjectStates().find((o) => o.id === id);
    assert.ok(st !== undefined, `объект ${id} присутствует в buildObjectStates`);
    return st;
}

function interactAt(world: World, p: ServerPlayer, nowMs: number): number {
    world.queueInteract(p);
    return runTicks(world, 1, nowMs);
}

function objectEntry(o: ObjectState): ObjectEntry {
    return { id: o.id, json: JSON.stringify(o), x: o.x, y: o.y };
}

function deltaInputFor(world: World, player: ServerPlayer, objects: ObjectEntry[], tick: number): DeltaBuildInput {
    return {
        self: world.buildSelfState(player, world.lastNowMs),
        centerX: player.body.position.x,
        centerY: player.body.position.y,
        radius: 3000,
        players: [],
        objects,
        events: [],
        tick,
        serverTimeMs: world.lastNowMs
    };
}

test('grenadeBox в константах, карте и World: ровно 1 шаблон с id grenadeBox-130 после weaponBench, статика 112×76, health Infinity, respawnMs 0', () => {
    assert.equal(GRENADE_BOX_COUNT, 1);
    assert.equal(GRENADE_BOX_WIDTH, 112);
    assert.equal(GRENADE_BOX_HEIGHT, 76);
    assert.equal(GRENADE_BOX_COOLDOWN_MS, 20_000);
    assert.equal(GRENADE_BOX_INTERACT_RANGE, 200);
    assert.equal(defaultRespawnMs('grenadeBox'), 0);

    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    assert.equal(world.worldObjects.size, 130);
    assert.equal(world.spawnTemplates.length, 130);
    assert.equal(world.nextObjectSeq, 130);
    assert.equal(world.spawnTemplates[128]?.type, 'weaponBench');
    const lastTpl = world.spawnTemplates[129];
    assert.ok(lastTpl !== undefined);
    assert.equal(lastTpl.type, 'grenadeBox');
    assert.equal(lastTpl.id, 'grenadeBox-130');
    assert.equal(lastTpl.angle, 0);
    assert.equal(lastTpl.segmentIndex, null);
    assert.equal(lastTpl.respawnMs, 0);

    const boxes = [...world.worldObjects.values()].filter((o) => o.type === 'grenadeBox');
    assert.equal(boxes.length, 1);
    const b = boxes[0]!;
    assert.equal(b.inWorld, true);
    assert.equal(b.health, Number.POSITIVE_INFINITY);
    assert.equal(b.body.isStatic, true);
    assert.equal(bodyInEngine(world, b.body), true);
    assert.ok(Math.abs(b.body.bounds.max.x - b.body.bounds.min.x - GRENADE_BOX_WIDTH) < 1e-6);
    assert.ok(Math.abs(b.body.bounds.max.y - b.body.bounds.min.y - GRENADE_BOX_HEIGHT) < 1e-6);
    assert.equal(b.body.angle, 0);

    const st = mapBoxObjectState(world, b.id);
    assert.deepEqual(Object.keys(st).toSorted(), ['id', 'rotation', 'type', 'vx', 'vy', 'x', 'y']);
    assert.equal(st.type, 'grenadeBox');
    assert.equal(st.vx, 0);
    assert.equal(st.vy, 0);
    assert.equal(st.rotation, 0);
    assert.equal(st.supply, undefined);
    assert.equal(st.radius, undefined);

    const clean = makeCleanWorld(5);
    const manual = clean.spawnObject('grenadeBox', 3000, 3100, 0);
    assert.equal(manual.health, Number.POSITIVE_INFINITY);
    assert.equal(manual.body.isStatic, true);
    assert.ok(Math.abs(manual.body.bounds.max.x - manual.body.bounds.min.x - GRENADE_BOX_WIDTH) < 1e-6);
    assert.ok(Math.abs(manual.body.bounds.max.y - manual.body.bounds.min.y - GRENADE_BOX_HEIGHT) < 1e-6);

    placePlayer(world, 'p-self', 1200, 1500);
    world.step(STEP_SECONDS, 16.7);
    const snap: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: world.lastNowMs,
        self: world.buildSelfState(world.players.get('p-self')!),
        players: [],
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snap)));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(parsed.objects.filter((o) => o.type === 'grenadeBox').length, 1);
});

test('mapGen grenadeBox: детерминизм и несдвиг прежних 129 шаблонов (эталонные SHA-256 + точные координаты weaponBench)', () => {
    const refs: Array<[number, string, number, number]> = [
        [0, '4275a87acf3d1c287de5c38b7c7aecf298f3bb56a1267bf99159fd44a78d7041', 258.8394139101916, 1360.6825091355213],
        [1, 'd02f6b975439621cb643cb919b5c980b07482d18a8c2556c8ff6e82dee8d8ed7', 3311.563700968752, 1874.5625494904373],
        [7, '74dfca1ac1bbfbeecb0c5dc8c759bed0afc073751806d3cde19d6f3e899f845a', 4400.127623408962, 3964.036937099664],
        [42, '83cf1e73e6f2497de25dcdd459b05ee0cc90b558af22a47ad85f815e28fa6d46', 3326.531148523437, 1923.1679718747996],
        [123, '49e9bc97c300f45725b6f3415173a561b330f75ac029152e286a053a5c3a1b63', 2198.965099856896, 3374.333447881211],
        [555, 'd180485d51ce0d542552f571ab3d855e8cd8f5d78caac4a16fa323f799d5e061', 2480.45755992153, 3735.3588683297494],
        [
            12345,
            '1cb577fd74c27b2c7dcc729ff160b0d5883116a01d437c0a910621700cbb5ab5',
            3547.353577659501,
            3764.4966003462728
        ],
        [
            999999,
            '3e180c8c61c18745586c2b21596570553226e8594013fd1d95c9ad10e4b3ec31',
            2451.410247977414,
            748.6465216532267
        ]
    ];
    for (const [seed, sha, benchX, benchY] of refs) {
        const g = generateMap(seed);
        assert.equal(g.templates.length, 130);
        assert.equal(g.nextObjectSeq, 130);
        const first129 = JSON.stringify(g.templates.slice(0, 129));
        assert.equal(
            createHash('sha256').update(first129).digest('hex'),
            sha,
            `seed=${seed} прежние 129 шаблонов сдвинуты`
        );
        assert.equal(g.templates[128]?.x, benchX);
        assert.equal(g.templates[128]?.y, benchY);
        assert.deepEqual(generateMap(seed), g, `seed=${seed} повторный generateMap детерминирован`);
    }
});

test('mapGen grenadeBox на 2000 seed: ровно 1 в свободном месте вне спавнов/стен/укрытий, >=600 px от бенча, разные позиции', () => {
    const border = borderWallShapes(WORLD_SIZE);
    const positions = new Set<string>();
    for (let seed = 0; seed < 2000; seed++) {
        const { templates } = generateMap(seed);
        assert.equal(templates.length, 130);
        const boxes = templates.filter((t) => t.type === 'grenadeBox');
        assert.equal(boxes.length, 1, `seed=${seed}: ровно 1 grenadeBox`);
        assert.equal(templates[129]?.id, boxes[0]!.id, 'grenadeBox строго последний (индекс 129)');
        const b = boxes[0]!;
        assert.equal(b.angle, 0);
        assert.equal(b.segmentIndex, null);
        assert.equal(b.respawnMs, 0);
        positions.add(`${b.x},${b.y}`);

        const shape = colliderFromRecord(b);
        assert.ok(shape !== null && shape.kind === 'box');
        assert.equal(shape.halfW, GRENADE_BOX_WIDTH / 2);
        assert.equal(shape.halfH, GRENADE_BOX_HEIGHT / 2);
        assert.ok(b.x - shape.halfW > WALL_THICKNESS && b.x + shape.halfW < WORLD_SIZE - WALL_THICKNESS);
        assert.ok(b.y - shape.halfH > WALL_THICKNESS && b.y + shape.halfH < WORLD_SIZE - WALL_THICKNESS);

        for (const w of border) assert.equal(collidersOverlap(shape, w, 0), false, `seed=${seed} пересечение стены`);
        for (const s of MAP_DATA.spawns) {
            const spawnCircle = makeCircleShape('spawn', s.x, s.y, PLAYER_RADIUS + 40);
            assert.equal(collidersOverlap(shape, spawnCircle, 0), false, `seed=${seed} пересечение спавна`);
        }
        for (const other of templates) {
            if (other.id === b.id) continue;
            const os = colliderFromRecord(other);
            assert.ok(os !== null);
            assert.equal(collidersOverlap(shape, os, 0), false, `seed=${seed} пересечение с ${other.id}`);
        }
        const bench = templates.find((t) => t.type === 'weaponBench')!;
        assert.ok(Math.hypot(b.x - bench.x, b.y - bench.y) >= 600, `seed=${seed} ближе 600 px к станку`);

        const obstacles = templates.map((t) => colliderFromRecord(t)).filter((c) => c !== null);
        assert.equal(
            isSpawnAreaFree(b.x, b.y, PLAYER_RADIUS, obstacles),
            false,
            'colliderFromRecord видит ящик как укрытие'
        );
    }
    assert.ok(positions.size >= 1900, `позиции ящика разнообразны: ${positions.size} разных точек на 2000 seed`);
});

test('grenadeBox JSON ObjectState стабилен всю жизнь покоя; интерфейс хранит серверные поля отдельно от снимка', () => {
    const world = new World({ seed: 3, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const box = [...world.worldObjects.values()].find((o) => o.type === 'grenadeBox')!;
    const json0 = JSON.stringify(mapBoxObjectState(world, box.id));
    runTicks(world, 60, 0);
    for (let i = 0; i < 10; i++) {
        assert.equal(JSON.stringify(mapBoxObjectState(world, box.id)), json0, 'JSON ящика не меняется в покое');
    }
    assert.equal(box.grenadeBoxReadyAtMs, 0);
});

test('grenadeBox останавливает пули игроков (piercing винтовки и обычные) и пули босса: impact metal ровно 5 ключей, без pierce/damage/angle, цель за ящиком цела', () => {
    for (const shot of [
        { label: 'rifle piercing', weaponId: 'rifle' as const, ownerId: 'shooter', piercing: true, damage: 55 },
        { label: 'assaultRifle', weaponId: 'assaultRifle' as const, ownerId: 'shooter', piercing: false, damage: 10 },
        { label: 'пуля босса', weaponId: 'assaultRifle' as const, ownerId: BOSS_ID, piercing: false, damage: 26 }
    ]) {
        const world = makeCleanWorld(19);
        const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
        const target = placePlayer(world, 'target', 3000 + 125, 3000);
        runTicks(world, 2, 0);
        world.drainEvents();
        const b = injectBullet(world, {
            x: 3000 - 220,
            y: 3000,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3600,
            damage: shot.damage,
            piercing: shot.piercing,
            ownerId: shot.ownerId,
            weaponId: shot.weaponId
        });
        runTicks(world, 6, 100);
        assert.equal(world.projectiles.has(b.id), false, `${shot.label}: пуля остановлена ящиком`);
        assert.equal(target.hp, 100, `${shot.label}: игрок за ящиком не получил урона`);
        const impacts = world.drainEvents().filter((e) => e.type === 'impact' && e.id === box.id);
        assert.equal(impacts.length, 1, `${shot.label}: ровно один impact по ящику`);
        const ev = impacts[0]!;
        assert.deepEqual(Object.keys(ev).toSorted(), ['id', 'surface', 'type', 'x', 'y']);
        assert.equal(ev.type === 'impact' && ev.surface, 'metal');
        assert.ok(ev.x < 3000 - GRENADE_BOX_WIDTH / 2 + 5, `точка удара на ближней грани: x=${ev.x}`);
        assert.equal(box.health, Number.POSITIVE_INFINITY);
        assert.equal(box.inWorld, true);
    }
});

test('grenadeBox НЕ даёт рикошета и пробития винтовки+ даже при скользящем ударе 7° к плоскости грани', () => {
    const world = makeCleanWorld(21);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    placePlayer(world, 'shooter', 3000 - 260, 3000 - 100);
    runTicks(world, 2, 0);
    world.drainEvents();

    const yTop = 3000 - GRENADE_BOX_HEIGHT / 2;
    const angle = 0.12; // ~6.88° к горизонтальной плоскости — в bunker/ricochet окне < 30°
    const b = injectBullet(world, {
        x: 3000 - 260,
        y: yTop - 35,
        dirX: Math.cos(angle),
        dirY: Math.sin(angle),
        speedPxPerSec: 4500,
        damage: 120,
        piercing: true,
        ownerId: 'shooter',
        weaponId: 'rifle'
    });
    b.ricochetsLeft = 1;
    b.pierceBodiesLeft = 1;
    b.upgraded = true;
    runTicks(world, 8, 100);

    assert.equal(world.projectiles.has(b.id), false, 'пуля винтовки+ остановлена ящиком без рикошета');
    assert.equal(b.ricochetsLeft, 1, 'запас рикошета не потрачен — отскока не было');
    assert.equal(b.pierceBodiesLeft, 1, 'pierceBodiesLeft не тронут — пробития не было');
    const impacts = world.drainEvents().filter((e) => e.type === 'impact' && e.id === box.id);
    assert.ok(impacts.length >= 1, 'пришёл impact по ящику');
    for (const ev of impacts) {
        assert.deepEqual(Object.keys(ev).toSorted(), ['id', 'surface', 'type', 'x', 'y']);
        assert.equal(ev.type === 'impact' && ev.surface, 'metal');
    }
    assert.equal(box.inWorld, true);
    assert.equal(box.body.position.x, 3000);
    assert.equal(box.body.position.y, 3000);
});

test('grenadeBox неуязвим и неподвижен: взрывы бочек/гранат рядом, цепные взрывы, огонь, урон oneShot, разброс ящиков босса и Matter-физика его не сдвигают и не удаляют', () => {
    const world = makeCleanWorld(33);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    const nearBarrel = world.spawnObject('barrel', 3000 + BARREL_RADIUS + GRENADE_BOX_WIDTH / 2 + 5, 3000, 0);
    const farBarrel = world.spawnObject('barrel', 3000 - 220, 3000 + 40, 0);
    runTicks(world, 2, 0);
    world.drainEvents();

    // Поджигаем обе бочки и ставим огонь на ящик: взрывы в нескольких волнах и огонь не должны тронуть grenadeBox.
    // Мощная пуля (уровня oneShot 3000) тоже не наносит ящику урона.
    injectBullet(world, { x: 3000 - 200, y: 3000, speedPxPerSec: 3600, damage: 3000 });
    world.queueExplosion(nearBarrel.id, 200);
    world.queueExplosion(farBarrel.id, 220);
    placePlayer(world, 'bystander', 3000, 3000 - 350);
    for (let k = 1; k <= 240; k++) {
        world.fires.set(`fire-test-${k}`, { id: `fire-test-${k}`, x: 3000, y: 3000, radius: 115, expiresAtMs: 50_000 });
        world.step(STEP_SECONDS, 200 + k * STEP_SECONDS * 1000);
    }
    // Прямая проверка приватного scatterZombieBossBoxes (разброс box зомби-боссом) вблизи grenadeBox.
    (world as unknown as { scatterZombieBossBoxes(bx: number, by: number): void }).scatterZombieBossBoxes(3000, 3000);
    // Прямая проверка pushBoxOutOfWall/constrainObjectsToArena: статика пропускается первой проверкой isStatic.
    runTicks(world, 10, 5000);

    assert.equal(world.worldObjects.size, 1, 'только grenadeBox остался из объектов мира (бочки взорвались)');
    assert.equal(world.worldObjects.get(box.id), box);
    assert.equal(box.inWorld, true);
    assert.equal(box.health, Number.POSITIVE_INFINITY);
    assert.equal(box.body.position.x, 3000);
    assert.equal(box.body.position.y, 3000);
    assert.equal(box.body.angle, 0);
    assert.equal(box.body.velocity.x, 0);
    assert.equal(box.body.velocity.y, 0);
    assert.equal(box.fireBurnMs, 0);
    assert.equal(world.respawning.has(box.id), false, 'неразрушимый ящик не попадает в очередь респавнов');
    assert.ok(!world.grenades.size, 'взрывы отработали');
});

test('grenadeBox: граната игрока взрывается рядом с ящиком, а сам ящик не получает ни урона, ни сдвига, ни explosion с его id', () => {
    const world = makeCleanWorld(34);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    const thrower = placePlayer(world, 'thrower', 3000 + 300, 3000);
    thrower.grenadeAmmo = 2;
    // Зарядка гранаты и бросок в сторону ящика: граната отскочит/взорвётся рядом с неуязвимым ящиком.
    world.queueGrenadeStart(thrower);
    runTicks(world, 2, 0);
    world.applyInput(thrower, {
        seq: 1,
        moveX: 0,
        moveY: 0,
        aimAngle: Math.PI,
        running: false,
        trigger: false,
        dash: false
    });
    world.queueGrenadeEnd(thrower);
    runTicks(world, 180, 50);
    assert.equal(thrower.grenadeAmmo, 1, 'граната была брошена (списание при броске)');
    const events = world.drainEvents();
    assert.ok(
        events.some((e) => e.type === 'explosion' && e.kind === 'grenade'),
        'граната взорвалась'
    );
    assert.ok(!events.some((e) => e.type === 'explosion' && e.id === box.id), 'сам ящик гранат не взрывается');
    assert.equal(world.worldObjects.has(box.id), true, 'ящик остался в worldObjects после взрыва гранаты рядом');
    assert.equal(box.inWorld, true);
    assert.equal(box.body.position.x, 3000);
    assert.equal(box.body.position.y, 3000);
});

test('grenadeBox блокирует героя на сервере и в LocalHeroPredictor, попадает в лазер castRay/laserEndpoint и muzzleIgnoreIds', () => {
    const world = makeCleanWorld(41);
    const bx = 3400;
    const by = 2900;
    const box = world.spawnObject('grenadeBox', bx, by, 0);
    const st = mapBoxObjectState(world, box.id);
    const shape = colliderFromState(st);
    assert.ok(shape !== null && shape.kind === 'box');
    assert.equal(shape.halfW, GRENADE_BOX_WIDTH / 2);
    assert.equal(shape.halfH, GRENADE_BOX_HEIGHT / 2);

    const px = bx - 600;
    const hit = castRay(px, by, 1, 0, 2000, [shape], 0);
    assert.ok(hit.hit !== null && hit.hit.id === box.id);
    assert.ok(Math.abs(hit.x - (bx - GRENADE_BOX_WIDTH / 2)) < 1e-6);
    const end = laserEndpoint(px, by, 0, 2400, [shape]);
    assert.ok(Math.hypot(end.x - hit.x, end.y - hit.y) < 1e-9);
    assert.ok(
        muzzleIgnoreIds({ x: bx - 50, y: by }, [shape]).has(box.id),
        'muzzleIgnoreIds учитывает ящик как укрытие'
    );

    const hero = placePlayer(world, 'head-on-grenade-box', bx - 350, by);
    const pred = new LocalHeroPredictor({ x: bx - 350, y: by }, 0);
    pred.snapTo(bx - 350, by);
    for (let k = 1; k <= 120; k++) {
        const dash = k === 30 || k === 80;
        world.applyInput(hero, {
            seq: k,
            moveX: 1,
            moveY: 0,
            aimAngle: 0,
            running: true,
            trigger: false,
            dash
        });
        world.step(STEP_SECONDS, (k * 1000) / 60);
        pred.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [shape], 6144, true, dash);
        assert.equal(
            collidersOverlap(
                makeCircleShape('srv', hero.body.position.x, hero.body.position.y, PLAYER_RADIUS - 1.5),
                shape,
                0
            ),
            false,
            `серверный герой не вошёл в OBB ящика на шаге ${k}`
        );
        assert.equal(
            collidersOverlap(makeCircleShape('cli', pred.simPos.x, pred.simPos.y, PLAYER_RADIUS - 0.5), shape, 0),
            false,
            `предиктор не вошёл в OBB ящика на шаге ${k}`
        );
    }
    const restX = bx - GRENADE_BOX_WIDTH / 2 - PLAYER_RADIUS;
    assert.ok(hero.body.position.x < restX + 9 && hero.body.position.x > restX - 40);
    assert.ok(pred.simPos.x < restX + 9 && pred.simPos.x > restX - 40);
});

test('interact у grenadeBox: 0/1 → ровно GRENADE_AMMO_COUNT (2), supply в objects и self 16 ключей; повтор на кулдауне и полный запас — строгий no-op', () => {
    const world = makeCleanWorld(51);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    const p1 = placePlayer(world, 'p1', 3000 + 150, 3000); // дистанция 150 <= 200 от центра, снаружи OBB (56+30=86)
    const p2 = placePlayer(world, 'p2', 3000 - 150, 3000);
    p1.grenadeAmmo = 0;
    runTicks(world, 2, 0);

    // Полный запас у p2: interact — строгий no-op, ящик НЕ уходит на кулдаун.
    p2.grenadeAmmo = GRENADE_AMMO_COUNT;
    let t = interactAt(world, p2, 100);
    assert.equal(p2.grenadeAmmo, GRENADE_AMMO_COUNT);
    assert.equal(p2.wantInteract, false);
    assert.equal(box.grenadeBoxReadyAtMs, 0, 'полный запас не запускает кулдаун');
    assert.equal(mapBoxObjectState(world, box.id).supply, undefined);

    // p1 с 0 гранат пополняется до 2, ящик уходит на кулдаун.
    t = interactAt(world, p1, t + 20);
    assert.equal(p1.grenadeAmmo, GRENADE_AMMO_COUNT);
    assert.equal(p1.wantInteract, false);
    const expectedReadyAt = world.lastNowMs + GRENADE_BOX_COOLDOWN_MS;
    assert.equal(box.grenadeBoxReadyAtMs, expectedReadyAt);
    assert.equal(box.lastInteractTick, world.tick, 'lastInteractTick ящика ставится в тик обработки interact');
    const stCooldown = mapBoxObjectState(world, box.id);
    assert.deepEqual(stCooldown.supply, { readyAtMs: expectedReadyAt });
    assert.equal(JSON.stringify(parseObjectState(JSON.parse(JSON.stringify(stCooldown)))), JSON.stringify(stCooldown));
    const selfP1 = world.buildSelfState(p1, world.lastNowMs);
    assert.equal(selfP1.grenadeAmmo, 2);
    assert.equal(Object.keys(selfP1).length, 16, 'self у пополненного игрока остаётся 16 ключей без новых полей');

    // Повторный interact p1 на кулдауне: даже если вручную уменьшить запас, ящик не выдаст и readyAtMs не сдвинет.
    p1.grenadeAmmo = 1;
    const repeatReadyAt = box.grenadeBoxReadyAtMs;
    t = interactAt(world, p1, t + 500);
    assert.equal(p1.grenadeAmmo, 1, 'на кулдауне гранаты не выдаются');
    assert.equal(box.grenadeBoxReadyAtMs, repeatReadyAt, 'readyAtMs на кулдауне не сбрасывается');
    assert.deepEqual(mapBoxObjectState(world, box.id).supply, { readyAtMs: repeatReadyAt });

    // p2 тоже не может пополниться на общем кулдауне.
    p2.grenadeAmmo = 0;
    t = interactAt(world, p2, t + 100);
    assert.equal(p2.grenadeAmmo, 0, 'общий кулдаун блокирует второго игрока');
    assert.equal(box.grenadeBoxReadyAtMs, repeatReadyAt);

    // Кулдаун идёт по nowMs: перед самым концом ещё закрыт, после readyAtMs — снова готов.
    t = runTicks(world, 1, expectedReadyAt - 2000);
    assert.ok(mapBoxObjectState(world, box.id).supply !== undefined, 'за 2 с до конца кулдаун ещё активен');
    t = runTicks(world, 1, expectedReadyAt + 10);
    assert.equal(mapBoxObjectState(world, box.id).supply, undefined, 'после readyAtMs ключ supply исчезает');

    // Готовый ящик снова работает и задаёт новый кулдаун строго от текущего nowMs шага.
    t = interactAt(world, p2, t + 1);
    assert.equal(p2.grenadeAmmo, GRENADE_AMMO_COUNT, 'p2 с 0 гранат пополнился на готовом ящике');
    assert.equal(box.grenadeBoxReadyAtMs, t + GRENADE_BOX_COOLDOWN_MS);
    assert.deepEqual(mapBoxObjectState(world, box.id).supply, { readyAtMs: box.grenadeBoxReadyAtMs });
});

test('interact у grenadeBox: два игрока в один тик — ровно один пополнен; радиус ровно от центра (200 включается, 201 нет); мёртвый/офлайн — no-op', () => {
    const world = makeCleanWorld(52);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    const a = placePlayer(world, 'a', 3000 + 140, 3000);
    const b = placePlayer(world, 'b', 3000 - 140, 3000);
    a.grenadeAmmo = 0;
    b.grenadeAmmo = 0;
    runTicks(world, 2, 0);

    world.queueInteract(a);
    world.queueInteract(b);
    runTicks(world, 1, 100);
    assert.equal(a.grenadeAmmo + b.grenadeAmmo, GRENADE_AMMO_COUNT, 'за один тик выдан ровно один полный запас');
    assert.equal(a.grenadeAmmo, GRENADE_AMMO_COUNT, 'первый в очереди игрок получил пополнение первым');
    assert.equal(b.grenadeAmmo, 0);
    assert.equal(box.grenadeBoxReadyAtMs, world.lastNowMs + GRENADE_BOX_COOLDOWN_MS, 'ящик ушёл на общий кулдаун');

    // Свежий мир для границ радиуса и мёртвого/офлайн.
    const w2 = makeCleanWorld(53);
    const bx2 = w2.spawnObject('grenadeBox', 3000, 3000, 0);
    const far = placePlayer(w2, 'far', 3000 + GRENADE_BOX_INTERACT_RANGE + 1, 3000);
    far.grenadeAmmo = 0;
    runTicks(w2, 2, 0);
    let t = interactAt(w2, far, 100);
    assert.equal(far.grenadeAmmo, 0, 'на 201 px от центра пополнения нет');
    assert.equal(bx2.grenadeBoxReadyAtMs, 0);

    const edge = placePlayer(w2, 'edge', 3000, 3000 + GRENADE_BOX_INTERACT_RANGE);
    Matter.Body.setPosition(edge.body, { x: 3000, y: 3000 + GRENADE_BOX_INTERACT_RANGE });
    edge.grenadeAmmo = 1;
    t = interactAt(w2, edge, t + 20);
    assert.equal(edge.grenadeAmmo, GRENADE_AMMO_COUNT, 'ровно на 200 px (<= INTERACT_RANGE) пополнение срабатывает');
    assert.ok(bx2.grenadeBoxReadyAtMs > 0);

    // Мёртвый игрок (даже при принудительно выставленном wantInteract) не пополняется и не двигает кулдаун.
    const deadW = makeCleanWorld(54);
    const deadBox = deadW.spawnObject('grenadeBox', 3000, 3000, 0);
    const deadP = placePlayer(deadW, 'dead', 3000 + 150, 3000);
    deadP.grenadeAmmo = 0;
    deadW.damagePlayer(deadP, 999, 10);
    assert.equal(deadP.isDead, true);
    deadP.wantInteract = true; // обход queueInteract, проверяем гейт consumeCommands
    deadW.step(STEP_SECONDS, 50);
    assert.equal(deadP.grenadeAmmo, 0);
    assert.equal(deadP.wantInteract, false, 'wantInteract сброшен у мёртвого');
    assert.equal(deadBox.grenadeBoxReadyAtMs, 0);

    // Офлайн игрок: wantInteract тоже сбрасывается и пополнения нет.
    const offlineW = makeCleanWorld(55);
    const offlineBox = offlineW.spawnObject('grenadeBox', 3000, 3000, 0);
    const offP = placePlayer(offlineW, 'off', 3000 + 150, 3000);
    offP.grenadeAmmo = 0;
    offlineW.setConnected(offP, false);
    offP.wantInteract = true;
    offlineW.step(STEP_SECONDS, 50);
    assert.equal(offP.grenadeAmmo, 0);
    assert.equal(offlineBox.grenadeBoxReadyAtMs, 0);
});

test('interact у grenadeBox: смерть/респавн игрока не сбрасывают общий кулдаун ящика; spawn/throw гранаты и станок не конфликтуют', () => {
    const world = makeCleanWorld(56);
    const box = world.spawnObject('grenadeBox', 3000, 3000, 0);
    const p = placePlayer(world, 'p', 3000 + 150, 3000);
    p.grenadeAmmo = 1;
    runTicks(world, 2, 0);
    let t = interactAt(world, p, 100);
    assert.equal(p.grenadeAmmo, 2);
    const readyAt = box.grenadeBoxReadyAtMs;
    assert.equal(readyAt, world.lastNowMs + GRENADE_BOX_COOLDOWN_MS);

    // Тратим гранату честным броском (списание при броске grenadeEnd) и убиваем игрока во время кулдауна ящика.
    world.queueGrenadeStart(p);
    t = runTicks(world, 2, world.lastNowMs);
    world.queueGrenadeEnd(p);
    t = runTicks(world, 2, t);
    assert.equal(p.grenadeAmmo, 1, 'граната списывается при броске (grenadeEnd), не при grenadeStart');
    assert.equal(box.grenadeBoxReadyAtMs, readyAt);

    world.damagePlayer(p, 999, t);
    assert.equal(p.isDead, true);
    assert.equal(box.grenadeBoxReadyAtMs, readyAt);

    // Ждём штатного respawnAtMs и респавнимся по queueRespawn вне радиуса ящика? Нет — остаёмся в радиусе: респавн даёт 2 гранаты штатно,
    // но кулдаун ящика при этом обязан остаться тем же.
    t = runTicks(world, 130, t);
    world.queueRespawn(p);
    t = runTicks(world, 1, t);
    assert.equal(p.isDead, false);
    assert.equal(p.grenadeAmmo, GRENADE_AMMO_COUNT, 'штатный respawnPlayer выдаёт 2 гранаты');
    assert.equal(box.grenadeBoxReadyAtMs, readyAt, 'смерть и респавн игрока не сбрасывают кулдаун ящика');
    assert.deepEqual(mapBoxObjectState(world, box.id).supply, { readyAtMs: readyAt });

    // После респавна нажатие E при полном запасе и активном кулдауне остаётся строгим no-op.
    const ammoBefore = p.grenadeAmmo;
    interactAt(world, p, t + 30);
    assert.equal(p.grenadeAmmo, ammoBefore);
    assert.equal(box.grenadeBoxReadyAtMs, readyAt);
});

test('interact: приоритет weaponBench в его радиусе и полная независимость станка и grenadeBox (на карте разнесены >= 600 px)', () => {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const bench = [...world.worldObjects.values()].find((o) => o.type === 'weaponBench')!;
    const box = [...world.worldObjects.values()].find((o) => o.type === 'grenadeBox')!;
    assert.ok(
        Math.hypot(bench.body.position.x - box.body.position.x, bench.body.position.y - box.body.position.y) >= 600
    );

    // Искусственно ставим оба в одну точку доступности: при радиусе станка ≤ 200 выполняется только логика станка.
    const w2 = makeCleanWorld(57);
    const wb = w2.spawnObject('weaponBench', 3000, 3000, 0);
    const gb = w2.spawnObject('grenadeBox', 3120, 3000, 0);
    const p = placePlayer(w2, 'p', 3050, 3000); // 50 px до бенча, 70 px до grenadeBox — оба в радиусе
    p.grenadeAmmo = 0;
    runTicks(w2, 2, 0);
    w2.queueInteract(p);
    w2.step(STEP_SECONDS, 100);
    assert.equal(p.benchedWeapons.size, 1, 'станок принял базовое оружие');
    assert.equal(wb.bench !== undefined, true);
    assert.equal(p.grenadeAmmo, 0, 'grenadeBox не сработал, пока игрок в радиусе станка');
    assert.equal(gb.grenadeBoxReadyAtMs, 0);
    assert.equal(p.wantInteract, false);
    assert.equal(WEAPON_BENCH_INTERACT_RANGE, GRENADE_BOX_INTERACT_RANGE);

    // Честная карта: у grenadeBox работает пополнение и не ставит оружие на ближайший станок.
    const pNearBox = placePlayer(world, 'near-box', box.body.position.x + 150, box.body.position.y);
    pNearBox.grenadeAmmo = 1;
    world.step(STEP_SECONDS, 10);
    world.queueInteract(pNearBox);
    world.step(STEP_SECONDS, 40);
    assert.equal(pNearBox.grenadeAmmo, 2);
    assert.equal(pNearBox.benchedWeapons.size, 0);
    assert.equal(bench.bench, undefined);
});

test('grenadeBox: RecipientDelta передаёт объект при появлении supply и при его исчезновении, но НЕ шлёт его каждый тик кулдауна и не удаляет из мира', () => {
    const world = new World({ seed: 61, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const boxObj = [...world.worldObjects.values()].find((o) => o.type === 'grenadeBox')!;
    const player = placePlayer(world, 'p-delta', boxObj.body.position.x + 140, boxObj.body.position.y);
    player.grenadeAmmo = 0;
    const delta = new RecipientDelta();

    const makeDelta = (tick: number): SnapshotMessage => {
        const input = deltaInputFor(world, player, [objectEntry(mapBoxObjectState(world, boxObj.id))], tick);
        const built = delta.buildJson(input);
        assert.ok(built !== null);
        delta.commitAfterSend(input);
        const msg = parseServerMessage(JSON.parse(built.json));
        assert.ok(msg !== null && msg.type === 'snapshot');
        return msg;
    };

    const baseMsg = makeDelta(1);
    assert.equal(baseMsg.baseline, true);
    assert.equal(baseMsg.objects.length, 1);
    assert.equal(baseMsg.objects[0]?.type, 'grenadeBox');
    assert.equal(baseMsg.objects[0]?.supply, undefined);

    const quiet1 = makeDelta(2);
    assert.equal(quiet1.baseline, false);
    assert.deepEqual(quiet1.objects, [], 'без изменений дельта не шлёт объект ящика');
    assert.deepEqual(quiet1.removedObjects, []);

    // Пополнение → старт кулдауна → ровно одна доставка с supply.
    world.queueInteract(player);
    world.step(STEP_SECONDS, 1000);
    const cdMsg = makeDelta(3);
    assert.equal(cdMsg.baseline, false);
    assert.equal(cdMsg.objects.length, 1, 'старт кулдауна доставлен дельтой');
    assert.equal(cdMsg.objects[0]?.id, boxObj.id);
    assert.deepEqual(cdMsg.objects[0]?.supply, { readyAtMs: 1000 + GRENADE_BOX_COOLDOWN_MS });
    assert.deepEqual(cdMsg.removedObjects, []);

    // Много тиков кулдауна подряд: JSON не меняется → ни одной повторной доставки.
    for (let k = 1; k <= 30; k++) {
        world.step(STEP_SECONDS, 1000 + k * (1000 / 60));
        const mid = makeDelta(10 + k);
        assert.deepEqual(mid.objects, [], `тик ${k} кулдауна не шлёт повторный объект`);
        assert.deepEqual(mid.removedObjects, []);
    }

    // Готовность по nowMs: supply исчезает → дельта шлёт новый ObjectState без ключа supply, НЕ через removedObjects.
    world.step(STEP_SECONDS, 1000 + GRENADE_BOX_COOLDOWN_MS);
    const readyMsg = makeDelta(100);
    assert.equal(readyMsg.baseline, false);
    assert.equal(readyMsg.objects.length, 1, 'переход в готовность доставлен дельтой');
    assert.equal(readyMsg.objects[0]?.id, boxObj.id);
    assert.equal(readyMsg.objects[0]?.supply, undefined);
    assert.equal(readyMsg.objects[0] !== undefined && 'supply' in readyMsg.objects[0]!, false);
    assert.deepEqual(readyMsg.removedObjects, [], 'объект не уходил в removedObjects');

    const afterReady = makeDelta(101);
    assert.deepEqual(afterReady.objects, []);
    assert.deepEqual(afterReady.removedObjects, []);
    assert.equal(world.worldObjects.has(boxObj.id), true);
});

test('grenadeBox: colliderFromRecord возвращает OBB 56×38 при angle 0 и тело статично в Matter', () => {
    const clean = makeCleanWorld(70);
    const b = clean.spawnObject('grenadeBox', 2000, 2000, 0);
    Matter.Body.setPosition(b.body, { x: 2000, y: 2000 });
    const shape = colliderFromRecord({
        id: b.id,
        type: b.type,
        x: b.body.position.x,
        y: b.body.position.y,
        angle: b.body.angle
    });
    assert.ok(shape !== null && shape.kind === 'box' && shape.halfW === 56 && shape.halfH === 38);
});

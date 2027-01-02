import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_BULLET_DAMAGE,
    BOSS_ID,
    BOSS_MAX_HP,
    STEP_MS,
    STEP_SECONDS,
    UPGRADED_RIFLE_PIERCE_BODIES,
    ZOMBIE_MAX_HP
} from '../../../shared/constants.ts';
import { muzzlePosition } from '../../../shared/geometry.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPONS } from '../../../shared/weapons.ts';

import {
    baseInput,
    countBodyInEngine,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayerWithViewRadius as placePlayer
} from './worldTestUtils.ts';

const LINE_Y = 3072; // arena center horizontal, far from slanted perimeter cuts

function clearMapObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
}

function spawnCleanZombieWorld(zombieCount = 3, bossCount: 0 | 1 = 0): World {
    const world = new World({ seed: 11, mapSeed: 42, bossCount, zombieCount });
    clearMapObjects(world);
    placePlayer(world, 'shooter', 2000, LINE_Y);
    world.step(STEP_SECONDS, STEP_MS); // initial zombie spawn on tick 1
    for (const z of world.zombies) {
        z.ai.targetId = null;
        z.nextAttackAtMs = Number.POSITIVE_INFINITY;
    }
    world.projectiles.clear();
    world.drainEvents();
    return world;
}

function pinBody(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function assertBulletHiddenFromSnapshot(world: World, bulletId: string, selfPlayer: ServerPlayer): void {
    const state = world.buildObjectStates().find((o) => o.id === bulletId);
    assert.ok(state, 'летящая пуля присутствует в buildObjectStates');
    assert.equal('pierceBodiesLeft' in state, false, 'служебное поле pierceBodiesLeft не сериализуется в снапшот');
    const msg: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: world.lastNowMs,
        self: world.buildSelfState(selfPlayer, world.lastNowMs),
        players: world.buildPlayerStates().filter((st) => st.id !== selfPlayer.id),
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    assert.ok(
        parseServerMessage(JSON.parse(JSON.stringify(msg))) !== null,
        'снапшот с летящей пулей проходит валидатор'
    );
}

test('ZOMBIE_MAX_HP = 100 базовое (в соло 80); реальный выстрел прокачанной винтовки (120) убивает зомби с первой пули без playerDamaged', () => {
    assert.equal(ZOMBIE_MAX_HP, 100);
    assert.equal(UPGRADED_RIFLE_PIERCE_BODIES, 1);

    const world = spawnCleanZombieWorld(3, 0);
    for (const z of world.zombies) {
        assert.equal(
            z.hp,
            expectedEnemyMaxHp(ZOMBIE_MAX_HP, world),
            'каждый зомби волны стартует с HP по шкале игроков'
        );
    }

    const shooter = world.players.get('shooter');
    assert.ok(shooter);
    shooter.upgradedByWeapon.rifle = true;
    shooter.selectedWeapon = 'rifle';
    shooter.ammoByWeapon.rifle = UPGRADED_WEAPONS.rifle.maxAmmo;

    const z0 = world.zombies[0];
    const z1 = world.zombies[1];
    pinBody(z0.body, 2500, LINE_Y);
    pinBody(z1.body, 3100, LINE_Y); // second zombie stands behind the first, with a third farther behind
    Matter.Body.setPosition(shooter.body, { x: 2000, y: LINE_Y });
    let angle = Math.atan2(z0.body.position.y - LINE_Y, z0.body.position.x - 2000);
    for (let k = 0; k < 3; k++) {
        const mz = muzzlePosition(2000, LINE_Y, angle);
        angle = Math.atan2(z0.body.position.y - mz.y, z0.body.position.x - mz.x);
    }

    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: angle }));
    let now = world.lastNowMs;
    world.step(STEP_SECONDS, (now += STEP_MS));
    const shotBullets = [...world.projectiles.values()].filter((b) => b.ownerId === shooter.id);
    assert.equal(shotBullets.length, 1, 'первый выстрел создал ровно одну пулю винтовки+');
    const firstBulletId = shotBullets[0].id;

    // Check the internal piercing counter on an actually fired upgraded rifle bullet and its absence from snapshot JSON.
    assert.equal(shotBullets[0].pierceBodiesLeft, UPGRADED_RIFLE_PIERCE_BODIES);
    assert.equal('pierceBodiesLeft' in world.buildObjectStates().find((o) => o.id === firstBulletId)!, false);
    world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: angle }));

    // Send the bullet through the first zombie: it must kill in one hit and continue past it.
    for (let i = 0; i < 22; i++) {
        now += STEP_MS;
        if (z0.inWorld) pinBody(z0.body, 2500, LINE_Y);
        pinBody(z1.body, 5000, LINE_Y + 800); // second zombie moved far from the line
        pinBody(shooter.body, 2000, LINE_Y);
        shooter.hp = 100;
        world.step(STEP_SECONDS, now);
        if (world.projectiles.has(firstBulletId)) assertBulletHiddenFromSnapshot(world, firstBulletId, shooter);
    }

    assert.equal(z0.hp, 0);
    assert.equal(z0.inWorld, false, 'зомби погиб с одной пули винтовки+');
    assert.equal(countBodyInEngine(world, z0.body), 0, 'Matter-тело убитого зомби убрано из физического мира');
    const events = world.drainEvents();
    assert.ok(!events.some((e) => e.type === 'playerDamaged' && e.id === z0.id), 'по зомби не шлётся playerDamaged');
    assert.ok(world.projectiles.has(firstBulletId), 'пробившая зомби пуля продолжает находиться в полёте');
    assert.ok(world.projectiles.get(firstBulletId)!.x > 2600, 'пуля уже за первой целью');
});

test('Винтовка+: пуля убивает первого зомби и продолжает полёт дальше него (пробитие 1 тела)', () => {
    const world = spawnCleanZombieWorld(3, 0);
    const shooter = world.players.get('shooter')!;
    shooter.upgradedByWeapon.rifle = true;
    shooter.selectedWeapon = 'rifle';
    shooter.ammoByWeapon.rifle = UPGRADED_WEAPONS.rifle.maxAmmo;
    pinBody(shooter.body, 2000, LINE_Y);

    const z0 = world.zombies[0];
    pinBody(z0.body, 2500, LINE_Y);
    for (const z of world.zombies.slice(1)) pinBody(z.body, 1200, 1000 + z.slot * 500);

    let aimAtZ = 0;
    for (let k = 0; k < 3; k++) {
        const mzp = muzzlePosition(2000, LINE_Y, aimAtZ);
        aimAtZ = Math.atan2(z0.body.position.y - mzp.y, z0.body.position.x - mzp.x);
    }
    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: aimAtZ }));
    let now = world.lastNowMs;
    world.step(STEP_SECONDS, (now += STEP_MS));
    world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: aimAtZ }));

    const bullets = [...world.projectiles.values()];
    assert.equal(bullets.length, 1);
    const bullet = bullets[0];
    assertBulletHiddenFromSnapshot(world, bullet.id, shooter);

    for (let i = 0; i < 25; i++) {
        now += STEP_MS;
        pinBody(z0.body, 2500, LINE_Y); // fix position during flight (pinning after death is safe: body is outside world)
        pinBody(shooter.body, 2000, LINE_Y);
        shooter.hp = 100;
        world.step(STEP_SECONDS, now);
    }
    assert.equal(z0.inWorld, false, 'первый зомби мёртв с 1 пули');
    assert.ok(world.projectiles.has(bullet.id), 'пуля НЕ исчезла на первом зомби — она продолжает лететь');
    assert.ok(
        world.projectiles.get(bullet.id)!.x > 2500 + 900,
        `пуля пролетела далеко за позицию первого зомби: x=${world.projectiles.get(bullet.id)!.x.toFixed(1)}`
    );
});

test('Пробитие 1 тела останавливается на укрытии (box), на втором теле/герое после первого, на боссе и не у базовой/ПП+/пуль босса', () => {
    // A. Zombie 1 is pierced; the box behind it stops the bullet and protects zombie 2 behind the box.
    {
        const world = spawnCleanZombieWorld(3, 0);
        const z1 = world.zombies[0];
        const z2 = world.zombies[1];
        pinBody(z1.body, 2500, LINE_Y);
        pinBody(z2.body, 3500, LINE_Y);
        const box = world.spawnObject('box', 3050, LINE_Y);
        const b = injectBullet(world, {
            x: 2100,
            y: LINE_Y,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 4500,
            damage: 120,
            weaponId: 'rifle',
            piercing: true,
            ownerId: 'shooter'
        });
        b.pierceBodiesLeft = UPGRADED_RIFLE_PIERCE_BODIES;
        let now = world.lastNowMs;
        for (let i = 0; i < 25; i++) {
            now += STEP_MS;
            if (z2.inWorld) pinBody(z2.body, 3500, LINE_Y);
            world.step(STEP_SECONDS, now);
        }
        assert.equal(z1.inWorld, false, 'A: первый зомби убит пробивающей пулей');
        assert.equal(world.projectiles.has(b.id), false, 'A: пуля остановилась об ящик box и удалена');
        assert.equal(z2.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
        assert.equal(z2.inWorld, true, 'A: зомби за ящиком не задет');
        assert.ok(
            world.drainEvents().some((e) => e.type === 'impact' && e.id === box.id && e.surface === 'wood'),
            'A: был impact по дереву ящика на линии'
        );
    }

    // B. Zombie 1 is pierced; living player B behind it takes 120 damage via damagePlayer and stops the bullet; zombie C is unharmed.
    {
        const world = spawnCleanZombieWorld(3, 0);
        const shooterId = 'shooter';
        const bPlayer = placePlayer(world, 'pB', 2900, LINE_Y);
        const z1 = world.zombies[0];
        const zC = world.zombies[1];
        pinBody(z1.body, 2500, LINE_Y);
        pinBody(zC.body, 3400, LINE_Y);
        Matter.Body.setPosition(bPlayer.body, { x: 2900, y: LINE_Y });
        const b = injectBullet(world, {
            x: 2100,
            y: LINE_Y,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 4500,
            damage: 120,
            weaponId: 'rifle',
            piercing: true,
            ownerId: shooterId
        });
        b.pierceBodiesLeft = UPGRADED_RIFLE_PIERCE_BODIES;
        let now = world.lastNowMs;
        for (let i = 0; i < 20; i++) {
            now += STEP_MS;
            if (z1.inWorld) pinBody(z1.body, 2500, LINE_Y);
            pinBody(zC.body, 3400, LINE_Y);
            if (!bPlayer.isDead) Matter.Body.setPosition(bPlayer.body, { x: 2900, y: LINE_Y });
            world.step(STEP_SECONDS, now);
        }
        assert.equal(z1.inWorld, false, 'B: первый зомби мёртв');
        assert.ok(
            world.drainEvents().some((e) => e.type === 'playerDamaged' && e.id === bPlayer.id && e.damage === 120),
            'B: игрок B получил ровно 120 урона через общий damagePlayer'
        );
        assert.equal(bPlayer.isDead, true, 'B: 120 урона убивают 100 HP человека');
        assert.equal(world.projectiles.has(b.id), false, 'B: пробитие исчерпано на человеке B — пуля остановилась');
        assert.equal(zC.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
        assert.equal(zC.inWorld, true, 'B: зомби C за человеком B цел (пуля до него не дошла)');
    }

    // C. Zombie 1 is pierced; the boss behind it takes exactly 120 damage and stops the bullet.
    {
        const world = spawnCleanZombieWorld(2, 1);
        const boss = world.boss!;
        boss.inWorld = true;
        boss.everSpawned = true;
        Matter.Composite.add(world.engine.world, boss.body);
        const bossMaxHp = expectedEnemyMaxHp(BOSS_MAX_HP, world);
        boss.hp = bossMaxHp;
        const z1 = world.zombies[0];
        const zBehind = world.zombies[1];
        pinBody(z1.body, 2500, LINE_Y);
        pinBody(zBehind.body, 3650, LINE_Y);
        pinBody(boss.body, 3100, LINE_Y);

        const b = injectBullet(world, {
            x: 2100,
            y: LINE_Y,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 4500,
            damage: 120,
            weaponId: 'rifle',
            piercing: true,
            ownerId: 'shooter'
        });
        b.pierceBodiesLeft = UPGRADED_RIFLE_PIERCE_BODIES;
        let now = world.lastNowMs;
        for (let i = 0; i < 25; i++) {
            now += STEP_MS;
            if (z1.inWorld) pinBody(z1.body, 2500, LINE_Y);
            pinBody(zBehind.body, 3650, LINE_Y);
            pinBody(boss.body, 3100, LINE_Y);
            boss.knockback = { x: 0, y: 0 };
            boss.ai.nextShotAtMs = Number.POSITIVE_INFINITY;
            world.step(STEP_SECONDS, now);
        }
        assert.equal(z1.inWorld, false, 'C: зомби перед боссом убит');
        assert.equal(boss.hp, bossMaxHp - 120, 'C: босс получил ровно 120 урона один раз');
        assert.equal(world.projectiles.has(b.id), false, 'C: пуля остановилась в боссе');
        assert.equal(zBehind.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
        assert.equal(zBehind.inWorld, true, 'C: цель за боссом цела — сквозь босса пуля не пролетает');
    }

    // D. The base rifle and upgraded SMG do NOT pierce bodies: the first zombie survives with partial HP, the second has full HP.
    for (const spec of [
        {
            weaponId: 'rifle' as const,
            damage: WEAPONS.rifle.damage,
            piercing: true,
            upgraded: false
        },
        {
            weaponId: 'assaultRifle' as const,
            damage: UPGRADED_WEAPONS.assaultRifle.damage,
            piercing: false,
            upgraded: true
        }
    ]) {
        const world = spawnCleanZombieWorld(3, 0);
        const zMaxHp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
        const z1 = world.zombies[0];
        const z2 = world.zombies[1];
        pinBody(z1.body, 2500, LINE_Y);
        pinBody(z2.body, 3050, LINE_Y);
        const b = injectBullet(world, {
            x: 2100,
            y: LINE_Y,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3600,
            damage: spec.damage,
            weaponId: spec.weaponId,
            piercing: spec.piercing,
            ownerId: 'shooter'
        });
        if (spec.upgraded) b.upgraded = true;
        let now = world.lastNowMs;
        for (let i = 0; i < 25; i++) {
            now += STEP_MS;
            if (z1.inWorld) pinBody(z1.body, 2500, LINE_Y);
            if (z2.inWorld) pinBody(z2.body, 3050, LINE_Y);
            world.step(STEP_SECONDS, now);
        }
        assert.equal(z1.inWorld, true, `${spec.weaponId}: первый зомби выжил с уроном ${spec.damage}`);
        assert.equal(z1.hp, zMaxHp - spec.damage, `${spec.weaponId}: первый зомби получил ровно ${spec.damage}`);
        assert.equal(z2.hp, zMaxHp, `${spec.weaponId}: второй зомби за ним НЕ задет — пробития у этого оружия нет`);
        assert.equal(z2.inWorld, true);
        assert.equal(world.projectiles.has(b.id), false);
    }

    // E. Boss bullets have no pierceBodiesLeft, stop at zombies, and kill in ceil(maxHp/26) hits (4 for both 80 and 100).
    {
        const world = spawnCleanZombieWorld(2, 0);
        const z1 = world.zombies[0];
        const z2 = world.zombies[1];
        const zMaxHp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
        const hitsToKill = Math.ceil(zMaxHp / BOSS_BULLET_DAMAGE);
        pinBody(z1.body, 2500, LINE_Y);
        pinBody(z2.body, 3050, LINE_Y);
        assert.equal(hitsToKill, 4);
        for (let hit = 1; hit <= hitsToKill; hit++) {
            injectBullet(world, {
                x: 2350,
                y: LINE_Y,
                dirX: 1,
                dirY: 0,
                speedPxPerSec: 2400,
                damage: BOSS_BULLET_DAMAGE,
                ownerId: BOSS_ID
            });
            let now = world.lastNowMs;
            for (let i = 0; i < 8; i++) {
                now += STEP_MS;
                if (z1.inWorld) pinBody(z1.body, 2500, LINE_Y);
                pinBody(z2.body, 3050, LINE_Y);
                world.step(STEP_SECONDS, now);
            }
            if (hit < hitsToKill) {
                assert.equal(z1.inWorld, true, `после ${hit} пуль босса зомби ещё жив`);
                assert.equal(
                    z1.hp,
                    zMaxHp - hit * BOSS_BULLET_DAMAGE,
                    `HP после ${hit} попаданий = ${zMaxHp} - ${hit * BOSS_BULLET_DAMAGE}`
                );
            }
        }
        assert.equal(z1.inWorld, false, `${hitsToKill}-я пуля босса убивает зомби с ${zMaxHp} HP`);
        assert.equal(z2.hp, zMaxHp, 'второй зомби ни разу не задет — пули босса останавливаются о первый');
        assert.equal(world.projectiles.size, 0, 'ни одна пуля босса не пролетела сквозь зомби');
    }
});

test('Признак пробития на сервере берётся только у пуль винтовки+: проверка всех стволов через реальный выстрел', () => {
    const world = new World({ seed: 5, mapSeed: 42, zombieCount: 0, bossCount: 0 });
    clearMapObjects(world);
    const p = placePlayer(world, 'p1', 2500, LINE_Y);

    const variants: { weaponId: 'rifle' | 'assaultRifle' | 'shotgun'; upgraded: boolean; expectPierce: number }[] = [
        { weaponId: 'rifle', upgraded: true, expectPierce: 1 },
        { weaponId: 'rifle', upgraded: false, expectPierce: 0 },
        { weaponId: 'assaultRifle', upgraded: true, expectPierce: 0 },
        { weaponId: 'assaultRifle', upgraded: false, expectPierce: 0 },
        { weaponId: 'shotgun', upgraded: true, expectPierce: 0 }
    ];
    let seq = 0;
    let now = 0;
    for (const v of variants) {
        world.projectiles.clear();
        p.upgradedByWeapon.rifle = v.weaponId === 'rifle' ? v.upgraded : p.upgradedByWeapon.rifle;
        p.upgradedByWeapon.assaultRifle = v.weaponId === 'assaultRifle' ? v.upgraded : false;
        p.upgradedByWeapon.shotgun = v.weaponId === 'shotgun' ? v.upgraded : false;
        p.selectedWeapon = v.weaponId;
        p.ammoByWeapon[v.weaponId] = 20;
        p.reloadUntilMs = 0;
        p.nextFireAtMs = 0;
        p.switchUntilMs = 0;
        pinBody(p.body, 2500, LINE_Y);
        world.applyInput(p, baseInput({ seq: ++seq, trigger: true, aimAngle: 0 }));
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.applyInput(p, baseInput({ seq: ++seq, trigger: false, aimAngle: 0 }));
        const bullets = [...world.projectiles.values()].filter((b) => b.ownerId === p.id);
        assert.ok(bullets.length > 0, `${v.weaponId} (${v.upgraded}) выпустил пули`);
        for (const b of bullets) {
            assert.equal(
                b.pierceBodiesLeft ?? 0,
                v.expectPierce,
                `${v.weaponId} upgraded=${v.upgraded}: pierceBodiesLeft=${v.expectPierce}`
            );
        }
        for (const st of world.buildObjectStates()) {
            assert.equal('pierceBodiesLeft' in st, false, 'в снимке нет pierceBodiesLeft ни у одного объекта');
        }
        // Move the shooter along X so the next volley is not blocked by muzzle overlap/cooldown.
        pinBody(p.body, 2500, LINE_Y);
    }
});

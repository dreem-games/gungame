/* oxlint-disable eslint/no-await-in-loop -- респавн повторяется серией попыток до подтверждения сервером */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSpawnAreaFree } from '../../server/mapGen.ts';
import { PLAYER_RADIUS } from '../../shared/constants.ts';
import { muzzlePosition } from '../../shared/geometry.ts';
import { MAP_DATA } from '../../shared/mapData.ts';
import type { SelfState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';

import {
    SocketBag,
    aimAngleFromMuzzleTo,
    bodyRefCount,
    connectWelcomed,
    inputPayload,
    isWithinArenaInnerBounds,
    placePlayerAt,
    pointToSegmentDistance,
    prepareClearLane,
    sessionForPlayer,
    sleep,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'offline player body removed from physics, position frozen, bullets pass through spot, online control victim takes damage',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ sessionGraceMs: 15_000 }, bag);
        const world = server.world;

        const sClient = await connectWelcomed(url, {}, bag);
        const v2Client = await connectWelcomed(url, {}, bag);
        const v3Client = await connectWelcomed(url, {}, bag);

        prepareClearLane(world, 850, 900, 2450, 1100, 180);
        const sPlayer = world.players.get(sClient.id!)!;
        const v2Player = world.players.get(v2Client.id!)!;
        const v3Player = world.players.get(v3Client.id!)!;

        placePlayerAt(world, sPlayer, 1000, 1000);
        placePlayerAt(world, v2Player, 1500, 1000);
        const holdSpot = MAP_DATA.spawns[6];
        placePlayerAt(world, v3Player, holdSpot.x, holdSpot.y);

        const sSession = sessionForPlayer(server, sClient.id!);
        await waitFor(() => sSession.delta.prevPlayers.has(v2Client.id!) && v2Player.inWorld);

        // Обрыв связи жертвы v2 (terminate без close-фрейма)
        v2Client.ws.terminate();
        await waitFor(() => !v2Player.connected);
        const qx = v2Player.body.position.x;
        const qy = v2Player.body.position.y;

        assert.equal(v2Player.inWorld, false);
        assert.equal(bodyRefCount(server, v2Player), 0);
        assert.ok(
            Matter.Composite.allBodies(world.engine.world).every((b) => b.id !== v2Player.body.id),
            'offline body.id must be absent from Matter.Composite.allBodies'
        );
        assert.equal(
            world.buildPlayerStates().some((p) => p.id === v2Client.id),
            false
        );
        await waitFor(() => sClient.snapshots.some((s) => s.removedPlayers.includes(v2Client.id!)), 2000);

        await sleep(150);
        assert.ok(Math.hypot(v2Player.body.position.x - qx, v2Player.body.position.y - qy) < 0.01);

        // Стрелок стреляет ровно в точку (qx, qy), где стоял v2 — пули проходят сквозь эту точку
        const angle = aimAngleFromMuzzleTo(sPlayer.body.position.x, sPlayer.body.position.y, qx, qy);
        const muzzle = muzzlePosition(sPlayer.body.position.x, sPlayer.body.position.y, angle);
        sClient.sendJson(inputPayload(1, { aimAngle: angle, trigger: true }));

        const segments: Array<[number, number, number, number]> = [];
        const lastSeen = new Map<string, { x: number; y: number }>();
        const tracker = setInterval(() => {
            for (const b of world.projectiles.values()) {
                if (b.ownerId !== sClient.id) continue;
                const prev = lastSeen.get(b.id);
                if (prev) {
                    segments.push([prev.x, prev.y, b.x, b.y]);
                } else {
                    segments.push([muzzle.x, muzzle.y, b.x, b.y]);
                }
                lastSeen.set(b.id, { x: b.x, y: b.y });
            }
        }, 4);

        try {
            await sleep(450);
        } finally {
            clearInterval(tracker);
        }

        assert.ok(segments.length > 0, 'shooter actually spawned and flew bullets');
        let minDistToV2Spot = Infinity;
        for (const [x1, y1, x2, y2] of segments) {
            minDistToV2Spot = Math.min(minDistToV2Spot, pointToSegmentDistance(qx, qy, x1, y1, x2, y2));
        }
        assert.ok(minDistToV2Spot < 6, `bullets must pass through offline v2 coordinates, minDist=${minDistToV2Spot}`);
        assert.equal(v2Player.hp, 100, 'offline v2 must be immune to bullets passing through it');
        assert.ok(Math.hypot(v2Player.body.position.x - qx, v2Player.body.position.y - qy) < 0.01);
        assert.equal(v2Player.inWorld, false);

        // Контрольная онлайн-жертва v3 ставится ровно в те же координаты — пули той же линии её ранят
        placePlayerAt(world, v3Player, qx, qy);
        await waitFor(() => v3Player.hp < 100, 3000, 10);
        sClient.sendJson(inputPayload(2, { aimAngle: angle, trigger: false }));

        assert.equal(v3Player.hp, 100 - WEAPONS.rifle.damage);
        assert.equal(v2Player.hp, 100);
        assert.equal(bodyRefCount(server, v3Player), 1);
    }
);

test(
    'grace expiry via virtual pruneExpiredSessions removes session and player; old token after expiry cannot restore',
    { timeout: 15_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ sessionGraceMs: 500 }, bag);

        const v = await connectWelcomed(url, {}, bag);
        const vId = v.id!;
        const tokenV = v.token!;
        const vPlayer = server.world.players.get(vId)!;

        v.ws.terminate();
        await waitFor(() => !vPlayer.connected);
        const entry = sessionForPlayer(server, vId);
        assert.equal(entry.socket, null);
        assert.ok(Number.isFinite(entry.expiresAtMs));

        // За 1 мс виртуального времени до истечения сессия ещё жива
        server.pruneExpiredSessions(entry.expiresAtMs - 1);
        assert.equal(server.sessionsByToken.get(entry.token), entry);
        assert.equal(server.world.players.get(vId), vPlayer);

        // Ровно в момент истечения grace — удалена из sessionsByToken и world.players
        server.pruneExpiredSessions(entry.expiresAtMs);
        assert.equal(server.sessionsByToken.has(entry.token), false);
        assert.equal(server.sessionsByToken.has(tokenV), false);
        assert.equal(server.world.players.has(vId), false);
        assert.equal(entry.socket, null);

        // Переподключение со старым истёкшим токеном не воскрешает старого персонажа
        const reconnected = await connectWelcomed(url, { sessionToken: tokenV }, bag);
        assert.notEqual(reconnected.id, vId);
        assert.notEqual(reconnected.token, tokenV);
        assert.equal(server.world.players.has(vId), false);
        assert.equal(server.world.players.size, 1);
    }
);

test(
    'resume before grace expiry restores same player at exact saved position (M-G) with exactly one physics body',
    { timeout: 15_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ sessionGraceMs: 10_000 }, bag);
        const world = server.world;

        const first = await connectWelcomed(url, {}, bag);
        const id = first.id!;
        const tok1 = first.token!;
        const player = world.players.get(id)!;

        prepareClearLane(world, 1100, 1150, 1450, 1250, 120);
        placePlayerAt(world, player, 1200, 1200);
        const bx = player.body.position.x;
        const by = player.body.position.y;

        first.ws.terminate();
        await waitFor(() => !player.connected && !player.inWorld);
        assert.equal(bodyRefCount(server, player), 0);
        const sessionOffline = sessionForPlayer(server, id);
        assert.ok(server.simulationTimeMs < sessionOffline.expiresAtMs);

        const second = await connectWelcomed(url, { sessionToken: tok1 }, bag);
        assert.equal(second.id, id);
        assert.notEqual(second.token, tok1);
        assert.equal(second.token, sessionOffline.token);

        assert.equal(player.connected, true);
        assert.equal(player.inWorld, true);
        assert.equal(bodyRefCount(server, player), 1);
        const matchingLabelBodies = Matter.Composite.allBodies(world.engine.world).filter(
            (b) => b.label === `player:${id}`
        );
        assert.equal(matchingLabelBodies.length, 1, 'exactly one body with player label in physics world');
        assert.ok(
            Math.hypot(player.body.position.x - bx, player.body.position.y - by) < 1,
            'resumed body position must equal pre-disconnect position'
        );

        await waitFor(() => second.lastSnapshot !== null);
        assert.ok(Math.hypot(second.lastSnapshot!.self.x - bx, second.lastSnapshot!.self.y - by) < 1);
        assert.equal(second.lastSnapshot!.self.isDead, false);
        assert.equal(sessionOffline.expiresAtMs, Number.POSITIVE_INFINITY, 'grace timer cleared on resume');
    }
);

test(
    'dead player disconnects and resumes as dead ghost without re-adding body to physics world',
    { timeout: 15_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const first = await connectWelcomed(url, {}, bag);
        const id = first.id!;
        const token = first.token!;
        const player = world.players.get(id)!;

        world.damagePlayer(player, 200, server.simulationTimeMs);
        assert.equal(player.isDead, true);
        assert.equal(player.hp, 0);
        assert.equal(bodyRefCount(server, player), 0);

        first.ws.terminate();
        await waitFor(() => !player.connected);

        const second = await connectWelcomed(url, { sessionToken: token }, bag);
        assert.equal(second.id, id);
        assert.equal(player.connected, true);
        assert.equal(player.isDead, true, 'dead session stays dead on resume');
        assert.equal(player.inWorld, false, 'dead player body is not attached to world on resume');
        assert.equal(bodyRefCount(server, player), 0);

        await waitFor(() => second.lastSnapshot !== null);
        assert.equal(second.lastSnapshot!.self.isDead, true);
        assert.equal(second.lastSnapshot!.self.hp, 0);
        assert.equal(bodyRefCount(server, player), 0);
    }
);

function isRespawnedSelf(s: SelfState | undefined): boolean {
    return s?.isDead === false && s.hp === 100;
}

test(
    'respawn over real WS on one socket: real barrel-blast death, early respawn rejected, full reset after 2s, alive respawn no-op',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const pClient = await connectWelcomed(url, {}, bag);
        const player = world.players.get(pClient.id!)!;
        const pId = pClient.id!;
        let closeEvents = 0;
        pClient.ws.on('close', () => {
            closeEvents += 1;
        });

        prepareClearLane(world, 880, 1500, 1520, 1700, 150);
        const px = 1000;
        const py = 1600;
        placePlayerAt(world, player, px, py);
        const barrel = world.spawnObject('barrel', px + 280, py);
        assert.ok(world.worldObjects.has(barrel.id));
        await waitFor(() => pClient.lastSnapshot !== null);

        const preDeathTeleportSeq = player.teleportSeq;
        // Фикстурное понижение HP до 5, дальнейший смертельный урон — настоящий взрыв бочки от пули по WS
        world.damagePlayer(player, 95, server.simulationTimeMs);
        assert.equal(player.hp, 5);
        assert.equal(player.isDead, false);

        const angle = aimAngleFromMuzzleTo(px, py, barrel.body.position.x, barrel.body.position.y);
        pClient.sendJson(inputPayload(1, { aimAngle: angle, trigger: true }));

        await waitFor(
            () =>
                player.isDead &&
                pClient.lastSnapshot?.self.isDead === true &&
                (pClient.lastSnapshot?.self.respawnRemainingMs ?? 0) > 0,
            3000,
            10
        );
        pClient.sendJson(inputPayload(2, { aimAngle: angle, trigger: false }));

        assert.equal(pClient.ws.readyState, 1, 'socket stays OPEN on death');
        assert.equal(closeEvents, 0);
        assert.equal(pClient.welcomeCount, 1);
        assert.equal(pClient.id, pId);
        assert.equal(pClient.lastSnapshot!.self.hp, 0);
        assert.equal(bodyRefCount(server, player), 0);
        assert.equal(player.inWorld, false);

        // Ранний respawn до 2 с игнорируется
        pClient.sendJson({ v: 3, type: 'respawn' });
        await sleep(120);
        pClient.sendJson({ v: 3, type: 'respawn' });
        await sleep(150);
        assert.equal(player.isDead, true, 'early respawn must not resurrect player');
        assert.equal(pClient.lastSnapshot!.self.isDead, true);

        // Ждём истечения серверного таймера смерти (по реальному simulationTimeMs через снапшоты)
        await waitFor(
            () => pClient.lastSnapshot?.self.isDead === true && pClient.lastSnapshot.self.respawnRemainingMs === 0,
            5000,
            20
        );

        for (let i = 0; i < 30 && !isRespawnedSelf(pClient.lastSnapshot?.self); i += 1) {
            pClient.sendJson({ v: 3, type: 'respawn' });
            await sleep(80);
        }
        await waitFor(() => pClient.lastSnapshot?.self.isDead === false && pClient.lastSnapshot.self.hp === 100, 2000);

        const respawnSelf = pClient.lastSnapshot!.self;
        assert.equal(respawnSelf.hp, 100);
        assert.equal(respawnSelf.isDead, false);
        assert.equal(respawnSelf.stamina, 100);
        assert.equal(respawnSelf.ammo, WEAPONS[respawnSelf.weaponId].maxAmmo);
        assert.ok(respawnSelf.teleportSeq > preDeathTeleportSeq);
        assert.equal(pClient.welcomeCount, 1);
        assert.equal(closeEvents, 0);
        assert.equal(pClient.ws.readyState, 1);
        assert.equal(pClient.id, pId);
        assert.ok(isWithinArenaInnerBounds(respawnSelf.x, respawnSelf.y, world.worldSize));
        assert.equal(
            isSpawnAreaFree(
                respawnSelf.x,
                respawnSelf.y,
                PLAYER_RADIUS,
                world.nonPlayerObstacleShapes(),
                world.worldSize
            ),
            true,
            'respawn position must not overlap obstacles'
        );
        assert.equal(bodyRefCount(server, player), 1);
        assert.equal(player.inWorld, true);

        // Живой клиент шлёт respawn: нет лечения, нет пополнения магазина, нет телепорта
        pClient.sendJson(inputPayload(10, { aimAngle: 0, trigger: true }));
        await waitFor(() => player.ammoByWeapon.rifle < WEAPONS.rifle.maxAmmo, 2000, 5);
        pClient.sendJson(inputPayload(11, { aimAngle: 0, trigger: false }));
        await waitFor(() => player.input.trigger === false);
        world.damagePlayer(player, 20, server.simulationTimeMs);

        const aliveHp = player.hp;
        const aliveAmmo = player.ammoByWeapon.rifle;
        const aliveTeleport = player.teleportSeq;
        assert.ok(aliveHp < 100 && aliveAmmo < WEAPONS.rifle.maxAmmo);

        pClient.sendJson({ v: 3, type: 'respawn' });
        await sleep(300);

        assert.equal(player.hp, aliveHp, 'alive respawn must not heal');
        assert.equal(player.ammoByWeapon.rifle, aliveAmmo, 'alive respawn must not refill ammo');
        assert.equal(player.teleportSeq, aliveTeleport, 'alive respawn must not teleport');
        assert.equal(pClient.lastSnapshot!.self.ammo, aliveAmmo);
        assert.equal(pClient.welcomeCount, 1);
        assert.equal(closeEvents, 0);
    }
);

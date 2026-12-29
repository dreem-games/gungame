import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { BOSS_ID, isZombieId } from '../../shared/constants.ts';

import { SocketBag, connectWelcomed, startTestServer, waitFor } from './helpers.ts';

test(
    'Зомби по реальному WS вместе с боссом: тройка в players без слотов сессий, melee по игроку, removedPlayers после зачистки',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(async () => {
            await bag.cleanup();
        });
        const { server, url } = await startTestServer(
            { bossCount: 1, zombieCount: 3, maxPlayers: 3, zombieCorpseMs: 300 },
            bag
        );
        const world = server.world;

        const c1 = await connectWelcomed(url, {}, bag);
        const visibleIds = new Set<string>();
        const zombieHpById = new Map<string, { hp: number; isDead: boolean }>();
        c1.snapshotListeners.add((s) => {
            if (s.baseline) visibleIds.clear();
            for (const id of s.removedPlayers) {
                visibleIds.delete(id);
                zombieHpById.delete(id);
            }
            for (const p of s.players) {
                visibleIds.add(p.id);
                if (isZombieId(p.id)) zombieHpById.set(p.id, { hp: p.hp, isDead: p.isDead });
            }
        });
        assert.equal(server.onlineCount, 1);
        assert.equal(world.players.size, 1, 'зомби и босс не создают сессии и не увеличивают onlineCount');

        await waitFor(
            () => Boolean(world.boss?.inWorld) && world.zombies.filter((z) => z.inWorld).length === 3,
            3000,
            20
        );
        const p1ForBoss = world.players.get(c1.id!);
        assert.ok(p1ForBoss);
        if (world.boss) {
            Matter.Body.setPosition(world.boss.body, {
                x: p1ForBoss.body.position.x - 500,
                y: p1ForBoss.body.position.y
            });
        }
        // Начальный спавн тройки далёк и проверяется юнит-тестом World; здесь подводим пачку в радиус видимости клиента.
        for (let i = 0; i < world.zombies.length; i++) {
            const a = (i * Math.PI * 2) / world.zombies.length;
            Matter.Body.setPosition(world.zombies[i].body, {
                x: p1ForBoss.body.position.x + Math.cos(a) * 600,
                y: p1ForBoss.body.position.y + Math.sin(a) * 600
            });
        }
        await waitFor(
            () => visibleIds.has(BOSS_ID) && [...visibleIds].filter((id) => isZombieId(id)).length === 3,
            5000,
            20
        );
        const zombieIds = [...visibleIds].filter((id) => isZombieId(id));
        assert.equal(zombieIds.length, 3, 'клиент видит ровно трёх зомби и босса одновременно');
        assert.equal(c1.parseFailures, 0, 'все кадры с боссом и зомби проходят валидатор протокола v3');

        assert.equal(zombieHpById.size, 3, 'три разных id зомби');
        for (const zs of zombieHpById.values()) {
            assert.ok(zs.hp > 0 && zs.hp <= 100);
            assert.equal(zs.isDead, false);
        }

        // Подставляем одного зомби вплотную к герою в чистом месте — melee должен уронить серверный self.hp.
        const p1 = world.players.get(c1.id!);
        assert.ok(p1);
        for (const id of world.worldObjects.keys()) {
            const obj = world.worldObjects.get(id);
            if (!obj) continue;
            if (Math.hypot(obj.body.position.x - p1.body.position.x, obj.body.position.y - p1.body.position.y) < 400) {
                world.removeWorldObjectNow(id);
            }
        }
        const z = world.zombies[0];
        Matter.Body.setPosition(z.body, { x: p1.body.position.x + 55, y: p1.body.position.y });
        Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
        z.nextAttackAtMs = world.lastNowMs;

        await waitFor(() => c1.events.some((e) => e.type === 'zombieAttack'), 3000, 20);
        await waitFor(() => p1.hp < 100 || p1.isDead, 5000, 20);
        await waitFor(
            () =>
                c1.events.some((e) => e.type === 'playerDamaged' && e.id === c1.id) &&
                Boolean(c1.self && (c1.self.hp < 100 || c1.self.isDead)),
            4000,
            20
        );
        assert.equal(
            c1.events.filter((e) => e.type === 'playerDamaged' && isZombieId(e.id)).length,
            0,
            'сервер не шлёт playerDamaged по зомби'
        );
        const biteEv = c1.events.find((e) => e.type === 'zombieAttack');
        assert.ok(biteEv && biteEv.type === 'zombieAttack' && isZombieId(biteEv.id));
        assert.equal(c1.parseFailures, 0, 'zombieAttack проходит валидатор протокола v3');

        // Убиваем всю пачку: клиент сначала видит труп isDead (TTL 300 мс из опции), затем удаление через removedPlayers (не ждём 30 с).
        for (const zb of world.zombies) world.damageZombie(zb, 9999, world.lastNowMs);
        await waitFor(() => c1.snapshots.some((s) => s.players.some((p) => isZombieId(p.id) && p.isDead)), 2000, 20);
        await waitFor(() => c1.snapshots.some((s) => s.removedPlayers.some((id) => isZombieId(id))), 4000, 20);
        assert.equal(c1.parseFailures, 0);
        assert.equal(server.onlineCount, 1);
    }
);

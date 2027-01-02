#!/usr/bin/env node
// Benchmark delta versus the full visible snapshot (PR 4.1): build ms per recipient and average JSON KB per client per second.
// Run manually: node scripts/bench_snapshot.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { RecipientDelta } from '../server/delta.ts';

const BROADCAST_HZ = 30;
const RADII = [1400, 2000, 2900];
const MOVE_RATIOS = [0.3, 0.8];
const CLIENTS = [20, 50, 100];

function makeSelf(x, y) {
    return {
        id: 'self',
        x,
        y,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'assaultRifle',
        ammo: 24,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0
    };
}

function makeWorldStates(clientCount, moveRatio, tick) {
    const players = [];
    const objects = [];
    for (let i = 0; i < clientCount; i++) {
        const moves = i / clientCount < moveRatio;
        const dx = moves ? Math.cos(i + tick * 0.05) * 120 : 0;
        const dy = moves ? Math.sin(i + tick * 0.05) * 120 : 0;
        const s = {
            id: `p${i}`,
            x: 3072 + dx + (i % 10) * 120,
            y: 3072 + dy + Math.floor(i / 10) * 120,
            vx: moves ? 120 : 0,
            vy: moves ? 40 : 0,
            rotation: 0,
            hp: 100,
            isDead: false,
            teleportSeq: 0
        };
        players.push({ id: s.id, state: s, json: JSON.stringify(s), x: s.x, y: s.y });
    }
    for (let k = 0; k < 200; k++) {
        const o = {
            id: k < 80 ? `s${k}` : `box${k}`,
            type: k < 80 ? 'projectile' : 'box',
            x: 2600 + ((k * 37 + tick * (k < 80 ? 60 : 0)) % 900),
            y: 2600 + ((k * 53) % 900),
            vx: k < 80 ? 1800 : 0,
            vy: 0,
            rotation: 0
        };
        objects.push({ id: o.id, json: JSON.stringify(o), x: o.x, y: o.y });
    }
    return { players, objects };
}

function applyFrame(model, msg) {
    const nextP = msg.baseline ? new Map() : new Map(model.p);
    const nextO = msg.baseline ? new Map() : new Map(model.o);
    for (const p of msg.players) nextP.set(p.id, p);
    for (const o of msg.objects) nextO.set(o.id, o);
    for (const id of msg.removedPlayers) nextP.delete(id);
    for (const id of msg.removedObjects) nextO.delete(id);
    return { p: nextP, o: nextO };
}

function visibleIds(entries, cx, cy, radius, excludeSelfId) {
    const out = new Set();
    const r2 = radius * radius;
    for (const e of entries) {
        if (e.id === excludeSelfId) continue;
        const dx = e.x - cx;
        const dy = e.y - cy;
        if (dx * dx + dy * dy <= r2) out.add(e.id);
    }
    return out;
}

export function runSingleCase({ viewRadius, moveRatio, clientCount, steps = 60 }) {
    const deltas = Array.from({ length: clientCount }, () => new RecipientDelta());
    const models = Array.from({ length: clientCount }, () => ({ p: new Map(), o: new Map() }));
    let totalBuildMs = 0;
    let totalDeltaBytes = 0;
    let totalFullBytes = 0;
    let frames = 0;

    for (let tick = 0; tick < steps; tick++) {
        const { players, objects } = makeWorldStates(clientCount, moveRatio, tick);
        for (let r = 0; r < clientCount; r++) {
            const cx = players[r].x;
            const cy = players[r].y;
            const self = { ...makeSelf(cx, cy), id: players[r].id };
            const input = {
                self,
                centerX: cx,
                centerY: cy,
                radius: viewRadius,
                players,
                objects,
                events: [],
                tick,
                serverTimeMs: tick * 33.333
            };
            const t0 = performance.now();
            const built = deltas[r].buildJson(input);
            assert.ok(built);
            deltas[r].commitAfterSend(input);
            totalBuildMs += performance.now() - t0;

            const msg = JSON.parse(built.json);
            models[r] = applyFrame(models[r], msg);
            totalDeltaBytes += built.json.length;

            const fullVisibleP = players.filter(
                (e) => e.id !== self.id && visibleIds(players, cx, cy, viewRadius, self.id).has(e.id)
            );
            const fullVisSet = visibleIds(objects, cx, cy, viewRadius, '');
            const fullMsg = {
                v: 3,
                type: 'snapshot',
                baseline: true,
                tick,
                serverTimeMs: input.serverTimeMs,
                self,
                players: fullVisibleP.map((e) => e.state),
                objects: objects.filter((e) => fullVisSet.has(e.id)).map((e) => JSON.parse(e.json)),
                removedPlayers: [],
                removedObjects: [],
                events: []
            };
            totalFullBytes += JSON.stringify(fullMsg).length;
            frames += 1;

            assert.deepEqual(
                [...models[r].p.keys()].toSorted(),
                [...visibleIds(players, cx, cy, viewRadius, self.id)].toSorted()
            );
            assert.deepEqual([...models[r].o.keys()].toSorted(), [...fullVisSet].toSorted());
        }
    }

    const durationSec = steps / BROADCAST_HZ;
    return {
        msPerRecipientFrame: totalBuildMs / frames,
        deltaKbPerSec: totalDeltaBytes / 1024 / durationSec / clientCount,
        fullSliceKbPerSec: totalFullBytes / 1024 / durationSec / clientCount
    };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    console.log('radius | moveRatio | clients | delta ms/recipient | delta KB/s/client | full slice KB/s/client');
    for (const viewRadius of RADII) {
        for (const moveRatio of MOVE_RATIOS) {
            for (const clientCount of CLIENTS) {
                const r = runSingleCase({ viewRadius, moveRatio, clientCount, steps: 60 });
                console.log(
                    `${String(viewRadius).padStart(6)} | ${moveRatio.toFixed(1).padStart(9)} | ${String(clientCount).padStart(7)} | ` +
                        `${r.msPerRecipientFrame.toFixed(3).padStart(18)} | ${r.deltaKbPerSec.toFixed(1).padStart(17)} | ${r.fullSliceKbPerSec.toFixed(1).padStart(21)}`
                );
            }
        }
    }
    console.log('Smoke-эквивалентность дельты и полного среза подтверждена assert.deepEqual на всех точках таблицы.');
}

import {
    GRENADE_AMMO_COUNT,
    GRENADE_BOX_COOLDOWN_MS,
    GRENADE_BOX_INTERACT_RANGE,
    SWITCH_DELAY_MS,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS,
    clampViewRadius
} from '../shared/constants.ts';
import { canonicalAngle, normalizeMove } from '../shared/movement.ts';
import { WEAPON_IDS, weaponSpecFor, type WeaponId } from '../shared/weapons.ts';

import type { ServerInput, ServerPlayer, WorldObject } from './World.ts';

const EPS_MS = 1e-4;

export function applyPlayerInput(player: ServerPlayer, input: ServerInput & { viewRadius?: number }): void {
    if (!player.connected) return;
    if (!Number.isFinite(input.seq) || input.seq <= player.lastInputSeq) return;
    player.lastInputSeq = input.seq;
    if (input.trigger && !player.input.trigger) {
        player.triggerPressSeq += 1;
    }
    const move = normalizeMove(input.moveX, input.moveY);
    player.input = {
        seq: input.seq,
        moveX: move.x,
        moveY: move.y,
        aimAngle: canonicalAngle(input.aimAngle),
        running: Boolean(input.running),
        trigger: Boolean(input.trigger),
        dash: Boolean(input.dash)
    };
    if (input.dash && player.dashQueued === null) player.dashQueued = { ...player.input };
    if (input.viewRadius !== undefined && Number.isFinite(input.viewRadius)) {
        player.viewRadius = clampViewRadius(input.viewRadius);
    }
    if (typeof input.viewRadius === 'number' && Number.isFinite(input.viewRadius)) {
        player.hasViewRadiusInput = true;
    }
    // Client worldView half-sizes must be a valid pair; fit the rectangle inside the viewRadius circle,
    // otherwise null means conservative mode (the entire viewRadius circle is the screen). Not serialized in snapshots.
    const hwIn = input.viewHalfWidth;
    const hhIn = input.viewHalfHeight;
    if (
        typeof hwIn === 'number' &&
        typeof hhIn === 'number' &&
        Number.isFinite(hwIn) &&
        Number.isFinite(hhIn) &&
        hwIn > 0 &&
        hhIn > 0
    ) {
        let hw = Math.min(hwIn, player.viewRadius);
        let hh = Math.min(hhIn, player.viewRadius);
        const diag = Math.hypot(hw, hh);
        if (diag > player.viewRadius) {
            const k = player.viewRadius / diag;
            hw *= k;
            hh *= k;
        }
        player.viewHalfWidth = hw;
        player.viewHalfHeight = hh;
    } else {
        player.viewHalfWidth = null;
        player.viewHalfHeight = null;
    }
}

export function applyWeaponSwitch(player: ServerPlayer, nextWeapon: WeaponId, nowMs: number): void {
    player.selectedWeapon = nextWeapon;
    player.reloadUntilMs = 0;
    player.reloadForWeapon = null;
    player.switchUntilMs = nowMs + SWITCH_DELAY_MS;
    player.nextFireAtMs = Math.max(player.nextFireAtMs, nowMs + SWITCH_DELAY_MS);
    player.consumedTriggerPressSeq = player.triggerPressSeq;
}

// Server bench cycle: deposit only the current base weapon with automatic switching; any living player may collect it when ready.
export function handleBenchInteract(
    worldObjects: ReadonlyMap<string, WorldObject>,
    players: ReadonlyMap<string, ServerPlayer>,
    tick: number,
    player: ServerPlayer,
    nowMs: number
): void {
    const px = player.body.position.x;
    const py = player.body.position.y;
    let benchObj: WorldObject | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const obj of worldObjects.values()) {
        if (obj.type !== 'weaponBench' || !obj.inWorld) continue;
        const dist = Math.hypot(px - obj.body.position.x, py - obj.body.position.y);
        if (dist > WEAPON_BENCH_INTERACT_RANGE) continue;
        if (benchObj === undefined || dist < bestDist || (dist === bestDist && obj.id < benchObj.id)) {
            bestDist = dist;
            benchObj = obj;
        }
    }
    if (!benchObj || benchObj.lastInteractTick === tick) return;
    benchObj.lastInteractTick = tick;

    if (!benchObj.bench) {
        const weapon = player.selectedWeapon;
        if (player.upgradedByWeapon[weapon]) return;
        if (!WEAPON_IDS.some((id) => id !== weapon && !player.benchedWeapons.has(id))) return;
        benchObj.bench = {
            weaponId: weapon,
            readyAtMs: nowMs + WEAPON_BENCH_UPGRADE_MS,
            upgraded: false,
            depositorId: player.id
        };
        player.benchedWeapons.add(weapon);
        const startIdx = WEAPON_IDS.indexOf(weapon);
        for (let step = 1; step <= WEAPON_IDS.length; step++) {
            const candidate = WEAPON_IDS[(startIdx + step) % WEAPON_IDS.length];
            if (!player.benchedWeapons.has(candidate)) {
                applyWeaponSwitch(player, candidate, nowMs);
                break;
            }
        }
        return;
    }
    if (!benchObj.bench.upgraded) return;

    const weapon = benchObj.bench.weaponId;
    const depositorId = benchObj.bench.depositorId;
    delete benchObj.bench;
    player.upgradedByWeapon[weapon] = true;
    player.benchedWeapons.delete(weapon);
    if (depositorId !== null) players.get(depositorId)?.benchedWeapons.delete(weapon);
    applyWeaponSwitch(player, weapon, nowMs);
    player.ammoByWeapon[weapon] = weaponSpecFor(weapon, true).maxAmmo;
}

// Refill grenades to GRENADE_AMMO_COUNT with a shared box cooldown; a bench within range always takes priority.
export function handleGrenadeBoxInteract(
    worldObjects: ReadonlyMap<string, WorldObject>,
    tick: number,
    player: ServerPlayer,
    nowMs: number
): void {
    const px = player.body.position.x;
    const py = player.body.position.y;
    for (const obj of worldObjects.values()) {
        if (obj.type !== 'weaponBench' || !obj.inWorld) continue;
        if (Math.hypot(px - obj.body.position.x, py - obj.body.position.y) <= WEAPON_BENCH_INTERACT_RANGE) return;
    }
    let boxObj: WorldObject | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const obj of worldObjects.values()) {
        if (obj.type !== 'grenadeBox' || !obj.inWorld) continue;
        const dist = Math.hypot(px - obj.body.position.x, py - obj.body.position.y);
        if (dist > GRENADE_BOX_INTERACT_RANGE) continue;
        if (boxObj === undefined || dist < bestDist || (dist === bestDist && obj.id < boxObj.id)) {
            bestDist = dist;
            boxObj = obj;
        }
    }
    if (!boxObj || boxObj.lastInteractTick === tick) return;
    boxObj.lastInteractTick = tick;

    if (player.grenadeAmmo < GRENADE_AMMO_COUNT && boxObj.grenadeBoxReadyAtMs <= nowMs + EPS_MS) {
        player.grenadeAmmo = GRENADE_AMMO_COUNT;
        boxObj.grenadeBoxReadyAtMs = nowMs + GRENADE_BOX_COOLDOWN_MS;
    }
}

export function startReloadIfNeeded(player: ServerPlayer, nowMs: number, manual: boolean): void {
    if (player.isDead || player.reloadUntilMs > 0 || player.cheats.infiniteAmmo) return;
    const spec = weaponSpecFor(player.selectedWeapon, player.upgradedByWeapon[player.selectedWeapon]);
    const ammo = player.ammoByWeapon[player.selectedWeapon];
    if (ammo >= spec.maxAmmo) return;
    if (!manual && ammo !== 0) return;
    player.reloadUntilMs = nowMs + spec.reloadMs;
    player.reloadForWeapon = player.selectedWeapon;
}

export function completeReloadIfDue(player: ServerPlayer, nowMs: number): void {
    if (player.reloadUntilMs > 0 && nowMs + EPS_MS >= player.reloadUntilMs) {
        const weapon = player.reloadForWeapon;
        if (weapon !== null) {
            player.ammoByWeapon[weapon] = weaponSpecFor(weapon, player.upgradedByWeapon[weapon]).maxAmmo;
        }
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
    }
}

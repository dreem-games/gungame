import {
    GRENADE_AMMO_COUNT,
    GRENADE_BOX_COOLDOWN_MS,
    GRENADE_BOX_INTERACT_RANGE,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS
} from '../../shared/constants.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { WEAPON_IDS, type WeaponId } from '../../shared/weapons.ts';

export interface BenchPromptInput {
    ready: boolean;
    isDead: boolean;
    bench: Pick<ObjectState, 'x' | 'y' | 'upgrade'> | null;
    playerX: number;
    playerY: number;
    serverNowMs: number;
    weaponId?: WeaponId;
    upgradedWeaponIds?: readonly WeaponId[];
}

export interface BenchPromptState {
    text: string;
    visible: boolean;
    progressRatio: number | null;
}

function clamp01(v: number): number {
    return Math.max(0, Math.min(1, v));
}

export function computeBenchPrompt(input: BenchPromptInput): BenchPromptState {
    const hidden: BenchPromptState = { text: '', visible: false, progressRatio: null };
    if (!input.ready || input.isDead || !input.bench) return hidden;
    const dist = Math.hypot(input.bench.x - input.playerX, input.bench.y - input.playerY);
    if (!(dist <= WEAPON_BENCH_INTERACT_RANGE)) return hidden;

    const upgrade = input.bench.upgrade;
    if (!upgrade) {
        const currentAlreadyUpgraded =
            input.weaponId !== undefined && (input.upgradedWeaponIds?.includes(input.weaponId) ?? false);
        if (currentAlreadyUpgraded) {
            return { text: 'Это оружие нельзя улучшить', visible: true, progressRatio: null };
        }
        return { text: '[E / X] Улучшить', visible: true, progressRatio: null };
    }
    if (upgrade.upgraded === false) {
        const readyAt = upgrade.readyAtMs;
        const progressRatio =
            typeof readyAt === 'number' && Number.isFinite(readyAt)
                ? clamp01(1 - (readyAt - input.serverNowMs) / WEAPON_BENCH_UPGRADE_MS)
                : null;
        return { text: 'Модификация…', visible: true, progressRatio };
    }
    return { text: '[E / X] Забрать', visible: true, progressRatio: null };
}

export interface GrenadeBoxPromptInput {
    ready: boolean;
    isDead: boolean;
    box: Pick<ObjectState, 'x' | 'y' | 'supply'> | null;
    grenadeAmmo: number;
    playerX: number;
    playerY: number;
    serverNowMs: number;
}

export function computeGrenadeBoxPrompt(input: GrenadeBoxPromptInput): BenchPromptState {
    const hidden: BenchPromptState = { text: '', visible: false, progressRatio: null };
    if (!input.ready || input.isDead || !input.box) return hidden;
    const dist = Math.hypot(input.box.x - input.playerX, input.box.y - input.playerY);
    if (!(dist <= GRENADE_BOX_INTERACT_RANGE)) return hidden;

    const readyAt = input.box.supply?.readyAtMs;
    if (typeof readyAt === 'number' && Number.isFinite(readyAt) && readyAt > input.serverNowMs) {
        const remainingMs = readyAt - input.serverNowMs;
        const sec = Math.max(1, Math.ceil(remainingMs / 1000));
        const progressRatio = clamp01(1 - remainingMs / GRENADE_BOX_COOLDOWN_MS);
        return { text: `Пополнение гранат: ${sec} с`, visible: true, progressRatio };
    }
    if (input.grenadeAmmo < GRENADE_AMMO_COUNT) {
        return { text: '[E / X] Пополнить гранаты', visible: true, progressRatio: null };
    }
    return { text: 'Запас гранат полон', visible: true, progressRatio: null };
}

// One prompt per screen: charging bench takes priority; otherwise choose the visible object nearest its player (ties → bench).
export function pickInteractionPrompt(
    bench: { prompt: BenchPromptState; dist: number },
    box: { prompt: BenchPromptState; dist: number }
): { prompt: BenchPromptState; source: 'bench' | 'grenadeBox' | null } {
    if (bench.prompt.visible && bench.prompt.progressRatio !== null) {
        return { prompt: bench.prompt, source: 'bench' };
    }
    if (!bench.prompt.visible && !box.prompt.visible) return { prompt: bench.prompt, source: null };
    if (!bench.prompt.visible) return { prompt: box.prompt, source: 'grenadeBox' };
    if (!box.prompt.visible) return { prompt: bench.prompt, source: 'bench' };
    if (box.dist < bench.dist) return { prompt: box.prompt, source: 'grenadeBox' };
    return { prompt: bench.prompt, source: 'bench' };
}

// Select a slot accounting for weapons at the bench: direct selection of a blocked slot is not sent; cycling skips blocked slots.
export function nextAvailableWeaponId(
    currentWeapon: WeaponId,
    benchedIds: readonly WeaponId[] | undefined,
    delta: number,
    directSlot = false
): WeaponId | null {
    const len = WEAPON_IDS.length;
    const cur = Math.max(0, WEAPON_IDS.indexOf(currentWeapon));
    const startIdx = (((cur + delta) % len) + len) % len;
    const benched = new Set<WeaponId>(benchedIds ?? []);
    if (directSlot) {
        const directTarget = WEAPON_IDS[startIdx];
        return benched.has(directTarget) || directTarget === currentWeapon ? null : directTarget;
    }

    const first = WEAPON_IDS[startIdx];
    if (!benched.has(first)) return first === currentWeapon ? null : first;

    const dir = delta < 0 ? -1 : 1;
    for (let step = 1; step < len; step++) {
        const candidate = WEAPON_IDS[(((startIdx + dir * step) % len) + len) % len];
        if (!benched.has(candidate) && candidate !== currentWeapon) return candidate;
    }
    return null;
}

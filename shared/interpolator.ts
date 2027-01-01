import { INTERPOLATION_HISTORY_MS, MAX_EXTRAPOLATION_MS, MAX_INTERP_SAMPLES } from './constants.ts';

export type RemoteSample = { x: number; y: number; vx: number; vy: number } & {
    rotation: number;
    hp: number;
    isDead: boolean;
    teleportSeq: number;
    bossKind?: 'zombie';
    bossAimAngle?: number;
    bossArmAngles?: [number, number];
};
type TimedSample = { t: number; value: RemoteSample };
export type InterpolatorOptions = { historyMs?: number; maxSamples?: number; maxExtrapolationMs?: number };

export const shortestAngleDelta = (from: number, to: number): number =>
    Math.atan2(Math.sin(to - from), Math.cos(to - from));
export const shortestAngleLerp = (from: number, to: number, f: number): number =>
    from + shortestAngleDelta(from, to) * f;

export class RemoteInterpolator {
    private readonly histories = new Map<string, TimedSample[]>();
    private readonly historyMs: number;
    private readonly maxSamples: number;
    private readonly maxExtrapolationMs: number;

    constructor(options: InterpolatorOptions = {}) {
        this.historyMs = options.historyMs ?? INTERPOLATION_HISTORY_MS;
        this.maxSamples = options.maxSamples ?? MAX_INTERP_SAMPLES;
        this.maxExtrapolationMs = options.maxExtrapolationMs ?? MAX_EXTRAPOLATION_MS;
    }

    get size(): number {
        return this.histories.size;
    }

    trackedIds = (): string[] => [...this.histories.keys()].toSorted();
    remove = (playerId: string): void => void this.histories.delete(playerId);
    clear = (): void => void this.histories.clear();

    prune = (keepIds: ReadonlySet<string>): void => {
        for (const id of this.histories.keys()) if (!keepIds.has(id)) this.histories.delete(id);
    };

    push(playerId: string, serverTimeMs: number, sample: RemoteSample): void {
        let arr = this.histories.get(playerId);
        if (!arr) {
            arr = [];
            this.histories.set(playerId, arr);
        }
        const last = arr[arr.length - 1];
        if (last && last.value.teleportSeq !== sample.teleportSeq) arr.length = 0;
        const point: TimedSample = {
            t: serverTimeMs,
            value: {
                x: sample.x,
                y: sample.y,
                vx: sample.vx,
                vy: sample.vy,
                rotation: sample.rotation,
                hp: sample.hp,
                isDead: sample.isDead,
                teleportSeq: sample.teleportSeq,
                ...(sample.bossKind === 'zombie' ? { bossKind: 'zombie' as const } : {}),
                ...(sample.bossAimAngle !== undefined ? { bossAimAngle: sample.bossAimAngle } : {}),
                ...(sample.bossArmAngles !== undefined
                    ? { bossArmAngles: [sample.bossArmAngles[0], sample.bossArmAngles[1]] as [number, number] }
                    : {})
            }
        };
        const tail = arr[arr.length - 1];
        if (!tail || serverTimeMs > tail.t) arr.push(point);
        else if (serverTimeMs === tail.t) arr[arr.length - 1] = point;
        else {
            let idx = arr.length - 1;
            while (idx > 0 && arr[idx - 1].t > serverTimeMs) idx -= 1;
            if (arr[idx].t === serverTimeMs) arr[idx] = point;
            else arr.splice(idx, 0, point);
        }
        while (arr.length > this.maxSamples) arr.shift();
        while (arr.length > 2 && serverTimeMs - arr[0].t > this.historyMs) arr.shift();
    }

    sample(playerId: string, renderServerTimeMs: number): RemoteSample | null {
        const arr = this.histories.get(playerId);
        if (!arr || arr.length === 0) return null;
        const first = arr[0];
        const last = arr[arr.length - 1];
        if (renderServerTimeMs <= first.t) return { ...first.value };
        if (renderServerTimeMs >= last.t) {
            const extraMs = Math.min(renderServerTimeMs - last.t, this.maxExtrapolationMs);
            return {
                ...last.value,
                x: last.value.x + (last.value.vx * extraMs) / 1000,
                y: last.value.y + (last.value.vy * extraMs) / 1000
            };
        }
        let lo = 0;
        let hi = arr.length - 1;
        while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (arr[mid].t <= renderServerTimeMs) lo = mid;
            else hi = mid;
        }
        const a = arr[lo];
        const b = arr[hi];
        const f = b.t - a.t > 0 ? (renderServerTimeMs - a.t) / (b.t - a.t) : 0;
        return {
            x: a.value.x + (b.value.x - a.value.x) * f,
            y: a.value.y + (b.value.y - a.value.y) * f,
            vx: a.value.vx + (b.value.vx - a.value.vx) * f,
            vy: a.value.vy + (b.value.vy - a.value.vy) * f,
            rotation: shortestAngleLerp(a.value.rotation, b.value.rotation, f),
            hp: f < 0.5 ? a.value.hp : b.value.hp,
            isDead: f < 0.5 ? a.value.isDead : b.value.isDead,
            teleportSeq: b.value.teleportSeq,
            ...(b.value.bossKind === 'zombie' ? { bossKind: 'zombie' as const } : {}),
            ...(a.value.bossAimAngle !== undefined && b.value.bossAimAngle !== undefined
                ? { bossAimAngle: shortestAngleLerp(a.value.bossAimAngle, b.value.bossAimAngle, f) }
                : b.value.bossAimAngle !== undefined
                  ? { bossAimAngle: b.value.bossAimAngle }
                  : {}),
            ...(a.value.bossArmAngles !== undefined && b.value.bossArmAngles !== undefined
                ? {
                      bossArmAngles: [
                          shortestAngleLerp(a.value.bossArmAngles[0], b.value.bossArmAngles[0], f),
                          shortestAngleLerp(a.value.bossArmAngles[1], b.value.bossArmAngles[1], f)
                      ] as [number, number]
                  }
                : b.value.bossArmAngles !== undefined
                  ? { bossArmAngles: [b.value.bossArmAngles[0], b.value.bossArmAngles[1]] as [number, number] }
                  : {})
        };
    }
}

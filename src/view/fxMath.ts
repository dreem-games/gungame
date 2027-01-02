// Pure cosmetic math without Phaser, DOM or a global RNG (safe for loadSrcModule).
export function hashId(id: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
    h ^= h >>> 16;
    return h >>> 0;
}

export function clampDtSec(deltaMs: number): number {
    return Number.isFinite(deltaMs) ? Math.min(Math.max(deltaMs, 0), 50) / 1000 : 0;
}

export function ringIndex(cursor: number, start: number, length: number): number {
    return start + (((cursor % length) + length) % length);
}

// Exact exponential drag step: dx = v0/k*(1-e^(-k*dt)), v1 = v0*e^(-k*dt) (no allocations).
export function stepDrag(
    pos: { x: number; y: number },
    vel: { x: number; y: number },
    k: number,
    deltaMs: number
): void {
    const dt = clampDtSec(deltaMs);
    if (dt <= 0) return;
    const rate = Number.isFinite(k) && k > 1e-6 ? k : 0;
    if (rate === 0) {
        pos.x += vel.x * dt;
        pos.y += vel.y * dt;
        return;
    }
    const damp = Math.exp(-rate * dt);
    pos.x += (vel.x * (1 - damp)) / rate;
    pos.y += (vel.y * (1 - damp)) / rate;
    vel.x *= damp;
    vel.y *= damp;
}

// Alpha envelope: fast fadeIn to maxAlpha, plateau, then fadeOut at end of life (strictly in [0, maxAlpha]).
export function alphaEnvelope(
    ageSec: number,
    ttlSec: number,
    fadeInSec: number,
    fadeOutSec: number,
    maxAlpha: number
): number {
    if (!(ttlSec > 0) || !Number.isFinite(ageSec) || ageSec >= ttlSec) return 0;
    const age = Math.max(0, ageSec);
    const aIn = fadeInSec > 0 ? Math.min(1, Math.max(0, age / fadeInSec)) : 1;
    const aOut = fadeOutSec > 0 ? Math.min(1, Math.max(0, (ttlSec - age) / fadeOutSec)) : 1;
    return maxAlpha * Math.min(aIn, aOut);
}

// Smooth size change (ease-out from size0 to size1 over ttlSec).
export function sizeAt(ageSec: number, ttlSec: number, size0: number, size1: number): number {
    const t = ttlSec > 0 && Number.isFinite(ageSec) ? Math.min(1, Math.max(0, ageSec / ttlSec)) : 1;
    return size0 + (size1 - size0) * (1 - (1 - t) * (1 - t));
}

// Parameters for one droplet: frame scale strictly increases with distance; it travels exactly dist in landSec.
// d = [small min, small max, large min, large max] distances in px.
export function dropSpec(
    rng: () => number,
    sMin: number,
    sMax: number,
    d: readonly [number, number, number, number],
    tMin: number,
    tMax: number
): { scale: number; landSec: number; k: number; speed: number; dist: number } {
    const u = rng();
    const scale = sMin + (sMax - sMin) * u;
    const dist = u < 0.5 ? d[0] + 2 * (d[1] - d[0]) * u : d[2] + 2 * (d[3] - d[2]) * (u - 0.5);
    const landSec = tMin + (tMax - tMin) * rng();
    const k = 3.5 + rng() * 1.5;
    const speed = (dist * k) / (1 - Math.exp(-k * landSec));
    return { scale, landSec, k, speed, dist };
}

// Size and lifetime of a ground stain (ttl 5..9 s, with upper bound strictly < 9).
export function splatParams(rng: () => number, sizeMin: number, sizeMax: number): { size: number; ttl: number } {
    return { size: sizeMin + (sizeMax - sizeMin) * rng(), ttl: 5 + rng() * 4 };
}

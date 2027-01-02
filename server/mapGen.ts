import {
    HORDE_SPAWN_CLUSTER_RADIUS,
    HORDE_VIEW_RECT_MARGIN_PX,
    BARREL_RADIUS,
    BARREL_RESPAWN_MS,
    BOSS_FIRE_RANGE,
    BOSS_RADIUS,
    BOSS_RESPAWN_MIN_DIST,
    BOSS_SPAWN_CLEARANCE,
    BOX_SIZE,
    BULLET_RADIUS,
    BUNKER_SIZE,
    COOP_RESPAWN_FALLBACK_ZOMBIE_DIST,
    COOP_RESPAWN_MAX_NEARBY_ZOMBIES,
    COOP_RESPAWN_MIN_ZOMBIE_DIST,
    COOP_RESPAWN_SHOOTER_CONE_COS,
    COOP_RESPAWN_SHOOTER_RANGE,
    COOP_RESPAWN_ZOMBIE_CROWD_RADIUS,
    DEFAULT_VIEW_RADIUS,
    GRENADE_BOX_COUNT,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    SPAWN_UNSEEN_MARGIN_PX,
    THIN_WALL_SEGMENTS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WEAPON_BENCH_COUNT,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE,
    ZOMBIE_RADIUS,
    ZOMBIE_RESPAWN_IDEAL_DIST,
    ZOMBIE_RESPAWN_MIN_DIST,
    ZOMBIE_SPAWN_CLEARANCE,
    ZOMBIE_SPAWN_GRID_STEP,
    ZOMBIE_SPAWN_MIN_SEPARATION,
    ZOMBIE_SPAWN_RANDOM_CANDIDATES,
    ZOMBIE_SPAWN_VIEW_MARGIN
} from '../shared/constants.ts';
import {
    borderWallShapes,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    resolveCircle,
    type ColliderShape
} from '../shared/geometry.ts';
import { MAP_DATA, MIN_SPAWN_SEPARATION_PX, type Point2D } from '../shared/mapData.ts';
import { mulberry32 } from '../shared/rng.ts';
import { computeClampedWorldViewRect } from '../shared/viewRadius.ts';

import { isSegmentBlocked } from './bossAi.ts';

export type PhysicalObjectType = 'box' | 'bunker' | 'barrel' | 'oilTank' | 'thinWall' | 'weaponBench' | 'grenadeBox';

export interface SpawnTemplate {
    id: string;
    type: PhysicalObjectType;
    x: number;
    y: number;
    angle: number;
    segmentIndex: number | null;
    respawnMs: number;
}

export interface GeneratedMap {
    templates: SpawnTemplate[];
    nextObjectSeq: number;
}

const DEFAULT_RESPAWN_MS: Record<PhysicalObjectType, number> = {
    box: 0,
    bunker: 0,
    barrel: BARREL_RESPAWN_MS,
    oilTank: 60_000,
    thinWall: 45_000,
    weaponBench: 0,
    grenadeBox: 0
};

const FIXED_OIL_TANK: Point2D & { angle: number } = { x: 1680, y: 3950, angle: 0 };
const OIL_CORRIDOR_HALF_LEN = 390;
const OIL_CORRIDOR_OFFSET = 490;
const OIL_CORRIDOR_HALF_H = 115;
const OIL_SHOOTER_EXCL_R = 705;
const SPAWN_BAND_CLEAR_HALF_Y = 235;
const SPAWN_RING_CLEAR_R = 460;
const BUNKER_SPAWN_MIN_DIST = 560;
const OBJECT_PLACE_GAP = 32;
const BORDER_PLACE_GAP = 12;

const OIL_CORRIDORS: readonly ColliderShape[] = [
    makeBoxShape(
        'oil-corr-w',
        FIXED_OIL_TANK.x - OIL_CORRIDOR_OFFSET,
        FIXED_OIL_TANK.y,
        OIL_CORRIDOR_HALF_LEN,
        OIL_CORRIDOR_HALF_H
    ),
    makeBoxShape(
        'oil-corr-e',
        FIXED_OIL_TANK.x + OIL_CORRIDOR_OFFSET,
        FIXED_OIL_TANK.y,
        OIL_CORRIDOR_HALF_LEN,
        OIL_CORRIDOR_HALF_H
    )
];
const OIL_BARREL_EXCLUSIONS: readonly ColliderShape[] = [
    makeCircleShape('oil-shoot-w', FIXED_OIL_TANK.x - 800, FIXED_OIL_TANK.y, OIL_SHOOTER_EXCL_R),
    makeCircleShape('oil-shoot-e', FIXED_OIL_TANK.x + 800, FIXED_OIL_TANK.y, OIL_SHOOTER_EXCL_R)
];

const BUNKER_BASE_CLUSTERS: ReadonlyArray<{ cx: number; cy: number; alpha: number }> = [
    { cx: 1150, cy: 500, alpha: -0.18 },
    { cx: 2450, cy: 1750, alpha: -0.25 }
];
const BUNKER_CLUSTER_OFFSETS = [-368, 0, 368];

function buildBunkerSpecs(): Array<{ x: number; y: number; angle: number }> {
    const specs: Array<{ x: number; y: number; angle: number }> = [];
    for (let k = 0; k < 4; k++) {
        const phi = ((22.5 + 90 * k) * Math.PI) / 180;
        specs.push({
            x: Math.round(WORLD_SIZE / 2 + 1050 * Math.cos(phi)),
            y: Math.round(WORLD_SIZE / 2 + 1050 * Math.sin(phi)),
            angle: Math.PI / 4
        });
    }
    const baseTriplets = BUNKER_BASE_CLUSTERS.map((cl) =>
        BUNKER_CLUSTER_OFFSETS.map((s) => ({
            x: cl.cx + s * Math.cos(cl.alpha),
            y: cl.cy + s * Math.sin(cl.alpha),
            angle: cl.alpha
        }))
    );
    for (const sx of [1, -1]) {
        for (const sy of [1, -1]) {
            for (const trio of baseTriplets) {
                for (const p of trio) {
                    let a = p.angle;
                    if (sx < 0) a = Math.PI - a;
                    if (sy < 0) a = -a;
                    specs.push({
                        x: Math.round((sx > 0 ? p.x : WORLD_SIZE - p.x) * 10) / 10,
                        y: Math.round((sy > 0 ? p.y : WORLD_SIZE - p.y) * 10) / 10,
                        angle: a
                    });
                }
            }
        }
    }
    return specs;
}

const BOX_CAND_RINGS: ReadonlyArray<readonly [number, readonly number[]]> = [
    [840, [36, 64, 116, 144, 216, 244, 296, 324]],
    [960, [30, 58, 122, 150, 210, 238, 302, 330]],
    [1060, [40, 70, 110, 140, 220, 250, 290, 320]]
];
const BARREL_CAND_ANGLES: ReadonlyArray<readonly [number, number]> = [
    [48, 960],
    [132, 960],
    [312, 960],
    [228, 960],
    [36, 1050],
    [144, 1050],
    [324, 1050],
    [216, 1050],
    [62, 1100],
    [118, 1100],
    [298, 1100],
    [242, 1100],
    [55, 1200],
    [125, 1200],
    [305, 1200],
    [235, 1200],
    [70, 1150],
    [110, 1150],
    [290, 1150],
    [250, 1150],
    [42, 1300],
    [138, 1300],
    [318, 1300],
    [222, 1300]
];

export function defaultRespawnMs(type: PhysicalObjectType): number {
    return DEFAULT_RESPAWN_MS[type];
}

export function wallSegmentPositions(
    spotX: number,
    spotY: number,
    angle: number,
    count = THIN_WALL_SEGMENTS
): Point2D[] {
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const out: Point2D[] = [];
    for (let i = 0; i < count; i++) {
        const offset = (i - (count - 1) / 2) * THIN_WALL_SEGMENT_SIZE;
        out.push({ x: spotX + dx * offset, y: spotY + dy * offset });
    }
    return out;
}

function footprintShapes(spec: { type: PhysicalObjectType; x: number; y: number; angle: number }): ColliderShape[] {
    if (spec.type === 'box') {
        return [makeBoxShape('fp', spec.x, spec.y, BOX_SIZE / 2, BOX_SIZE / 2, spec.angle)];
    }
    if (spec.type === 'bunker') {
        return [makeBoxShape('fp', spec.x, spec.y, BUNKER_SIZE / 2, BUNKER_SIZE / 2, spec.angle)];
    }
    if (spec.type === 'weaponBench') {
        return [makeBoxShape('fp', spec.x, spec.y, WEAPON_BENCH_WIDTH / 2, WEAPON_BENCH_HEIGHT / 2, spec.angle)];
    }
    if (spec.type === 'grenadeBox') {
        return [makeBoxShape('fp', spec.x, spec.y, GRENADE_BOX_WIDTH / 2, GRENADE_BOX_HEIGHT / 2, spec.angle)];
    }
    if (spec.type === 'barrel') {
        return [makeCircleShape('fp', spec.x, spec.y, BARREL_RADIUS)];
    }
    if (spec.type === 'oilTank') {
        return [makeCircleShape('fp', spec.x, spec.y, OIL_TANK_RADIUS)];
    }
    return wallSegmentPositions(spec.x, spec.y, spec.angle).map((p) =>
        makeBoxShape('fp', p.x, p.y, THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2, spec.angle)
    );
}

function isFootprintClear(
    shapes: ColliderShape[],
    accepted: readonly ColliderShape[],
    worldSize: number,
    type: PhysicalObjectType
): boolean {
    const margin = WALL_THICKNESS + 4;
    const centerX = worldSize / 2;
    const centerY = worldSize / 2;
    for (const shape of shapes) {
        const ext = shape.kind === 'box' ? Math.hypot(shape.halfW, shape.halfH) : shape.r;
        if (
            shape.x - ext < margin ||
            shape.x + ext > worldSize - margin ||
            shape.y - ext < margin ||
            shape.y + ext > worldSize - margin
        ) {
            return false;
        }
        if (Math.hypot(shape.x - centerX, shape.y - centerY) < 300 + ext) {
            return false;
        }
        if (type !== 'oilTank') {
            for (const corridor of OIL_CORRIDORS) {
                if (collidersOverlap(shape, corridor, BORDER_PLACE_GAP)) return false;
            }
        }
        if (type === 'barrel') {
            for (const excl of OIL_BARREL_EXCLUSIONS) {
                if (collidersOverlap(shape, excl, 0)) return false;
            }
        }
        for (const spawn of MAP_DATA.spawns) {
            const dist = Math.hypot(shape.x - spawn.x, shape.y - spawn.y);
            if (dist < ext + PLAYER_RADIUS + 120 || dist < SPAWN_RING_CLEAR_R + ext) {
                return false;
            }
            if (Math.abs(shape.y - spawn.y) < SPAWN_BAND_CLEAR_HALF_Y) {
                return false;
            }
            if (type === 'bunker' && dist < BUNKER_SPAWN_MIN_DIST) {
                return false;
            }
        }
        for (const other of accepted) {
            const gap = other.id.startsWith('border') ? BORDER_PLACE_GAP : OBJECT_PLACE_GAP;
            if (collidersOverlap(shape, other, gap)) {
                return false;
            }
        }
    }
    return true;
}

function buildFixedPerimeterLayout(): {
    bunkers: Array<{ x: number; y: number; angle: number }>;
    boxes: Array<{ x: number; y: number; angle: number }>;
    barrels: Array<{ x: number; y: number; angle: number }>;
} {
    const accepted = borderWallShapes(WORLD_SIZE);
    const bunkers = buildBunkerSpecs();
    for (const b of bunkers) {
        accepted.push(...footprintShapes({ type: 'bunker', ...b }));
    }
    const boxes: Array<{ x: number; y: number; angle: number }> = [];
    const boxOffsets: Array<[number, number]> = [];
    for (let i = 0; i < 8; i++) {
        for (const [r, angles] of BOX_CAND_RINGS) {
            const a = (angles[i] * Math.PI) / 180;
            boxOffsets.push([Math.round(r * Math.cos(a)), Math.round(r * Math.sin(a))]);
        }
    }
    for (const spawn of MAP_DATA.spawns) {
        let n = 0;
        for (const [dx, dy] of boxOffsets) {
            if (n >= 8) break;
            const spec = { x: spawn.x + dx, y: spawn.y + dy, angle: 0 };
            const shapes = footprintShapes({ type: 'box', ...spec });
            if (!isFootprintClear(shapes, accepted, WORLD_SIZE, 'box')) continue;
            boxes.push(spec);
            accepted.push(...shapes);
            n++;
        }
    }
    const barrels: Array<{ x: number; y: number; angle: number }> = [];
    for (const spawn of MAP_DATA.spawns) {
        let n = 0;
        for (const [deg, r] of BARREL_CAND_ANGLES) {
            if (n >= 2) break;
            const spec = {
                x: Math.round(spawn.x + Math.cos((deg * Math.PI) / 180) * r),
                y: Math.round(spawn.y + Math.sin((deg * Math.PI) / 180) * r),
                angle: 0
            };
            const shapes = footprintShapes({ type: 'barrel', ...spec });
            if (!isFootprintClear(shapes, accepted, WORLD_SIZE, 'barrel')) continue;
            barrels.push(spec);
            accepted.push(...shapes);
            n++;
        }
    }
    return { bunkers, boxes, barrels };
}

const FIXED_LAYOUT = buildFixedPerimeterLayout();

export function generateMap(seed: number, worldSize: number = WORLD_SIZE): GeneratedMap {
    const rng = mulberry32(seed);
    const templates: SpawnTemplate[] = [];
    const accepted: ColliderShape[] = borderWallShapes(worldSize);
    let seq = 0;

    const pushTemplate = (
        type: PhysicalObjectType,
        x: number,
        y: number,
        angle: number,
        segmentIndex: number | null
    ): void => {
        seq++;
        templates.push({ id: `${type}-${seq}`, type, x, y, angle, segmentIndex, respawnMs: defaultRespawnMs(type) });
        accepted.push(...footprintShapes({ type, x, y, angle }));
    };

    const place = (
        type: PhysicalObjectType,
        count: number,
        makeSpec: () => { x: number; y: number; angle: number }
    ): void => {
        for (let n = 0; n < count; n++) {
            for (let attempt = 0; attempt < 600; attempt++) {
                const candidate = makeSpec();
                const shapes = footprintShapes({ type, ...candidate });
                if (!isFootprintClear(shapes, accepted, worldSize, type)) continue;
                if (type === 'thinWall') {
                    const positions = wallSegmentPositions(candidate.x, candidate.y, candidate.angle);
                    positions.forEach((p, segmentIndex) =>
                        pushTemplate('thinWall', p.x, p.y, candidate.angle, segmentIndex)
                    );
                } else {
                    pushTemplate(type, candidate.x, candidate.y, candidate.angle, null);
                }
                break;
            }
        }
    };

    const randomPoint = (radius: number): { x: number; y: number } => {
        const span = worldSize - 2 * (WALL_THICKNESS + radius + 16);
        return {
            x: WALL_THICKNESS + radius + 16 + rng() * span,
            y: WALL_THICKNESS + radius + 16 + rng() * span
        };
    };

    pushTemplate('oilTank', FIXED_OIL_TANK.x, FIXED_OIL_TANK.y, FIXED_OIL_TANK.angle, null);
    for (const b of FIXED_LAYOUT.bunkers) pushTemplate('bunker', b.x, b.y, b.angle, null);
    for (const b of FIXED_LAYOUT.barrels) pushTemplate('barrel', b.x, b.y, 0, null);
    for (const b of FIXED_LAYOUT.boxes) pushTemplate('box', b.x, b.y, b.angle, null);

    place('box', 75 - FIXED_LAYOUT.boxes.length, () => ({
        ...randomPoint(BOX_SIZE / 2),
        angle: Math.floor(rng() * 4) * (Math.PI / 2)
    }));
    place('thinWall', 1, () => ({
        ...randomPoint(140),
        angle: rng() < 0.5 ? 0 : Math.PI / 2
    }));
    // The station is placed last without rng for its angle: the previous 128 templates' rng sequence is unchanged.
    place('weaponBench', WEAPON_BENCH_COUNT, () => ({
        ...randomPoint(Math.hypot(WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT) / 2),
        angle: 0
    }));

    // The grenade box is placed last (after the previous 129 templates): a fixed 64*2 + 1 = 129 rng calls for any seed.
    const grenadeBoxBenchMinDist = 600;
    for (let n = 0; n < GRENADE_BOX_COUNT; n++) {
        const bench = templates.find((t) => t.type === 'weaponBench');
        const radius = Math.hypot(GRENADE_BOX_WIDTH, GRENADE_BOX_HEIGHT) / 2;
        const candidates: Point2D[] = [];
        for (let i = 0; i < 64; i++) candidates.push(randomPoint(radius));
        const pickIndex = Math.floor(rng() * 64);
        const isSpotFree = (x: number, y: number, minBenchDist: number): boolean => {
            if (bench && Math.hypot(x - bench.x, y - bench.y) < minBenchDist) return false;
            return isFootprintClear(
                footprintShapes({ type: 'grenadeBox', x, y, angle: 0 }),
                accepted,
                worldSize,
                'grenadeBox'
            );
        };
        const valid = candidates.filter((c) => isSpotFree(c.x, c.y, grenadeBoxBenchMinDist));
        let chosen = valid.length > 0 ? valid[pickIndex % valid.length] : undefined;
        if (!chosen) {
            // Deterministic grid scan without rng: first at least 600 from the bench, then any free footprint.
            const step = 128;
            for (const minBenchDist of [grenadeBoxBenchMinDist, 0]) {
                for (let y = WALL_THICKNESS + 160; y <= worldSize - WALL_THICKNESS - 160 && !chosen; y += step) {
                    for (let x = WALL_THICKNESS + 160; x <= worldSize - WALL_THICKNESS - 160; x += step) {
                        if (isSpotFree(x, y, minBenchDist)) {
                            chosen = { x, y };
                            break;
                        }
                    }
                }
            }
        }
        if (chosen) pushTemplate('grenadeBox', chosen.x, chosen.y, 0, null);
    }

    return { templates, nextObjectSeq: seq };
}

export function isSpawnAreaFree(
    x: number,
    y: number,
    radius: number,
    obstacles: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): boolean {
    const margin = WALL_THICKNESS + radius;
    if (x < margin || y < margin || x > worldSize - margin || y > worldSize - margin) {
        return false;
    }
    const self = makeCircleShape('self', x, y, radius);
    for (const shape of obstacles) {
        if (collidersOverlap(self, shape, 2)) return false;
    }
    return true;
}

export function chooseSpawn(
    spawns: readonly Point2D[],
    enemies: readonly Point2D[],
    obstacles: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE,
    rng?: () => number,
    viewers: readonly ZombieSpawnPlayer[] = []
): Point2D {
    const free = spawns.filter((s) => isSpawnAreaFree(s.x, s.y, PLAYER_RADIUS + 6, obstacles, worldSize));
    const base = free.length > 0 ? free : [...spawns];
    // The player prefers to spawn off other players' screens; if all available points are visible, ignore this rule.
    const unseen =
        viewers.length > 0
            ? base.filter((s) => isSpawnUnseenByPlayers(viewers, s.x, s.y, PLAYER_RADIUS, worldSize))
            : [];
    const candidates = unseen.length > 0 ? unseen : base;
    let best: Point2D | null = null;
    let bestScore = -Infinity;
    for (const candidate of candidates) {
        let minDist = Number.POSITIVE_INFINITY;
        for (const enemy of enemies) {
            const d = Math.hypot(candidate.x - enemy.x, candidate.y - enemy.y);
            if (d < minDist) minDist = d;
        }
        if (!Number.isFinite(minDist)) {
            minDist = MIN_SPAWN_SEPARATION_PX;
        }
        const tie = rng ? rng() * 0.5 : 0;
        const score = minDist + tie;
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    return best ? { x: best.x, y: best.y } : { x: worldSize / 2, y: worldSize / 2 };
}

// Spawn a teammate with an explicit coopGroup near a player already in the group (shared local co-op screen):
// rings around the teammate, clear of cover (isSpawnAreaFree with +6 margin) and not overlapping player bodies.
// Exactly 1 rng call (ring rotation); null if no physical space is free nearby (then use the old chooseSpawn).
export function chooseCoopSpawnNear(
    center: Point2D,
    avoidPoints: readonly Point2D[],
    obstacles: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE,
    rng?: () => number
): Point2D | null {
    const baseAngle = rng ? rng() * Math.PI * 2 : 0;
    const radii = [160, 200, 240, 300, 380, 480, 600];
    const minBodyGapSq = (2 * PLAYER_RADIUS + 12) ** 2;
    let best: Point2D | null = null;
    let bestScore = Infinity;
    for (const r of radii) {
        for (let i = 0; i < 16; i++) {
            const angle = baseAngle + (i * Math.PI * 2) / 16;
            const x = Math.round(center.x + Math.cos(angle) * r);
            const y = Math.round(center.y + Math.sin(angle) * r);
            if (!isSpawnAreaFree(x, y, PLAYER_RADIUS + 6, obstacles, worldSize)) continue;
            let overlaps = false;
            for (const a of avoidPoints) {
                if ((x - a.x) ** 2 + (y - a.y) ** 2 < minBodyGapSq) {
                    overlaps = true;
                    break;
                }
            }
            if (overlaps) continue;
            const distToBuddy = Math.hypot(x - center.x, y - center.y);
            const score = Math.abs(distToBuddy - 180);
            if (score < bestScore) {
                bestScore = score;
                best = { x, y };
            }
        }
    }
    return best;
}

export interface CoopRespawnThreats {
    zombies: readonly Point2D[];
    boss: Point2D | null;
    shooters: readonly { x: number; y: number; angle: number }[];
}

// Safe respawn of a dead player near living group teammates: rings up to 1000 px (nearby on the shared screen, not elsewhere on the map).
// Shared hard filter: clear of cover (isSpawnAreaFree with +6), no overlapping player bodies, point NOT in the line of fire
// (boss cannot shoot it within BOSS_FIRE_RANGE along a clear bullet corridor, other shooters do not aim at it with clear LOS).
// Tier A is outside zombie crowds (>=650 px to nearest and <=3 zombies within 1200); tier B (if A is empty) requires >=380 px to zombies.
// Among valid points, balance proximity to teammates against distance from zombies. null means no safe place nearby (normal chooseSpawn).
// Exactly 1 rng call (initial ring angle) in every case.
export function chooseCoopRespawnSafeNear(
    centers: readonly Point2D[],
    avoidPoints: readonly Point2D[],
    obstacles: readonly ColliderShape[],
    threats: CoopRespawnThreats,
    worldSize: number = WORLD_SIZE,
    rng?: () => number
): Point2D | null {
    const baseAngle = rng ? rng() * Math.PI * 2 : 0;
    if (centers.length === 0) return null;
    const radii = [180, 260, 360, 480, 620, 800, 1000];
    const minBodyGapSq = (2 * PLAYER_RADIUS + 12) ** 2;
    const minBossBodySq = (BOSS_RADIUS + PLAYER_RADIUS + 2) ** 2;
    const bossFireSq = BOSS_FIRE_RANGE ** 2;
    const shooterRangeSq = COOP_RESPAWN_SHOOTER_RANGE ** 2;
    const tierA: { x: number; y: number; score: number }[] = [];
    const tierB: { x: number; y: number; score: number }[] = [];

    for (const center of centers) {
        for (const r of radii) {
            for (let i = 0; i < 24; i++) {
                const angle = baseAngle + (i * Math.PI * 2) / 24;
                const x = Math.round(center.x + Math.cos(angle) * r);
                const y = Math.round(center.y + Math.sin(angle) * r);
                if (!isSpawnAreaFree(x, y, PLAYER_RADIUS + 6, obstacles, worldSize)) continue;

                let overlapsBody = false;
                for (const a of avoidPoints) {
                    if ((x - a.x) ** 2 + (y - a.y) ** 2 < minBodyGapSq) {
                        overlapsBody = true;
                        break;
                    }
                }
                if (overlapsBody) continue;

                let buddyDist = Number.POSITIVE_INFINITY;
                for (const c of centers) {
                    const d = Math.hypot(x - c.x, y - c.y);
                    if (d < buddyDist) buddyDist = d;
                }

                let minZombieDist = Number.POSITIVE_INFINITY;
                let crowd = 0;
                for (const z of threats.zombies) {
                    const d = Math.hypot(x - z.x, y - z.y);
                    if (d < minZombieDist) minZombieDist = d;
                    if (d < COOP_RESPAWN_ZOMBIE_CROWD_RADIUS) crowd += 1;
                }
                if (minZombieDist < COOP_RESPAWN_FALLBACK_ZOMBIE_DIST) continue;

                if (threats.boss) {
                    const bDx = x - threats.boss.x;
                    const bDy = y - threats.boss.y;
                    const bDistSq = bDx * bDx + bDy * bDy;
                    if (bDistSq < minBossBodySq) continue;
                    if (
                        bDistSq <= bossFireSq &&
                        !isSegmentBlocked(threats.boss.x, threats.boss.y, x, y, obstacles, BULLET_RADIUS)
                    ) {
                        continue;
                    }
                }

                let inShooterFireLine = false;
                for (const s of threats.shooters) {
                    const dx = x - s.x;
                    const dy = y - s.y;
                    const dSq = dx * dx + dy * dy;
                    if (dSq > shooterRangeSq || dSq < 1) continue;
                    const along = (dx * Math.cos(s.angle) + dy * Math.sin(s.angle)) / Math.sqrt(dSq);
                    if (along < COOP_RESPAWN_SHOOTER_CONE_COS) continue;
                    if (!isSegmentBlocked(s.x, s.y, x, y, obstacles, BULLET_RADIUS)) {
                        inShooterFireLine = true;
                        break;
                    }
                }
                if (inShooterFireLine) continue;

                tierB.push({ x, y, score: buddyDist + crowd * 200 - Math.min(minZombieDist, 1800) * 1.2 });
                if (minZombieDist >= COOP_RESPAWN_MIN_ZOMBIE_DIST && crowd <= COOP_RESPAWN_MAX_NEARBY_ZOMBIES) {
                    tierA.push({ x, y, score: buddyDist - Math.min(minZombieDist, 1800) * 0.4 });
                }
            }
        }
    }

    const pool = tierA.length > 0 ? tierA : tierB;
    let best: { x: number; y: number; score: number } | null = null;
    for (const c of pool) {
        if (!best || c.score < best.score) best = c;
    }
    return best ? { x: best.x, y: best.y } : null;
}

// Boss spawn point: clear of cover and border cuts, preferring unseen points (viewers) within each distance tier;
// if the tier has no unseen points, use it as before (enemy visibility is best-effort; do not delay the boss).
export function chooseBossSpawn(
    spawns: readonly Point2D[],
    players: readonly Point2D[],
    obstacles: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE,
    rng?: () => number,
    minPlayerDist: number = BOSS_RESPAWN_MIN_DIST,
    viewers: readonly ZombieSpawnPlayer[] = []
): Point2D {
    const clearRadius = BOSS_RADIUS + BOSS_SPAWN_CLEARANCE;
    const candidates: Point2D[] = [...spawns];
    const step = BOSS_RADIUS * 8;
    const minB = WALL_THICKNESS + clearRadius;
    const maxB = worldSize - WALL_THICKNESS - clearRadius;
    for (let x = minB; x <= maxB; x += step) {
        for (let y = minB; y <= maxB; y += step) {
            candidates.push({ x, y });
        }
    }

    const free: { p: Point2D; minDist: number }[] = [];
    for (const p of candidates) {
        if (p.x < minB || p.y < minB || p.x > maxB || p.y > maxB) continue;
        if (!isSpawnAreaFree(p.x, p.y, clearRadius, obstacles, worldSize)) continue;
        let minDist = Number.POSITIVE_INFINITY;
        for (const player of players) {
            const d = Math.hypot(p.x - player.x, p.y - player.y);
            if (d < minDist) minDist = d;
        }
        if (!Number.isFinite(minDist)) minDist = worldSize * 2;
        free.push({ p, minDist });
    }

    const unseenIn = (list: { p: Point2D; minDist: number }[]) => {
        if (viewers.length === 0) return list;
        const unseen = list.filter((c) => isSpawnUnseenByPlayers(viewers, c.p.x, c.p.y, BOSS_RADIUS, worldSize));
        return unseen.length > 0 ? unseen : list;
    };
    const farPool = unseenIn(free.filter((c) => c.minDist >= minPlayerDist));
    const nonOverlapPool = unseenIn(free.filter((c) => c.minDist >= BOSS_RADIUS * 2));
    const pool = farPool.length > 0 ? farPool : nonOverlapPool.length > 0 ? nonOverlapPool : unseenIn(free);
    if (pool.length === 0) return { x: worldSize / 2, y: worldSize / 2 };

    let best = pool[0];
    let bestScore = -Infinity;
    for (const entry of pool) {
        const score = Math.min(entry.minDist, worldSize * 2) + (rng ? rng() * 0.5 : 0);
        if (score > bestScore) {
            bestScore = score;
            best = entry;
        }
    }
    return { x: best.p.x, y: best.p.y };
}

export interface ZombieSpawnPlayer extends Point2D {
    viewRadius?: number;
    viewHalfWidth?: number | null;
    viewHalfHeight?: number | null;
}

interface ZombieSpawnCandidate {
    x: number;
    y: number;
    minPlayerDist: number;
    inMain: boolean;
    inSafety: boolean;
}

type ZombieSpawnMode = 'main' | 'safety' | 'distance';

interface ZombieSpawnScore {
    a: number;
    b: number;
}

interface ZombieSpawnPick {
    cand: ZombieSpawnCandidate;
    safe: Point2D;
}

function compareScoreDesc(a: ZombieSpawnScore, b: ZombieSpawnScore): number {
    if (Math.abs(a.a - b.a) > 1e-6) return a.a > b.a ? -1 : 1;
    if (Math.abs(a.b - b.b) > 1e-6) return a.b > b.b ? -1 : 1;
    return 0;
}

const SUPPLEMENTAL_GRID_STEP = 96;
const SUPPLEMENTAL_ARC_ANGLES = 64;
const SUPPLEMENTAL_ARC_RADIAL_OFFSETS = [0, 48, 128] as const;
const SUPPLEMENTAL_MAX_PLAYERS = 12;

// Deterministic off-screen zombie spawning. The main set (inMain) is a hard filter BEFORE separation: for every player,
// dist ≥ ZOMBIE_RESPAWN_MIN_DIST (2400) and dist ≥ their viewRadius + ZOMBIE_SPAWN_VIEW_MARGIN (96), both at the candidate and
// at the final body AFTER resolveCircle. Within it use pure maximin (separation up to 1400, then proximity to 2650) over unused
// indices. If free non-overlapping main points are exhausted, use a supplemental deterministic pool (fine 96 grid + radius arcs
// around players, no rng) and fill from the outer contour strictly outside viewRadius (d ≥ viewRadius + 0.5, MIN_DIST, no 2650 ring).
// Fallback (only if neither main nor the outer contour yielded another body): maximize exact minPlayerDist to the
// nearest player, then separation up to 1400, still strictly without body or wall intersections. Always exactly
// 2*ZOMBIE_SPAWN_RANDOM_CANDIDATES rng calls (for any count), selection without rng or while loops.
export function chooseZombieSpawns(
    count: number,
    players: readonly ZombieSpawnPlayer[],
    obstacles: readonly ColliderShape[],
    rng: () => number,
    worldSize: number = WORLD_SIZE
): Point2D[] {
    const n = Math.max(0, Math.floor(count));
    const clearRadius = ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE;
    const minB = WALL_THICKNESS + clearRadius;
    const maxB = worldSize - WALL_THICKNESS - clearRadius;

    const candidates: Point2D[] = [];
    for (let x = minB; x <= maxB; x += ZOMBIE_SPAWN_GRID_STEP) {
        for (let y = minB; y <= maxB; y += ZOMBIE_SPAWN_GRID_STEP) {
            candidates.push({ x, y });
        }
    }
    for (let i = 0; i < ZOMBIE_SPAWN_RANDOM_CANDIDATES; i++) {
        candidates.push({
            x: minB + rng() * (maxB - minB),
            y: minB + rng() * (maxB - minB)
        });
    }
    if (n === 0) return [];

    const free = candidates.filter((p) => isSpawnAreaFree(p.x, p.y, clearRadius, obstacles, worldSize));
    const pool = free.length > 0 ? free : candidates;
    const makeCandidate = (x: number, y: number): ZombieSpawnCandidate => {
        let minPlayerDist = Number.POSITIVE_INFINITY;
        let inMain = free.length > 0;
        let inSafety = free.length > 0;
        for (const p of players) {
            const d = Math.hypot(x - p.x, y - p.y);
            if (d < minPlayerDist) minPlayerDist = d;
            const vr = p.viewRadius ?? DEFAULT_VIEW_RADIUS;
            if (d + 1e-6 < ZOMBIE_RESPAWN_MIN_DIST || d + 1e-6 < vr + ZOMBIE_SPAWN_VIEW_MARGIN) inMain = false;
            if (d + 1e-6 < ZOMBIE_RESPAWN_MIN_DIST || d + 1e-6 < vr) inSafety = false;
        }
        if (!Number.isFinite(minPlayerDist)) minPlayerDist = worldSize * 2;
        return { x, y, minPlayerDist, inMain, inSafety };
    };

    const allList: ZombieSpawnCandidate[] = pool.map((c) => makeCandidate(c.x, c.y));
    const mainList: ZombieSpawnCandidate[] = allList.filter((c) => c.inMain);
    const safetyList: ZombieSpawnCandidate[] = allList.filter((c) => c.inSafety);

    const used = new Set<ZombieSpawnCandidate>();
    const chosen: Point2D[] = [];
    const placedCircles: ColliderShape[] = [];

    const obstacleBounds = obstacles.map((s) => ({
        shape: s,
        reach: s.kind === 'box' ? Math.hypot(s.halfW, s.halfH) : s.r
    }));

    const ensureSupplemental = (): void => {
        const known = new Set(allList.map((c) => `${c.x},${c.y}`));
        const pushPoint = (x: number, y: number): void => {
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < minB || x > maxB || y < minB || y > maxB) return;
            const key = `${x},${y}`;
            if (known.has(key)) return;
            known.add(key);
            const cand = makeCandidate(x, y);
            allList.push(cand);
            if (cand.inMain) mainList.push(cand);
            if (cand.inSafety) safetyList.push(cand);
        };
        for (let x = minB; x <= maxB; x += SUPPLEMENTAL_GRID_STEP) {
            for (let y = minB; y <= maxB; y += SUPPLEMENTAL_GRID_STEP) pushPoint(x, y);
        }
        for (const p of players.slice(0, SUPPLEMENTAL_MAX_PLAYERS)) {
            const vr = p.viewRadius ?? DEFAULT_VIEW_RADIUS;
            const rMain = Math.max(ZOMBIE_RESPAWN_MIN_DIST, vr + ZOMBIE_SPAWN_VIEW_MARGIN);
            const rSafe = Math.max(ZOMBIE_RESPAWN_MIN_DIST, vr);
            for (let k = 0; k < SUPPLEMENTAL_ARC_ANGLES; k++) {
                const angle = (2 * Math.PI * k) / SUPPLEMENTAL_ARC_ANGLES;
                const cx = Math.cos(angle);
                const sy = Math.sin(angle);
                for (const baseR of [rMain, rSafe]) {
                    for (const off of SUPPLEMENTAL_ARC_RADIAL_OFFSETS) {
                        const r = baseR + off;
                        pushPoint(p.x + cx * r, p.y + sy * r);
                    }
                }
            }
        }
    };

    const pickFrom = (
        list: readonly ZombieSpawnCandidate[],
        mode: ZombieSpawnMode,
        allowUsed: boolean
    ): ZombieSpawnPick | null => {
        const slotShapes = [...obstacles, ...placedCircles];
        const scored: { cand: ZombieSpawnCandidate; score: ZombieSpawnScore }[] = [];
        for (const cand of list) {
            if (!allowUsed && used.has(cand)) continue;
            let minZombieDist = Number.POSITIVE_INFINITY;
            for (const prev of chosen) {
                const d = Math.hypot(cand.x - prev.x, cand.y - prev.y);
                if (d < minZombieDist) minZombieDist = d;
            }
            const separation = Math.min(minZombieDist, ZOMBIE_SPAWN_MIN_SEPARATION);
            const score: ZombieSpawnScore =
                mode === 'main'
                    ? { a: separation, b: -Math.abs(cand.minPlayerDist - ZOMBIE_RESPAWN_IDEAL_DIST) }
                    : mode === 'safety'
                      ? { a: separation, b: cand.minPlayerDist }
                      : { a: cand.minPlayerDist, b: separation };
            scored.push({ cand, score });
        }
        const ordered = scored.toSorted((a, b) => compareScoreDesc(a.score, b.score));

        for (const entry of ordered) {
            const cand = entry.cand;
            const safe = resolveCircle(cand.x, cand.y, ZOMBIE_RADIUS, slotShapes, worldSize);
            let minBodyGap = Number.POSITIVE_INFINITY;
            let minViewClear = Number.POSITIVE_INFINITY;
            let minMinDistClear = Number.POSITIVE_INFINITY;
            for (const prev of placedCircles) {
                minBodyGap = Math.min(minBodyGap, Math.hypot(safe.x - prev.x, safe.y - prev.y));
            }
            if (minBodyGap < 2 * ZOMBIE_RADIUS - 1e-3) continue;
            if (mode !== 'distance') {
                for (const p of players) {
                    const d = Math.hypot(safe.x - p.x, safe.y - p.y);
                    minViewClear = Math.min(minViewClear, d - (p.viewRadius ?? DEFAULT_VIEW_RADIUS));
                    minMinDistClear = Math.min(minMinDistClear, d - ZOMBIE_RESPAWN_MIN_DIST);
                }
                if (mode === 'main' && (minViewClear < ZOMBIE_SPAWN_VIEW_MARGIN || minMinDistClear < 0.5)) continue;
                if (mode === 'safety' && (minViewClear < 0.5 || minMinDistClear < 0.5)) continue;
            }
            let obsOk = true;
            for (const ob of obstacleBounds) {
                if (ob.shape.id.startsWith('border')) continue; // Borders are not in the physics engine; resolveCircle handles perimeter and cuts.
                if (Math.hypot(safe.x - ob.shape.x, safe.y - ob.shape.y) > ZOMBIE_RADIUS + ob.reach) continue;
                // Allow 0.5 px for contact after pushOutOfCollider (do not count 1e-13 contact as overlap).
                if (collidersOverlap(makeCircleShape('sc', safe.x, safe.y, ZOMBIE_RADIUS - 0.5), ob.shape, 0)) {
                    obsOk = false;
                    break;
                }
            }
            if (!obsOk) continue;
            return { cand, safe };
        }
        return null;
    };

    if (mainList.length < n || safetyList.length < n) ensureSupplemental();

    for (let slot = 0; slot < n; slot++) {
        let picked = pickFrom(mainList, 'main', false);
        if (!picked) picked = pickFrom(safetyList, 'safety', false);
        if (!picked) picked = pickFrom(allList, 'distance', false) ?? pickFrom(allList, 'distance', true);
        if (!picked) {
            // Degenerate micro-arena: resolve the candidate again with current placedCircles.
            const cand = allList[0];
            picked = {
                cand,
                safe: resolveCircle(cand.x, cand.y, ZOMBIE_RADIUS, [...obstacles, ...placedCircles], worldSize)
            };
        }

        used.add(picked.cand);
        chosen.push(picked.safe);
        placedCircles.push(makeCircleShape(`placed-zombie-${slot}`, picked.safe.x, picked.safe.y, ZOMBIE_RADIUS));
    }
    return chosen;
}

interface HordeCandidate {
    x: number;
    y: number;
    minPlayerDist: number;
    // Clearance from each player's max(viewRadius, MIN_DIST) (minimum across all players).
    edgeClear: number;
}

const HORDE_CLUSTER_MAIN_CENTER_MARGIN = HORDE_SPAWN_CLUSTER_RADIUS + ZOMBIE_SPAWN_VIEW_MARGIN;
const HORDE_TIER1_BODY_CLEAR = 1; // px margin beyond max(viewRadius, MIN_DIST) at each actual spawn position.
const HORDE_OBSTACLE_CLEAR_GAP = 1.5; // px clearance from cover after resolveCircle, absorbing tiny solver movement during a tick.
const HORDE_MAX_CENTER_TRIES = 64;
const HORDE_CENTER_STRIDE = 37;

function inHordeMainTier(edgeClear: number): boolean {
    return edgeClear >= HORDE_CLUSTER_MAIN_CENTER_MARGIN;
}

function inHordeSafetyCenterTier(edgeClear: number): boolean {
    return edgeClear >= HORDE_SPAWN_CLUSTER_RADIUS;
}

// Shared horde candidate builder: coarse 384 grid + fixed 2*ZOMBIE_SPAWN_RANDOM_CANDIDATES random points,
// with a lazy fine 96 grid. Each point goes through resolveCircle against static cover and is checked for strict
// non-overlap (gap 0); compute minPlayerDist and edgeClear to max(viewRadius, MIN_DIST) for each.
function createHordeCandidatePool(obstacles: readonly ColliderShape[], rng: () => number, worldSize: number) {
    const R = ZOMBIE_RADIUS;
    const clearRadius = R + ZOMBIE_SPAWN_CLEARANCE;
    const minB = WALL_THICKNESS + clearRadius;
    const maxB = worldSize - WALL_THICKNESS - clearRadius;
    const randomRaw: Point2D[] = [];
    for (let i = 0; i < ZOMBIE_SPAWN_RANDOM_CANDIDATES; i++) {
        randomRaw.push({
            x: minB + rng() * (maxB - minB),
            y: minB + rng() * (maxB - minB)
        });
    }
    const uPick = rng();
    const rotPick = rng();

    const nonBorder = obstacles
        .filter((s) => !s.id.startsWith('border'))
        .map((s) => ({ s, reach: s.kind === 'box' ? Math.hypot(s.halfW, s.halfH) : s.r }));

    const seen = new Set<string>();
    const coarse: HordeCandidate[] = [];
    const fine: HordeCandidate[] = [];
    let fineBuilt = false;

    const pushResolved = (rawX: number, rawY: number, out: HordeCandidate[]): void => {
        const safe = resolveCircle(rawX, rawY, R, obstacles, worldSize);
        const key = `${Math.round(safe.x * 10)},${Math.round(safe.y * 10)}`;
        if (seen.has(key)) return;
        seen.add(key);
        const body = makeCircleShape('horde-cand', safe.x, safe.y, R);
        for (const o of nonBorder) {
            if (Math.hypot(safe.x - o.s.x, safe.y - o.s.y) > R + o.reach + 1) continue;
            if (collidersOverlap(body, o.s, HORDE_OBSTACLE_CLEAR_GAP)) return; // Strictly zero overlap plus 1.5 px clearance.
        }
        out.push({ x: safe.x, y: safe.y, minPlayerDist: 0, edgeClear: 0 });
    };

    for (let x = minB; x <= maxB; x += ZOMBIE_SPAWN_GRID_STEP) {
        for (let y = minB; y <= maxB; y += ZOMBIE_SPAWN_GRID_STEP) pushResolved(x, y, coarse);
    }
    for (const r of randomRaw) pushResolved(r.x, r.y, coarse);

    return {
        uPick,
        rot: rotPick * Math.PI * 2,
        coarse,
        fine,
        ensureFine: (players: readonly ZombieSpawnPlayer[]) => {
            if (fineBuilt) return;
            fineBuilt = true;
            const before = fine.length;
            for (let x = minB; x <= maxB; x += SUPPLEMENTAL_GRID_STEP) {
                for (let y = minB; y <= maxB; y += SUPPLEMENTAL_GRID_STEP) pushResolved(x, y, fine);
            }
            scoreHordeCandidates(fine, before, fine.length, players);
        },
        scoreCoarse: (players: readonly ZombieSpawnPlayer[]) => scoreHordeCandidates(coarse, 0, coarse.length, players),
        isObstacleFree: (x: number, y: number): boolean => {
            const body = makeCircleShape('horde-pt', x, y, R);
            for (const o of nonBorder) {
                if (Math.hypot(x - o.s.x, y - o.s.y) > R + o.reach + 1) continue;
                if (collidersOverlap(body, o.s, HORDE_OBSTACLE_CLEAR_GAP)) return false;
            }
            return true;
        }
    };
}

function scoreHordeCandidates(
    list: HordeCandidate[],
    from: number,
    to: number,
    players: readonly ZombieSpawnPlayer[]
): void {
    for (let i = from; i < to; i++) {
        const c = list[i];
        let minD = Number.POSITIVE_INFINITY;
        let edgeClear = Number.POSITIVE_INFINITY;
        for (const p of players) {
            const d = Math.hypot(c.x - p.x, c.y - p.y);
            if (d < minD) minD = d;
            const ec = d - Math.max(p.viewRadius ?? DEFAULT_VIEW_RADIUS, ZOMBIE_RESPAWN_MIN_DIST);
            if (ec < edgeClear) edgeClear = ec;
        }
        if (!Number.isFinite(minD)) minD = Number.MAX_SAFE_INTEGER;
        if (!Number.isFinite(edgeClear)) edgeClear = Number.MAX_SAFE_INTEGER;
        c.minPlayerDist = minD;
        c.edgeClear = edgeClear;
    }
}

function orderCenters(list: readonly HordeCandidate[], uPick: number): HordeCandidate[] {
    if (list.length === 0) return [];
    const start = Math.min(list.length - 1, Math.floor(uPick * list.length));
    const out: HordeCandidate[] = [];
    for (let k = 0; k < list.length; k++) out.push(list[(start + k * HORDE_CENTER_STRIDE) % list.length]);
    return out;
}

// Conservative player screen: worldView rectangle clamped to world bounds using worldView half-sizes, or (if absent)
// the entire viewRadius circle around the player. Uses the caller's worldSize (default WORLD_SIZE).
export function isPointInPlayerViewRect(
    player: ZombieSpawnPlayer,
    x: number,
    y: number,
    worldSize: number = WORLD_SIZE
): boolean {
    const vr = player.viewRadius ?? DEFAULT_VIEW_RADIUS;
    const hw = player.viewHalfWidth;
    const hh = player.viewHalfHeight;
    if (
        typeof hw !== 'number' ||
        typeof hh !== 'number' ||
        !Number.isFinite(hw) ||
        !Number.isFinite(hh) ||
        hw <= 0 ||
        hh <= 0
    ) {
        return Math.hypot(x - player.x, y - player.y) <= vr;
    }
    const rect = computeClampedWorldViewRect(player.x, player.y, hw, hh, worldSize);
    return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

// Point strictly outside the player's clamped screen with margin (default HORDE_VIEW_RECT_MARGIN_PX = 320 px for client predictor
// camera offset relative to the server body). With null half-sizes, strictly outside the viewRadius circle (hypot > vr).
// With margin > 0 any point inside the clamped rectangle rect is guaranteed false ("not off screen").
export function isOutsidePlayerScreen(
    player: ZombieSpawnPlayer,
    x: number,
    y: number,
    margin: number = HORDE_VIEW_RECT_MARGIN_PX,
    worldSize: number = WORLD_SIZE
): boolean {
    const hw = player.viewHalfWidth;
    const hh = player.viewHalfHeight;
    if (
        typeof hw !== 'number' ||
        typeof hh !== 'number' ||
        !Number.isFinite(hw) ||
        !Number.isFinite(hh) ||
        hw <= 0 ||
        hh <= 0
    ) {
        const vr = player.viewRadius ?? DEFAULT_VIEW_RADIUS;
        return Math.hypot(x - player.x, y - player.y) > vr;
    }
    const rect = computeClampedWorldViewRect(player.x, player.y, hw, hh, worldSize);
    return (
        x < rect.x - margin ||
        x > rect.x + rect.width + margin ||
        y < rect.y - margin ||
        y > rect.y + rect.height + margin
    );
}

// Shared "nobody sees it" rule (without fog of war, visibility means inclusion in the clamped screen worldView):
// point outside every viewer's real worldView with clearanceRadius + SPAWN_UNSEEN_MARGIN_PX margin (when
// viewHalfWidth/viewHalfHeight are known), or outside viewRadius plus the same margin if the client did not send half-sizes.
export function isSpawnUnseenByPlayers(
    players: readonly ZombieSpawnPlayer[],
    x: number,
    y: number,
    clearanceRadius = 0,
    worldSize: number = WORLD_SIZE
): boolean {
    const margin = clearanceRadius + SPAWN_UNSEEN_MARGIN_PX;
    for (const p of players) {
        const hw = p.viewHalfWidth;
        const hh = p.viewHalfHeight;
        if (
            typeof hw === 'number' &&
            Number.isFinite(hw) &&
            hw > 0 &&
            typeof hh === 'number' &&
            Number.isFinite(hh) &&
            hh > 0
        ) {
            if (!isOutsidePlayerScreen(p, x, y, margin, worldSize)) return false;
        } else {
            const vr = p.viewRadius ?? DEFAULT_VIEW_RADIUS;
            if (Math.hypot(x - p.x, y - p.y) <= vr + margin) return false;
        }
    }
    return true;
}

function edgeClearAt(players: readonly ZombieSpawnPlayer[], x: number, y: number): number {
    let ec = Number.POSITIVE_INFINITY;
    for (const p of players) {
        const d = Math.hypot(x - p.x, y - p.y);
        const e = d - Math.max(p.viewRadius ?? DEFAULT_VIEW_RADIUS, ZOMBIE_RESPAWN_MIN_DIST);
        if (e < ec) ec = e;
    }
    return ec;
}

// Planner for initial horde cluster positions (0..count points). All positions are checked AFTER resolveCircle for zero
// overlap with cover (1.5 px gap) and bodies (2R + 14), without a bestBackup violating checks.
// Three tiers in decreasing order of invisibility (descend only when the current tier's global pool is empty):
// 1) Tier 1: outside max(viewRadius, MIN_DIST)+1 for each player (while the global tier 1 pool is nonempty, use only it, 0..n).
// 2) Tier 2: outside all player screens (worldView rectangles via viewHalfWidth/viewHalfHeight or conservative circles)
//    with HORDE_VIEW_RECT_MARGIN_PX margin: 2a also requires d >= MIN_DIST, 2b just outside screens (0..n, never on screen).
// 3) Tier 3: only when tier 2 is empty: first candidates outside the real worldView (margin 0) ordered by minPlayerDist,
//    then the remainder from the general pool by minPlayerDist, without overlap.
// rng: exactly 2*ZOMBIE_SPAWN_RANDOM_CANDIDATES + 2 calls for any count (before early return).
export function chooseHordeClusterPoints(
    count: number,
    players: readonly ZombieSpawnPlayer[],
    obstacles: readonly ColliderShape[],
    existingBodies: readonly ColliderShape[],
    rng: () => number,
    worldSize: number = WORLD_SIZE
): Point2D[] {
    const pool = createHordeCandidatePool(obstacles, rng, worldSize);
    const n = Math.max(0, Math.floor(count));
    if (n === 0 || players.length === 0) return [];

    pool.scoreCoarse(players);
    const placed: Point2D[] = existingBodies.map((b) => ({ x: b.x, y: b.y }));
    const result: Point2D[] = [];
    // +14 px to the diameter: covers the maximum displacement of an already running body in one Engine.update tick (630 px/s / 60 ≈ 10.5 px) without contact.
    const bodyClearGap = 2 * ZOMBIE_RADIUS + 14;

    const fitsBodies = (x: number, y: number): boolean => {
        for (const b of placed) {
            if (Math.hypot(x - b.x, y - b.y) < bodyClearGap) return false;
        }
        return true;
    };
    const accept = (x: number, y: number): void => {
        result.push({ x, y });
        placed.push({ x, y });
    };

    const offsets: Point2D[] = [{ x: 0, y: 0 }];
    const pushRing = (countRing: number, rFrac: number, phase = 0): void => {
        for (let k = 0; k < countRing; k++) {
            const a = pool.rot + phase + (2 * Math.PI * k) / countRing;
            const r = HORDE_SPAWN_CLUSTER_RADIUS * rFrac;
            offsets.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
        }
    };
    pushRing(5, 78 / 180);
    pushRing(11, 148 / 180, Math.PI / 11);
    pushRing(24, 164 / 180, Math.PI / 24);

    const triedCenters = new Set<string>();
    let centersTried = 0;
    let bestPartial: Point2D[] = [];
    const tryCompactCenters = (
        centers: readonly HordeCandidate[],
        maxTries: number,
        pointOk: (x: number, y: number) => boolean
    ): void => {
        for (const c of centers) {
            if (result.length >= n || centersTried >= maxTries) break;
            const ck = `${Math.round(c.x)},${Math.round(c.y)}`;
            if (triedCenters.has(ck)) continue;
            triedCenters.add(ck);
            centersTried++;
            const need = n - result.length;
            const localPicked: Point2D[] = [];
            for (const off of offsets) {
                if (localPicked.length >= need) break;
                const safe = resolveCircle(c.x + off.x, c.y + off.y, ZOMBIE_RADIUS, obstacles, worldSize);
                if (!pointOk(safe.x, safe.y) || !pool.isObstacleFree(safe.x, safe.y)) continue;
                let bodyOk = fitsBodies(safe.x, safe.y);
                for (const e of localPicked) {
                    if (Math.hypot(e.x - safe.x, e.y - safe.y) < bodyClearGap) {
                        bodyOk = false;
                        break;
                    }
                }
                if (bodyOk) localPicked.push({ x: safe.x, y: safe.y });
            }
            if (localPicked.length >= need) {
                for (const lp of localPicked) accept(lp.x, lp.y);
                return;
            }
            if (localPicked.length > bestPartial.length) bestPartial = localPicked;
        }
    };
    const flushBestPartial = (): void => {
        for (const bp of bestPartial) {
            if (result.length >= n) break;
            if (!fitsBodies(bp.x, bp.y)) continue;
            accept(bp.x, bp.y);
        }
        bestPartial = [];
    };
    const fillFromPool = (cands: readonly HordeCandidate[], pointOk: (x: number, y: number) => boolean): void => {
        if (result.length >= n) return;
        const ordered = cands.filter((c) => pointOk(c.x, c.y)).toSorted((a, b) => b.minPlayerDist - a.minPlayerDist);
        for (const c of ordered) {
            if (result.length >= n) break;
            if (!fitsBodies(c.x, c.y)) continue;
            accept(c.x, c.y);
        }
    };

    const okTier1 = (x: number, y: number): boolean => edgeClearAt(players, x, y) >= HORDE_TIER1_BODY_CLEAR;
    const outsideAllScreens = (x: number, y: number): boolean => {
        for (const p of players)
            if (!isOutsidePlayerScreen(p, x, y, HORDE_VIEW_RECT_MARGIN_PX, worldSize)) return false;
        return true;
    };
    const okTier2MinD = (x: number, y: number): boolean => {
        if (!outsideAllScreens(x, y)) return false;
        for (const p of players) {
            if (Math.hypot(x - p.x, y - p.y) < ZOMBIE_RESPAWN_MIN_DIST) return false;
        }
        return true;
    };

    // ── Tier 1: outside max(viewRadius, MIN_DIST)+1 (previous verified flow unchanged) ──
    const mainCenters = pool.coarse.filter((c) => inHordeMainTier(c.edgeClear));
    const wideCenters = pool.coarse.filter((c) => inHordeSafetyCenterTier(c.edgeClear));
    tryCompactCenters(
        [...orderCenters(mainCenters, pool.uPick), ...orderCenters(wideCenters, pool.uPick)],
        HORDE_MAX_CENTER_TRIES,
        okTier1
    );
    if (result.length >= n) return result;
    fillFromPool(pool.coarse, okTier1);
    if (result.length >= n) return result;

    pool.ensureFine(players);
    const all = [...pool.coarse, ...pool.fine];
    const hasAnyGlobalTier1 = all.some((c) => c.edgeClear >= HORDE_TIER1_BODY_CLEAR);
    if (hasAnyGlobalTier1) {
        const fineWide = pool.fine.filter((c) => inHordeSafetyCenterTier(c.edgeClear));
        tryCompactCenters(orderCenters(fineWide, pool.uPick), HORDE_MAX_CENTER_TRIES * 2, okTier1);
        if (result.length >= n) return result;
        flushBestPartial();
        fillFromPool(pool.coarse, okTier1);
        fillFromPool(pool.fine, okTier1);
        return result;
    }

    // Continue only if the global tier 1 pool is completely empty (result is empty here; bodies are placed only as a full set).
    bestPartial = [];
    // ── Tier 2: outside all player screens (worldView). The global off-screen pool is an independent free 96 grid
    // (isSpawnAreaFree + isOutsidePlayerScreen), built lazily only here so the "is there off-screen space" gate is accurate.
    const offScreenCands: HordeCandidate[] = [];
    {
        const clearR = ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE;
        const minB = WALL_THICKNESS + clearR;
        const maxB = worldSize - WALL_THICKNESS - clearR;
        for (let x = minB; x <= maxB; x += SUPPLEMENTAL_GRID_STEP) {
            for (let y = minB; y <= maxB; y += SUPPLEMENTAL_GRID_STEP) {
                if (!isSpawnAreaFree(x, y, clearR, obstacles, worldSize) || !outsideAllScreens(x, y)) continue;
                offScreenCands.push({ x, y, minPlayerDist: 0, edgeClear: 0 });
            }
        }
        scoreHordeCandidates(offScreenCands, 0, offScreenCands.length, players);
    }
    const offMinDCands = offScreenCands.filter((c) => okTier2MinD(c.x, c.y));

    if (offScreenCands.some((c) => fitsBodies(c.x, c.y))) {
        // 2a: outside screens AND at least MIN_DIST away (while 2a has room for bodies).
        if (offMinDCands.some((c) => fitsBodies(c.x, c.y))) {
            tryCompactCenters(orderCenters(offMinDCands, pool.uPick), HORDE_MAX_CENTER_TRIES, okTier2MinD);
            flushBestPartial();
            fillFromPool(offMinDCands, okTier2MinD);
        }
        // 2b: if 2a no longer fits bodies, fill only outside all screens (never on screen while off-screen space exists).
        if (result.length < n && !offMinDCands.some((c) => fitsBodies(c.x, c.y))) {
            tryCompactCenters(orderCenters(offScreenCands, pool.uPick), HORDE_MAX_CENTER_TRIES, outsideAllScreens);
            flushBestPartial();
            fillFromPool(offScreenCands, outsideAllScreens);
        }
        return result;
    }

    // ── Tier 3: worldView rectangles with margin 320 also cover the map: first outside the REAL worldView (margin 0)
    // in minPlayerDist order, then fill from the general minPlayerDist pool only if truly off-screen positions are insufficient.
    const fallbackPool = all.toSorted((a, b) => b.minPlayerDist - a.minPlayerDist);
    const outsideRealView = (x: number, y: number): boolean => {
        for (const p of players) if (!isOutsidePlayerScreen(p, x, y, 0, worldSize)) return false;
        return true;
    };
    const orderedTier3 = [
        ...fallbackPool.filter((c) => outsideRealView(c.x, c.y)),
        ...fallbackPool.filter((c) => !outsideRealView(c.x, c.y))
    ];
    for (const c of orderedTier3) {
        if (result.length >= n) break;
        if (!fitsBodies(c.x, c.y)) continue;
        accept(c.x, c.y);
    }
    return result;
}

export { DEFAULT_VIEW_RADIUS };

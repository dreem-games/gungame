import {
    BARREL_RADIUS,
    BARREL_RESPAWN_MS,
    BOSS_RADIUS,
    BOSS_RESPAWN_MIN_DIST,
    BOSS_SPAWN_CLEARANCE,
    BOX_SIZE,
    BUNKER_SIZE,
    DEFAULT_VIEW_RADIUS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    THIN_WALL_SEGMENTS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WEAPON_BENCH_COUNT,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE
} from '../shared/constants.ts';
import {
    borderWallShapes,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    type ColliderShape
} from '../shared/geometry.ts';
import { MAP_DATA, MIN_SPAWN_SEPARATION_PX, type Point2D } from '../shared/mapData.ts';
import { mulberry32 } from '../shared/rng.ts';

export type PhysicalObjectType = 'box' | 'bunker' | 'barrel' | 'oilTank' | 'thinWall' | 'weaponBench';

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
    weaponBench: 0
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
    // Станции ставятся последними и без rng на угол: последовательность rng прежних 128 шаблонов не меняется.
    place('weaponBench', WEAPON_BENCH_COUNT, () => ({
        ...randomPoint(Math.hypot(WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT) / 2),
        angle: 0
    }));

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
    rng?: () => number
): Point2D {
    const free = spawns.filter((s) => isSpawnAreaFree(s.x, s.y, PLAYER_RADIUS + 6, obstacles, worldSize));
    const candidates = free.length > 0 ? free : [...spawns];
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

// Точка появления босса: свободная от укрытий и срезов и максимально далёкая от живых игроков.
export function chooseBossSpawn(
    spawns: readonly Point2D[],
    players: readonly Point2D[],
    obstacles: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE,
    rng?: () => number,
    minPlayerDist: number = BOSS_RESPAWN_MIN_DIST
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

    const farPool = free.filter((c) => c.minDist >= minPlayerDist);
    const nonOverlapPool = free.filter((c) => c.minDist >= BOSS_RADIUS * 2);
    const pool = farPool.length > 0 ? farPool : nonOverlapPool.length > 0 ? nonOverlapPool : free;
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

export { DEFAULT_VIEW_RADIUS };

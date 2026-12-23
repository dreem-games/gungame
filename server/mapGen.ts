import {
    BARREL_RADIUS,
    BOX_SIZE,
    DEFAULT_VIEW_RADIUS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    THIN_WALL_SEGMENTS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WORLD_SIZE
} from '../shared/constants.ts';
import { collidersOverlap, makeBoxShape, makeCircleShape, type ColliderShape } from '../shared/geometry.ts';
import { MAP_DATA, MIN_SPAWN_SEPARATION_PX, type Point2D } from '../shared/mapData.ts';
import { mulberry32 } from '../shared/rng.ts';

export type PhysicalObjectType = 'box' | 'barrel' | 'oilTank' | 'thinWall';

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
    barrel: 30_000,
    oilTank: 60_000,
    thinWall: 45_000
};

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

function isFootprintClear(shapes: ColliderShape[], accepted: ColliderShape[], worldSize: number): boolean {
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
        for (const spawn of MAP_DATA.spawns) {
            if (Math.hypot(shape.x - spawn.x, shape.y - spawn.y) < ext + PLAYER_RADIUS + 120) {
                return false;
            }
        }
        for (const other of accepted) {
            if (collidersOverlap(shape, other, 12)) {
                return false;
            }
        }
    }
    return true;
}

export function generateMap(seed: number, worldSize: number = WORLD_SIZE): GeneratedMap {
    const rng = mulberry32(seed);
    const templates: SpawnTemplate[] = [];
    const accepted: ColliderShape[] = [];
    let seq = 0;

    const place = (
        type: PhysicalObjectType,
        count: number,
        makeSpec: () => { x: number; y: number; angle: number }
    ): void => {
        for (let n = 0; n < count; n++) {
            for (let attempt = 0; attempt < 600; attempt++) {
                const candidate = makeSpec();
                const shapes = footprintShapes({ type, ...candidate });
                if (!isFootprintClear(shapes, accepted, worldSize)) continue;
                accepted.push(...shapes);
                if (type === 'thinWall') {
                    const positions = wallSegmentPositions(candidate.x, candidate.y, candidate.angle);
                    positions.forEach((p, segmentIndex) => {
                        seq++;
                        templates.push({
                            id: `thinWall-${seq}`,
                            type: 'thinWall',
                            x: p.x,
                            y: p.y,
                            angle: candidate.angle,
                            segmentIndex,
                            respawnMs: defaultRespawnMs('thinWall')
                        });
                    });
                } else {
                    seq++;
                    templates.push({
                        id: `${type}-${seq}`,
                        type,
                        x: candidate.x,
                        y: candidate.y,
                        angle: candidate.angle,
                        segmentIndex: null,
                        respawnMs: defaultRespawnMs(type)
                    });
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

    place('oilTank', 1, () => ({ ...randomPoint(OIL_TANK_RADIUS), angle: 0 }));
    place('barrel', 16, () => ({ ...randomPoint(BARREL_RADIUS), angle: 0 }));
    place('box', 75, () => ({ ...randomPoint(BOX_SIZE / 2), angle: Math.floor(rng() * 4) * (Math.PI / 2) }));
    place('thinWall', 1, () => ({
        ...randomPoint(140),
        angle: rng() < 0.5 ? 0 : Math.PI / 2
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

export { DEFAULT_VIEW_RADIUS };

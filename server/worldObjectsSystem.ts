import Matter from 'matter-js';

import {
    BARREL_HP,
    BARREL_MASS,
    BARREL_RADIUS,
    BARREL_RESPAWN_MIN_PLAYER_DIST,
    BOSS_ID,
    BOSS_RADIUS,
    BUNKER_SIZE,
    BOX_HP,
    BOX_MASS,
    BOX_SIZE,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    OIL_TANK_HP,
    OIL_TANK_MASS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    THIN_WALL_HP,
    THIN_WALL_SEGMENT_SIZE,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    ZOMBIE_RADIUS
} from '../shared/constants.ts';
import {
    borderWallShapes,
    colliderFromRecord,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    resolveCircle
} from '../shared/geometry.ts';
import type { ColliderShape } from '../shared/geometry.ts';

import { defaultRespawnMs, generateMap, isSpawnUnseenByPlayers } from './mapGen.ts';
import type { PhysicalObjectType, SpawnTemplate } from './mapGen.ts';
import type { SimulationContext } from './worldContext.ts';
import type { WorldObject } from './worldTypes.ts';

const EPS_MS = 1e-4;

export class WorldObjectsSystem {
    private readonly ctx: SimulationContext;
    readonly worldObjects = new Map<string, WorldObject>();
    readonly spawnTemplates: SpawnTemplate[] = [];
    readonly respawning = new Map<string, { template: SpawnTemplate; respawnAtMs: number }>();
    nextObjectSeq = 0;
    readonly staticBorderShapes: ColliderShape[];

    constructor(ctx: SimulationContext, mapSeed: number) {
        this.ctx = ctx;
        this.staticBorderShapes = borderWallShapes(ctx.worldSize);
        this.loadInitialMap(mapSeed);
    }

    private loadInitialMap(mapSeed: number): void {
        const generated = generateMap(mapSeed, this.ctx.worldSize);
        this.nextObjectSeq = generated.nextObjectSeq;
        for (const template of generated.templates) {
            this.spawnTemplates.push(template);
            this.createObjectBody(template);
        }
    }

    private createObjectBody(template: SpawnTemplate): WorldObject {
        const common: Matter.IChamferableBodyDefinition = { angle: template.angle };
        let body: Matter.Body;
        let health: number;
        if (template.type === 'box') {
            body = Matter.Bodies.rectangle(template.x, template.y, BOX_SIZE, BOX_SIZE, {
                ...common,
                mass: BOX_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                restitution: 0.1,
                label: template.id
            });
            health = BOX_HP;
        } else if (template.type === 'barrel') {
            body = Matter.Bodies.circle(template.x, template.y, BARREL_RADIUS, {
                ...common,
                mass: BARREL_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                restitution: 0.2,
                label: template.id
            });
            health = BARREL_HP;
        } else if (template.type === 'oilTank') {
            body = Matter.Bodies.circle(template.x, template.y, OIL_TANK_RADIUS, {
                ...common,
                mass: OIL_TANK_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                label: template.id
            });
            health = OIL_TANK_HP;
        } else if (template.type === 'bunker') {
            body = Matter.Bodies.rectangle(template.x, template.y, BUNKER_SIZE, BUNKER_SIZE, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else if (template.type === 'weaponBench') {
            body = Matter.Bodies.rectangle(template.x, template.y, WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else if (template.type === 'grenadeBox') {
            body = Matter.Bodies.rectangle(template.x, template.y, GRENADE_BOX_WIDTH, GRENADE_BOX_HEIGHT, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else {
            body = Matter.Bodies.rectangle(template.x, template.y, THIN_WALL_SEGMENT_SIZE, THIN_WALL_SEGMENT_SIZE, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = THIN_WALL_HP;
        }
        Matter.Composite.add(this.ctx.engine.world, body);
        const record: WorldObject = {
            id: template.id,
            type: template.type,
            body,
            health,
            template: { ...template },
            inWorld: true,
            fireBurnMs: 0,
            grenadeBoxReadyAtMs: 0
        };
        this.worldObjects.set(record.id, record);
        return record;
    }

    spawnObject(
        type: PhysicalObjectType,
        x: number,
        y: number,
        angle = 0,
        segmentIndex: number | null = null,
        respawnMs = defaultRespawnMs(type)
    ): WorldObject {
        this.nextObjectSeq += 1;
        const template: SpawnTemplate = {
            id: `${type}-${this.nextObjectSeq}`,
            type,
            x,
            y,
            angle,
            segmentIndex,
            respawnMs
        };
        this.spawnTemplates.push(template);
        return this.createObjectBody(template);
    }

    spawnObjectFromTemplate(template: SpawnTemplate): WorldObject {
        if (!this.spawnTemplates.some((t) => t.id === template.id)) {
            this.spawnTemplates.push({ ...template });
        }
        this.respawning.delete(template.id);
        return this.createObjectBody(template);
    }

    removeWorldObjectNow(objOrId: WorldObject | string): void {
        const obj = typeof objOrId === 'string' ? this.worldObjects.get(objOrId) : objOrId;
        if (!obj) return;
        if (obj.inWorld) {
            Matter.Composite.remove(this.ctx.engine.world, obj.body);
            obj.inWorld = false;
        }
        this.worldObjects.delete(obj.id);
    }

    destroyObjectWithRespawn(obj: WorldObject, nowMs: number): void {
        this.removeWorldObjectNow(obj);
        if (obj.template.respawnMs > 0) {
            this.respawning.set(obj.template.id, {
                template: obj.template,
                respawnAtMs: nowMs + obj.template.respawnMs
            });
        }
    }

    physicalColliderShapes(): ColliderShape[] {
        const shapes: ColliderShape[] = [...this.staticBorderShapes];
        for (const obj of this.worldObjects.values()) {
            const shape = colliderFromRecord({
                id: obj.id,
                type: obj.type,
                x: obj.body.position.x,
                y: obj.body.position.y,
                angle: obj.body.angle
            });
            if (shape) shapes.push(shape);
        }
        return shapes;
    }

    nonPlayerObstacleShapes(): ColliderShape[] {
        return this.physicalColliderShapes();
    }

    nonPlayerShapesAround(cx: number, cy: number, radius: number): ColliderShape[] {
        const out: ColliderShape[] = [];
        for (const shape of this.physicalColliderShapes()) {
            const reach = shape.kind === 'box' ? Math.hypot(shape.halfW, shape.halfH) : shape.r;
            if (Math.hypot(shape.x - cx, shape.y - cy) <= radius + reach) out.push(shape);
        }
        return out;
    }

    // Perimeter bodies are not in Matter: return dynamic objects inside borderWallShapes and cancel velocity into the wall.
    constrainObjectsToArena(): void {
        for (const obj of this.worldObjects.values()) {
            if (obj.body.isStatic) continue;
            const px0 = obj.body.position.x;
            const py0 = obj.body.position.y;
            let px = px0;
            let py = py0;
            let vx = obj.body.velocity.x;
            let vy = obj.body.velocity.y;
            if (obj.type === 'box') {
                const boxShape = makeBoxShape(obj.id, px, py, BOX_SIZE / 2, BOX_SIZE / 2, obj.body.angle);
                for (let pass = 0; pass < 4; pass++) {
                    for (const wall of this.staticBorderShapes) {
                        boxShape.x = px;
                        boxShape.y = py;
                        const push = pushBoxOutOfWall(boxShape, wall);
                        if (!push) continue;
                        const len = Math.hypot(push.x, push.y);
                        if (len <= 0) continue;
                        const nx = push.x / len;
                        const ny = push.y / len;
                        px += push.x;
                        py += push.y;
                        const vn = vx * nx + vy * ny;
                        if (vn < 0) {
                            vx -= vn * nx;
                            vy -= vn * ny;
                        }
                    }
                }
            } else if (obj.type === 'barrel' || obj.type === 'oilTank') {
                const radius = obj.type === 'barrel' ? BARREL_RADIUS : OIL_TANK_RADIUS;
                const res = resolveCircle(px, py, radius, [], this.ctx.worldSize);
                px = res.x;
                py = res.y;
                const dx = px - px0;
                const dy = py - py0;
                const d = Math.hypot(dx, dy);
                if (d > 1e-7) {
                    const nx = dx / d;
                    const ny = dy / d;
                    const vn = vx * nx + vy * ny;
                    if (vn < 0) {
                        vx -= vn * nx;
                        vy -= vn * ny;
                    }
                }
            }
            if (px !== px0 || py !== py0) {
                Matter.Body.setPosition(obj.body, { x: px, y: py });
                Matter.Body.setVelocity(obj.body, { x: vx, y: vy });
            }
        }
    }

    processRespawns(nowMs: number): void {
        if (this.respawning.size === 0) return;
        const activeShapes = this.physicalColliderShapes();
        const playerShapes = [...this.ctx.playerLife.players.values()]
            .filter((p) => p.connected && !p.isDead && p.inWorld)
            .map((p) => makeCircleShape(`player:${p.id}`, p.body.position.x, p.body.position.y, PLAYER_RADIUS));
        const allShapes = [...activeShapes, ...playerShapes];
        if (this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld) {
            allShapes.push(
                makeCircleShape(
                    BOSS_ID,
                    this.ctx.bosses.boss.body.position.x,
                    this.ctx.bosses.boss.body.position.y,
                    BOSS_RADIUS
                )
            );
        }
        for (const z of this.ctx.hordes.zombies) {
            if (z.inWorld) {
                allShapes.push(makeCircleShape(z.id, z.body.position.x, z.body.position.y, ZOMBIE_RADIUS));
            }
        }

        const viewers = this.ctx.playerLife.collectSpawnViewers(undefined, true);
        for (const [templateId, entry] of Array.from(this.respawning.entries())) {
            if (nowMs + EPS_MS < entry.respawnAtMs) continue;
            const tooCloseToPlayer =
                entry.template.type === 'barrel' &&
                playerShapes.some(
                    (p) => Math.hypot(p.x - entry.template.x, p.y - entry.template.y) < BARREL_RESPAWN_MIN_PLAYER_DIST
                );
            // Destructible objects (barrels, tanks, walls and future objects with respawnMs > 0) must wait until unseen:
            // no connected viewer (including dead players at the corpse screen) sees the object's center or footprint plus margin.
            const preview = colliderFromRecord(entry.template);
            const footprintR = preview
                ? preview.kind === 'circle'
                    ? preview.r
                    : Math.hypot(preview.halfW, preview.halfH)
                : 0;
            const unseen = isSpawnUnseenByPlayers(
                viewers,
                entry.template.x,
                entry.template.y,
                footprintR,
                this.ctx.worldSize
            );
            const occupied = tooCloseToPlayer || !unseen || this.spotOccupied(entry.template, allShapes);
            if (!occupied) {
                this.respawning.delete(templateId);
                if (!this.worldObjects.has(entry.template.id)) {
                    this.createObjectBody(entry.template);
                }
            } else {
                entry.respawnAtMs = nowMs + 1000;
            }
        }
    }

    private spotOccupied(template: SpawnTemplate, shapes: readonly ColliderShape[]): boolean {
        const preview = colliderFromRecord(template);
        if (!preview) return false;
        for (const shape of shapes) {
            if (shape.id.startsWith('border')) continue;
            // gap = 0 (no gap): adjacent thinWall segments touch at 32 px spacing, and touching is not an obstacle;
            // otherwise a segment delayed by visibility would be permanently blocked by an already spawned neighbor.
            if (collidersOverlap(preview, shape, 0)) return true;
        }
        return false;
    }
}

function pushBoxOutOfWall(box: ColliderShape, wall: ColliderShape): { x: number; y: number } | null {
    if (wall.kind !== 'box') return null;
    const dx = box.x - wall.x;
    const dy = box.y - wall.y;
    // Conservative AABB without trigonometry (halfW+halfH ≥ any projection of a rotated box): reject walls far from the box.
    const reach = box.halfW + box.halfH + wall.halfW + wall.halfH;
    if (Math.abs(dx) > reach || Math.abs(dy) > reach) return null;

    const bc = Math.cos(box.angle);
    const bs = Math.sin(box.angle);
    const wc = Math.cos(wall.angle);
    const ws = Math.sin(wall.angle);
    let minOverlap = Infinity;
    let nx = 0;
    let ny = 0;
    // Four SAT axes without allocating tuple arrays per check (same ux/uy values and overlap formula).
    for (let axis = 0; axis < 4; axis++) {
        let ux: number;
        let uy: number;
        if (axis === 0) {
            ux = bc;
            uy = bs;
        } else if (axis === 1) {
            ux = -bs;
            uy = bc;
        } else if (axis === 2) {
            ux = wc;
            uy = ws;
        } else {
            ux = -ws;
            uy = wc;
        }
        const rb = box.halfW * Math.abs(bc * ux + bs * uy) + box.halfH * Math.abs(-bs * ux + bc * uy);
        const rw = wall.halfW * Math.abs(wc * ux + ws * uy) + wall.halfH * Math.abs(-ws * ux + wc * uy);
        const dist = dx * ux + dy * uy;
        const overlap = rb + rw - Math.abs(dist);
        if (overlap <= 0) return null;
        if (overlap < minOverlap) {
            minOverlap = overlap;
            const sgn = dist >= 0 ? 1 : -1;
            nx = ux * sgn;
            ny = uy * sgn;
        }
    }
    const len = minOverlap + 0.05;
    return { x: nx * len, y: ny * len };
}

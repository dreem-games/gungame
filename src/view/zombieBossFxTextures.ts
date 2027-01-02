// CanvasTextures for zombie boss and ground fire, glow and smoke, baked once.
// Color is baked into pixels with gradients; no setTint, identical behavior in WebGL and Phaser.CANVAS.

export interface ZombieBossCanvasLike {
    context: CanvasRenderingContext2D;
    refresh(): unknown;
}

export interface ZombieBossTextureManagerLike {
    exists(key: string): boolean;
    createCanvas(key: string, width: number, height: number): ZombieBossCanvasLike | null;
}

export const ZB_FLAME_TEXTURE = 'zb-flame';
export const ZB_GLOW_TEXTURE = 'zb-glow';
export const ZB_EYE_GLOW_TEXTURE = 'zb-eye-glow';
export const ZB_SMOKE_TEXTURE = 'zb-smoke';

export const ZB_FLAME_TEXTURE_SIZE = 128;
export const ZB_GLOW_TEXTURE_SIZE = 128;
export const ZB_EYE_GLOW_TEXTURE_SIZE = 96;
export const ZB_SMOKE_TEXTURE_SIZE = 96;

export const FLAME_ORIGIN_X = 0.5;
export const FLAME_ORIGIN_Y = 0.88;

export function ensureZombieBossFxTextures(textures: ZombieBossTextureManagerLike): void {
    if (!textures.exists(ZB_FLAME_TEXTURE)) {
        const t = textures.createCanvas(ZB_FLAME_TEXTURE, ZB_FLAME_TEXTURE_SIZE, ZB_FLAME_TEXTURE_SIZE);
        if (t) {
            const ctx = t.context;
            // Outer flame contour: tip toward -Y at the top, base near y≈122 (origin 0.88 → 112.6 near the base).
            ctx.beginPath();
            ctx.moveTo(64, 5);
            ctx.bezierCurveTo(84, 34, 110, 64, 106, 92);
            ctx.bezierCurveTo(102, 116, 84, 123, 64, 123);
            ctx.bezierCurveTo(44, 123, 26, 116, 22, 92);
            ctx.bezierCurveTo(18, 64, 44, 34, 64, 5);
            ctx.closePath();
            const outer = ctx.createRadialGradient(64, 94, 4, 64, 88, 74);
            outer.addColorStop(0, 'rgba(255, 214, 90, 0.98)');
            outer.addColorStop(0.32, 'rgba(255, 138, 30, 0.92)');
            outer.addColorStop(0.72, 'rgba(225, 62, 12, 0.62)');
            outer.addColorStop(1, 'rgba(200, 40, 10, 0)');
            ctx.fillStyle = outer;
            ctx.fill();

            // Light pale-yellow core at the base of the flame.
            ctx.beginPath();
            ctx.moveTo(64, 42);
            ctx.bezierCurveTo(78, 62, 90, 80, 88, 98);
            ctx.bezierCurveTo(86, 113, 76, 118, 64, 118);
            ctx.bezierCurveTo(52, 118, 42, 113, 40, 98);
            ctx.bezierCurveTo(38, 80, 50, 62, 64, 42);
            ctx.closePath();
            const core = ctx.createRadialGradient(64, 100, 2, 64, 96, 48);
            core.addColorStop(0, 'rgba(255, 246, 192, 1)');
            core.addColorStop(0.55, 'rgba(255, 214, 92, 0.85)');
            core.addColorStop(1, 'rgba(255, 138, 30, 0)');
            ctx.fillStyle = core;
            ctx.fill();
            t.refresh();
        }
    }

    if (!textures.exists(ZB_GLOW_TEXTURE)) {
        const t = textures.createCanvas(ZB_GLOW_TEXTURE, ZB_GLOW_TEXTURE_SIZE, ZB_GLOW_TEXTURE_SIZE);
        if (t) {
            const ctx = t.context;
            const glow = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
            glow.addColorStop(0, 'rgba(255, 130, 30, 0.75)');
            glow.addColorStop(0.45, 'rgba(255, 80, 10, 0.25)');
            glow.addColorStop(1, 'rgba(255, 60, 10, 0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, ZB_GLOW_TEXTURE_SIZE, ZB_GLOW_TEXTURE_SIZE);
            t.refresh();
        }
    }

    if (!textures.exists(ZB_EYE_GLOW_TEXTURE)) {
        const t = textures.createCanvas(ZB_EYE_GLOW_TEXTURE, ZB_EYE_GLOW_TEXTURE_SIZE, ZB_EYE_GLOW_TEXTURE_SIZE);
        if (t) {
            const ctx = t.context;
            const glow = ctx.createRadialGradient(48, 48, 1, 48, 48, 48);
            glow.addColorStop(0, 'rgba(255, 45, 30, 0.95)');
            glow.addColorStop(0.4, 'rgba(220, 20, 10, 0.35)');
            glow.addColorStop(1, 'rgba(200, 10, 5, 0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, ZB_EYE_GLOW_TEXTURE_SIZE, ZB_EYE_GLOW_TEXTURE_SIZE);
            t.refresh();
        }
    }

    if (!textures.exists(ZB_SMOKE_TEXTURE)) {
        const t = textures.createCanvas(ZB_SMOKE_TEXTURE, ZB_SMOKE_TEXTURE_SIZE, ZB_SMOKE_TEXTURE_SIZE);
        if (t) {
            const ctx = t.context;
            // 3 soft overlapping puffs of dark smoke (normal blend: smoke darkens the background rather than glowing).
            const blobs: ReadonlyArray<readonly [number, number, number]> = [
                [42, 44, 36],
                [58, 48, 34],
                [48, 60, 32]
            ];
            for (const [x, y, r] of blobs) {
                const smoke = ctx.createRadialGradient(x, y, 2, x, y, r);
                smoke.addColorStop(0, 'rgba(32, 34, 38, 0.55)');
                smoke.addColorStop(0.55, 'rgba(32, 34, 38, 0.32)');
                smoke.addColorStop(1, 'rgba(32, 34, 38, 0)');
                ctx.fillStyle = smoke;
                ctx.fillRect(0, 0, ZB_SMOKE_TEXTURE_SIZE, ZB_SMOKE_TEXTURE_SIZE);
            }
            t.refresh();
        }
    }
}

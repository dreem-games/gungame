import type { ObjectState } from '../../shared/protocol.ts';
import type { WeaponId } from '../../shared/weapons.ts';

export interface UpgradedBulletCanvas {
    context: CanvasRenderingContext2D;
    refresh(): unknown;
}

export interface TextureManagerLike {
    exists(key: string): boolean;
    createCanvas(key: string, width: number, height: number): UpgradedBulletCanvas | null;
}

export function upgradedBulletTextureKey(
    state: Pick<ObjectState, 'type'> & { upgraded?: boolean; weaponId?: WeaponId }
): string | null {
    if (state.type !== 'projectile' || state.upgraded !== true) return null;
    if (state.weaponId === 'rifle') return 'bullet-up-rifle';
    if (state.weaponId === 'assaultRifle') return 'bullet-up-smg';
    return null;
}

// Энергетические пули с повышенным уроном (+X — направление полёта, яркая голова справа): цвет запечён в пикселях CanvasTexture без setTint.
export function ensureUpgradedBulletTextures(textures: TextureManagerLike): void {
    if (!textures.exists('bullet-up-rifle')) {
        const t = textures.createCanvas('bullet-up-rifle', 72, 18);
        if (t) {
            const ctx = t.context;
            const halo = ctx.createRadialGradient(38, 9, 2, 38, 9, 28);
            halo.addColorStop(0, 'rgba(40,170,255,0.42)');
            halo.addColorStop(0.6, 'rgba(40,170,255,0.18)');
            halo.addColorStop(1, 'rgba(40,170,255,0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, 72, 18);

            ctx.beginPath();
            ctx.ellipse(38, 9, 25, 4, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(70,220,255,0.95)';
            ctx.fill();

            ctx.beginPath();
            ctx.ellipse(48, 9, 14, 2, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(245,255,255,1)';
            ctx.fill();
            t.refresh();
        }
    }
    if (!textures.exists('bullet-up-smg')) {
        const t = textures.createCanvas('bullet-up-smg', 48, 14);
        if (t) {
            const ctx = t.context;
            const halo = ctx.createRadialGradient(26, 7, 1.5, 26, 7, 20);
            halo.addColorStop(0, 'rgba(40,170,255,0.38)');
            halo.addColorStop(0.6, 'rgba(40,170,255,0.16)');
            halo.addColorStop(1, 'rgba(40,170,255,0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, 48, 14);

            ctx.beginPath();
            ctx.ellipse(24, 7, 14, 3, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(60,205,255,0.95)';
            ctx.fill();

            ctx.beginPath();
            ctx.ellipse(29, 7, 8, 1.75, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,1)';
            ctx.fill();
            t.refresh();
        }
    }
}

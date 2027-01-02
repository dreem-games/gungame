import { WEAPON_IDS, WEAPONS, type WeaponId } from '../../shared/weapons.ts';

const GUNS_ATLAS_KEY = 'guns';

const UPGRADED_HUD_ICON_TEXTURE_KEYS: Record<WeaponId, string> = {
    rifle: 'gun-up-rifle',
    assaultRifle: 'gun-up-smg',
    shotgun: 'gun-up-shotgun'
};

export interface GunIconCanvasLike {
    context: CanvasRenderingContext2D;
    refresh(): unknown;
}

export interface GunIconTextureManagerLike {
    exists(key: string): boolean;
    createCanvas(key: string, width: number, height: number): GunIconCanvasLike | null;
    getFrame(
        textureKey: string,
        frameName: string
    ): { cutX: number; cutY: number; cutWidth: number; cutHeight: number } | null;
    get(textureKey: string): { getSourceImage(): unknown } | null;
}

export function hudWeaponIconTextureKey(weaponId: WeaponId, upgraded: boolean): string {
    return upgraded ? UPGRADED_HUD_ICON_TEXTURE_KEYS[weaponId] : GUNS_ATLAS_KEY;
}

// Coordinates as fractions of the frame: elements stay on the metal body/barrel of the 512px guns render, without setTint.
function drawEnergyBand(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
    ctx.fillStyle = 'rgba(6, 70, 105, 0.95)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, 'rgba(120, 240, 255, 1)');
    g.addColorStop(0.45, 'rgba(38, 205, 255, 1)');
    g.addColorStop(1, 'rgba(16, 120, 205, 1)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(235, 255, 255, 0.9)';
    ctx.fillRect(x, y + 1.5, w, Math.max(1.5, h * 0.14));
}

function drawEnergyRail(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
    ctx.fillStyle = 'rgba(12, 110, 170, 0.95)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = 'rgba(55, 218, 255, 1)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(240, 255, 255, 0.95)';
    ctx.fillRect(x + 1, y + h * 0.2, Math.max(1, w - 2), Math.max(1.5, h * 0.6));
}

function drawUpgradedIconAccents(ctx: CanvasRenderingContext2D, weaponId: WeaponId, w: number, h: number): void {
    if (weaponId === 'rifle') {
        drawEnergyRail(ctx, w * 0.67, h * 0.595, w * 0.25, h * 0.022);
        for (const fx of [0.71, 0.775, 0.84]) drawEnergyBand(ctx, w * fx, h * 0.57, w * 0.022, h * 0.098);
        for (const fx of [0.42, 0.485]) drawEnergyBand(ctx, w * fx, h * 0.62, w * 0.045, h * 0.06);
        return;
    }
    if (weaponId === 'assaultRifle') {
        drawEnergyRail(ctx, w * 0.66, h * 0.415, w * 0.24, h * 0.02);
        for (const fx of [0.67, 0.74, 0.81]) drawEnergyBand(ctx, w * fx, h * 0.34, w * 0.024, h * 0.17);
        for (const fx of [0.34, 0.41, 0.48]) drawEnergyBand(ctx, w * fx, h * 0.4, w * 0.055, h * 0.06);
        return;
    }
    drawEnergyRail(ctx, w * 0.56, h * 0.605, w * 0.3, h * 0.024);
    for (const fx of [0.61, 0.69, 0.77]) drawEnergyBand(ctx, w * fx, h * 0.58, w * 0.026, h * 0.17);
    for (const fx of [0.4, 0.465]) drawEnergyBand(ctx, w * fx, h * 0.62, w * 0.045, h * 0.055);
}

// Three highly detailed 512px frames do not fit on a 1024×1024 page within the 128 KiB guns.webp limit,
// so icons are baked at runtime from the preloaded guns atlas (without changing atlas JSON or budgets).
export function ensureUpgradedHudIcons(textures: GunIconTextureManagerLike): void {
    for (const id of WEAPON_IDS) {
        const key = UPGRADED_HUD_ICON_TEXTURE_KEYS[id];
        if (textures.exists(key)) continue;
        const frame = textures.getFrame(GUNS_ATLAS_KEY, WEAPONS[id].iconFrame);
        if (!frame || frame.cutWidth <= 0 || frame.cutHeight <= 0) continue;
        const atlas = textures.get(GUNS_ATLAS_KEY);
        if (!atlas) continue;
        const canvas = textures.createCanvas(key, frame.cutWidth, frame.cutHeight);
        if (!canvas) continue;
        const ctx = canvas.context;
        ctx.drawImage(
            atlas.getSourceImage() as CanvasImageSource,
            frame.cutX,
            frame.cutY,
            frame.cutWidth,
            frame.cutHeight,
            0,
            0,
            frame.cutWidth,
            frame.cutHeight
        );
        drawUpgradedIconAccents(ctx, id, frame.cutWidth, frame.cutHeight);
        canvas.refresh();
    }
}

import type Phaser from 'phaser';

import { WEAPON_BENCH_HEIGHT, WEAPON_BENCH_UPGRADE_MS, WEAPON_BENCH_WIDTH } from '../../shared/constants.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { WEAPONS, type WeaponId } from '../../shared/weapons.ts';

import { DEPTHS } from './depths.ts';
import {
    ARC_TEXTURE_A,
    ARC_TEXTURE_B,
    CYAN_GLOW_TEXTURE,
    benchChargingWindow,
    benchReadyWindow,
    ensureElectricTextures
} from './electricFx.ts';
import type { ElectricCanvasLike, ViewRectLike } from './electricFx.ts';
import { ensureUpgradedHudIcons, hudWeaponIconTextureKey } from './gunIconUpTexture.ts';
import { computeIconScale } from './iconLayout.ts';

export interface BenchGlowTextureManagerLike {
    exists(key: string): boolean;
    createCanvas(key: string, width: number, height: number): ElectricCanvasLike | null;
    getFrame?(key: string, frame: string): { cutX: number; cutY: number; cutWidth: number; cutHeight: number } | null;
    get?(key: string): { getSourceImage(): unknown } | undefined;
}

export const BENCH_BLUE_GLOW_KEY = 'fx-bench-blue-glow';

const STATION_FRAME_W = 352;
const STATION_FRAME_H = 220;
const ITEM_TARGET_W = 120;
const ITEM_TARGET_H = 72;
const PROGRESS_W = 120;
const PROGRESS_H = 8;
const BENCH_CULL_MARGIN = 200;
const ARC_SIZE_CHARGING = 115;
const ARC_SIZE_READY = 120;
const COIL_OFFSET_X = WEAPON_BENCH_WIDTH * 0.28;

// Центры синих зон кадра upgrade_station (352×220): катушки, нижние баллоны, центральная камера и верхние экраны.
const BLUE_CLUSTER_HALOS: ReadonlyArray<readonly [number, number, number]> = [
    [168, 103, 112],
    [28, 73, 44],
    [323, 72, 44],
    [27, 152, 42],
    [324, 158, 42],
    [175, 29, 34],
    [129, 27, 26]
];

export function isBenchBluePixel(r: number, g: number, b: number, alpha: number): boolean {
    return alpha > 40 && b > r * 1.25 && b >= g;
}

// Боковой вид ствола на лотке (как в HUD): базовый — кадр атласа guns, улучшенный — кэшированная CanvasTexture gun-up-*.
export function benchTrayItemFrame(weaponId: WeaponId, upgraded: boolean): { texture: string; frame?: string } {
    const texture = hudWeaponIconTextureKey(weaponId, upgraded);
    return upgraded ? { texture } : { texture, frame: WEAPONS[weaponId].iconFrame };
}

// Плавное синусоидальное дыхание свечения синих элементов: idle/готов медленнее и шире, в работе ярче и живее.
export function benchGlowAlpha(charging: boolean, nowMs: number): number {
    if (charging) {
        return 0.825 + 0.175 * Math.sin((nowMs * Math.PI * 2) / 1400);
    }
    return 0.65 + 0.3 * Math.sin((nowMs * Math.PI * 2) / 2800);
}

// Запечённая текстура только синих элементов станка + мягкое гало вокруг кластеров: цвет в пикселях, без тинта.
export function ensureBenchBlueGlowTexture(textures: BenchGlowTextureManagerLike): void {
    if (textures.exists(BENCH_BLUE_GLOW_KEY)) return;
    const t = textures.createCanvas(BENCH_BLUE_GLOW_KEY, STATION_FRAME_W, STATION_FRAME_H);
    if (!t) return;
    const ctx = t.context;

    // Мягкие радиальные градиенты вокруг синих кластеров — не зависят от поддержки ctx.filter.
    for (const [hx, hy, hr] of BLUE_CLUSTER_HALOS) {
        const halo = ctx.createRadialGradient(hx, hy, 2, hx, hy, hr);
        halo.addColorStop(0, 'rgba(95, 228, 255, 0.42)');
        halo.addColorStop(0.5, 'rgba(50, 178, 255, 0.2)');
        halo.addColorStop(1, 'rgba(30, 120, 255, 0)');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, STATION_FRAME_W, STATION_FRAME_H);
    }

    // Точные синие пиксели кадра upgrade_station из атласа level1 поверх гало (в браузере один раз при запечке).
    try {
        const frame = textures.getFrame?.('level1', 'upgrade_station');
        const tex = textures.get?.('level1');
        const src = tex?.getSourceImage() as CanvasImageSource | undefined;
        if (frame && src && typeof document !== 'undefined') {
            const scratch = document.createElement('canvas');
            scratch.width = STATION_FRAME_W;
            scratch.height = STATION_FRAME_H;
            const sctx = scratch.getContext('2d');
            if (sctx) {
                sctx.drawImage(
                    src,
                    frame.cutX,
                    frame.cutY,
                    frame.cutWidth,
                    frame.cutHeight,
                    0,
                    0,
                    STATION_FRAME_W,
                    STATION_FRAME_H
                );
                const data = sctx.getImageData(0, 0, STATION_FRAME_W, STATION_FRAME_H);
                const px = data.data;
                for (let i = 0; i < px.length; i += 4) {
                    if (isBenchBluePixel(px[i], px[i + 1], px[i + 2], px[i + 3])) {
                        const b = px[i + 2];
                        px[i] = Math.round(b * 0.42);
                        px[i + 1] = Math.min(255, Math.round(b * 0.93));
                        px[i + 2] = 255;
                        px[i + 3] = Math.min(255, Math.max(190, px[i + 3]));
                    } else {
                        px[i] = 0;
                        px[i + 1] = 0;
                        px[i + 2] = 0;
                        px[i + 3] = 0;
                    }
                }
                sctx.putImageData(data, 0, 0);
                ctx.drawImage(scratch, 0, 0);
            }
        }
    } catch {
        // Если чтение пикселей недоступно, остаются мягкие градиенты кластеров — игра не прерывается.
    }

    t.refresh();
}

interface BenchEntry {
    glow: Phaser.GameObjects.Image;
    item: Phaser.GameObjects.Image;
    progressBg: Phaser.GameObjects.Rectangle;
    progressFill: Phaser.GameObjects.Rectangle;
    halo: Phaser.GameObjects.Image;
    arcA: Phaser.GameObjects.Image;
    arcB: Phaser.GameObjects.Image;
}

function destroyEntry(entry: BenchEntry): void {
    entry.glow.destroy();
    entry.item.destroy();
    entry.progressBg.destroy();
    entry.progressFill.destroy();
    entry.halo.destroy();
    entry.arcA.destroy();
    entry.arcB.destroy();
}

function inExpandedView(view: ViewRectLike, x: number, y: number, margin: number): boolean {
    return (
        x >= view.x - margin &&
        x <= view.x + view.width + margin &&
        y >= view.y - margin &&
        y <= view.y + view.height + margin
    );
}

function clamp01(v: number): number {
    return Math.max(0, Math.min(1, v));
}

function setObjVisible<T extends { setVisible(v: boolean): T; setActive(v: boolean): T }>(
    obj: T,
    visible: boolean
): void {
    obj.setVisible(visible).setActive(visible);
}

export class WeaponBenchOverlay {
    private readonly scene: Phaser.Scene;
    private readonly entries = new Map<string, BenchEntry>();
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        ensureElectricTextures(scene.textures);
        ensureBenchBlueGlowTexture(scene.textures);
        ensureUpgradedHudIcons(scene.textures);
    }

    get trackedBenches(): number {
        return this.entries.size;
    }

    private createEntry(state: ObjectState): BenchEntry {
        const tag = <T extends { setData(k: string, v: unknown): T }>(obj: T): T => obj.setData('benchId', state.id);
        const glow = tag(
            this.scene.add
                .image(state.x, state.y, BENCH_BLUE_GLOW_KEY)
                .setOrigin(0.5, 0.5)
                .setDisplaySize(WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT)
                .setBlendMode('ADD')
                .setDepth(DEPTHS.benchGlow)
                .setName('benchBlueGlow')
        );
        const initial = benchTrayItemFrame('rifle', false);
        const item = tag(
            this.scene.add
                .image(state.x, state.y, initial.texture, initial.frame)
                .setOrigin(0.5, 0.5)
                .setRotation(0)
                .setDepth(DEPTHS.crateItem)
                .setName('benchTrayItem')
        );
        item.setScale(computeIconScale(item.frame.realWidth, item.frame.realHeight, ITEM_TARGET_W, ITEM_TARGET_H));

        const progressBg = tag(
            this.scene.add
                .rectangle(state.x, state.y, PROGRESS_W, PROGRESS_H, 0x0b0e12, 0.85)
                .setOrigin(0.5, 0.5)
                .setDepth(DEPTHS.crateProgress)
                .setName('benchProgressBg')
        );
        const progressFill = tag(
            this.scene.add
                .rectangle(state.x, state.y, PROGRESS_W, PROGRESS_H, 0x5ee8ff, 1)
                .setOrigin(0, 0.5)
                .setDepth(DEPTHS.crateProgress)
                .setName('benchProgressFill')
        );
        const halo = tag(
            this.scene.add
                .image(state.x, state.y, CYAN_GLOW_TEXTURE)
                .setOrigin(0.5, 0.5)
                .setBlendMode('ADD')
                .setDepth(DEPTHS.fxGlow)
                .setName('benchHalo')
        );
        const makeArc = (key: string): Phaser.GameObjects.Image =>
            tag(
                this.scene.add
                    .image(state.x, state.y, key)
                    .setOrigin(0.5, 0.5)
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.fxHitSpark)
                    .setName('benchArc')
            );
        return {
            glow,
            item,
            progressBg,
            progressFill,
            halo,
            arcA: makeArc(ARC_TEXTURE_A),
            arcB: makeArc(ARC_TEXTURE_B)
        };
    }

    private hideWorkLayers(entry: BenchEntry): void {
        setObjVisible(entry.item, false);
        setObjVisible(entry.progressBg, false);
        setObjVisible(entry.progressFill, false);
        setObjVisible(entry.halo, false);
        setObjVisible(entry.arcA, false);
        setObjVisible(entry.arcB, false);
    }

    update(states: readonly ObjectState[], serverNowMs: number, nowMs: number, worldView: ViewRectLike): void {
        if (this.destroyed) return;
        const seen = new Set<string>();

        for (const state of states) {
            if (state.type !== 'weaponBench') continue;
            seen.add(state.id);
            let entry = this.entries.get(state.id);
            if (!entry) {
                entry = this.createEntry(state);
                this.entries.set(state.id, entry);
            }

            const cx = state.x;
            const cy = state.y;
            const inView = inExpandedView(worldView, cx, cy, BENCH_CULL_MARGIN);
            const upgrade = state.upgrade;
            const charging = Boolean(upgrade && upgrade.upgraded === false);

            // Свечение синих элементов: 1:1 поверх корпуса, меняется только alpha по плавной синусоиде.
            entry.glow
                .setPosition(cx, cy)
                .setRotation(state.rotation)
                .setAlpha(benchGlowAlpha(charging, nowMs))
                .setVisible(inView)
                .setActive(inView);

            if (!upgrade) {
                this.hideWorkLayers(entry);
                continue;
            }

            const upgraded = upgrade.upgraded === true;
            const next = benchTrayItemFrame(upgrade.weaponId, upgraded);
            if (entry.item.texture.key !== next.texture || entry.item.frame.name !== (next.frame ?? '__BASE')) {
                entry.item.setTexture(next.texture, next.frame);
            }
            entry.item.setScale(
                computeIconScale(entry.item.frame.realWidth, entry.item.frame.realHeight, ITEM_TARGET_W, ITEM_TARGET_H)
            );
            entry.item.setPosition(cx, cy).setRotation(0).setVisible(inView).setActive(inView);

            if (charging) {
                const readyAt = upgrade.readyAtMs;
                const ratio =
                    typeof readyAt === 'number' && Number.isFinite(readyAt)
                        ? clamp01(1 - (readyAt - serverNowMs) / WEAPON_BENCH_UPGRADE_MS)
                        : null;
                const barY = cy - WEAPON_BENCH_HEIGHT / 2 - 12;
                const barVisible = inView && ratio !== null;
                entry.progressBg.setPosition(cx, barY).setScale(1, 1).setVisible(barVisible).setActive(barVisible);
                entry.progressFill
                    .setPosition(cx - PROGRESS_W / 2, barY)
                    .setVisible(barVisible)
                    .setActive(barVisible);
                if (ratio !== null) entry.progressFill.setScale(ratio, 1);

                const haloSize = WEAPON_BENCH_WIDTH * 1.05;
                entry.halo
                    .setPosition(cx, cy)
                    .setDisplaySize(haloSize, haloSize)
                    .setAlpha(0.3 + 0.04 * Math.sin(nowMs * 0.021))
                    .setVisible(inView)
                    .setActive(inView);

                const cw = benchChargingWindow(nowMs);
                const onA = inView && cw.arcA;
                const onB = inView && cw.arcB;
                entry.arcA
                    .setPosition(cx - COIL_OFFSET_X, cy)
                    .setRotation(cw.windowIndex * 1.37)
                    .setDisplaySize(ARC_SIZE_CHARGING, ARC_SIZE_CHARGING)
                    .setAlpha(0.88)
                    .setVisible(onA)
                    .setActive(onA);
                entry.arcB
                    .setPosition(cx + COIL_OFFSET_X, cy)
                    .setRotation(cw.windowIndex * 1.37 + 0.7)
                    .setDisplaySize(ARC_SIZE_CHARGING, ARC_SIZE_CHARGING)
                    .setAlpha(0.88)
                    .setVisible(onB)
                    .setActive(onB);
            } else {
                setObjVisible(entry.progressBg, false);
                setObjVisible(entry.progressFill, false);
                const haloSize = WEAPON_BENCH_WIDTH * 0.95;
                entry.halo
                    .setPosition(cx, cy)
                    .setDisplaySize(haloSize, haloSize)
                    .setAlpha(0.2 + 0.02 * Math.sin(nowMs * 0.002))
                    .setVisible(inView)
                    .setActive(inView);

                const rw = benchReadyWindow(nowMs);
                const onA = inView && rw.arc && rw.windowIndex % 2 === 0;
                const onB = inView && rw.arc && rw.windowIndex % 2 !== 0;
                entry.arcA
                    .setPosition(cx - COIL_OFFSET_X, cy)
                    .setRotation(rw.windowIndex * 1.9)
                    .setDisplaySize(ARC_SIZE_READY, ARC_SIZE_READY)
                    .setAlpha(0.85)
                    .setVisible(onA)
                    .setActive(onA);
                entry.arcB
                    .setPosition(cx + COIL_OFFSET_X, cy)
                    .setRotation(rw.windowIndex * 1.9)
                    .setDisplaySize(ARC_SIZE_READY, ARC_SIZE_READY)
                    .setAlpha(0.85)
                    .setVisible(onB)
                    .setActive(onB);
            }
        }

        for (const [id, entry] of this.entries) {
            if (!seen.has(id)) {
                destroyEntry(entry);
                this.entries.delete(id);
            }
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const entry of this.entries.values()) destroyEntry(entry);
        this.entries.clear();
    }
}

import Phaser from 'phaser';

import { SWITCH_DELAY_MS, DASH_STAMINA_COST, STAMINA_MAX } from '../../shared/constants.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import {
    onHudAction,
    onHudGrenades,
    onHudHealth,
    onHudMenu,
    onHudPlayerStatus,
    onHudProgress,
    onHudStamina,
    onHudWeapon,
    onUiOverlay,
    emitUiReady,
    type HudProgressPayload
} from '../core/events.ts';
import { LOCAL_SLOT_COLORS } from '../core/localCoop.ts';
import {
    computeLogicalViewport,
    computeRenderResolution,
    getBrowserDevicePixelRatio
} from '../core/renderResolution.ts';
import { ensureUpgradedHudIcons, hudWeaponIconTextureKey } from '../view/gunIconUpTexture.ts';
import { computeIconScale, ICON_DISPLAY_BOX } from '../view/iconLayout.ts';

const BAR_WIDTH = 160;
const ACTION_BAR_WIDTH = 220;
const FONT = { fontFamily: 'Orbitron, Arial, sans-serif', color: '#ffffff' };

function measuredHeight(obj: Phaser.GameObjects.Text, fallback: number): number {
    return Number.isFinite(obj.height) && obj.height > 0 ? obj.height : fallback;
}

type HudPanel = {
    slot: number;
    visible: boolean;
    weaponIcon: Phaser.GameObjects.Sprite;
    ammoText: Phaser.GameObjects.Text;
    healthBar: Phaser.GameObjects.Rectangle;
    staminaBar: Phaser.GameObjects.Rectangle;
    reloadBar: Phaser.GameObjects.Rectangle;
    grenadeIcon: Phaser.GameObjects.Image;
    grenadeText: Phaser.GameObjects.Text;
    statusText: Phaser.GameObjects.Text;
    positioned: Array<{ obj: { setPosition(x: number, y: number): unknown }; dx: number; dy: number }>;
    baseItems: Array<{ setVisible(v: boolean): unknown }>;
    progress: HudProgressPayload;
    progressReceivedAt: number;
};

export class UIScene extends Phaser.Scene {
    weaponIcon!: Phaser.GameObjects.Sprite;
    ammoText!: Phaser.GameObjects.Text;
    healthBar!: Phaser.GameObjects.Rectangle;
    staminaBar!: Phaser.GameObjects.Rectangle;
    reloadBar!: Phaser.GameObjects.Rectangle;
    grenadeIcon!: Phaser.GameObjects.Image;
    grenadeText!: Phaser.GameObjects.Text;
    overlayBg!: Phaser.GameObjects.Rectangle;
    overlayText!: Phaser.GameObjects.Text;
    actionText!: Phaser.GameObjects.Text;
    private actionBarBg!: Phaser.GameObjects.Rectangle;
    private actionBarFill!: Phaser.GameObjects.Rectangle;
    private pauseMenuBg!: Phaser.GameObjects.Rectangle;
    private pauseMenuTitle!: Phaser.GameObjects.Text;
    private pauseMenuBody!: Phaser.GameObjects.Text;
    private pauseMenuFooter!: Phaser.GameObjects.Text;
    private panels: Array<HudPanel | undefined> = [];
    private actionRatio: number | null = null;
    private effectiveDpr = 1;
    private readonly onScaleResize = (): void => {
        this.syncUiCameraDpr();
        this.layoutHudPanels();
        this.layoutActionPrompt();
        this.layoutPauseMenu();
    };

    private uiLogicalSize(): { width: number; height: number } {
        return computeLogicalViewport(this.scale.width, this.scale.height, this.effectiveDpr);
    }

    private syncUiCameraDpr(): void {
        this.effectiveDpr = computeRenderResolution(getBrowserDevicePixelRatio());
        const bw = this.scale.baseSize?.width ?? this.uiLogicalSize().width;
        const bh = this.scale.baseSize?.height ?? this.uiLogicalSize().height;
        for (const c of this.cameras?.cameras ?? []) {
            c.setSize(bw, bh);
            c.setOrigin(0, 0);
            c.setScroll(0, 0);
            c.setZoom(this.effectiveDpr);
        }
    }

    private readonly unsubscribers: Array<() => void> = [];

    constructor() {
        super('UIScene');
    }

    create(): void {
        this.unsubscribers.length = 0;
        this.panels = [];
        this.syncUiCameraDpr();
        this.actionRatio = null;
        const p0 = this.createHudPanel(0);
        this.panels[0] = p0;
        this.weaponIcon = p0.weaponIcon;
        this.ammoText = p0.ammoText;
        this.healthBar = p0.healthBar;
        this.staminaBar = p0.staminaBar;
        this.reloadBar = p0.reloadBar;
        this.grenadeIcon = p0.grenadeIcon;
        this.grenadeText = p0.grenadeText;

        const cxS = this.uiLogicalSize().width / 2,
            cyS = this.uiLogicalSize().height / 2;
        this.overlayBg = this.add
            .rectangle(cxS, cyS, Math.min(900, this.uiLogicalSize().width - 40), 96, 0x000000, 0.72)
            .setVisible(false);
        this.overlayText = this.add
            .text(cxS, cyS, '', {
                ...FONT,
                fontSize: '22px',
                align: 'center',
                wordWrap: { width: Math.min(860, this.uiLogicalSize().width - 60) }
            })
            .setOrigin(0.5)
            .setName('overlayText')
            .setVisible(false);

        const actionX = this.uiLogicalSize().width / 2;
        const actionY = this.uiLogicalSize().height - 48;
        this.actionText = this.add
            .text(actionX, actionY, '', { ...FONT, fontSize: '20px' })
            .setOrigin(0.5)
            .setName('actionText')
            .setVisible(false);
        this.actionBarBg = this.add
            .rectangle(actionX, actionY + 18, ACTION_BAR_WIDTH, 5, 0x1b2028, 0.9)
            .setOrigin(0.5)
            .setName('actionBarBg')
            .setVisible(false);
        this.actionBarFill = this.add
            .rectangle(actionX - ACTION_BAR_WIDTH / 2, actionY + 18, ACTION_BAR_WIDTH, 5, 0x5ee8ff, 1)
            .setOrigin(0, 0.5)
            .setName('actionBarFill')
            .setVisible(false);

        const menuW = Math.min(720, this.uiLogicalSize().width - 40);
        const menuCx = this.uiLogicalSize().width / 2,
            menuCy = this.uiLogicalSize().height / 2;
        this.pauseMenuBg = this.add
            .rectangle(menuCx, menuCy, menuW, 460, 0x0b1018, 0.92)
            .setName('pauseMenuBg')
            .setVisible(false);
        this.pauseMenuTitle = this.add
            .text(menuCx, menuCy - 200, '', { ...FONT, color: '#ffffff', fontSize: '26px' })
            .setOrigin(0.5, 0)
            .setName('pauseMenuTitle')
            .setVisible(false);
        this.pauseMenuBody = this.add
            .text(menuCx - menuW / 2 + 16, menuCy - 152, '', {
                ...FONT,
                color: '#ffffff',
                fontSize: '19px',
                lineSpacing: 5,
                wordWrap: { width: Math.max(200, menuW - 32) }
            })
            .setOrigin(0, 0)
            .setName('pauseMenuBody')
            .setVisible(false);
        this.pauseMenuFooter = this.add
            .text(menuCx, menuCy + 185, '', {
                ...FONT,
                fontSize: '15px',
                color: '#e8eef5',
                lineSpacing: 3,
                wordWrap: { width: Math.max(160, menuW - 24) }
            })
            .setOrigin(0.5, 0)
            .setName('pauseMenuFooter')
            .setVisible(false);
        this.pauseMenuBg.setDepth?.(20);
        this.pauseMenuTitle.setDepth?.(21);
        this.pauseMenuBody.setDepth?.(21);
        this.pauseMenuFooter.setDepth?.(21);

        this.layoutActionPrompt();
        this.layoutPauseMenu();
        this.scale.on('resize', this.onScaleResize);

        this.unsubscribers.push(
            () => this.scale.off('resize', this.onScaleResize),
            onHudWeapon(this.game, (p) => {
                ensureUpgradedHudIcons(this.textures);
                const panel = this.getHudPanel(p.slot ?? 0);
                const weaponIcon = panel.weaponIcon;
                const upgraded = p.upgraded === true;
                const texKey = hudWeaponIconTextureKey(p.weaponId, upgraded);
                if (upgraded) {
                    if (weaponIcon.texture.key !== texKey) weaponIcon.setTexture(texKey);
                } else if (weaponIcon.texture.key !== texKey || weaponIcon.frame.name !== p.iconFrame) {
                    weaponIcon.setTexture(texKey, p.iconFrame);
                }
                weaponIcon.setScale(computeIconScale(weaponIcon.frame.realWidth, weaponIcon.frame.realHeight));
                if (panel.ammoText.text !== `${p.ammo} / ∞`) panel.ammoText.setText(`${p.ammo} / ∞`);
                panel.ammoText.setColor(upgraded ? '#5ce1ff' : FONT.color);
            }),
            onHudHealth(this.game, (p) => {
                const panel = this.getHudPanel(p.slot ?? 0);
                panel.healthBar.setScale(Math.max(0, Math.min(1, p.hp / 100)), 1);
                panel.healthBar.setFillStyle(p.hp > 30 ? 0xd83a3a : 0xff7b00, 1);
            }),
            onHudStamina(this.game, (p) => {
                const panel = this.getHudPanel(p.slot ?? 0);
                panel.staminaBar.setScale(Math.max(0, Math.min(1, p.stamina / STAMINA_MAX)), 1);
            }),
            onHudProgress(this.game, (p) => {
                const panel = this.getHudPanel(p.slot ?? 0);
                panel.progress = p;
                panel.progressReceivedAt = performance.now();
            }),
            onHudGrenades(this.game, (p) => {
                const panel = this.getHudPanel(p.slot ?? 0);
                const text = String(p.grenadeAmmo);
                if (panel.grenadeText.text !== text) panel.grenadeText.setText(text);
                panel.grenadeIcon.setAlpha(p.grenadeAmmo > 0 ? 1 : 0.4);
            }),
            onHudPlayerStatus(this.game, (p) => {
                const idx = Math.max(0, Math.min(3, Math.trunc(p.slot)));
                if (!this.panels[idx] && p.visible === false) return;
                const panel = this.getHudPanel(idx);
                if (p.visible === false) panel.visible = false;
                else panel.visible = true;
                if (panel.statusText.text !== p.text) panel.statusText.setText(p.text);
                panel.statusText.setColor(LOCAL_SLOT_COLORS[idx] ?? '#ffd24c');
                this.syncPanelVisibility(panel);
            }),
            onUiOverlay(this.game, (p) => {
                if (this.overlayText.text !== p.text) this.overlayText.setText(p.text);
                this.overlayText.setVisible(p.visible);
                this.overlayBg.setVisible(p.visible);
            }),
            onHudAction(this.game, (p) => {
                if (this.actionText.text !== p.text) this.actionText.setText(p.text);
                if (this.actionText.visible !== p.visible) this.actionText.setVisible(p.visible);
                const ratio =
                    p.visible && typeof p.progressRatio === 'number' && Number.isFinite(p.progressRatio)
                        ? Math.max(0, Math.min(1, p.progressRatio))
                        : null;
                const barVisible = ratio !== null;
                if (this.actionBarBg.visible !== barVisible) {
                    this.actionBarBg.setVisible(barVisible);
                    this.actionBarFill.setVisible(barVisible);
                }
                if (ratio !== null && ratio !== this.actionRatio) {
                    this.actionBarFill.setScale(ratio, 1);
                }
                this.actionRatio = ratio;
            }),
            onHudMenu(this.game, (p) => {
                if (this.pauseMenuTitle.text !== p.title) this.pauseMenuTitle.setText(p.title);
                if (this.pauseMenuBody.text !== p.body) this.pauseMenuBody.setText(p.body);
                if (this.pauseMenuFooter.text !== p.footer) this.pauseMenuFooter.setText(p.footer);
                this.pauseMenuBg.setVisible(p.visible);
                this.pauseMenuTitle.setVisible(p.visible);
                this.pauseMenuBody.setVisible(p.visible);
                this.pauseMenuFooter.setVisible(p.visible);
                this.layoutPauseMenu();
            })
        );
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
        emitUiReady(this.game);
    }

    private createBar(
        x: number,
        y: number,
        h: number,
        color: number,
        name: string
    ): { bg: Phaser.GameObjects.Rectangle; bar: Phaser.GameObjects.Rectangle } {
        const bg = this.add.rectangle(x, y, BAR_WIDTH, h, 0x222222, 0.9).setOrigin(0, 0.5);
        const bar = this.add.rectangle(x, y, BAR_WIDTH, h, color, 1).setOrigin(0, 0.5).setName(name);
        return { bg, bar };
    }

    private createHudPanel(slot: number): HudPanel {
        const suffix = slot === 0 ? '' : String(slot + 1);
        const cx = 24,
            top = 16;
        const panelBg = this.add
            .rectangle(cx, top + 24, ICON_DISPLAY_BOX.w + 16, ICON_DISPLAY_BOX.h + 12, 0x000000, 0.35)
            .setOrigin(0, 0.5);
        const weaponIcon = this.add.sprite(cx + 70, top + 22, 'guns', 'rifle').setName(`weaponIcon${suffix}`);
        weaponIcon.setScale(computeIconScale(weaponIcon.frame.realWidth, weaponIcon.frame.realHeight));
        const ammoText = this.add
            .text(cx, top + 52, '5 / ∞', { ...FONT, fontSize: '28px' })
            .setName(`ammoText${suffix}`);
        const health = this.createBar(cx, top + 98, 14, 0xd83a3a, `healthBar${suffix}`);
        const stamina = this.createBar(cx, top + 118, 10, 0x4cd964, `staminaBar${suffix}`);
        const healthBar = health.bar;
        const staminaBar = stamina.bar;
        const dashTick = this.add.rectangle(
            cx + (DASH_STAMINA_COST / STAMINA_MAX) * BAR_WIDTH,
            top + 118,
            3,
            14,
            0xffffff,
            0.85
        );
        const reloadBar = this.add
            .rectangle(cx, top + 134, BAR_WIDTH, 6, 0xffd24c, 1)
            .setOrigin(0, 0.5)
            .setName(`reloadBar${suffix}`)
            .setScale(0, 1)
            .setVisible(false);

        const grenadeBg = this.add.rectangle(cx, top + 162, 96, 32, 0x000000, 0.35).setOrigin(0, 0.5);
        const grenadeIcon = this.add
            .image(cx + 20, top + 162, 'projectiles', 'grenade')
            .setName(`grenadeIcon${suffix}`);
        grenadeIcon.setScale(26 / grenadeIcon.frame.realHeight);
        const grenadeText = this.add
            .text(cx + 40, top + 149, '2', { ...FONT, fontSize: '22px' })
            .setName(`grenadeText${suffix}`);
        const statusText = this.add
            .text(cx, top + 192, '', { ...FONT, fontSize: '14px', color: '#ffd24c' })
            .setName(`playerStatus${suffix}`)
            .setVisible(false);
        const panel: HudPanel = {
            slot,
            visible: slot === 0,
            weaponIcon,
            ammoText,
            healthBar,
            staminaBar,
            reloadBar,
            grenadeIcon,
            grenadeText,
            statusText,
            positioned: [
                { obj: panelBg, dx: 0, dy: 24 },
                { obj: weaponIcon, dx: 70, dy: 22 },
                { obj: ammoText, dx: 0, dy: 52 },
                { obj: health.bg, dx: 0, dy: 98 },
                { obj: healthBar, dx: 0, dy: 98 },
                { obj: stamina.bg, dx: 0, dy: 118 },
                { obj: staminaBar, dx: 0, dy: 118 },
                { obj: dashTick, dx: (DASH_STAMINA_COST / STAMINA_MAX) * BAR_WIDTH, dy: 118 },
                { obj: reloadBar, dx: 0, dy: 134 },
                { obj: grenadeBg, dx: 0, dy: 162 },
                { obj: grenadeIcon, dx: 20, dy: 162 },
                { obj: grenadeText, dx: 40, dy: 149 },
                { obj: statusText, dx: 0, dy: 192 }
            ],
            baseItems: [
                panelBg,
                weaponIcon,
                ammoText,
                health.bg,
                healthBar,
                stamina.bg,
                staminaBar,
                dashTick,
                grenadeBg,
                grenadeIcon,
                grenadeText
            ],
            progress: {
                reloadRemainingMs: 0,
                reloadTotalMs: WEAPONS.rifle.reloadMs,
                switchRemainingMs: 0,
                switchTotalMs: SWITCH_DELAY_MS
            },
            progressReceivedAt: 0
        };
        this.layoutHudPanel(panel);
        this.syncPanelVisibility(panel);
        return panel;
    }

    private getHudPanel(slot: number): HudPanel {
        const idx = Math.max(0, Math.min(3, Math.trunc(slot)));
        let panel = this.panels[idx];
        if (!panel) {
            panel = this.createHudPanel(idx);
            this.panels[idx] = panel;
        }
        if (!panel.visible) {
            panel.visible = true;
            this.syncPanelVisibility(panel);
        }
        return panel;
    }

    private syncPanelVisibility(panel: HudPanel): void {
        for (const item of panel.baseItems) item.setVisible(panel.visible);
        if (!panel.visible) {
            panel.reloadBar.setVisible(false);
            panel.statusText.setVisible(false);
        } else {
            panel.statusText.setVisible(panel.statusText.text !== '');
        }
    }

    private layoutHudPanel(panel: HudPanel): void {
        const col = panel.slot % 2;
        const row = Math.floor(panel.slot / 2);
        const cx = col === 0 ? 24 : this.uiLogicalSize().width - 24 - BAR_WIDTH;
        const top = 16 + row * 220;
        for (const { obj, dx, dy } of panel.positioned) {
            obj.setPosition(cx + dx, top + dy);
        }
    }

    private layoutHudPanels(): void {
        for (const panel of this.panels ?? []) if (panel) this.layoutHudPanel(panel);
    }

    update(): void {
        const nowMs = performance.now();
        for (const panel of this.panels ?? []) {
            if (!panel) continue;
            const elapsed = nowMs - panel.progressReceivedAt;
            const switchMs = Math.max(0, panel.progress.switchRemainingMs - elapsed),
                reloadMs = Math.max(0, panel.progress.reloadRemainingMs - elapsed);
            if (panel.visible && switchMs > 0)
                panel.reloadBar
                    .setVisible(true)
                    .setScale(Math.min(1, Math.max(0.01, switchMs / Math.max(1, panel.progress.switchTotalMs))), 1);
            else if (panel.visible && reloadMs > 0)
                panel.reloadBar
                    .setVisible(true)
                    .setScale(Math.min(1, Math.max(0.01, 1 - reloadMs / Math.max(1, panel.progress.reloadTotalMs))), 1);
            else panel.reloadBar.setVisible(false).setScale(0, 1);
        }
    }

    private layoutActionPrompt(): void {
        const actionX = this.uiLogicalSize().width / 2;
        const actionY = this.uiLogicalSize().height - 48;
        this.actionText.setPosition(actionX, actionY);
        this.actionBarBg.setPosition(actionX, actionY + 18);
        this.actionBarFill.setPosition(actionX - ACTION_BAR_WIDTH / 2, actionY + 18);
    }

    private layoutPauseMenu(): void {
        const w = this.uiLogicalSize().width;
        const h = this.uiLogicalSize().height;
        const cx = Math.round(w / 2);
        const cy = Math.round(h / 2);
        const bgW = Math.round(Math.max(280, Math.min(720, Math.round(w) - 24)));
        const wrapW = Math.max(200, bgW - 32);
        const maxBgH = Math.max(120, Math.round(h) - 16);

        this.pauseMenuTitle.setStyle?.({ fontSize: '26px', color: FONT.color });
        this.pauseMenuFooter.setStyle?.({
            fontSize: '15px',
            color: '#e8eef5',
            lineSpacing: 3,
            wordWrap: { width: Math.max(160, bgW - 24) }
        });

        // Кегль справки снижается только если реальная высота текста не влезает в maxBgH на большем кегле.
        const candidates = [
            { fontSize: 19, lineSpacing: 5 },
            { fontSize: 18, lineSpacing: 4 },
            { fontSize: 17, lineSpacing: 3 }
        ];
        const titleH = Math.round(measuredHeight(this.pauseMenuTitle, 34));
        let bodyH = 0;
        let footerH = Math.round(measuredHeight(this.pauseMenuFooter, 22));
        let neededH = maxBgH;
        for (let i = 0; i < candidates.length; i++) {
            const { fontSize, lineSpacing } = candidates[i];
            this.pauseMenuBody.setStyle?.({
                fontSize: `${fontSize}px`,
                color: FONT.color,
                lineSpacing,
                wordWrap: { width: wrapW }
            });
            const lineCount = Math.max(1, this.pauseMenuBody.text.split('\n').length);
            bodyH = Math.round(
                measuredHeight(this.pauseMenuBody, Math.ceil(lineCount * 1.3) * (fontSize + lineSpacing))
            );
            footerH = Math.round(measuredHeight(this.pauseMenuFooter, 22));
            neededH = 12 + titleH + 10 + bodyH + 12 + footerH + 12;
            if (neededH <= maxBgH || i === candidates.length - 1) break;
        }

        const bgH = Math.round(Math.min(maxBgH, Math.max(120, neededH)));
        const bgTop = Math.round(cy - bgH / 2);
        const titleY = bgTop + 12;
        const bodyY = titleY + titleH + 10;
        const footerY = Math.round(bgTop + bgH - 12 - footerH);

        this.pauseMenuBg.setPosition(Math.round(cx), Math.round(cy));
        this.pauseMenuBg.setSize?.(bgW, bgH);
        this.pauseMenuTitle.setPosition(Math.round(cx), titleY);
        this.pauseMenuBody.setPosition(Math.round(cx - bgW / 2 + 16), bodyY);
        this.pauseMenuFooter.setPosition(Math.round(cx), footerY);
    }

    private cleanup(): void {
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        this.unsubscribers.length = 0;
    }
}

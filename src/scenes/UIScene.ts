import Phaser from 'phaser';

import { SWITCH_DELAY_MS, DASH_STAMINA_COST, STAMINA_MAX } from '../../shared/constants.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import {
    onHudAction,
    onHudGrenades,
    onHudHealth,
    onHudMenu,
    onHudProgress,
    onHudStamina,
    onHudWeapon,
    onUiOverlay,
    emitUiReady,
    type HudProgressPayload
} from '../core/events.ts';
import { ensureUpgradedHudIcons, hudWeaponIconTextureKey } from '../view/gunIconUpTexture.ts';
import { computeIconScale, ICON_DISPLAY_BOX } from '../view/iconLayout.ts';

const BAR_WIDTH = 160;
const ACTION_BAR_WIDTH = 220;
const FONT = { fontFamily: 'Orbitron, Arial, sans-serif', color: '#ffffff' };

function measuredHeight(obj: Phaser.GameObjects.Text, fallback: number): number {
    return Number.isFinite(obj.height) && obj.height > 0 ? obj.height : fallback;
}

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
    private actionRatio: number | null = null;
    private readonly onScaleResize = (): void => {
        this.layoutActionPrompt();
        this.layoutPauseMenu();
    };

    private progress: HudProgressPayload = {
        reloadRemainingMs: 0,
        reloadTotalMs: WEAPONS.rifle.reloadMs,
        switchRemainingMs: 0,
        switchTotalMs: SWITCH_DELAY_MS
    };
    private progressReceivedAt = 0;
    private readonly unsubscribers: Array<() => void> = [];

    constructor() {
        super('UIScene');
    }

    create(): void {
        this.unsubscribers.length = 0;
        this.actionRatio = null;
        const cx = 24,
            top = 16;
        this.add
            .rectangle(cx, top + 24, ICON_DISPLAY_BOX.w + 16, ICON_DISPLAY_BOX.h + 12, 0x000000, 0.35)
            .setOrigin(0, 0.5);
        this.weaponIcon = this.add.sprite(cx + 70, top + 22, 'guns', 'rifle').setName('weaponIcon');
        this.ammoText = this.add.text(cx, top + 52, '5 / ∞', { ...FONT, fontSize: '28px' }).setName('ammoText');
        this.healthBar = this.createBar(cx, top + 98, 14, 0xd83a3a, 'healthBar');
        this.staminaBar = this.createBar(cx, top + 118, 10, 0x4cd964, 'staminaBar');
        this.add.rectangle(cx + (DASH_STAMINA_COST / STAMINA_MAX) * BAR_WIDTH, top + 118, 3, 14, 0xffffff, 0.85);
        this.reloadBar = this.add
            .rectangle(cx, top + 134, BAR_WIDTH, 6, 0xffd24c, 1)
            .setOrigin(0, 0.5)
            .setName('reloadBar')
            .setScale(0, 1)
            .setVisible(false);

        this.add.rectangle(cx, top + 162, 96, 32, 0x000000, 0.35).setOrigin(0, 0.5);
        this.grenadeIcon = this.add.image(cx + 20, top + 162, 'projectiles', 'grenade').setName('grenadeIcon');
        this.grenadeIcon.setScale(26 / this.grenadeIcon.frame.realHeight);
        this.grenadeText = this.add.text(cx + 40, top + 149, '2', { ...FONT, fontSize: '22px' }).setName('grenadeText');

        const cxS = this.scale.width / 2,
            cyS = this.scale.height / 2;
        this.overlayBg = this.add
            .rectangle(cxS, cyS, Math.min(900, this.scale.width - 40), 96, 0x000000, 0.72)
            .setVisible(false);
        this.overlayText = this.add
            .text(cxS, cyS, '', {
                ...FONT,
                fontSize: '22px',
                align: 'center',
                wordWrap: { width: Math.min(860, this.scale.width - 60) }
            })
            .setOrigin(0.5)
            .setName('overlayText')
            .setVisible(false);

        const actionX = this.scale.width / 2;
        const actionY = this.scale.height - 48;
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

        const menuW = Math.min(720, this.scale.width - 40);
        const menuCx = this.scale.width / 2,
            menuCy = this.scale.height / 2;
        this.pauseMenuBg = this.add
            .rectangle(menuCx, menuCy, menuW, 460, 0x0b1018, 0.92)
            .setName('pauseMenuBg')
            .setVisible(false);
        this.pauseMenuTitle = this.add
            .text(menuCx, menuCy - 200, '', { ...FONT, fontSize: '26px' })
            .setOrigin(0.5, 0)
            .setName('pauseMenuTitle')
            .setVisible(false);
        this.pauseMenuBody = this.add
            .text(menuCx - menuW / 2 + 32, menuCy - 152, '', {
                ...FONT,
                fontSize: '19px',
                lineSpacing: 10,
                wordWrap: { width: menuW - 64 }
            })
            .setOrigin(0, 0)
            .setName('pauseMenuBody')
            .setVisible(false);
        this.pauseMenuFooter = this.add
            .text(menuCx, menuCy + 185, '', {
                ...FONT,
                fontSize: '15px',
                color: '#b8c4d0',
                wordWrap: { width: menuW - 24 }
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
                const upgraded = p.upgraded === true;
                const texKey = hudWeaponIconTextureKey(p.weaponId, upgraded);
                if (upgraded) {
                    if (this.weaponIcon.texture.key !== texKey) this.weaponIcon.setTexture(texKey);
                } else if (this.weaponIcon.texture.key !== texKey || this.weaponIcon.frame.name !== p.iconFrame) {
                    this.weaponIcon.setTexture(texKey, p.iconFrame);
                }
                this.weaponIcon.setScale(
                    computeIconScale(this.weaponIcon.frame.realWidth, this.weaponIcon.frame.realHeight)
                );
                if (this.ammoText.text !== `${p.ammo} / ∞`) this.ammoText.setText(`${p.ammo} / ∞`);
                this.ammoText.setColor(upgraded ? '#5ce1ff' : FONT.color);
            }),
            onHudHealth(this.game, (p) => {
                this.healthBar.setScale(Math.max(0, Math.min(1, p.hp / 100)), 1);
                this.healthBar.setFillStyle(p.hp > 30 ? 0xd83a3a : 0xff7b00, 1);
            }),
            onHudStamina(this.game, (p) =>
                this.staminaBar.setScale(Math.max(0, Math.min(1, p.stamina / STAMINA_MAX)), 1)
            ),
            onHudProgress(this.game, (p) => {
                this.progress = p;
                this.progressReceivedAt = performance.now();
            }),
            onHudGrenades(this.game, (p) => {
                const text = String(p.grenadeAmmo);
                if (this.grenadeText.text !== text) this.grenadeText.setText(text);
                this.grenadeIcon.setAlpha(p.grenadeAmmo > 0 ? 1 : 0.4);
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

    private createBar(x: number, y: number, h: number, color: number, name: string): Phaser.GameObjects.Rectangle {
        this.add.rectangle(x, y, BAR_WIDTH, h, 0x222222, 0.9).setOrigin(0, 0.5);
        return this.add.rectangle(x, y, BAR_WIDTH, h, color, 1).setOrigin(0, 0.5).setName(name);
    }

    update(): void {
        const elapsed = performance.now() - this.progressReceivedAt;
        const switchMs = Math.max(0, this.progress.switchRemainingMs - elapsed),
            reloadMs = Math.max(0, this.progress.reloadRemainingMs - elapsed);
        if (switchMs > 0)
            this.reloadBar
                .setVisible(true)
                .setScale(Math.min(1, Math.max(0.01, switchMs / Math.max(1, this.progress.switchTotalMs))), 1);
        else if (reloadMs > 0)
            this.reloadBar
                .setVisible(true)
                .setScale(Math.min(1, Math.max(0.01, 1 - reloadMs / Math.max(1, this.progress.reloadTotalMs))), 1);
        else this.reloadBar.setVisible(false).setScale(0, 1);
    }

    private layoutActionPrompt(): void {
        const actionX = this.scale.width / 2;
        const actionY = this.scale.height - 48;
        this.actionText.setPosition(actionX, actionY);
        this.actionBarBg.setPosition(actionX, actionY + 18);
        this.actionBarFill.setPosition(actionX - ACTION_BAR_WIDTH / 2, actionY + 18);
    }

    private layoutPauseMenu(): void {
        const w = this.scale.width;
        const h = this.scale.height;
        const cx = w / 2;
        const cy = h / 2;
        const bgW = Math.max(280, Math.min(720, w - 24));
        const wrapW = Math.max(180, bgW - 40);
        const narrow = bgW < 560 || h < 560;
        const maxBgH = Math.max(120, h - 24);

        this.pauseMenuFooter.setStyle?.({
            fontSize: narrow ? '13px' : '14px',
            lineSpacing: 2,
            wordWrap: { width: Math.max(160, bgW - 24) }
        });

        const baseFont = bgW < 400 ? 14 : narrow ? 16 : 19;
        const baseSpacing = narrow ? 4 : 6;
        const sizes = [...new Set([baseFont, Math.max(13, baseFont - 3), 13])];
        const titleH = measuredHeight(this.pauseMenuTitle, 32);
        const bodyTopOffset = 14 + titleH + 10;
        let bodyHeight = 0;
        let footerHeight = measuredHeight(this.pauseMenuFooter, narrow ? 34 : 24);
        for (let i = 0; i < sizes.length; i++) {
            const fontSize = sizes[i];
            const lineSpacing = fontSize === baseFont ? baseSpacing : 2;
            this.pauseMenuBody.setStyle?.({
                fontSize: `${fontSize}px`,
                lineSpacing,
                wordWrap: { width: wrapW }
            });
            const lineCount = Math.max(1, this.pauseMenuBody.text.split('\n').length);
            bodyHeight = measuredHeight(this.pauseMenuBody, Math.ceil(lineCount * 1.3) * (fontSize + lineSpacing));
            footerHeight = measuredHeight(this.pauseMenuFooter, narrow ? 34 : 24);
            if (bodyTopOffset + bodyHeight + 12 + footerHeight + 12 <= maxBgH || i === sizes.length - 1) break;
        }

        const neededH = bodyTopOffset + bodyHeight + 12 + footerHeight + 12;
        const bgH = Math.min(maxBgH, Math.max(Math.min(280, maxBgH), neededH));
        const bgTop = cy - bgH / 2;

        this.pauseMenuBg.setPosition(cx, cy);
        this.pauseMenuBg.setSize?.(bgW, bgH);
        this.pauseMenuTitle.setPosition(cx, bgTop + 14);
        this.pauseMenuBody.setPosition(cx - bgW / 2 + 20, bgTop + bodyTopOffset);
        this.pauseMenuFooter.setPosition(cx, bgTop + bodyTopOffset + bodyHeight + 12);
    }

    private cleanup(): void {
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        this.unsubscribers.length = 0;
    }
}

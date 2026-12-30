import type Phaser from 'phaser';

import type { WeaponId } from '../../shared/weapons.ts';

export const HUD_EVENTS = {
    hudWeapon: 'hudWeapon',
    hudHealth: 'hudHealth',
    hudStamina: 'hudStamina',
    hudProgress: 'hudProgress',
    hudGrenades: 'hudGrenades',
    hudAction: 'hudAction',
    hudMenu: 'hudMenu',
    hudPlayerStatus: 'hudPlayerStatus',
    uiOverlay: 'uiOverlay',
    uiReady: 'uiReady'
} as const;

export type HudWeaponPayload = {
    weaponId: WeaponId;
    iconFrame: string;
    ammo: number;
    upgraded?: boolean;
    /** Слот локального игрока (0/отсутствует — основной HUD слева сверху, 1..3 — дополнительные панели). */
    slot?: number;
};
export type HudHealthPayload = { hp: number; slot?: number };
export type HudStaminaPayload = { stamina: number; slot?: number };
export type HudProgressPayload = {
    reloadRemainingMs: number;
    reloadTotalMs: number;
    switchRemainingMs: number;
    switchTotalMs: number;
    slot?: number;
};
export type HudGrenadesPayload = { grenadeAmmo: number; slot?: number };
export type HudPlayerStatusPayload = { slot: number; text: string; visible?: boolean };
export type HudActionPayload = { text: string; visible: boolean; progressRatio?: number | null };
export type HudMenuPayload = {
    visible: boolean;
    page: 'menu' | 'controls' | 'cheats';
    title: string;
    body: string;
    footer: string;
};
export type UiOverlayPayload = { text: string; visible: boolean };

type Unsubscribe = () => void;
const on = <T>(g: Phaser.Game, name: string, l: (p: T) => void): Unsubscribe => {
    const handler = (p: T): void => l(p);
    g.events.on(name, handler);
    return () => g.events.off(name, handler);
};

export const emitHudWeapon = (g: Phaser.Game, p: HudWeaponPayload) => void g.events.emit(HUD_EVENTS.hudWeapon, p);
export const onHudWeapon = (g: Phaser.Game, l: (p: HudWeaponPayload) => void) => on(g, HUD_EVENTS.hudWeapon, l);
export const emitHudHealth = (g: Phaser.Game, p: HudHealthPayload) => void g.events.emit(HUD_EVENTS.hudHealth, p);
export const onHudHealth = (g: Phaser.Game, l: (p: HudHealthPayload) => void) => on(g, HUD_EVENTS.hudHealth, l);
export const emitHudStamina = (g: Phaser.Game, p: HudStaminaPayload) => void g.events.emit(HUD_EVENTS.hudStamina, p);
export const onHudStamina = (g: Phaser.Game, l: (p: HudStaminaPayload) => void) => on(g, HUD_EVENTS.hudStamina, l);
export const emitHudProgress = (g: Phaser.Game, p: HudProgressPayload) => void g.events.emit(HUD_EVENTS.hudProgress, p);
export const onHudProgress = (g: Phaser.Game, l: (p: HudProgressPayload) => void) => on(g, HUD_EVENTS.hudProgress, l);
export const emitHudGrenades = (g: Phaser.Game, p: HudGrenadesPayload) => void g.events.emit(HUD_EVENTS.hudGrenades, p);
export const onHudGrenades = (g: Phaser.Game, l: (p: HudGrenadesPayload) => void) => on(g, HUD_EVENTS.hudGrenades, l);
export const emitHudAction = (g: Phaser.Game, p: HudActionPayload) => void g.events.emit(HUD_EVENTS.hudAction, p);
export const onHudAction = (g: Phaser.Game, l: (p: HudActionPayload) => void) => on(g, HUD_EVENTS.hudAction, l);
export const emitHudMenu = (g: Phaser.Game, p: HudMenuPayload) => void g.events.emit(HUD_EVENTS.hudMenu, p);
export const onHudMenu = (g: Phaser.Game, l: (p: HudMenuPayload) => void) => on(g, HUD_EVENTS.hudMenu, l);
export const emitHudPlayerStatus = (g: Phaser.Game, p: HudPlayerStatusPayload) =>
    void g.events.emit(HUD_EVENTS.hudPlayerStatus, p);
export const onHudPlayerStatus = (g: Phaser.Game, l: (p: HudPlayerStatusPayload) => void) =>
    on(g, HUD_EVENTS.hudPlayerStatus, l);
export const emitUiOverlay = (g: Phaser.Game, p: UiOverlayPayload) => void g.events.emit(HUD_EVENTS.uiOverlay, p);
export const onUiOverlay = (g: Phaser.Game, l: (p: UiOverlayPayload) => void) => on(g, HUD_EVENTS.uiOverlay, l);
export const emitUiReady = (g: Phaser.Game) => void g.events.emit(HUD_EVENTS.uiReady);
export const onUiReady = (g: Phaser.Game, l: () => void) => on(g, HUD_EVENTS.uiReady, l);

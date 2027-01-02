import type Phaser from 'phaser';

import { WEAPON_IDS, type WeaponId } from '../../shared/weapons.ts';

import type { LobbyRawInput } from './localCoop.ts';

const STICK_DEADZONE = 0.15;
const TRIGGER_THRESHOLD = 0.4;
const KEY_CODES = [
    'W',
    'A',
    'S',
    'D',
    'SHIFT',
    'SPACE',
    'R',
    'E',
    'G',
    'O',
    'ENTER',
    'BACKSPACE',
    'ESC',
    'UP',
    'DOWN',
    'LEFT',
    'RIGHT',
    'ONE',
    'TWO',
    'THREE'
] as const;

export type PadButtonLike = { pressed: boolean; value: number };
export type PadLike = { axes: ArrayLike<number>; buttons: ArrayLike<PadButtonLike>; connected?: boolean };
export type GamepadProvider = () => ArrayLike<PadLike | null>;
export type StickVector = { x: number; y: number; magnitude: number };
/** gamepadIndex: undefined selects the first connected gamepad (legacy behavior), null disables it, a number selects a slot. */
export type InputManagerOptions = { gamepadIndex?: number | null; keyboard?: boolean };

export function applyRadialDeadzone(x: number, y: number, deadzone = STICK_DEADZONE): StickVector {
    const raw = Math.hypot(x, y);
    if (!Number.isFinite(raw) || raw <= deadzone) return { x: 0, y: 0, magnitude: 0 };
    const magnitude = Math.min(1, (raw - deadzone) / (1 - deadzone));
    return { x: (x / raw) * magnitude, y: (y / raw) * magnitude, magnitude };
}

export class InputManager {
    moveX = 0;
    moveY = 0;
    running = false;
    trigger = false;
    grenadeHeld = false;
    rightStick = { x: 0, y: 0, active: false };
    gamepadIndex: number | null | undefined;
    keyboardEnabled: boolean;
    mouseAimEnabled: boolean;

    private edges = {
        dash: false,
        reload: false,
        confirm: false,
        grenadeStart: false,
        grenadeEnd: false,
        interact: false,
        cheatMenuToggle: false,
        menuToggle: false,
        menuUp: false,
        menuDown: false,
        menuLeft: false,
        menuRight: false,
        menuBack: false
    };
    private prevGrenadeHeld = false;
    private weaponStep = 0;
    private weaponSlot: number | null = null;
    private selectedSlot = 0;
    private readonly keys: Record<string, { isDown: boolean }> = {};
    private readonly prevKeys: Record<string, boolean> = {};
    private prevPadButtons: boolean[] = [];
    private wheelSteps = 0;
    private readonly getGamepads: GamepadProvider;
    private wheelTarget: {
        off?: (event: string, listener: (ev: { deltaY?: number } | number) => void) => void;
    } | null = null;
    private readonly onWheel = (ev: { deltaY?: number } | number): void => {
        this.wheelSteps += Math.sign(typeof ev === 'number' ? ev : (ev?.deltaY ?? 0));
    };

    constructor(scene: Phaser.Scene, getGamepads?: GamepadProvider, options: InputManagerOptions = {}) {
        this.getGamepads =
            getGamepads ?? (() => (typeof navigator?.getGamepads === 'function' ? navigator.getGamepads() : []));
        this.gamepadIndex = options.gamepadIndex;
        this.keyboardEnabled = options.keyboard !== false;
        this.mouseAimEnabled = this.keyboardEnabled;
        for (const code of KEY_CODES) {
            if (scene.input.keyboard) this.keys[code] = scene.input.keyboard.addKey(code) as { isDown: boolean };
        }
        if (this.keyboardEnabled) {
            this.wheelTarget = scene.input;
            scene.input.on('wheel', this.onWheel);
        }
    }

    update(): void {
        const kx = this.keyboardEnabled ? (this.down('D') ? 1 : 0) - (this.down('A') ? 1 : 0) : 0,
            ky = this.keyboardEnabled ? (this.down('S') ? 1 : 0) - (this.down('W') ? 1 : 0) : 0;
        const kMag = Math.hypot(kx, ky),
            pad = this.findPad();
        const left = pad ? applyRadialDeadzone(Number(pad.axes[0] ?? 0), Number(pad.axes[1] ?? 0)) : null;
        const right = pad ? applyRadialDeadzone(Number(pad.axes[2] ?? 0), Number(pad.axes[3] ?? 0)) : null;
        const btn = (i: number): boolean =>
            Boolean(pad?.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
        const edge = (i: number): boolean => btn(i) && !this.prevPadButtons[i];

        this.moveX = left && left.magnitude > 0 ? left.x : kMag > 0 ? kx / kMag : 0;
        this.moveY = left && left.magnitude > 0 ? left.y : kMag > 0 ? ky / kMag : 0;
        this.running = (this.keyboardEnabled && this.down('SHIFT')) || btn(0);
        this.rightStick =
            right && right.magnitude > 0 ? { x: right.x, y: right.y, active: true } : { x: 0, y: 0, active: false };

        // Edges are computed every frame (even under an overlay); previous values are always synchronized.
        const grenadeHeld = (this.keyboardEnabled && this.down('G')) || btn(4);
        this.grenadeHeld = grenadeHeld;
        this.edges = {
            dash: this.keyEdge('SPACE') || edge(1),
            reload: this.keyEdge('R') || edge(3),
            interact: this.keyEdge('E') || edge(2),
            cheatMenuToggle: this.keyEdge('O'),
            confirm: this.keyEdge('ENTER') || edge(0),
            grenadeStart: grenadeHeld && !this.prevGrenadeHeld,
            grenadeEnd: !grenadeHeld && this.prevGrenadeHeld,
            menuToggle: this.keyEdge('ESC') || edge(9),
            menuUp: this.keyEdge('UP') || edge(12),
            menuDown: this.keyEdge('DOWN') || edge(13),
            menuLeft: this.keyEdge('LEFT') || edge(14),
            menuRight: this.keyEdge('RIGHT') || edge(15),
            menuBack: edge(1)
        };
        this.prevGrenadeHeld = grenadeHeld;
        this.weaponSlot = this.keyEdge('ONE') ? 0 : this.keyEdge('TWO') ? 1 : this.keyEdge('THREE') ? 2 : null;
        this.weaponStep = (this.keyboardEnabled ? this.wheelSteps : 0) + (edge(14) ? -1 : 0) + (edge(15) ? 1 : 0);
        this.wheelSteps = 0;

        for (const code of KEY_CODES) this.prevKeys[code] = this.down(code);
        this.prevPadButtons = pad ? Array.from({ length: pad.buttons.length }, (_, i) => btn(i)) : [];
    }

    updateTrigger(mouseLeftDown: boolean): void {
        const r2 = this.findPad()?.buttons[7];
        this.trigger =
            (mouseLeftDown && this.mouseAimEnabled) || Boolean(r2 && (r2.pressed || r2.value >= TRIGGER_THRESHOLD));
    }

    private down = (code: string): boolean => this.keys[code]?.isDown ?? false;
    private keyEdge = (code: string): boolean => this.keyboardEnabled && this.down(code) && !this.prevKeys[code];

    private findPad(): PadLike | null {
        try {
            const pads = this.getGamepads();
            if (this.gamepadIndex === null) return null;
            if (typeof this.gamepadIndex === 'number') {
                const p = pads?.[this.gamepadIndex];
                return p && p.connected !== false ? p : null;
            }
            for (let i = 0; i < (pads?.length ?? 0); i++) if (pads[i]) return pads[i];
        } catch {
            return null;
        }
        return null;
    }

    readLobbyRaw(): LobbyRawInput {
        const pads: LobbyRawInput['pads'] = [];
        try {
            const gp = this.getGamepads();
            for (let i = 0; i < (gp?.length ?? 0); i++) {
                const p = gp[i];
                if (!p || p.connected === false) continue;
                const b = (n: number): boolean =>
                    Boolean(p.buttons[n] && (p.buttons[n].pressed || p.buttons[n].value > 0.5));
                pads.push({ padIndex: i, a: b(0), b: b(1), start: b(9) });
            }
        } catch {
            // Gamepads are unavailable; the lobby still works with the keyboard.
        }
        return { enter: this.down('ENTER'), backspace: this.down('BACKSPACE'), pads };
    }

    private take = (
        kind:
            | 'dash'
            | 'reload'
            | 'confirm'
            | 'grenadeStart'
            | 'grenadeEnd'
            | 'interact'
            | 'cheatMenuToggle'
            | 'menuToggle'
            | 'menuUp'
            | 'menuDown'
            | 'menuLeft'
            | 'menuRight'
            | 'menuBack'
    ): boolean => {
        const value = this.edges[kind];
        return ((this.edges[kind] = false), value);
    };

    consumeDash = (): boolean => this.take('dash');
    consumeReload = (): boolean => this.take('reload');
    consumeInteract = (): boolean => this.take('interact');
    consumeCheatMenuToggle = (): boolean => this.take('cheatMenuToggle');
    consumeConfirm = (): boolean => this.take('confirm');
    consumeGrenadeStart = (): boolean => this.take('grenadeStart');
    consumeGrenadeEnd = (): boolean => this.take('grenadeEnd');
    consumeMenuToggle = (): boolean => this.take('menuToggle');
    consumeMenuUp = (): boolean => this.take('menuUp');
    consumeMenuDown = (): boolean => this.take('menuDown');
    consumeMenuLeft = (): boolean => this.take('menuLeft');
    consumeMenuRight = (): boolean => this.take('menuRight');
    consumeMenuBack = (): boolean => this.take('menuBack');
    getSelectedSlot = (): number => this.selectedSlot;
    syncWeaponId = (id: WeaponId): void => void (this.selectedSlot = Math.max(0, WEAPON_IDS.indexOf(id)));

    hasDirectWeaponSlot(): boolean {
        return this.weaponSlot !== null;
    }

    consumeWeaponDelta(currentSlot: number): number | null {
        const slot = this.weaponSlot,
            step = this.weaponStep;
        this.weaponSlot = null;
        this.weaponStep = 0;
        if (slot !== null) return Math.max(0, Math.min(WEAPON_IDS.length - 1, slot)) - currentSlot;
        return step !== 0 ? step : null;
    }

    weaponIdForSlot(slot: number): WeaponId {
        this.selectedSlot = ((slot % WEAPON_IDS.length) + WEAPON_IDS.length) % WEAPON_IDS.length;
        return WEAPON_IDS[this.selectedSlot];
    }

    destroy(): void {
        this.wheelTarget?.off?.('wheel', this.onWheel);
        this.wheelTarget = null;
        this.edges.interact = false;
        this.edges.cheatMenuToggle = false;
        this.edges.menuToggle = false;
        this.edges.menuUp = false;
        this.edges.menuDown = false;
        this.edges.menuLeft = false;
        this.edges.menuRight = false;
        this.edges.menuBack = false;
        this.trigger = false;
        this.grenadeHeld = false;
        this.prevGrenadeHeld = false;
        this.moveX = 0;
        this.moveY = 0;
    }
}

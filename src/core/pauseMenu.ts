import type { HudMenuPayload } from './events.ts';
import {
    VOLUME_STEP_PERCENT,
    defaultVolumeSettings,
    clampVolumePercent,
    type VolumeKind,
    type VolumeSettings
} from './volumeSettings.ts';

export const PAUSE_MENU_INDEX = { continue: 0, sfxVolume: 1, musicVolume: 2, controls: 3 } as const;
export const PAUSE_MENU_ITEM_COUNT = 4;

export type PauseMenuPage = 'menu' | 'controls';
export type PauseMenuState = { open: boolean; page: PauseMenuPage; selectedIndex: number };
export type PauseMenuEvent = {
    toggle?: boolean;
    up?: boolean;
    down?: boolean;
    left?: boolean;
    right?: boolean;
    back?: boolean;
    confirm?: boolean;
};
export type PauseMenuAction = 'none' | 'opened' | 'closed';
export type PauseMenuStep = {
    state: PauseMenuState;
    action: PauseMenuAction;
    volumeStep?: { target: VolumeKind; deltaPercent: number };
};

export function initialPauseMenuState(): PauseMenuState {
    return { open: false, page: 'menu', selectedIndex: 0 };
}

export function stepPauseMenu(state: PauseMenuState, ev: PauseMenuEvent): PauseMenuStep {
    if (!state.open) {
        if (ev.toggle === true) return { state: { open: true, page: 'menu', selectedIndex: 0 }, action: 'opened' };
        return { state, action: 'none' };
    }
    if (state.page === 'controls') {
        if (ev.toggle || ev.back || ev.confirm) {
            return {
                state: { open: true, page: 'menu', selectedIndex: PAUSE_MENU_INDEX.controls },
                action: 'none'
            };
        }
        return { state, action: 'none' };
    }
    if (ev.toggle || ev.back) return { state: initialPauseMenuState(), action: 'closed' };

    const count = PAUSE_MENU_ITEM_COUNT;
    const idx = Math.max(0, Math.min(count - 1, state.selectedIndex));
    const clampedState = idx === state.selectedIndex ? state : { ...state, selectedIndex: idx };
    if (ev.confirm) {
        if (idx === PAUSE_MENU_INDEX.controls) {
            return { state: { open: true, page: 'controls', selectedIndex: idx }, action: 'none' };
        }
        if (idx === PAUSE_MENU_INDEX.continue) {
            return { state: initialPauseMenuState(), action: 'closed' };
        }
        return { state: clampedState, action: 'none' };
    }
    const dir = (ev.down ? 1 : 0) - (ev.up ? 1 : 0);
    if (dir !== 0) {
        return {
            state: { ...state, selectedIndex: (((idx + dir) % count) + count) % count },
            action: 'none'
        };
    }
    const hDir = (ev.right ? 1 : 0) - (ev.left ? 1 : 0);
    if (hDir !== 0) {
        if (idx === PAUSE_MENU_INDEX.sfxVolume) {
            return {
                state: clampedState,
                action: 'none',
                volumeStep: { target: 'sfx', deltaPercent: hDir * VOLUME_STEP_PERCENT }
            };
        }
        if (idx === PAUSE_MENU_INDEX.musicVolume) {
            return {
                state: clampedState,
                action: 'none',
                volumeStep: { target: 'music', deltaPercent: hDir * VOLUME_STEP_PERCENT }
            };
        }
    }
    return { state: clampedState, action: 'none' };
}

const CONTROLS_TEXT = [
    'WASD — движение, Shift — бег',
    'Space — дэш, R — перезарядка',
    'G (удерж.) — граната, 1/2/3/колесо — оружие',
    'E — станок модификации, Enter — возрождение/повтор',
    'Геймпад: стики — движение/прицел, R2 — огонь',
    'A — бег (удерж.) / подтверждение, B — дэш, Y — перезарядка',
    'LB — граната, X — станок, D-pad ←/→ — оружие',
    'Esc / Start (9) — меню'
].join('\n');

export function computePauseMenuView(
    state: PauseMenuState,
    volumes: VolumeSettings = defaultVolumeSettings(),
    commitHash: string = import.meta.env.VITE_COMMIT_HASH
): HudMenuPayload {
    if (!state.open) return { visible: false, page: 'menu', title: '', body: '', footer: '' };
    if (state.page === 'controls') {
        return {
            visible: true,
            page: 'controls',
            title: 'Управление',
            body: CONTROLS_TEXT,
            footer: 'Esc / B / Start — назад'
        };
    }
    const labels = [
        'Продолжить',
        `Громкость эффектов: ${clampVolumePercent(volumes.sfx)}%`,
        `Громкость музыки: ${clampVolumePercent(volumes.music)}%`,
        'Управление'
    ];
    return {
        visible: true,
        page: 'menu',
        title: 'Меню (сервер не на паузе)',
        body: labels.map((label, i) => (i === state.selectedIndex ? '▸ ' : '  ') + label).join('\n'),
        footer:
            '↑/↓ — выбор · ←/→ — громкость · Enter / A — действие · Esc / Start — закрыть\nСборка: ' +
            (typeof commitHash === 'string' && commitHash.length > 0 ? commitHash : 'dev')
    };
}

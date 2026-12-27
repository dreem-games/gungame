import type { HudMenuPayload } from './events.ts';

export const PAUSE_MENU_ITEMS = ['Продолжить', 'Управление', 'Отключиться'] as const;

export type PauseMenuPage = 'menu' | 'controls';
export type PauseMenuState = { open: boolean; page: PauseMenuPage; selectedIndex: number };
export type PauseMenuEvent = { toggle?: boolean; up?: boolean; down?: boolean; back?: boolean; confirm?: boolean };
export type PauseMenuAction = 'none' | 'opened' | 'closed' | 'disconnect';
export type PauseMenuStep = { state: PauseMenuState; action: PauseMenuAction };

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
            return { state: { open: true, page: 'menu', selectedIndex: 1 }, action: 'none' };
        }
        return { state, action: 'none' };
    }
    if (ev.toggle || ev.back) return { state: initialPauseMenuState(), action: 'closed' };

    const idx = Math.max(0, Math.min(PAUSE_MENU_ITEMS.length - 1, state.selectedIndex));
    if (ev.confirm) {
        if (idx === 1) return { state: { open: true, page: 'controls', selectedIndex: 1 }, action: 'none' };
        if (idx === 2) return { state: initialPauseMenuState(), action: 'disconnect' };
        return { state: initialPauseMenuState(), action: 'closed' };
    }
    const dir = (ev.down ? 1 : 0) - (ev.up ? 1 : 0);
    if (dir === 0) {
        return { state: idx === state.selectedIndex ? state : { ...state, selectedIndex: idx }, action: 'none' };
    }
    return {
        state: { ...state, selectedIndex: (idx + dir + PAUSE_MENU_ITEMS.length) % PAUSE_MENU_ITEMS.length },
        action: 'none'
    };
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

export function computePauseMenuView(state: PauseMenuState): HudMenuPayload {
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
    return {
        visible: true,
        page: 'menu',
        title: 'Меню (сервер не на паузе)',
        body: PAUSE_MENU_ITEMS.map((label, i) => (i === state.selectedIndex ? '▸ ' : '  ') + label).join('\n'),
        footer: '↑/↓ — выбор · Enter / A — действие · Esc / Start — закрыть'
    };
}

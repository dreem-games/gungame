import { CHEAT_IDS, type CheatFlags, type CheatId } from '../../shared/constants.ts';

import type { HudMenuPayload } from './events.ts';
import type { GraphicsQuality } from './graphicsQuality.ts';
import {
    VOLUME_STEP_PERCENT,
    defaultVolumeSettings,
    clampVolumePercent,
    type VolumeKind,
    type VolumeSettings
} from './volumeSettings.ts';

export const PAUSE_MENU_ITEMS = [
    { id: 'continue', label: 'Продолжить' },
    { id: 'sfx', label: 'Громкость эффектов' },
    { id: 'music', label: 'Громкость музыки' },
    { id: 'graphics', label: 'Графика' },
    { id: 'controls', label: 'Управление' }
] as const;

export type PauseMenuItemId = (typeof PAUSE_MENU_ITEMS)[number]['id'];
export const PAUSE_MENU_ITEM_COUNT = PAUSE_MENU_ITEMS.length;

const indexOfItem = (id: PauseMenuItemId): number => PAUSE_MENU_ITEMS.findIndex((item) => item.id === id);

export const PAUSE_MENU_INDEX = {
    continue: indexOfItem('continue'),
    sfx: indexOfItem('sfx'),
    music: indexOfItem('music'),
    graphics: indexOfItem('graphics'),
    controls: indexOfItem('controls')
} as const;

export type PauseMenuPage = 'menu' | 'controls' | 'cheats';
export type PauseMenuState = { open: boolean; page: PauseMenuPage; selectedIndex: number };
export type PauseMenuEvent = {
    toggle?: boolean;
    up?: boolean;
    down?: boolean;
    left?: boolean;
    right?: boolean;
    back?: boolean;
    confirm?: boolean;
    /** Фронт клавиши O: открыть страницу читов из открытого меню (menu/controls) или вернуться в корень с читов (закрытое меню не открывает). */
    cheatMenu?: boolean;
};
export type PauseMenuAction = 'none' | 'opened' | 'closed';
export type PauseMenuStep = {
    state: PauseMenuState;
    action: PauseMenuAction;
    volumeStep?: { target: VolumeKind; deltaPercent: number };
    graphicsToggle?: boolean;
    /** Запрос переключения чита: GameScene применяет enabled к локальным флагам только после успешного sendCheat. */
    cheatToggle?: { cheat: CheatId; enabled: boolean };
};

export function initialPauseMenuState(): PauseMenuState {
    return { open: false, page: 'menu', selectedIndex: 0 };
}

export function stepPauseMenu(state: PauseMenuState, ev: PauseMenuEvent, cheats?: CheatFlags): PauseMenuStep {
    if (!state.open) {
        if (ev.toggle === true) return { state: { open: true, page: 'menu', selectedIndex: 0 }, action: 'opened' };
        return { state, action: 'none' };
    }
    if (state.page === 'controls') {
        if (ev.cheatMenu) return { state: { open: true, page: 'cheats', selectedIndex: 0 }, action: 'none' };
        if (ev.toggle || ev.back || ev.confirm) {
            return {
                state: { open: true, page: 'menu', selectedIndex: PAUSE_MENU_INDEX.controls },
                action: 'none'
            };
        }
        return { state, action: 'none' };
    }
    if (state.page === 'cheats') {
        // Как на странице controls: Esc / Start (toggle) и B (back) возвращают в корень; O тоже возвращает в корень.
        if (ev.cheatMenu || ev.toggle || ev.back) {
            return { state: { open: true, page: 'menu', selectedIndex: 0 }, action: 'none' };
        }
        const count = CHEAT_IDS.length;
        const idx = Math.max(0, Math.min(count - 1, state.selectedIndex));
        const clampedState = idx === state.selectedIndex ? state : { ...state, selectedIndex: idx };
        const dir = (ev.down ? 1 : 0) - (ev.up ? 1 : 0);
        if (dir !== 0) {
            return {
                state: { ...state, selectedIndex: (((idx + dir) % count) + count) % count },
                action: 'none'
            };
        }
        if (ev.confirm || ev.left || ev.right) {
            const cheat = CHEAT_IDS[idx];
            return {
                state: clampedState,
                action: 'none',
                cheatToggle: { cheat, enabled: !(cheats?.[cheat] ?? false) }
            };
        }
        return { state: clampedState, action: 'none' };
    }
    if (ev.toggle || ev.back) return { state: initialPauseMenuState(), action: 'closed' };
    if (ev.cheatMenu) return { state: { open: true, page: 'cheats', selectedIndex: 0 }, action: 'none' };

    const count = PAUSE_MENU_ITEM_COUNT;
    const idx = Math.max(0, Math.min(count - 1, state.selectedIndex));
    const clampedState = idx === state.selectedIndex ? state : { ...state, selectedIndex: idx };
    const item = PAUSE_MENU_ITEMS[idx];
    if (ev.confirm) {
        if (item.id === 'controls') {
            return { state: { open: true, page: 'controls', selectedIndex: idx }, action: 'none' };
        }
        if (item.id === 'continue') {
            return { state: initialPauseMenuState(), action: 'closed' };
        }
        if (item.id === 'graphics') {
            return { state: clampedState, action: 'none', graphicsToggle: true };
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
        if (item.id === 'sfx' || item.id === 'music') {
            return {
                state: clampedState,
                action: 'none',
                volumeStep: { target: item.id, deltaPercent: hDir * VOLUME_STEP_PERCENT }
            };
        }
        if (item.id === 'graphics') {
            return { state: clampedState, action: 'none', graphicsToggle: true };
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
    'Esc / Start (9) — меню',
    'O (в меню) — меню читов'
].join('\n');

export const CHEAT_MENU_LABELS: Record<CheatId, string> = {
    infiniteAmmo: 'Бесконечный магазин',
    oneShot: 'Один выстрел - один труп',
    infiniteStamina: 'Бесконечная выносливость',
    invincible: 'Бессмертие'
};

export function menuItemLabel(itemId: PauseMenuItemId, volumes: VolumeSettings, graphics: GraphicsQuality): string {
    const base = PAUSE_MENU_ITEMS.find((item) => item.id === itemId)?.label ?? itemId;
    if (itemId === 'sfx') return `${base}: ${clampVolumePercent(volumes.sfx)}%`;
    if (itemId === 'music') return `${base}: ${clampVolumePercent(volumes.music)}%`;
    if (itemId === 'graphics') return `${base}: ${graphics === 'low' ? 'Низкая' : 'Обычная'}`;
    return base;
}

export type MenuDiagnostics = {
    pingMs: number | null;
    serverP95Ms: number | null;
    serverP99Ms: number | null;
};

export function formatMenuDiagnosticsLine(diagnostics?: MenuDiagnostics | null): string {
    const pingMs = diagnostics?.pingMs ?? null;
    const p95Ms = diagnostics?.serverP95Ms ?? null;
    const p99Ms = diagnostics?.serverP99Ms ?? null;
    const pingText = pingMs !== null && Number.isFinite(pingMs) ? `${Math.round(Math.max(0, pingMs))} мс` : '—';
    const serverText =
        p95Ms !== null && p99Ms !== null && Number.isFinite(p95Ms) && Number.isFinite(p99Ms)
            ? `${Math.max(0, p95Ms).toFixed(1)} / ${Math.max(0, p99Ms).toFixed(1)} мс`
            : '—';
    return `Пинг: ${pingText} · Сервер P95/P99 (5 мин): ${serverText}`;
}

export function computePauseMenuView(
    state: PauseMenuState,
    volumes: VolumeSettings = defaultVolumeSettings(),
    graphics: GraphicsQuality = 'normal',
    commitHash: string = import.meta.env.VITE_COMMIT_HASH,
    diagnostics?: MenuDiagnostics | null,
    cheats?: CheatFlags
): HudMenuPayload {
    if (!state.open) return { visible: false, page: 'menu', title: '', body: '', footer: '' };
    const hashText = typeof commitHash === 'string' && commitHash.length > 0 ? commitHash : 'dev';
    if (state.page === 'controls') {
        return {
            visible: true,
            page: 'controls',
            title: 'Управление',
            body: CONTROLS_TEXT,
            footer: 'Esc / B / Start — назад'
        };
    }
    if (state.page === 'cheats') {
        const baseFooter = `↑/↓ — выбор · Enter / ←/→ — вкл/выкл · O / Esc — назад\nСборка: ${hashText}`;
        return {
            visible: true,
            page: 'cheats',
            title: 'Читы',
            body: CHEAT_IDS.map(
                (id, i) =>
                    `${i === state.selectedIndex ? '▸ ' : '  '}${CHEAT_MENU_LABELS[id]}: ${cheats?.[id] ? 'ВКЛ' : 'ВЫКЛ'}`
            ).join('\n'),
            footer: diagnostics ? `${baseFooter}\n${formatMenuDiagnosticsLine(diagnostics)}` : baseFooter
        };
    }
    const baseFooter =
        '↑/↓ — выбор · ←/→ — настройка · Enter / A — действие · Esc / Start — закрыть\nСборка: ' + hashText;
    return {
        visible: true,
        page: 'menu',
        title: 'Меню (сервер не на паузе)',
        body: PAUSE_MENU_ITEMS.map(
            (item, i) => (i === state.selectedIndex ? '▸ ' : '  ') + menuItemLabel(item.id, volumes, graphics)
        ).join('\n'),
        footer: diagnostics ? `${baseFooter}\n${formatMenuDiagnosticsLine(diagnostics)}` : baseFooter
    };
}

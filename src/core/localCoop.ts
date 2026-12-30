import { COOP_GROUP_MAX_MEMBERS } from '../../shared/constants.ts';
import { computeRequiredViewRadius } from '../../shared/viewRadius.ts';

export const MAX_LOCAL_PLAYERS = COOP_GROUP_MAX_MEMBERS;

/** Цвета меток P1–P4 над локальными героями и их статусных строк на HUD (порядок = индекс слота 0..3). */
export const LOCAL_SLOT_COLORS = ['#ffffff', '#6ee7ff', '#ffd166', '#a8ff78'] as const;

/** Пороги мягкой подсказки «Подойдите ближе друг к другу» (масштаб камеры относительно базового 0.5×DPR, с гистерезисом). */
export const COOP_ZOOM_HINT_ENTER = 0.25;
export const COOP_ZOOM_HINT_EXIT = 0.28;

/**
 * Криптостойкий id группы совместного входа (36 символов UUID или 32 hex из 16 байт).
 * Без Web Crypto возвращает undefined — клиент входит без coopGroup (обычный chooseSpawn), без угадываемого fallback.
 */
export function makeCoopGroupId(): string | undefined {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    if (c && typeof c.getRandomValues === 'function') {
        const bytes = c.getRandomValues(new Uint8Array(16));
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return undefined;
}

export type LobbyDevice = { kind: 'keyboard' } | { kind: 'gamepad'; padIndex: number };

export type LobbyPadRaw = { padIndex: number; a: boolean; b: boolean; start: boolean };
export type LobbyRawInput = { enter: boolean; backspace: boolean; pads: LobbyPadRaw[] };

export type LobbyState = { players: LobbyDevice[]; started: boolean };

const deviceEquals = (a: LobbyDevice, b: LobbyDevice): boolean =>
    a.kind === b.kind && (a.kind === 'keyboard' || (b.kind === 'gamepad' && a.padIndex === b.padIndex));

/** Локальное лобби «нажми кнопку, чтобы добавить игрока»: серверу до старта вообще не шлётся hello. */
export class LobbyMenuTracker {
    private playersList: LobbyDevice[] = [];
    private startedFlag = false;
    private prev: LobbyRawInput = { enter: false, backspace: false, pads: [] };

    get state(): LobbyState {
        return { players: this.playersList.slice(), started: this.startedFlag };
    }

    /** Возвращает true только в кадре перехода лобби в игру (добавлен хотя бы 1 игрок). */
    update(raw: LobbyRawInput): boolean {
        const prevPads = new Map(this.prev.pads.map((p) => [p.padIndex, p]));
        const pads = raw.pads
            .toSorted((a, b) => a.padIndex - b.padIndex)
            .map((p) => {
                const before = prevPads.get(p.padIndex);
                return {
                    padIndex: p.padIndex,
                    aEdge: p.a && !(before?.a ?? false),
                    bEdge: p.b && !(before?.b ?? false),
                    startEdge: p.start && !(before?.start ?? false)
                };
            });
        const enterEdge = raw.enter && !this.prev.enter;
        const backspaceEdge = raw.backspace && !this.prev.backspace;
        this.prev = {
            enter: raw.enter,
            backspace: raw.backspace,
            pads: raw.pads.map((p) => ({ ...p }))
        };
        if (this.startedFlag) return false;

        if (backspaceEdge) this.playersList.pop();
        for (const p of pads) {
            if (!p.bEdge) continue;
            const idx = this.playersList.findIndex((d) => d.kind === 'gamepad' && d.padIndex === p.padIndex);
            if (idx >= 0) this.playersList.splice(idx, 1);
        }

        if (enterEdge) {
            if (!this.playersList.some((d) => d.kind === 'keyboard') && this.playersList.length < MAX_LOCAL_PLAYERS) {
                this.playersList.push({ kind: 'keyboard' });
            } else if (this.playersList.length > 0) {
                this.startedFlag = true;
                return true;
            }
        }

        for (const p of pads) {
            const device: LobbyDevice = { kind: 'gamepad', padIndex: p.padIndex };
            const joined = this.playersList.some((d) => deviceEquals(d, device));
            if (p.aEdge) {
                if (!joined && this.playersList.length < MAX_LOCAL_PLAYERS) {
                    this.playersList.push(device);
                    continue;
                }
                if (joined && this.playersList.length > 0) {
                    this.startedFlag = true;
                    return true;
                }
            }
            if (p.startEdge && joined && this.playersList.length > 0) {
                this.startedFlag = true;
                return true;
            }
        }
        return false;
    }
}

export function computeLobbyMenuView(state: LobbyState): { title: string; body: string; footer: string } {
    const lines = [
        'Добавить персонажа:',
        '• Enter — игрок на клавиатуре и мыши',
        '• A на геймпаде — игрок на этом геймпаде',
        '• Backspace / B — убрать из лобби',
        '',
        `Игроки (${state.players.length} из ${MAX_LOCAL_PLAYERS}):`
    ];
    if (state.players.length === 0) {
        lines.push('Пока никого нет — нажмите Enter или A.');
    } else {
        state.players.forEach((d, i) => {
            lines.push(
                `${i + 1}. ${d.kind === 'keyboard' ? 'Клавиатура + мышь' : `Геймпад ${d.padIndex + 1}`} — готов`
            );
        });
    }
    return {
        title: 'Вход игроков — можно вдвоём',
        body: lines.join('\n'),
        footer:
            state.players.length > 0
                ? 'Зайти всем вместе: повторный Enter · повторный A или Start на геймпаде'
                : 'Нажмите кнопку на клавиатуре или геймпаде, чтобы добавить игрока'
    };
}

/** Общая камера локального кооператива: держит точки в кадре (80% вьюпорта) и никогда не выходит за пределы арены. */
export function computeCoopCameraView(
    points: readonly { x: number; y: number }[],
    viewWidthPx: number,
    viewHeightPx: number,
    baseZoom: number,
    worldSize: number
): { x: number; y: number; zoom: number } {
    if (points.length === 0) return { x: worldSize / 2, y: worldSize / 2, zoom: baseZoom };
    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
    for (const p of points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const fitZoom = Math.min(baseZoom, (viewWidthPx * 0.8) / spanX, (viewHeightPx * 0.8) / spanY);
    const minFloorZoom = Math.max(0.01, baseZoom * 0.01);
    const zoom = Number.isFinite(fitZoom) && fitZoom > 0 ? Math.max(minFloorZoom, fitZoom) : baseZoom;
    const halfW = viewWidthPx / zoom / 2;
    const halfH = viewHeightPx / zoom / 2;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    // zoom <= fitZoom гарантирует span <= 0.8 * worldSpan: точки остаются в кадре при любом клампе центра.
    const cx = 2 * halfW <= worldSize ? Math.min(worldSize - halfW, Math.max(halfW, midX)) : worldSize / 2;
    const cy = 2 * halfH <= worldSize ? Math.min(worldSize - halfH, Math.max(halfH, midY)) : worldSize / 2;
    return { x: cx, y: cy, zoom };
}

export function computeSlotStatusText(input: {
    slotNumber: number;
    deviceKind: LobbyDevice['kind'];
    ready: boolean;
    connectionState: string;
    isDead: boolean;
    respawnRemainingMs: number;
    /** В коопе всегда подписывать «Игрок N» под панелью, даже когда слот жив и подключён. */
    showLabel?: boolean;
}): string {
    const prefix = `Игрок ${input.slotNumber}`;
    if (!input.ready) {
        if (input.connectionState === 'replaced' || input.connectionState === 'version-mismatch')
            return `${prefix}: переподключитесь (F5)`;
        if (input.connectionState === 'server-full') return `${prefix}: сервер полон`;
        return `${prefix}: подключение…`;
    }
    if (input.isDead) {
        if (input.respawnRemainingMs > 0) {
            return `${prefix}: возрождение через ${Math.ceil(input.respawnRemainingMs / 1000)} с`;
        }
        return `${prefix}: ${input.deviceKind === 'keyboard' ? 'Enter' : 'A'} — возрождение`;
    }
    return input.showLabel ? prefix : '';
}

/**
 * Следующий кадр общей камеры коопа: отдаление применяется СРАЗУ (при внезапном разлёте/респавне никто не уходит за край
 * кадра, пока камера догоняет), приближение и центр сглаживаются экспоненциально. После сглаживания центр ограничивается
 * интервалом, в котором все точки остаются в кадре, а камера — в пределах арены.
 */
export function stepCoopCamera(
    prev: { x: number; y: number; zoom: number } | null,
    points: readonly { x: number; y: number }[],
    viewWidthPx: number,
    viewHeightPx: number,
    baseZoom: number,
    worldSize: number,
    dtSec: number
): { x: number; y: number; zoom: number } {
    const target = computeCoopCameraView(points, viewWidthPx, viewHeightPx, baseZoom, worldSize);
    if (!prev) return target;
    const k = dtSec > 0 ? 1 - Math.exp(-dtSec * 8) : 1;
    const zoom = target.zoom < prev.zoom ? target.zoom : prev.zoom + (target.zoom - prev.zoom) * k;
    let x = prev.x + (target.x - prev.x) * k;
    let y = prev.y + (target.y - prev.y) * k;
    if (points.length > 0) {
        let minX = Infinity,
            maxX = -Infinity,
            minY = Infinity,
            maxY = -Infinity;
        for (const p of points) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
        }
        const halfW = viewWidthPx / zoom / 2;
        const halfH = viewHeightPx / zoom / 2;
        if (2 * halfW >= worldSize) {
            x = worldSize / 2;
        } else {
            const loX = Math.max(halfW, maxX - halfW);
            const hiX = Math.min(worldSize - halfW, minX + halfW);
            if (loX <= hiX) x = Math.min(hiX, Math.max(loX, x));
        }
        if (2 * halfH >= worldSize) {
            y = worldSize / 2;
        } else {
            const loY = Math.max(halfH, maxY - halfH);
            const hiY = Math.min(worldSize - halfH, minY + halfH);
            if (loY <= hiY) y = Math.min(hiY, Math.max(loY, y));
        }
    }
    return { x, y, zoom };
}

/**
 * Поля input (viewRadius/viewHalfWidth/viewHalfHeight) для коопа с общим экраном.
 * Сервер восстанавливает прямоугольник экрана вокруг тела КАЖДОГО игрока (self.x, self.y), поэтому половины считаются от
 * тела игрока так, чтобы прямоугольник накрыл ВЕСЬ реально видимый участок арены [left..right]×[top..bottom] (общий экран
 * камеры, обрезанный границами мира). При этом halfW/halfH ≤ worldSize и hypot(halfW, halfH) ≤ worldSize*√2 ≈ 8688 <
 * MAX_VIEW_RADIUS = 8896 — валидатор принимает пакет целиком, сервер не сбрасывает половины в null, а круг viewRadius
 * (с запасом VIEW_RADIUS_MARGIN_PX) покрывает весь видимый прямоугольник для RecipientDelta.
 */
export function computeCoopViewBounds(
    viewCenter: { x: number; y: number },
    displayWidth: number,
    displayHeight: number,
    bodyPos: { x: number; y: number },
    worldSize: number
): { viewRadius: number; viewHalfWidth: number; viewHalfHeight: number } {
    const clampWorld = (v: number): number =>
        Number.isFinite(v) ? Math.min(worldSize, Math.max(0, v)) : worldSize / 2;
    const cx = clampWorld(viewCenter.x);
    const cy = clampWorld(viewCenter.y);
    const bx = clampWorld(bodyPos.x);
    const by = clampWorld(bodyPos.y);
    const hw0 = Number.isFinite(displayWidth) && displayWidth > 0 ? displayWidth / 2 : worldSize;
    const hh0 = Number.isFinite(displayHeight) && displayHeight > 0 ? displayHeight / 2 : worldSize;
    const left = clampWorld(cx - hw0);
    const right = Math.max(left, clampWorld(cx + hw0));
    const top = clampWorld(cy - hh0);
    const bottom = Math.max(top, clampWorld(cy + hh0));
    const halfW = Math.max(1, right - bx, bx - left);
    const halfH = Math.max(1, bottom - by, by - top);
    const viewRadius = computeRequiredViewRadius(
        { x: bx - halfW, y: by - halfH, width: 2 * halfW, height: 2 * halfH },
        bx,
        by
    );
    return { viewRadius, viewHalfWidth: halfW, viewHalfHeight: halfH };
}

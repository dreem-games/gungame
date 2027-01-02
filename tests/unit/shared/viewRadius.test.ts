import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DEFAULT_VIEW_RADIUS,
    MAX_VIEW_RADIUS,
    MIN_VIEW_RADIUS,
    PLAYER_RADIUS,
    VIEW_RADIUS_MARGIN_PX,
    VIEW_RADIUS_STEP_PX,
    WALL_THICKNESS,
    WORLD_SIZE,
    clampViewRadius
} from '../../../shared/constants.ts';
import { parseClientCommand } from '../../../shared/validators.ts';
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../../shared/viewRadius.ts';
import { baseInput, makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

const ZOOM = 0.5;
const RESOLUTIONS: ReadonlyArray<readonly [number, number]> = [
    [1280, 720],
    [1920, 1080],
    [2560, 1440],
    [3440, 1440],
    [3840, 2160]
];

// Exact Phaser BaseCamera.clampX/Y + Camera.preRender formula (origin = 0.5) for a camera bounded by the map.
function phaserWorldView(screenW: number, screenH: number, heroX: number, heroY: number) {
    const dw = screenW / ZOOM;
    const dh = screenH / ZOOM;
    const bx0 = (dw - screenW) / 2;
    const bx1 = Math.max(bx0, bx0 + WORLD_SIZE - dw);
    const by0 = (dh - screenH) / 2;
    const by1 = Math.max(by0, by0 + WORLD_SIZE - dh);
    const sx = Math.min(bx1, Math.max(bx0, heroX - screenW / 2));
    const sy = Math.min(by1, Math.max(by0, heroY - screenH / 2));
    return {
        x: sx + screenW / 2 - screenW / 2 / ZOOM,
        y: sy + screenH / 2 - screenH / 2 / ZOOM,
        width: dw,
        height: dh
    };
}

// Model of worldView fitted inside the map (or centered on it if the screen is wider than the arena).
function fittedWorldView(screenW: number, screenH: number, heroX: number, heroY: number) {
    const dw = screenW / ZOOM;
    const dh = screenH / ZOOM;
    const x = dw >= WORLD_SIZE ? (WORLD_SIZE - dw) / 2 : Math.min(WORLD_SIZE - dw, Math.max(0, heroX - dw / 2));
    const y = dh >= WORLD_SIZE ? (WORLD_SIZE - dh) / 2 : Math.min(WORLD_SIZE - dh, Math.max(0, heroY - dh / 2));
    return { x, y, width: dw, height: dh };
}

function assertCoversAllCorners(
    view: { x: number; y: number; width: number; height: number },
    ox: number,
    oy: number,
    label: string
): number {
    const radius = computeRequiredViewRadius(view, ox, oy);
    const corners: Array<[number, number]> = [
        [view.x, view.y],
        [view.x + view.width, view.y],
        [view.x, view.y + view.height],
        [view.x + view.width, view.y + view.height]
    ];
    for (const [cx, cy] of corners) {
        const dist = Math.hypot(cx - ox, cy - oy);
        assert.ok(
            dist + VIEW_RADIUS_MARGIN_PX <= radius,
            `${label}: угол (${cx}, ${cy}) на ${dist.toFixed(2)} + margin ${VIEW_RADIUS_MARGIN_PX} вне radius ${radius}`
        );
    }
    assert.ok(radius >= MIN_VIEW_RADIUS && radius <= MAX_VIEW_RADIUS, `${label}: radius ${radius} вне клэмпа`);
    if (radius > MIN_VIEW_RADIUS && radius < MAX_VIEW_RADIUS) {
        assert.equal(radius % VIEW_RADIUS_STEP_PX, 0, `${label}: radius ${radius} не кратен шагу`);
    }
    return radius;
}

test('computeRequiredViewRadius: все 4 угла worldView с запасом >= VIEW_RADIUS_MARGIN_PX для 5 разрешений в центре и у краёв/углов', () => {
    assert.equal(MIN_VIEW_RADIUS, 1400);
    assert.ok(MAX_VIEW_RADIUS > 2900, `MAX_VIEW_RADIUS=${MAX_VIEW_RADIUS} должен быть выше старого потолка 2900`);
    assert.equal(MAX_VIEW_RADIUS % VIEW_RADIUS_STEP_PX, 0);
    assert.ok(VIEW_RADIUS_MARGIN_PX >= 160);

    const minHero = WALL_THICKNESS + PLAYER_RADIUS;
    const maxHero = WORLD_SIZE - WALL_THICKNESS - PLAYER_RADIUS;
    const positions: Array<[string, number, number]> = [
        ['center', WORLD_SIZE / 2, WORLD_SIZE / 2],
        ['left-mid', minHero, WORLD_SIZE / 2],
        ['right-mid', maxHero, WORLD_SIZE / 2],
        ['top-mid', WORLD_SIZE / 2, minHero],
        ['bottom-mid', WORLD_SIZE / 2, maxHero],
        ['TL', minHero, minHero],
        ['TR', maxHero, minHero],
        ['BL', minHero, maxHero],
        ['BR', maxHero, maxHero],
        ['TL-bevel-free', minHero, minHero + 376],
        ['BR-bevel-free', maxHero - 376, maxHero - 376]
    ];

    for (const [w, h] of RESOLUTIONS) {
        for (const [pName, hx, hy] of positions) {
            for (const [modelName, makeView] of [
                ['phaser', phaserWorldView],
                ['fitted', fittedWorldView]
            ] as const) {
                const view = makeView(w, h, hx, hy);
                const label = `${w}x${h}/${pName}/${modelName}`;
                const r = assertCoversAllCorners(view, hx, hy, label);
                for (let repeat = 0; repeat < 3; repeat++) {
                    assert.equal(computeRequiredViewRadius(view, hx, hy), r, `${label}: недетерминизм`);
                }
            }
        }
    }
});

test('computeRequiredViewRadius: 2560×1440 у угла требует радиуса выше 2900, а центр закрывается минимумом/малым радиусом', () => {
    const minHero = WALL_THICKNESS + PLAYER_RADIUS;
    const tlView = phaserWorldView(2560, 1440, minHero, minHero + 376);
    const tlRadius = computeRequiredViewRadius(tlView, minHero, minHero + 376);
    assert.ok(tlRadius > 2900, `2560×1440 у угла должен требовать >2900, получено ${tlRadius}`);

    const tinyView = { x: 3000, y: 3000, width: 200, height: 100 };
    assert.equal(computeRequiredViewRadius(tinyView, 3050, 3030), MIN_VIEW_RADIUS);
});

test('computeRequiredViewRadius: округление только вверх до VIEW_RADIUS_STEP_PX без потери точного запаса', () => {
    assert.equal(VIEW_RADIUS_STEP_PX, 64);
    assert.equal(VIEW_RADIUS_MARGIN_PX, 256);
    // hypot(1920, 2560) = exactly 3200; +256 = 3456 is divisible by 64, so no extra step is added.
    const exact = computeRequiredViewRadius({ x: 0, y: 0, width: 1920, height: 2560 }, 0, 0);
    assert.equal(exact, 3456);
    // A slightly larger rectangle: a fractional excess must round up to the next step, not down.
    const slightlyLarger = computeRequiredViewRadius({ x: 0, y: 0, width: 1921, height: 2560 }, 0, 0);
    assert.equal(slightlyLarger, 3456 + VIEW_RADIUS_STEP_PX);
    assert.ok(slightlyLarger >= Math.hypot(1921, 2560) + VIEW_RADIUS_MARGIN_PX);
});

test('computeRequiredViewRadius: монотонность при расширении worldView и удалении точки отсчёта, клэмп сверху', () => {
    const ox = WORLD_SIZE / 2;
    const oy = WORLD_SIZE / 2;
    let prev = 0;
    for (let size = 200; size <= 16_000; size += 200) {
        const view = { x: ox - size / 2, y: oy - size / 2, width: size, height: size };
        const r = computeRequiredViewRadius(view, ox, oy);
        assert.ok(r >= prev, `монотонность по размеру нарушена при size=${size}: ${prev} -> ${r}`);
        prev = r;
    }
    assert.equal(prev, MAX_VIEW_RADIUS);
    assert.equal(
        computeRequiredViewRadius({ x: -50_000, y: -50_000, width: 100_000, height: 100_000 }, ox, oy),
        MAX_VIEW_RADIUS
    );

    const fixed = { x: 2000, y: 2000, width: 1000, height: 1000 };
    let prevOriginR = computeRequiredViewRadius(fixed, 3000, 2000);
    for (let x = 3000; x <= 20_000; x += 250) {
        const r = computeRequiredViewRadius(fixed, x, 2000);
        assert.ok(r >= prevOriginR, `монотонность по сдвигу origin нарушена при x=${x}: ${prevOriginR} -> ${r}`);
        prevOriginR = r;
    }
});

test('computeRequiredViewRadius: нечисловой вход возвращает безопасный дефолт в пределах клэмпа', () => {
    const okView = { x: 100, y: 100, width: 2000, height: 1000 };
    for (const bad of [NaN, Infinity, -Infinity]) {
        assert.equal(computeRequiredViewRadius(okView, bad, 500), DEFAULT_VIEW_RADIUS);
        assert.equal(computeRequiredViewRadius(okView, 500, bad), DEFAULT_VIEW_RADIUS);
        assert.equal(computeRequiredViewRadius({ ...okView, width: bad }, 500, 500), DEFAULT_VIEW_RADIUS);
        assert.equal(computeRequiredViewRadius({ ...okView, x: bad }, 500, 500), DEFAULT_VIEW_RADIUS);
    }
});

test('clampViewRadius: минимум 1400, поднятый потолок MAX_VIEW_RADIUS, 2900 не потолок, нечисловые -> DEFAULT_VIEW_RADIUS', () => {
    assert.equal(clampViewRadius(0), MIN_VIEW_RADIUS);
    assert.equal(clampViewRadius(-500), MIN_VIEW_RADIUS);
    assert.equal(clampViewRadius(10), MIN_VIEW_RADIUS);
    assert.equal(clampViewRadius(MIN_VIEW_RADIUS), MIN_VIEW_RADIUS);
    assert.equal(clampViewRadius(2900), 2900, '2900 больше не должен быть потолком');
    assert.equal(clampViewRadius(4000), 4000);
    assert.equal(clampViewRadius(MAX_VIEW_RADIUS), MAX_VIEW_RADIUS);
    assert.equal(clampViewRadius(MAX_VIEW_RADIUS + 1), MAX_VIEW_RADIUS);
    assert.equal(clampViewRadius(10_000_000), MAX_VIEW_RADIUS);
    assert.equal(clampViewRadius(NaN), DEFAULT_VIEW_RADIUS);
    assert.equal(clampViewRadius(Infinity), DEFAULT_VIEW_RADIUS);
    assert.equal(clampViewRadius(-Infinity), DEFAULT_VIEW_RADIUS);
});

test('World.applyInput: серверный кламп viewRadius на [MIN_VIEW_RADIUS, MAX_VIEW_RADIUS], NaN/Infinity/undefined — no-op', () => {
    const world = makeCleanWorld();
    const player = placePlayer(world, 'vr-clamp', 3000, 3000);
    let seq = 1;
    const applyRadius = (viewRadius?: number): number => {
        world.applyInput(player, {
            ...baseInput({ seq: seq++ }),
            ...(viewRadius !== undefined ? { viewRadius } : {})
        });
        return player.viewRadius;
    };

    assert.equal(player.viewRadius, DEFAULT_VIEW_RADIUS);
    assert.equal(applyRadius(), DEFAULT_VIEW_RADIUS, 'input без viewRadius не меняет радиус');
    assert.equal(applyRadius(10), MIN_VIEW_RADIUS);
    assert.equal(applyRadius(-100), MIN_VIEW_RADIUS);
    assert.equal(applyRadius(2900), 2900, '2900 проходит без обрезания');
    assert.equal(applyRadius(5200), 5200, 'промежуточный большой радиус 5200 проходит без обрезания');
    assert.equal(applyRadius(10_000_000), MAX_VIEW_RADIUS, 'огромный viewRadius прижимается к MAX_VIEW_RADIUS');
    assert.equal(applyRadius(NaN), MAX_VIEW_RADIUS, 'NaN игнорируется applyInput (как раньше)');
    assert.equal(applyRadius(Infinity), MAX_VIEW_RADIUS, 'Infinity игнорируется applyInput (как раньше)');
    assert.equal(applyRadius(1400), MIN_VIEW_RADIUS);
});

test('parseClientCommand: валидатор viewRadius пропускает любые конечные числа на серверный кламп и отклоняет мусор', () => {
    const base = {
        v: 3,
        type: 'input',
        seq: 1,
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false
    };
    for (const good of [10_000_000, -50, 0, 2900, 4000, 0.5]) {
        const res = parseClientCommand({ ...base, viewRadius: good });
        assert.equal(res.ok, true, `viewRadius=${good} должен проходить валидатор`);
        if (res.ok && res.command.type === 'input') {
            assert.equal(res.command.viewRadius, good);
        }
    }
    const noRadius = parseClientCommand({ ...base });
    assert.equal(noRadius.ok, true);
    if (noRadius.ok && noRadius.command.type === 'input') {
        assert.equal(noRadius.command.viewRadius, undefined);
    }
    for (const bad of [null, NaN, Infinity, -Infinity, '5000', true]) {
        assert.deepEqual(parseClientCommand({ ...base, viewRadius: bad }), { ok: false, reason: 'invalid' });
    }
    const hugeJson = JSON.stringify({ ...base, viewRadius: 1000 }).replace('"viewRadius":1000', '"viewRadius":1e999');
    assert.deepEqual(parseClientCommand(JSON.parse(hugeJson)), { ok: false, reason: 'invalid' });
});

// Independent reference implementation based on Phaser BaseCamera.clampX/Y + Camera.preRender (does not call shared code):
function phaserPreRenderReference(
    fx: number,
    fy: number,
    hw: number,
    hh: number,
    zoom: number,
    worldSize: number
): { x: number; y: number; width: number; height: number } {
    const originXRel = 0.5;
    const width = 2 * hw * zoom;
    const height = 2 * hh * zoom;
    const originX = width * originXRel;
    const originY = height * originXRel;
    const dw = width / zoom;
    const dh = height / zoom;
    const clampAxis = (x: number, d: number, span: number): number => {
        const bx = (d - span) / 2;
        const bw = Math.max(bx, bx + worldSize - d);
        if (x < bx) return bx;
        if (x > bw) return bw;
        return x;
    };
    const sx = clampAxis(fx - originX, dw, width);
    const sy = clampAxis(fy - originY, dh, height);
    const vwx = sx + originX - originX / zoom;
    const vwy = sy + originY - originY / zoom;
    return { x: vwx, y: vwy, width: dw, height: dh };
}

test('computeClampedWorldViewRect: независимая сверка с алгеброй BaseCamera.clampX/Y + Camera.preRender (Phaser 4) по свипу', () => {
    const hwValues = [320, 720, 1280, 2560, 4000]; // 2*4000 = 8000 > WORLD_SIZE (screen is wider than the arena)
    const hhValues = [180, 360, 720, 1440, 3300]; // 2*3300 = 6600 > WORLD_SIZE
    const zoomValues = [0.5, 0.75, 1];
    let checks = 0;
    let maxAbsErr = 0;
    for (const hw of hwValues) {
        for (const hh of hhValues) {
            for (const zoom of zoomValues) {
                const xs = [-500, 0, hw, WORLD_SIZE - hw, WORLD_SIZE, WORLD_SIZE + 500];
                for (let x = -500; x <= WORLD_SIZE + 500; x += 137) xs.push(x);
                const ys = [-500, 0, hh, WORLD_SIZE - hh, WORLD_SIZE, WORLD_SIZE + 500, 500, 3072, 5700];
                for (const fx of xs) {
                    for (const fy of ys) {
                        const got = computeClampedWorldViewRect(fx, fy, hw, hh, WORLD_SIZE);
                        const ref = phaserPreRenderReference(fx, fy, hw, hh, zoom, WORLD_SIZE);
                        const ex = Math.abs(got.x - ref.x);
                        const ey = Math.abs(got.y - ref.y);
                        maxAbsErr = Math.max(maxAbsErr, ex, ey);
                        assert.ok(
                            ex <= 1e-9 && ey <= 1e-9,
                            `расхождение с Phaser preRender при fx=${fx}, fy=${fy}, hw=${hw}, hh=${hh}, zoom=${zoom}: got=${JSON.stringify(got)} ref=${JSON.stringify(ref)}`
                        );
                        assert.equal(got.width, 2 * hw);
                        assert.equal(got.height, 2 * hh);
                        checks++;
                    }
                }
            }
        }
    }
    assert.ok(checks > 20_000, `массовый свип выполнен: ${checks} точек, maxAbsErr=${maxAbsErr}`);

    const r = computeClampedWorldViewRect(1100, 1100, 2560, 1440, WORLD_SIZE);
    assert.deepEqual(r, { x: 0, y: 0, width: 5120, height: 2880 });
    assert.equal(computeRequiredViewRadius(r, 1100, 1100), 4672);
});

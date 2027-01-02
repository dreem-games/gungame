import { castRay, colliderFromState } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import type { GameEvent, SnapshotMessage } from '../../shared/protocol.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import { DEPTHS } from '../../src/view/depths.ts';

import { expect, expectNoErrors, openAndWaitReady, setBloodForE2E, test, waitBrowserMs } from './fixtures.ts';

// Expected contract values as literals (do not import bloodFx.ts in the Node runner: it pulls in Phaser via objectView.ts).
const BLOOD_PIERCE_REACH_PX = 520;
const BLOOD_PIERCE_TTL_MS = 650;

function isClearGround(x: number, y: number, radius: number, colliders: readonly ColliderShape[]): boolean {
    for (const s of colliders) {
        if (s.id.startsWith('border-')) continue;
        if (s.kind === 'circle') {
            if (Math.hypot(x - s.x, y - s.y) < s.r + radius) return false;
        } else {
            const c = Math.cos(s.angle);
            const sn = Math.sin(s.angle);
            const lx = (x - s.x) * c + (y - s.y) * sn;
            const ly = -(x - s.x) * sn + (y - s.y) * c;
            const dx = Math.max(0, Math.abs(lx) - s.halfW);
            const dy = Math.max(0, Math.abs(ly) - s.halfH);
            if (Math.hypot(dx, dy) < radius) return false;
        }
    }
    return true;
}

test('Кровь на вылете винтовки+: стойкий след на земле и пятна на ящике переживают струю в реальном рендере', async ({
    page,
    errors
}, testInfo) => {
    await setBloodForE2E(page.context(), true);
    const self = await openAndWaitReady(page);

    const sceneObjects = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        return gs.network.getVisibleObjects().map((o) => ({
            id: o.id,
            type: o.type,
            x: o.x,
            y: o.y,
            rotation: o.rotation,
            radius: o.radius
        }));
    });
    const colliders = sceneObjects.map((o) => colliderFromState(o)).filter((c): c is ColliderShape => c !== null);

    const boxes = sceneObjects
        .filter((o) => o.type === 'box')
        .toSorted((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y));
    expect(boxes.length, 'на карте есть ящики').toBeGreaterThan(0);
    const box = boxes[0];
    if (!box) return;

    // Find a shot direction toward this crate: the piercing point is in the open and its ray hits the selected box.
    let crateShot: { x: number; y: number; angle: number } | null = null;
    for (let k = 0; k < 32 && !crateShot; k++) {
        const angle = (k * Math.PI * 2) / 32;
        const ux = Math.cos(angle);
        const uy = Math.sin(angle);
        const sx = box.x - ux * 210;
        const sy = box.y - uy * 210;
        if (!isClearGround(sx, sy, 46, colliders)) continue;
        const hit = castRay(sx, sy, ux, uy, BLOOD_PIERCE_REACH_PX, colliders);
        if (hit.hit?.id !== box.id || hit.dist < 120 || hit.dist > 240) continue;
        crateShot = { x: sx, y: sy, angle };
    }
    expect(crateShot, 'найден луч пробития, упирающийся в реальный ящик').not.toBeNull();

    // A point and direction on open ground without cover within blood splatter range.
    let groundShot: { x: number; y: number; angle: number } | null = null;
    for (let r = 0; r < 6 && !groundShot; r++) {
        for (let k = 0; k < 16 && !groundShot; k++) {
            const a = (k * Math.PI) / 8;
            const cx = box.x + Math.cos(a) * (420 + r * 160);
            const cy = box.y + Math.sin(a) * (420 + r * 160);
            for (let j = 0; j < 16 && !groundShot; j++) {
                const angle = (j * Math.PI) / 8;
                if (!isClearGround(cx, cy, 50, colliders)) continue;
                const hit = castRay(cx, cy, Math.cos(angle), Math.sin(angle), BLOOD_PIERCE_REACH_PX, colliders);
                if (hit.hit !== null) continue;
                groundShot = { x: cx, y: cy, angle };
            }
        }
    }
    expect(groundShot, 'найдена точка открытой земли без укрытий в конусе следа').not.toBeNull();
    if (!crateShot || !groundShot) return;

    const events: GameEvent[] = [
        {
            type: 'impact',
            id: 'pierce-target-crate',
            x: crateShot.x,
            y: crateShot.y,
            surface: 'flesh',
            pierce: true,
            angle: crateShot.angle
        },
        {
            type: 'impact',
            id: 'zombie-pierce-ground',
            x: groundShot.x,
            y: groundShot.y,
            surface: 'flesh',
            pierce: true,
            angle: groundShot.angle
        }
    ];
    const msg: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: false,
        tick: 0,
        serverTimeMs: 0,
        self,
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events
    };

    const centerX = (crateShot.x + groundShot.x) / 2;
    const centerY = (crateShot.y + groundShot.y) / 2;
    const spawnStats = await page.evaluate(
        ({ snapshot, cx, cy }) => {
            const game = window.__GAME__;
            if (!game) throw new Error('Нет window.__GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            gs.cameras.main.stopFollow();
            gs.cameras.main.centerOn(cx, cy);
            const handler = gs as unknown as { handleSnapshot(m: SnapshotMessage): void };
            handler.handleSnapshot(snapshot);
            const images = gs.children.getAll() as unknown as Array<{
                name: string;
                visible: boolean;
                depth: number;
                x: number;
                y: number;
            }>;
            return {
                burstsVisible: images.filter((i) => i.name === 'bloodPierce' && i.visible).length,
                stainsVisible: images.filter((i) => i.name === 'bloodStain' && i.visible).length
            };
        },
        { snapshot: msg, cx: centerX, cy: centerY }
    );
    expect(spawnStats.burstsVisible, 'при пробитии видны мгновенные струи поверх целей').toBeGreaterThanOrEqual(2);
    expect(spawnStats.stainsVisible, 'сразу ставятся и стойкие пятна на земле/ящике').toBeGreaterThan(10);

    const readStains = () =>
        page.evaluate(
            ({ groundDepth, crateDepth }) => {
                const game = window.__GAME__;
                if (!game) throw new Error('Нет window.__GAME__');
                const gs = game.scene.getScene('GameScene') as GameScene;
                const images = gs.children.getAll() as unknown as Array<{
                    name: string;
                    visible: boolean;
                    active: boolean;
                    depth: number;
                    x: number;
                    y: number;
                }>;
                return {
                    burstsVisible: images.filter((i) => i.name === 'bloodPierce' && i.visible).length,
                    ground: images
                        .filter((i) => i.name === 'bloodStain' && i.depth === groundDepth)
                        .map((i) => ({ x: i.x, y: i.y, visible: i.visible })),
                    onCrate: images
                        .filter((i) => i.name === 'bloodStain' && i.depth === crateDepth)
                        .map((i) => ({ x: i.x, y: i.y, visible: i.visible }))
                };
            },
            { groundDepth: DEPTHS.bloodSplatter, crateDepth: DEPTHS.bloodObject }
        );

    // Wait longer than the short spray TTL: sprays have faded, but blood on the ground and crate remains in place.
    await waitBrowserMs(page, BLOOD_PIERCE_TTL_MS + 350);
    const afterJet = await readStains();
    expect(afterJet.burstsVisible, 'после TTL мгновенная струя погасла').toBe(0);
    expect(afterJet.onCrate.length).toBeGreaterThan(0);
    expect(
        afterJet.onCrate.every((s) => s.visible),
        'пятна на ящике остаются видимыми'
    ).toBe(true);
    const visibleGround = afterJet.ground.filter((s) => s.visible);
    expect(visibleGround.length, 'стойкий след на земле остаётся после струи').toBeGreaterThan(10);
    for (const g of visibleGround) {
        // The ground stain center is outside the crate OBB (it has not crept under the crate sprite).
        const lx = g.x - box.x;
        const ly = g.y - box.y;
        const c = Math.cos(box.rotation);
        const sn = Math.sin(box.rotation);
        const localX = Math.abs(lx * c + ly * sn);
        const localY = Math.abs(-lx * sn + ly * c);
        expect(localX >= 60 || localY >= 60, 'центр земляного пятна не заполз под ящик').toBe(true);
    }

    await waitBrowserMs(page, 600);
    const stillThere = await readStains();
    expect(stillThere.burstsVisible).toBe(0);
    expect(
        stillThere.ground.filter((s) => s.visible).length,
        'след на земле остаётся лежать после струи и между кадрами (TTL 30 с, без перезаписи кольца)'
    ).toBe(visibleGround.length);
    expect(stillThere.onCrate.filter((s) => s.visible).length).toBe(afterJet.onCrate.filter((s) => s.visible).length);

    // Stain centers on the crate lie inside its live view.
    const crateBounds = await page.evaluate((boxId) => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const view = gs.objectViews.get(boxId);
        return view ? { x: view.x, y: view.y } : null;
    }, box.id);
    expect(crateBounds).not.toBeNull();
    for (const s of afterJet.onCrate) {
        expect(Math.hypot(s.x - box.x, s.y - box.y)).toBeLessThan(90);
    }

    // objectViews remain 1:1 with server objects: blood does not enter the object views map.
    const syncClean = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const netIds = gs.network
            .getVisibleObjects()
            .map((o) => o.id)
            .toSorted();
        const viewIds = [...gs.objectViews.keys()].toSorted();
        return netIds.join(',') === viewIds.join(',');
    });
    expect(syncClean, 'objectViews строго 1:1 с серверными объектами').toBe(true);

    // Screenshot of the full game scene in context (crates, ground, arena walls): blood occupies a small part of the frame.
    await page.screenshot({ path: testInfo.outputPath('pierce-blood-ingame.png') });
    expectNoErrors(errors);
});

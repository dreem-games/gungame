import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import type { SelfState } from '../../../shared/protocol.ts';
import type { WeaponId } from '../../../shared/weapons.ts';
import { WEAPONS } from '../../../shared/weapons.ts';
import { emitHudWeapon } from '../../../src/core/events.ts';

import { loadSrcModule } from './srcModuleLoader.ts';
import type { StubObj } from './uiStubUtils.ts';
import { FakeTextureManager, makeUiStubScene } from './uiStubUtils.ts';

const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

const UP_ICON_TEX: Record<WeaponId, string> = {
    rifle: 'gun-up-rifle',
    assaultRifle: 'gun-up-smg',
    shotgun: 'gun-up-shotgun'
};
const UP_AMMO_LITERAL: Record<WeaponId, number> = { rifle: 8, assaultRifle: 42, shotgun: 12 };

function makeSelf(weaponId: WeaponId, ammo: number, upgradedWeaponIds: WeaponId[]): SelfState {
    return {
        id: 'p1',
        x: 3000,
        y: 3000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId,
        ammo,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        upgradedWeaponIds
    };
}

function makeHudPusher(gameEvents: EventEmitter) {
    const network = {
        self: makeSelf('rifle', 5, []) as SelfState | null,
        isReady: () => false,
        getVisibleObjects: () => [],
        getEstimatedServerNowMs: () => 0
    };
    const gs = Object.assign(Object.create(GameScene.prototype), {
        game: { events: gameEvents },
        network,
        lastActionKey: ''
    });
    return {
        setSelf(self: SelfState) {
            network.self = self;
        },
        pushHud() {
            (gs as { pushHud(): void }).pushHud();
        }
    };
}

function weaponIconOf(ui: Phaser.Scene): StubObj {
    return (ui as unknown as { weaponIcon: StubObj }).weaponIcon;
}

function ammoTextOf(ui: Phaser.Scene): StubObj {
    return (ui as unknown as { ammoText: StubObj }).ammoText;
}

test('HUD иконка: синяя рамка улучшения weaponUpgradeFrame полностью удалена (ни поля, ни объекта, ни обводки 0x5ce1ff)', () => {
    const h = makeUiStubScene(UIScene);
    h.ui.create();

    assert.equal(
        'weaponUpgradeFrame' in (h.ui as unknown as Record<string, unknown>),
        false,
        'поле удалено из UIScene'
    );
    emitHudWeapon(h.game, { weaponId: 'rifle', iconFrame: 'rifle', ammo: 8, upgraded: true });
    emitHudWeapon(h.game, { weaponId: 'rifle', iconFrame: 'rifle', ammo: 5, upgraded: false });

    assert.equal(
        h.createdObjects.some((o) => o.name === 'weaponUpgradeFrame'),
        false,
        'объект с именем weaponUpgradeFrame не создаётся'
    );
    assert.equal(
        h.createdObjects.some((o) => o.strokeColors.includes(0x5ce1ff)),
        false,
        'прямоугольная обводка 0x5ce1ff не создаётся ни для базового, ни для улучшенного оружия'
    );
});

test('HUD иконка: выбранный улучшенный ствол даёт свой отличный кадр (3 разных), базовый слот при улучшенном соседе — базовый, пропорции 140×44', () => {
    const tm = new FakeTextureManager();
    const gameEvents = new EventEmitter();
    const h = makeUiStubScene(UIScene, 1280, 720, tm, gameEvents);
    h.ui.create();
    const pusher = makeHudPusher(gameEvents);

    const seenIcons = new Set<string>();
    for (const id of ['rifle', 'assaultRifle', 'shotgun'] as const) {
        pusher.setSelf(makeSelf(id, UP_AMMO_LITERAL[id], [id]));
        pusher.pushHud();

        const icon = weaponIconOf(h.ui);
        assert.equal(icon.texture.key, UP_ICON_TEX[id], `${id}+ использует улучшенную текстуру иконки`);
        assert.equal(icon.visible, true, 'иконка видима');
        assert.equal(ammoTextOf(h.ui).text, `${UP_AMMO_LITERAL[id]} / ∞`, `счётчик ${UP_AMMO_LITERAL[id]} / ∞`);
        assert.ok(
            Math.abs(icon.scaleX - icon.scaleY) < 1e-12 && icon.scaleX > 0,
            `${id}: равномерный масштаб без искажения пропорций (scaleX=${icon.scaleX}, scaleY=${icon.scaleY})`
        );
        assert.equal(icon.scaleX, Math.min(140 / icon.frame.realWidth, 44 / icon.frame.realHeight));
        assert.ok(icon.frame.realWidth * icon.scaleX <= 140 + 1e-6 && icon.frame.realHeight * icon.scaleY <= 44 + 1e-6);
        seenIcons.add(`${icon.texture.key}:${icon.frame.name}`);
    }
    assert.equal(seenIcons.size, 3, 'три улучшенных ствола дают три разных кадра иконки');

    // Other slots are upgraded, but the equipped assaultRifle / shotgun is basic: use the normal guns icon.
    for (const id of ['assaultRifle', 'shotgun'] as const) {
        pusher.setSelf(makeSelf(id, WEAPONS[id].maxAmmo, ['rifle']));
        pusher.pushHud();
        const icon = weaponIconOf(h.ui);
        assert.equal(icon.texture.key, 'guns', `${id} базовый в руках → текстура guns`);
        assert.equal(icon.frame.name, WEAPONS[id].iconFrame, `${id} базовый в руках → кадр ${WEAPONS[id].iconFrame}`);
    }

    // Returning to an upgraded slot switches the icon again.
    pusher.setSelf(makeSelf('rifle', 8, ['rifle']));
    pusher.pushHud();
    assert.equal(
        weaponIconOf(h.ui).texture.key,
        UP_ICON_TEX.rifle,
        'возврат на rifle+ снова показывает улучшенную иконку'
    );
});

test('HUD иконка: CanvasTexture улучшенных иконок запекаются из 512px кадров guns с циановыми элементами и кэшируются', () => {
    const tm = new FakeTextureManager();
    const sharedEvents = new EventEmitter();
    const u1 = makeUiStubScene(UIScene, 1280, 720, tm, sharedEvents);
    u1.ui.create();
    for (const id of ['rifle', 'assaultRifle', 'shotgun'] as const) {
        emitHudWeapon(u1.game, { weaponId: id, iconFrame: WEAPONS[id].iconFrame, ammo: 8, upgraded: true });
    }
    u1.cleanup();

    // Calling create on a new UIScene with the same TextureManager does not recreate textures.
    const u2 = makeUiStubScene(UIScene, 1280, 720, tm, sharedEvents);
    u2.ui.create();
    emitHudWeapon(u2.game, { weaponId: 'rifle', iconFrame: 'rifle', ammo: 8, upgraded: true });
    u2.cleanup();

    assert.deepEqual(
        tm.createCanvasCalls.toSorted(),
        ['gun-up-rifle', 'gun-up-shotgun', 'gun-up-smg'],
        'ровно 3 CanvasTexture созданы один раз и переиспользованы из кэша TextureManager'
    );

    for (const key of ['gun-up-rifle', 'gun-up-smg', 'gun-up-shotgun']) {
        const entry = tm.entries.get(key);
        assert.ok(entry, `текстура ${key} существует`);
        assert.equal(entry.width, 512, `${key}: ширина 512 px как у исходника guns`);
        assert.ok(entry.height >= 200 && entry.height <= 320, `${key}: родная высота кадра guns`);
        assert.ok(entry.refreshCount >= 1, `${key}: refresh вызван`);
        assert.ok(entry.ctx.stats.drawImageCalls.length >= 1, `${key}: базовый кадр guns скопирован на холст`);
        assert.equal(entry.ctx.stats.drawImageCalls[0]?.image, tm.gunsImage, `${key}: источник — текстура guns`);
        assert.ok(entry.ctx.stats.fillRectCount >= 6, `${key}: на корпус ствола нарисованы циановые элементы`);
        assert.ok(entry.ctx.stats.colors.length > 0, `${key}: цвета заданы в пикселях без setTint`);
    }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    ZOMBIE_CORPSE_SPECS,
    ZOMBIE_TEXTURE_SPECS,
    checkZombieTextures
} from '../../../scripts/pack_zombie_textures.mjs';
import {
    ZOMBIE_BITE_ANIM_MS,
    ZOMBIE_BITE_STRIKE_MS,
    ZOMBIE_CORPSE_ANGLE_JITTER_RAD,
    ZOMBIE_CORPSE_TEXTURE_KEYS,
    ZOMBIE_CORPSE_SCALE,
    ZOMBIE_CORPSE_WEBP_HEIGHT,
    ZOMBIE_CORPSE_WEBP_WIDTH,
    ZOMBIE_WINDUP_MS
} from '../../../shared/constants.ts';
import type { PlayerState } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type ZombieAnimModule = typeof import('../../../src/view/zombieAnim.ts');
const animMod = await loadSrcModule<ZombieAnimModule>('src/view/zombieAnim.ts');
type EffectsModule = typeof import('../../../src/view/effects.ts');
const effectsMod = await loadSrcModule<EffectsModule>('src/view/effects.ts');

const { ZombieAnimator, ZOMBIE_PART_LAYOUT, computeZombieBiteOffsets, computeZombieLayers, computeZombieCorpsePose } =
    animMod;

test('zombie assets: PNG и WebP слоёв согласованы, display-размеры сохраняют пропорции кадров', () => {
    const check = checkZombieTextures(fileURLToPath(new URL('../../../', import.meta.url)));
    assert.deepEqual(check, { ok: true, errors: [] });

    const byTexture = new Map<string, (typeof ZOMBIE_PART_LAYOUT)[keyof typeof ZOMBIE_PART_LAYOUT]>();
    for (const part of Object.values(ZOMBIE_PART_LAYOUT)) {
        byTexture.set(part.textureKey, part);
        const spec = ZOMBIE_TEXTURE_SPECS.find((s) => `zombie-${s.name}` === part.textureKey);
        assert.ok(spec, `для слоя ${part.textureKey} есть исходник и WebP в ZOMBIE_TEXTURE_SPECS`);
        assert.ok(part.originX > 0 && part.originX < 1 && part.originY > 0 && part.originY < 1);
        assert.ok(part.displayWidth > 0 && part.displayHeight > 0);
        const ratio = part.displayWidth / part.displayHeight;
        const textureRatio = spec.width / spec.height;
        assert.ok(
            Math.abs(ratio - textureRatio) / textureRatio < 0.01,
            `${part.textureKey}: display ${ratio.toFixed(3)} сохраняет пропорции текстуры ${textureRatio.toFixed(3)}`
        );
    }
    assert.deepEqual([...byTexture.keys()].toSorted(), ['zombie-arm-l', 'zombie-arm-u', 'zombie-head', 'zombie-torso']);

    assert.equal(ZOMBIE_CORPSE_SPECS.length, 2);
    for (const spec of ZOMBIE_CORPSE_SPECS) {
        assert.equal(spec.width, ZOMBIE_CORPSE_WEBP_WIDTH);
        assert.equal(spec.height, ZOMBIE_CORPSE_WEBP_HEIGHT);
    }
    assert.equal(ZOMBIE_CORPSE_SPECS[0].crop, ZOMBIE_CORPSE_SPECS[1].crop, 'у обеих поз трупа один общий кроп');
    assert.equal(ZOMBIE_CORPSE_WEBP_WIDTH, 576, 'ширина WebP трупа закреплена литералом 576');
    assert.equal(ZOMBIE_CORPSE_WEBP_HEIGHT, 330, 'высота WebP трупа закреплена литералом 330');
    assert.equal(ZOMBIE_CORPSE_SCALE, 0.363, 'единый масштаб трупа закреплён литералом 0.363 (+10% к прежнему 0.33)');
    assert.ok(Math.abs(576 / 330 - 1920 / 1100) < 1e-9, 'размер 576×330 точно сохраняет пропорцию кропа 1920×1100');
    assert.ok(
        Math.abs(ZOMBIE_CORPSE_WEBP_WIDTH / ZOMBIE_CORPSE_WEBP_HEIGHT - 1920 / 1100) < 1e-9,
        'мировой размер трупа при равномерном scale сохраняет пропорцию кадра'
    );
});

test('computeZombieBiteOffsets: привязан к мс серверного замаха, непрерывен, замах разводит когти, щелчок сводит и несёт вперёд', () => {
    const zero = { armDelta: 0, lungeX: 0, reach: 0, headForward: 0, bodyTwist: 0 };
    assert.deepEqual(computeZombieBiteOffsets(null), zero);
    assert.deepEqual(computeZombieBiteOffsets(0), zero);
    assert.deepEqual(computeZombieBiteOffsets(ZOMBIE_BITE_ANIM_MS), zero);

    const windup = computeZombieBiteOffsets(ZOMBIE_WINDUP_MS * 0.95);
    assert.ok(windup.armDelta < -0.5, `замах разводит когти в стороны: ${windup.armDelta}`);
    assert.ok(windup.lungeX < -9, `замах отклоняется назад: ${windup.lungeX}`);

    const strikeEndMs = ZOMBIE_WINDUP_MS + ZOMBIE_BITE_STRIKE_MS;
    const strike = computeZombieBiteOffsets(strikeEndMs - 1);
    assert.ok(strike.armDelta > 0.38, `щелчок сводит когти к центру: ${strike.armDelta}`);
    assert.ok(strike.lungeX > 20, `щелчок делает резкий выпад вперёд: ${strike.lungeX}`);
    assert.ok(strike.headForward > 11, `голова бьёт вперёд кусающим движением: ${strike.headForward}`);

    for (const edge of [ZOMBIE_WINDUP_MS, strikeEndMs]) {
        const a = computeZombieBiteOffsets(edge - 1e-3);
        const b = computeZombieBiteOffsets(edge + 1e-3);
        assert.ok(Math.abs(a.armDelta - b.armDelta) < 0.02, `непрерывность armDelta на ${edge} мс`);
        assert.ok(Math.abs(a.lungeX - b.lungeX) < 0.05, `непрерывность lungeX на ${edge} мс`);
    }
    const end = computeZombieBiteOffsets(ZOMBIE_BITE_ANIM_MS - 0.01);
    assert.ok(Math.abs(end.armDelta) < 0.01 && Math.abs(end.lungeX) < 0.01, 'клип укуса возвращается в ноль');
});

test('ZombieAnimator: фаза шага идёт от пройденного пути, на месте не крутится, телепорт не даёт скачка', () => {
    const anim = new ZombieAnimator('zombie-2');
    let s = anim.update({ x: 1000, y: 1000, dtSec: 1 / 60, teleportSeq: 1 });
    const p0 = s.phase;
    for (let i = 1; i <= 10; i++) {
        s = anim.update({ x: 1000 + i * 5, y: 1000, dtSec: 1 / 60, teleportSeq: 1 });
    }
    assert.ok(Math.abs(s.phase - p0) > 0.1, 'движение вращает фазу походки');
    const stillPhase = s.phase;
    for (let i = 0; i < 10; i++) {
        s = anim.update({ x: 1050, y: 1000, dtSec: 1 / 60, teleportSeq: 1 });
    }
    assert.equal(s.phase, stillPhase, 'на месте фаза шага не крутится');
    assert.ok(s.idleSec > 0.2, 'таймер дыхания/покачивания продолжает идти');

    const beforeTeleportPhase = s.phase;
    s = anim.update({ x: 5000, y: 5000, dtSec: 1 / 60, teleportSeq: 2 });
    assert.equal(s.speedNorm, 0, 'телепорт сбрасывает базовую точку без рывка скорости');
    assert.equal(s.phase, beforeTeleportPhase, 'фаза походки не делает скачок на перелёте телепорта');
});

test('computeZombieLayers: живые слои следуют корпусу и укусу в мировых координатах с alpha = 1 (затухания смерти больше нет)', () => {
    const base = { x: 1000, y: 2000, angle: 0.3, phase: 1.2, idleSec: 3, speedNorm: 1 };
    for (const biteElapsedMs of [null, ZOMBIE_WINDUP_MS * 0.9, ZOMBIE_WINDUP_MS + 60, ZOMBIE_BITE_ANIM_MS - 10]) {
        const pose = computeZombieLayers({ ...base, biteElapsedMs });
        for (const t of Object.values(pose)) {
            assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.rotation));
            assert.ok(Math.hypot(t.x - base.x, t.y - base.y) < 90, 'слой остаётся около серверного центра');
            assert.equal(t.alpha, 1, 'живой слой всегда с полной непрозрачностью');
        }
        assert.ok(Math.hypot(pose.torso.x - base.x, pose.torso.y - base.y) < 30);
    }

    const calm = computeZombieLayers({ x: 0, y: 0, angle: 0, phase: 0, idleSec: 0, speedNorm: 0, biteElapsedMs: null });
    const biting = computeZombieLayers({
        x: 0,
        y: 0,
        angle: 0,
        phase: 0,
        idleSec: 0,
        speedNorm: 0,
        biteElapsedMs: ZOMBIE_WINDUP_MS + ZOMBIE_BITE_STRIKE_MS - 0.01
    });
    assert.ok(
        calm.armU.y < calm.torso.y && calm.armL.y > calm.torso.y,
        'верхняя рука сверху, нижняя снизу при angle=0'
    );
    const calmRelU = calm.armU.rotation - calm.torso.rotation;
    const calmRelL = calm.armL.rotation - calm.torso.rotation;
    const biteRelU = biting.armU.rotation - biting.torso.rotation;
    const biteRelL = biting.armL.rotation - biting.torso.rotation;
    assert.ok(
        biteRelU > calmRelU + 0.4 && biteRelL < calmRelL - 0.4,
        'в момент укуса верхняя рука поворачивается к оси, нижняя — к оси (щелчок когтей)'
    );
    assert.ok(biting.head.x > calm.head.x + 10, 'голова смещается вперёд на кусание');

    const rotated = computeZombieLayers({
        x: 0,
        y: 0,
        angle: Math.PI / 2,
        phase: 0,
        idleSec: 0,
        speedNorm: 0,
        biteElapsedMs: null
    });
    assert.ok(
        rotated.armU.x > rotated.torso.x && rotated.armL.x < rotated.torso.x,
        'при повороте на 90° руки поворачиваются с корпусом'
    );
});

test('computeZombieCorpsePose: детерминизм, валидные ключи/flipY, ограничение угла, оба варианта в выборке и смена волны', () => {
    const sample = computeZombieCorpsePose('zombie-3', 2);
    assert.deepEqual(computeZombieCorpsePose('zombie-3', 2), sample, 'одинаковые входы дают побитово ту же позу');
    assert.deepEqual(
        Object.keys(sample).toSorted(),
        ['angleOffsetRad', 'flipY', 'textureKey'],
        'нет лишних полей (в т.ч. flipX)'
    );

    assert.equal(ZOMBIE_CORPSE_ANGLE_JITTER_RAD, 0.18, 'ZOMBIE_CORPSE_ANGLE_JITTER_RAD закреплён литералом 0.18');
    const seenTex = new Set<string>();
    let flipTrue = 0;
    for (let i = 0; i < 640; i++) {
        const p = computeZombieCorpsePose(`zombie-${i % 32}`, Math.floor(i / 32) + 1);
        assert.ok(
            p.textureKey === 'zombie-corpse-1' || p.textureKey === 'zombie-corpse-2',
            'ключ только из двух валидных текстур'
        );
        assert.equal(typeof p.flipY, 'boolean');
        assert.ok(Number.isFinite(p.angleOffsetRad));
        assert.ok(
            p.angleOffsetRad >= -ZOMBIE_CORPSE_ANGLE_JITTER_RAD && p.angleOffsetRad <= ZOMBIE_CORPSE_ANGLE_JITTER_RAD,
            `angleOffsetRad в пределах ±${ZOMBIE_CORPSE_ANGLE_JITTER_RAD}: ${p.angleOffsetRad}`
        );
        seenTex.add(p.textureKey);
        if (p.flipY) flipTrue++;
    }
    assert.deepEqual(
        [...seenTex].toSorted(),
        ['zombie-corpse-1', 'zombie-corpse-2'],
        'в выборке встречаются ОБА варианта трупа'
    );
    assert.ok(flipTrue > 200 && flipTrue < 400, `flipY распределён не вырожденно (${flipTrue} из 640)`);

    // Different teleportSeq values (waves) give the same slot varied poses and textures.
    const texturesBySeq = new Set<string>();
    for (let seq = 1; seq <= 12; seq++) texturesBySeq.add(computeZombieCorpsePose('zombie-1', seq).textureKey);
    assert.equal(texturesBySeq.size, 2, 'один и тот же слот в разных волнах получает разные позы трупа');
});

test('computeZombieCorpsePose: волна из соседних слотов никогда не одной картинкой (2+1), поза слота переключается каждую волну, fallback id без цифр', () => {
    const waveIds = ['zombie-1', 'zombie-2', 'zombie-3'];
    let flipTrue = 0;
    let flipFalse = 0;
    for (let tp = 1; tp <= 20; tp++) {
        const keys = waveIds.map((id) => computeZombieCorpsePose(id, tp).textureKey);
        assert.equal(
            new Set(keys).size,
            2,
            `волна tp=${tp}: у тройки слотов встречаются обе позы из ZOMBIE_CORPSE_TEXTURE_KEYS, получено ${JSON.stringify(keys)}`
        );
        assert.notEqual(keys[0], keys[1], `tp=${tp}: соседние zombie-1 и zombie-2 разного варианта`);
        assert.notEqual(keys[1], keys[2], `tp=${tp}: соседние zombie-2 и zombie-3 разного варианта`);

        for (const id of waveIds) {
            const cur = computeZombieCorpsePose(id, tp);
            const next = computeZombieCorpsePose(id, tp + 1);
            assert.ok(
                (ZOMBIE_CORPSE_TEXTURE_KEYS as readonly string[]).includes(cur.textureKey),
                'textureKey строго из ZOMBIE_CORPSE_TEXTURE_KEYS'
            );
            assert.equal(cur.textureKey === 'zombie-corpse-1' || cur.textureKey === 'zombie-corpse-2', true);
            assert.notEqual(
                next.textureKey,
                cur.textureKey,
                `${id}: поза при teleportSeq=${tp + 1} отличается от позы при teleportSeq=${tp}`
            );
            assert.deepEqual(computeZombieCorpsePose(id, tp), cur, `${id}: детерминизм позы при tp=${tp}`);
            assert.deepEqual(
                Object.keys(cur).toSorted(),
                ['angleOffsetRad', 'flipY', 'textureKey'],
                'контракт полей без flipX'
            );
            assert.equal('flipX' in cur, false);
            assert.equal(typeof cur.flipY, 'boolean');
            if (cur.flipY) flipTrue++;
            else flipFalse++;
            assert.ok(Number.isFinite(cur.angleOffsetRad));
            assert.ok(Math.abs(cur.angleOffsetRad) <= ZOMBIE_CORPSE_ANGLE_JITTER_RAD + 1e-9);
        }
    }
    assert.ok(
        flipTrue > 0 && flipFalse > 0,
        `flipY встречается и true, и false (${flipTrue} true / ${flipFalse} false)`
    );

    // IDs without a numeric suffix do not crash and produce valid, deterministic keys:
    for (const id of ['boss', 'zombie', 'zombie-abc', '']) {
        for (const tp of [1, 2, 3]) {
            const p = computeZombieCorpsePose(id, tp);
            assert.ok(
                (ZOMBIE_CORPSE_TEXTURE_KEYS as readonly string[]).includes(p.textureKey),
                `${id} tp=${tp}: валидный ключ`
            );
            assert.equal('flipX' in p, false);
            assert.deepEqual(computeZombieCorpsePose(id, tp), p, `${id} tp=${tp}: детерминированный fallback`);
        }
    }
});

test('stepDeathSounds: смерть зомби в players не запускает человеческий звук смерти', () => {
    const zombie: PlayerState = {
        id: 'zombie-1',
        x: 100,
        y: 100,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 0,
        isDead: true,
        teleportSeq: 1
    };
    const r = effectsMod.stepDeathSounds(
        { selfDead: false, remoteDead: new Map([['zombie-1', false]]) },
        'p1',
        false,
        [zombie],
        [],
        false,
        { x: 110, y: 110 }
    );
    assert.equal(r.volume, 0);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
    HeartLoopSoundLike,
    HeartSoundManagerLike,
    ZombieBossHeartParams
} from '../../../src/view/zombieBossHeart.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type HeartModule = typeof import('../../../src/view/zombieBossHeart.ts');

const heart = await loadSrcModule<HeartModule>('src/view/zombieBossHeart.ts');
const effects = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');

interface FakeLoop extends HeartLoopSoundLike {
    key: string;
    configVolume: number;
    configLoop: boolean;
    volume: number;
    playCalls: number;
    stopCalls: number;
    destroyCalls: number;
    setVolumeCalls: number;
    volumes: number[];
}

function makeFakeManager(): HeartSoundManagerLike & { handles: FakeLoop[]; maxLiveSeen: number } {
    const handles: FakeLoop[] = [];
    const mgr = {
        handles,
        maxLiveSeen: 0,
        add(key: string, config: { loop: boolean; volume: number }): HeartLoopSoundLike {
            const h: FakeLoop = {
                key,
                configVolume: config.volume,
                configLoop: config.loop,
                volume: config.volume,
                playCalls: 0,
                stopCalls: 0,
                destroyCalls: 0,
                setVolumeCalls: 0,
                volumes: [],
                play() {
                    this.playCalls += 1;
                    return true;
                },
                stop() {
                    this.stopCalls += 1;
                    return true;
                },
                setVolume(v: number) {
                    this.setVolumeCalls += 1;
                    this.volume = v;
                    this.volumes.push(v);
                    return this;
                },
                destroy() {
                    this.destroyCalls += 1;
                }
            };
            handles.push(h);
            const live = handles.filter((x) => x.destroyCalls === 0).length;
            if (live > mgr.maxLiveSeen) mgr.maxLiveSeen = live;
            return h;
        }
    };
    return mgr;
}

function params(over: Partial<ZombieBossHeartParams> = {}): ZombieBossHeartParams {
    return {
        active: true,
        stage: 1,
        distPx: 0,
        dtSec: 1 / 60,
        sfxVolumeScale: 1,
        audioUnlocked: true,
        ...over
    };
}

function assertCleanLifecycle(handles: FakeLoop[]): void {
    for (const h of handles) {
        assert.ok(h.stopCalls <= 1, `${h.key}: stop вызван не больше 1 раза (${h.stopCalls})`);
        assert.ok(h.destroyCalls <= 1, `${h.key}: destroy вызван не больше 1 раза (${h.destroyCalls})`);
        if (h.destroyCalls === 1) assert.equal(h.stopCalls, 1, `${h.key}: перед destroy был один stop`);
    }
}

test('Heart: маппинг стадий 1→ok, 2/3→high, 4→fire, константы 450 мс и 1800 px', () => {
    assert.equal(heart.heartTrackForStage(1), 'boss_heart_ok');
    assert.equal(heart.heartTrackForStage(2), 'boss_heart_high');
    assert.equal(heart.heartTrackForStage(3), 'boss_heart_high');
    assert.equal(heart.heartTrackForStage(4), 'boss_heart_fire');
    assert.equal(heart.ZB_HEART_CROSSFADE_MS, 450);
    assert.equal(heart.ZB_HEART_MAX_DIST, 1800);
    assert.ok(heart.ZB_HEART_VOLUME > 0 && heart.ZB_HEART_VOLUME <= 1);
    assert.equal(heart.HEART_TRACK_GAIN.boss_heart_ok, 1.0);
    assert.equal(heart.HEART_TRACK_GAIN.boss_heart_high, 0.85);
    assert.equal(heart.HEART_TRACK_GAIN.boss_heart_fire, 0.8);
});

test('Heart: новый loop add({loop:true, volume:0}) + play() 1 раз, fade-in за 450 мс, кроссфейд 1→4 и остановка старого ровно 1 раз', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();

    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0 }));
    assert.equal(mgr.handles.length, 1);
    const h0 = mgr.handles[0];
    assert.equal(h0.key, 'boss_heart_ok');
    assert.equal(h0.configLoop, true);
    assert.equal(h0.configVolume, 0);
    assert.equal(h0.playCalls, 1);
    assert.equal(h0.volume, 0, 'на t=0 громкость нового голоса 0');
    assert.equal(st.voices.length, 1);

    // Halfway through the crossfade (225 ms) and at the full 450 ms.
    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0.225 }));
    const target0 = heart.ZB_HEART_VOLUME * heart.HEART_TRACK_GAIN.boss_heart_ok;
    assert.ok(Math.abs(h0.volume - target0 * 0.5) < 1e-3, `середина fade-in ${h0.volume} ≈ ${target0 * 0.5}`);
    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0.225 }));
    assert.ok(Math.abs(h0.volume - target0) < 1e-6, `на t=450 мс полная громкость ${h0.volume} ≈ ${target0}`);

    // Track change 1 → 4: the old track fades over 450 ms and receives stop+destroy exactly once.
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0 }));
    assert.equal(mgr.handles.length, 2);
    assert.equal(st.voices.length, 2, 'во время кроссфейда ровно 2 живых голоса');
    const hFire = mgr.handles[1];
    assert.equal(hFire.key, 'boss_heart_fire');
    assert.equal(hFire.playCalls, 1, 'новый трек play() вызван ровно один раз');
    assert.equal(h0.stopCalls, 0, 'старый трек во время кроссфейда ещё играет, не остановлен');

    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0.225 }));
    assert.ok(h0.volume < target0 * 0.7 && h0.volume > target0 * 0.3, 'старый голос плавно уходит вниз');
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0.225 }));
    assert.equal(h0.stopCalls, 1);
    assert.equal(h0.destroyCalls, 1);
    assert.equal(st.voices.length, 1);
    assert.ok(Math.abs(hFire.volume - heart.ZB_HEART_VOLUME * 0.8) < 1e-6, 'новый fire-трек достиг целевой громкости');

    // Another second of steady state does not touch the old track again.
    for (let i = 0; i < 20; i++) heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0.05 }));
    assert.equal(h0.stopCalls, 1);
    assert.equal(h0.destroyCalls, 1);
    assertCleanLifecycle(mgr.handles);
});

test('Heart: 10 с стабильной работы без add/play/stop/destroy и без лишних setVolume при неизменной громкости', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    // Fade-in is fully complete.
    heart.stepZombieBossHeart(mgr, st, params({ stage: 2, dtSec: 0 }));
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgr, st, params({ stage: 2, dtSec: 0.05 }));

    const h = mgr.handles[0];
    const before = {
        handles: mgr.handles.length,
        play: h.playCalls,
        setVol: h.setVolumeCalls,
        stop: h.stopCalls,
        destroy: h.destroyCalls
    };
    for (let i = 0; i < 200; i++) heart.stepZombieBossHeart(mgr, st, params({ stage: 3, dtSec: 0.05 })); // stage 3 → the same boss_heart_high!
    assert.equal(mgr.handles.length, before.handles, 'за 10 с ни одного нового add');
    assert.equal(h.playCalls, before.play, '0 новых play()');
    assert.equal(h.setVolumeCalls, before.setVol, 'при неизменной целевой громкости лишних setVolume нет');
    assert.equal(h.stopCalls, before.stop);
    assert.equal(h.destroyCalls, before.destroy);
    assert.equal(st.voices.length, 1);
});

test('Heart: дистанционная аттенюация, fade-out за 450 мс за пределами 1800 px и чистый рестарт при возврате', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0 }));
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0.05 }));
    const h0 = mgr.handles[0];
    const volNear = h0.volume;

    heart.stepZombieBossHeart(mgr, st, params({ distPx: 1200, dtSec: 0 }));
    const volFarther = h0.volume;
    assert.ok(
        volFarther < volNear && volFarther > effects.MIN_PLAY_VOLUME,
        `дальше → тише (${volFarther} < ${volNear})`
    );

    // Move beyond 1800 px: smooth fade over 500 ms, then stop+destroy; it does NOT keep playing in the background.
    for (let i = 0; i < 10; i++) {
        heart.stepZombieBossHeart(mgr, st, params({ distPx: 2000, dtSec: 0.05 }));
        assert.ok(st.voices.length <= 1);
    }
    assert.equal(st.voices.length, 0);
    assert.equal(h0.stopCalls, 1);
    assert.equal(h0.destroyCalls, 1);

    const countAfterFar = mgr.handles.length;
    for (let i = 0; i < 40; i++) heart.stepZombieBossHeart(mgr, st, params({ distPx: 2500, dtSec: 0.05 }));
    assert.equal(mgr.handles.length, countAfterFar, 'пока вне дальности новые циклы не стартуют');
    assertCleanLifecycle(mgr.handles);

    // Move closer again: fresh start with a 450 ms fade-in.
    heart.stepZombieBossHeart(mgr, st, params({ distPx: 100, dtSec: 0 }));
    assert.equal(mgr.handles.length, countAfterFar + 1);
    const h1 = mgr.handles.at(-1)!;
    assert.equal(h1.playCalls, 1);
    assert.equal(h1.volume, 0);
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgr, st, params({ distPx: 100, dtSec: 0.05 }));
    assert.ok(h1.volume > 0.85, 'после возврата цикл снова вышел на целевую громкость');
});

test('Heart: слайдер SFX 0.5 масштабирует ровно в 0.5 раза, 0 останавливает и уничтожает циклы, возврат 1 перезапускает', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0 }));
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0.05 }));
    const fullVol = mgr.handles[0].volume;

    heart.stepZombieBossHeart(mgr, st, params({ sfxVolumeScale: 0.5, dtSec: 0 }));
    assert.ok(
        Math.abs(mgr.handles[0].volume - fullVol * 0.5) < 1e-9,
        '0.5 → ровно половина громкости (применено один раз)'
    );

    for (let i = 0; i < 10; i++) heart.stepZombieBossHeart(mgr, st, params({ sfxVolumeScale: 0, dtSec: 0.05 }));
    assert.equal(st.voices.length, 0, 'при громкости 0 все циклы остановлены и уничтожены за 450 мс');
    const handlesAfterZero = mgr.handles.length;
    for (let i = 0; i < 40; i++) heart.stepZombieBossHeart(mgr, st, params({ sfxVolumeScale: 0, dtSec: 0.05 }));
    assert.equal(
        mgr.handles.length,
        handlesAfterZero,
        'при 0% громкости немой цикл не крутится в фоне и не перезапускается'
    );
    assertCleanLifecycle(mgr.handles);

    // Return the slider to 100% with an active nearby boss: clean restart.
    for (let t = 0; t < 500; t += 50) heart.stepZombieBossHeart(mgr, st, params({ sfxVolumeScale: 1, dtSec: 0.05 }));
    assert.equal(st.voices.length, 1);
    assert.ok(Math.abs(mgr.handles.at(-1)!.volume - heart.ZB_HEART_VOLUME) < 1e-6);
});

test('Heart: audioUnlocked=false не стартует циклы; потеря разблокировки гасит текущие', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    for (let i = 0; i < 30; i++) heart.stepZombieBossHeart(mgr, st, params({ audioUnlocked: false, dtSec: 0.05 }));
    assert.equal(mgr.handles.length, 0, 'пока аудио заблокировано ни одного голоса не создаётся');

    heart.stepZombieBossHeart(mgr, st, params({ audioUnlocked: true, dtSec: 0 }));
    assert.equal(mgr.handles.length, 1);
    heart.stepZombieBossHeart(mgr, st, params({ audioUnlocked: true, dtSec: 0.45 }));
    assert.ok(mgr.handles[0].volume > 0.5);
    for (let i = 0; i < 10; i++) heart.stepZombieBossHeart(mgr, st, params({ audioUnlocked: false, dtSec: 0.05 }));
    assert.equal(st.voices.length, 0);
    assert.equal(mgr.handles[0].destroyCalls, 1);
});

test('Heart: активность=false (смерть/снятие вида) гасит и уничтожает все голоса за 450 мс', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0 }));
    heart.stepZombieBossHeart(mgr, st, params({ dtSec: 0.45 }));
    for (let i = 0; i < 10; i++) heart.stepZombieBossHeart(mgr, st, params({ active: false, dtSec: 0.05 }));
    assert.equal(st.voices.length, 0);
    assertCleanLifecycle(mgr.handles);
    assert.equal(mgr.handles[0].destroyCalls, 1);
});

test('Heart: быстрые переключения стадий 1→4→2 за <200 мс никогда не превышают 2 живых голосов и не текут', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();

    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0 })); // t=0
    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0.05 })); // t=50
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0 })); // t=50: 1→4
    assert.ok(st.voices.length <= 2);
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0.05 })); // t=100
    heart.stepZombieBossHeart(mgr, st, params({ stage: 2, dtSec: 0 })); // t=100 (or <200 ms): 4→2 in the middle of a crossfade
    assert.ok(st.voices.length <= 2, 'после повторного перехода голосов ≤ 2');

    // Continue until all tails have faded completely (t = 100+500 ms and later).
    for (let i = 0; i < 40; i++) {
        heart.stepZombieBossHeart(mgr, st, params({ stage: 2, dtSec: 0.05 }));
        assert.ok(st.voices.length <= 2, `итерация ${i}: живых записей голосов ≤ 2`);
        const alive = mgr.handles.filter((h) => h.destroyCalls === 0).length;
        assert.ok(alive <= 2, `одновременно живых BaseSound экземпляров ≤ 2 (факт ${alive})`);
        assertCleanLifecycle(mgr.handles);
    }
    assert.equal(st.voices.length, 1, 'через 2 с остался ровно один основной цикл');
    const aliveFinal = mgr.handles.filter((h) => h.destroyCalls === 0);
    assert.equal(aliveFinal.length, 1);
    assert.equal(aliveFinal[0].key, 'boss_heart_high');
    assert.equal(aliveFinal[0].playCalls, 1);
});

test('Heart: mute sfx=0 и audioUnlocked=false во время кроссфейда/fade-out — ни одного setVolume>0 после mute, stop+destroy ровно 1 раз', () => {
    // A. Crossfade 1→4, slider to 0.5 midway, then 0 while a tail is active.
    const mgrA = makeFakeManager();
    const stA = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgrA, stA, params({ stage: 1, sfxVolumeScale: 1, dtSec: 0 }));
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgrA, stA, params({ stage: 1, dtSec: 0.05 }));
    heart.stepZombieBossHeart(mgrA, stA, params({ stage: 4, sfxVolumeScale: 1, dtSec: 0 }));
    heart.stepZombieBossHeart(mgrA, stA, params({ stage: 4, sfxVolumeScale: 1, dtSec: 0.15 }));
    heart.stepZombieBossHeart(mgrA, stA, params({ stage: 4, sfxVolumeScale: 0.5, dtSec: 0.05 }));
    assert.equal(stA.voices.length, 2, 'до mute оба голоса живы (main + out)');

    const muteFromA = mgrA.handles.map((h) => h.volumes.length);
    for (let i = 0; i < 12; i++) {
        heart.stepZombieBossHeart(mgrA, stA, params({ stage: 4, sfxVolumeScale: 0, dtSec: 0.05 }));
    }
    for (let k = 0; k < mgrA.handles.length; k++) {
        const h = mgrA.handles[k];
        const afterMute = h.volumes.slice(muteFromA[k]);
        assert.ok(
            afterMute.every((v) => v === 0),
            `${h.key}: после mute ни одного setVolume>0 (вызовы: ${afterMute.join(', ')})`
        );
        assert.equal(h.stopCalls, 1, `${h.key}: stop ровно 1 раз`);
        assert.equal(h.destroyCalls, 1, `${h.key}: destroy ровно 1 раз`);
    }
    assert.equal(stA.voices.length, 0);
    assertCleanLifecycle(mgrA.handles);

    // B. Silence due to distance (silence fade-out already underway), then sfxVolumeScale=0 midway through the tail.
    const mgrB = makeFakeManager();
    const stB = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgrB, stB, params({ stage: 1, distPx: 0, dtSec: 0 }));
    heart.stepZombieBossHeart(mgrB, stB, params({ stage: 1, distPx: 0, dtSec: 0.45 }));
    heart.stepZombieBossHeart(mgrB, stB, params({ stage: 1, distPx: 2500, dtSec: 0.1 })); // 100 ms fade-out due to distance
    const hB = mgrB.handles[0];
    assert.ok(hB.volume > 0.5, 'хвост по дальности ещё звучит до mute');
    const muteFromB = hB.volumes.length;
    for (let i = 0; i < 10; i++) {
        heart.stepZombieBossHeart(mgrB, stB, params({ stage: 1, distPx: 2500, sfxVolumeScale: 0, dtSec: 0.05 }));
    }
    assert.ok(
        hB.volumes.slice(muteFromB).every((v) => v === 0),
        'при переходе sfx→0 в середине silence fade-out ни одного положительного setVolume'
    );
    assert.equal(hB.stopCalls, 1);
    assert.equal(hB.destroyCalls, 1);
    assert.equal(stB.voices.length, 0);

    // C. Losing audioUnlocked during crossfade also immediately mutes without a positive-volume tail and stops completely.
    const mgrC = makeFakeManager();
    const stC = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgrC, stC, params({ stage: 1, dtSec: 0 }));
    heart.stepZombieBossHeart(mgrC, stC, params({ stage: 1, dtSec: 0.45 }));
    heart.stepZombieBossHeart(mgrC, stC, params({ stage: 4, dtSec: 0.1 }));
    const muteFromC = mgrC.handles.map((h) => h.volumes.length);
    for (let i = 0; i < 10; i++) {
        heart.stepZombieBossHeart(mgrC, stC, params({ stage: 4, audioUnlocked: false, dtSec: 0.05 }));
    }
    for (let k = 0; k < mgrC.handles.length; k++) {
        const h = mgrC.handles[k];
        assert.ok(
            h.volumes.slice(muteFromC[k]).every((v) => v === 0),
            'audioUnlocked=false → ни одного setVolume>0'
        );
        assert.equal(h.stopCalls, 1);
        assert.equal(h.destroyCalls, 1);
    }
    assertCleanLifecycle(mgrC.handles);
});

test('Heart: слайдер 1 → 0.5 во время fade-out масштабирует остаток хвоста пропорционально и никогда не превышает линейный предел', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, sfxVolumeScale: 1, dtSec: 0 }));
    for (let t = 0; t < 450; t += 50) heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0.05 }));
    const full0 = heart.ZB_HEART_VOLUME;

    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 1, dtSec: 0 }));
    const hOut = mgr.handles[0];
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 1, dtSec: 0.15 }));
    const expectedBeforeScale = full0 * (1 - 150 / 450);
    assert.ok(Math.abs(hOut.volume - expectedBeforeScale) < 1e-9, 'хвост на 150 мс идёт по линейному графику');

    // Move slider 1 → 0.5 without advancing time: tail volume is exactly halved.
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.5, dtSec: 0 }));
    assert.ok(
        Math.abs(hOut.volume - expectedBeforeScale * 0.5) < 1e-9,
        `после 1→0.5 громкость хвоста ${hOut.volume} = ${expectedBeforeScale} * 0.5`
    );

    // Subsequent fade decreases monotonically and stays ≤ startVol*(1-p)*0.5.
    let prevVol = hOut.volume;
    for (let i = 1; i <= 6; i++) {
        heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.5, dtSec: 0.05 }));
        const p = (150 + i * 50) / 450;
        if (p < 1) {
            assert.ok(hOut.volume <= prevVol + 1e-12, 'громкость хвоста не растёт при уменьшающемся пределе');
            assert.ok(hOut.volume <= full0 * (1 - p) * 0.5 + 1e-12, 'не выше предела startVol*(1-p)*sfxScale');
            assert.ok(Math.abs(hOut.volume - full0 * (1 - p) * 0.5) < 1e-9, 'совпадает с пределом в пределах EPS');
            prevVol = hOut.volume;
        }
    }
    assert.equal(hOut.stopCalls, 1);
    assert.equal(hOut.destroyCalls, 1);
    assertCleanLifecycle(mgr.handles);
});

test('Heart: stopZombieBossHeart останавливает и уничтожает все голоса ровно один раз (идемпотентно)', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    heart.stepZombieBossHeart(mgr, st, params({ stage: 1, dtSec: 0 }));
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, dtSec: 0.1 })); // mid-crossfade: 2 voices
    assert.equal(st.voices.length, 2);

    heart.stopZombieBossHeart(st);
    assert.equal(st.voices.length, 0);
    assert.equal(mgr.handles.length, 2);
    for (const h of mgr.handles) {
        assert.equal(h.stopCalls, 1, `${h.key} stop ровно 1 раз`);
        assert.equal(h.destroyCalls, 1, `${h.key} destroy ровно 1 раз`);
    }
    // A repeated call is a strict no-op.
    heart.stopZombieBossHeart(st);
    for (const h of mgr.handles) {
        assert.equal(h.stopCalls, 1);
        assert.equal(h.destroyCalls, 1);
    }
});

// Finish fading an outgoing tail with a constant slider: monotonic decrease to 0, stop+destroy exactly once
// and no setVolume calls after destruction.
function assertOutgoingFinishesSmoothly(
    mgr: HeartSoundManagerLike & { handles: FakeLoop[] },
    st: ReturnType<HeartModule['createZombieBossHeartState']>,
    hOut: FakeLoop,
    stage: number,
    sfxVolumeScale: number,
    firstOutVol: number
): void {
    const fadeVols: number[] = [];
    for (let i = 0; i < 30 && hOut.destroyCalls === 0; i++) {
        heart.stepZombieBossHeart(mgr, st, params({ stage, sfxVolumeScale, dtSec: 0.05 }));
        if (hOut.destroyCalls === 0) {
            fadeVols.push(hOut.volume);
            assert.ok(hOut.volume <= firstOutVol + 1e-12, 'хвост не поднимается выше первого кадра fade-out');
        }
    }
    assert.ok(fadeVols.length >= 5, `достаточно кадров плавного затухания до stop (${fadeVols.length})`);
    for (let i = 1; i < fadeVols.length; i++) {
        assert.ok(
            fadeVols[i] <= fadeVols[i - 1] + 1e-12,
            `громкость хвоста монотонно не возрастает: ${fadeVols.join(', ')}`
        );
    }
    assert.ok(
        fadeVols[fadeVols.length - 1] < Math.max(1e-9, firstOutVol * 0.2),
        `хвост сходит к 0 перед остановкой (последний ${fadeVols[fadeVols.length - 1]} из ${firstOutVol})`
    );
    assert.equal(hOut.stopCalls, 1, 'хвост остановлен ровно 1 раз');
    assert.equal(hOut.destroyCalls, 1, 'хвост уничтожен ровно 1 раз');
    const callsAfterDestroy = hOut.setVolumeCalls;
    for (let i = 0; i < 10; i++) {
        heart.stepZombieBossHeart(mgr, st, params({ stage, sfxVolumeScale, dtSec: 0.05 }));
    }
    assert.equal(hOut.setVolumeCalls, callsAfterDestroy, 'после destroy нет новых setVolume');
    assert.equal(hOut.stopCalls, 1);
    assert.equal(hOut.destroyCalls, 1);
    assertCleanLifecycle(mgr.handles);
}

function warmHeartFull(
    mgr: HeartSoundManagerLike & { handles: FakeLoop[] },
    st: ReturnType<HeartModule['createZombieBossHeartState']>,
    stage: number,
    sfxVolumeScale: number
): number {
    heart.stepZombieBossHeart(mgr, st, params({ stage, sfxVolumeScale, dtSec: 0 }));
    heart.stepZombieBossHeart(mgr, st, params({ stage, sfxVolumeScale, dtSec: 0.225 }));
    heart.stepZombieBossHeart(mgr, st, params({ stage, sfxVolumeScale, dtSec: 0.225 }));
    return mgr.handles[0].volume;
}

test('Heart P2-B: одновременная смена стадии и слайдера SFX в одном step не даёт скачка громкости хвоста (startScale=lastScale)', () => {
    // A. Stage 1 → 2 and slider 1.0 → 0.5 in the same step(dtSec = 1/60): previously the tail remained 0.95 instead of 0.475.
    {
        const mgr = makeFakeManager();
        const st = heart.createZombieBossHeartState();
        const prevVol = warmHeartFull(mgr, st, 1, 1);
        const hOut = mgr.handles[0];
        assert.ok(Math.abs(prevVol - heart.ZB_HEART_VOLUME) < 1e-9);

        heart.stepZombieBossHeart(mgr, st, params({ stage: 2, sfxVolumeScale: 0.5, dtSec: 1 / 60 }));
        const expected = prevVol * 0.5;
        assert.ok(hOut.volume <= expected + 1e-6, `нет вверх-бампа: ${hOut.volume} <= ${expected}`);
        assert.ok(Math.abs(hOut.volume - expected) < 1e-9, `непрерывность 1.0→0.5: ${hOut.volume} = ${expected}`);
        assert.equal(hOut.stopCalls, 0, 'хвост ещё затухает');
        assert.equal(st.voices.length, 2);
        assertOutgoingFinishesSmoothly(mgr, st, hOut, 2, 0.5, hOut.volume);
        assert.equal(st.voices.length, 1, 'остался только новый main boss_heart_high');
        assert.equal(st.voices[0].key, 'boss_heart_high');
    }

    // B. Stage 1 → 4 and slider 0.8 → 1.0 in the same step: tail scales by 1.0/0.8 from prevVol.
    {
        const mgr = makeFakeManager();
        const st = heart.createZombieBossHeartState();
        const prevVol = warmHeartFull(mgr, st, 1, 0.8);
        const hOut = mgr.handles[0];
        assert.ok(Math.abs(prevVol - heart.ZB_HEART_VOLUME * 0.8) < 1e-9);

        heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 1, dtSec: 1 / 60 }));
        const expected = prevVol * 1.25;
        assert.ok(hOut.volume <= expected + 1e-6, 'нет скачка выше prevVol*(sfxNew/sfxPrev)');
        assert.ok(Math.abs(hOut.volume - expected) < 1e-9, `непрерывность 0.8→1.0: ${hOut.volume} = ${expected}`);
        assertOutgoingFinishesSmoothly(mgr, st, hOut, 4, 1, hOut.volume);
        assert.equal(st.voices.length, 1);
        assert.equal(st.voices[0].key, 'boss_heart_fire');
    }

    // C. Enter silence fade-out because the slider drops in the same frame as the stage change:
    //    1) slider 1.0 → 0.04 (targetVol falls below MIN_PLAY_VOLUME, but sfxScale > 0: smooth tail with ratio 0.04);
    //    2) slider 1.0 → 0 (instant 0 without any setVolume > 0, then stop+destroy exactly once).
    {
        const mgr = makeFakeManager();
        const st = heart.createZombieBossHeartState();
        const prevVol = warmHeartFull(mgr, st, 1, 1);
        const hOut = mgr.handles[0];

        heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.04, dtSec: 1 / 60 }));
        const expected = prevVol * 0.04;
        assert.equal(st.voices.length, 1, 'в тишине новый main не создаётся, только гаснущий хвост');
        assert.ok(hOut.volume <= expected + 1e-6, 'нет вверх-бампа при входе в silence fade');
        assert.ok(
            Math.abs(hOut.volume - expected) < 1e-9,
            `silence fade от текущего prevVol: ${hOut.volume} = ${expected}`
        );
        assertOutgoingFinishesSmoothly(mgr, st, hOut, 4, 0.04, hOut.volume);
        assert.equal(st.voices.length, 0);
    }
    {
        const mgr = makeFakeManager();
        const st = heart.createZombieBossHeartState();
        warmHeartFull(mgr, st, 1, 1);
        const hOut = mgr.handles[0];
        const fromIdx = hOut.volumes.length;

        heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0, dtSec: 1 / 60 }));
        assert.equal(hOut.volume, 0, 'при слайдере 0 хвост сразу 0');
        assertOutgoingFinishesSmoothly(mgr, st, hOut, 4, 0, 0);
        assert.ok(
            hOut.volumes.slice(fromIdx).every((v) => v === 0),
            'после sfx=0 ни одного setVolume > 0'
        );
        assert.equal(st.voices.length, 0);
    }
});

test('Heart P2-B: слайдер 0.5 → 0.25 позже в середине кроссфейда после одновременной смены масштабирует хвост плавно', () => {
    const mgr = makeFakeManager();
    const st = heart.createZombieBossHeartState();
    const prevVol = warmHeartFull(mgr, st, 1, 1);
    const hOut = mgr.handles[0];

    // Simultaneous stage change 1→4 and slider change 1.0→0.5 (dtSec = 0 to check the exact linear curve (1 - p)).
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.5, dtSec: 0 }));
    const firstOut = prevVol * 0.5;
    assert.ok(Math.abs(hOut.volume - firstOut) < 1e-9);
    const outVoice = st.voices.find((v) => v.role === 'out');
    assert.ok(outVoice, 'голос хвоста найден');
    assert.equal(outVoice.startScale, 1, 'startScale зафиксирован на шкале прошлого кадра (1.0)');

    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.5, dtSec: 0.15 }));
    const volBeforeLaterChange = hOut.volume;
    assert.ok(Math.abs(volBeforeLaterChange - prevVol * (1 - 150 / 450) * 0.5) < 1e-9);

    // Later frame: slider 0.5 → 0.25 with startScale=1.0 unchanged → tail exactly half as loud as the previous frame.
    heart.stepZombieBossHeart(mgr, st, params({ stage: 4, sfxVolumeScale: 0.25, dtSec: 0 }));
    assert.ok(
        Math.abs(hOut.volume - volBeforeLaterChange * 0.5) < 1e-9,
        `слайдер 0.5→0.25 делит текущий остаток ровно пополам: ${hOut.volume} vs ${volBeforeLaterChange * 0.5}`
    );
    assert.equal(outVoice.startScale, 1, 'startScale НЕ перезаписывается на последующих кадрах out');
    assert.equal(outVoice.startVol, prevVol, 'startVol зафиксирован на переходе');

    assertOutgoingFinishesSmoothly(mgr, st, hOut, 4, 0.25, hOut.volume);
    assert.equal(st.voices.length, 1);
});

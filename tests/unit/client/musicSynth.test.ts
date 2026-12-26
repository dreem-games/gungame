import assert from 'node:assert/strict';
import test from 'node:test';

import type { GameEvent, SelfState, SnapshotMessage } from '../../../shared/protocol.ts';
import type { MusicSynthUpdate } from '../../../src/view/musicSynth.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { MusicSynth } = await loadSrcModule<typeof import('../../../src/view/musicSynth.ts')>('src/view/musicSynth.ts');

class FakeParam {
    value = 0;
    liveEvents = 0;

    setValueAtTime(value: number, time: number): FakeParam {
        this.check(value, time);
        this.value = value;
        this.liveEvents++;
        return this;
    }

    linearRampToValueAtTime(value: number, time: number): FakeParam {
        this.check(value, time);
        this.value = value;
        this.liveEvents++;
        return this;
    }

    setTargetAtTime(value: number, time: number, timeConstant: number): FakeParam {
        this.check(value, time);
        if (!(timeConstant > 0)) throw new Error(`timeConstant <= 0: ${timeConstant}`);
        this.value = value;
        this.liveEvents++;
        return this;
    }

    cancelScheduledValues(time: number): FakeParam {
        this.check(0, time);
        this.liveEvents = 1;
        return this;
    }

    cancelAndHoldAtTime(time: number): FakeParam {
        this.check(0, time);
        this.liveEvents = 1;
        return this;
    }

    private check(value: number, time: number): void {
        if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
            throw new Error(`Некорректный AudioParam вызов: value=${value}, time=${time}`);
        }
    }
}

class FakeNode {
    target: FakeNode | null = null;
    connected = false;
    disconnectCalls = 0;
    protected readonly ctx: FakeAudioContext;

    constructor(ctx: FakeAudioContext) {
        this.ctx = ctx;
    }

    connect(target: FakeNode): FakeNode {
        if (!this.connected) this.ctx.liveCount++;
        this.target = target;
        this.connected = true;
        return target;
    }

    disconnect(): void {
        if (this.connected) this.ctx.liveCount--;
        this.connected = false;
        this.disconnectCalls++;
    }
}

class FakeSource extends FakeNode {
    frequency = new FakeParam();
    type = 'sine';
    buffer: unknown = null;
    loop = false;
    startCalls = 0;
    stopCalls = 0;
    startAt = Number.NaN;
    stopAt = Number.NaN;

    start(when = this.ctx.currentTime): void {
        if (!Number.isFinite(when) || when < this.ctx.currentTime - 1e-6) {
            throw new Error(`start() в прошлом: when=${when}, currentTime=${this.ctx.currentTime}`);
        }
        this.startCalls++;
        this.startAt = when;
    }

    stop(when = this.ctx.currentTime): void {
        if (!Number.isFinite(when)) throw new Error('stop() без конечного времени');
        this.stopCalls++;
        this.stopAt = when;
    }
}

class FakeGain extends FakeNode {
    gain = new FakeParam();
}

class FakeBiquad extends FakeNode {
    type = 'lowpass';
    frequency = new FakeParam();
    Q = new FakeParam();
}

class FakeAudioContext {
    state: AudioContextState = 'running';
    currentTime = 0;
    sampleRate = 48000;
    closeCalls = 0;
    liveCount = 0;
    readonly nodes: FakeNode[] = [];
    readonly sources: FakeSource[] = [];
    readonly gains: FakeGain[] = [];
    readonly filters: FakeBiquad[] = [];

    createGain(): FakeGain {
        const node = new FakeGain(this);
        this.gains.push(node);
        this.nodes.push(node);
        return node;
    }

    createBiquadFilter(): FakeBiquad {
        const node = new FakeBiquad(this);
        this.filters.push(node);
        this.nodes.push(node);
        return node;
    }

    createOscillator(): FakeSource {
        const node = new FakeSource(this);
        this.sources.push(node);
        this.nodes.push(node);
        return node;
    }

    createBufferSource(): FakeSource {
        const node = new FakeSource(this);
        this.sources.push(node);
        this.nodes.push(node);
        return node;
    }

    createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
        const data = new Float32Array(length);
        return {
            length,
            sampleRate,
            duration: length / sampleRate,
            numberOfChannels: channels,
            getChannelData: () => data
        } as unknown as AudioBuffer;
    }

    close(): Promise<void> {
        this.closeCalls++;
        this.state = 'closed';
        return Promise.resolve();
    }
}

function makeSelf(patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 1000,
        y: 1000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'assaultRifle',
        ammo: 30,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

function makeSnapshot(self: SelfState, events: readonly GameEvent[], baseline = false): SnapshotMessage {
    return {
        v: 3,
        type: 'snapshot',
        baseline,
        tick: 1,
        serverTimeMs: 1000,
        self,
        players: [],
        objects: [],
        removedObjects: [],
        removedPlayers: [],
        events: [...events]
    };
}

function loudEvents(self: SelfState): GameEvent[] {
    return [
        { type: 'playerDamaged', id: self.id, damage: 15, x: self.x, y: self.y },
        { type: 'explosion', id: 'b1', kind: 'barrel', x: self.x + 50, y: self.y, radius: 200 },
        { type: 'playerShot', playerId: 'boss', weaponId: 'assaultRifle', x: self.x + 100, y: self.y, angle: 0 }
    ];
}

function makeUpdate(self: SelfState | null, patch: Partial<MusicSynthUpdate> = {}): MusicSynthUpdate {
    return {
        deltaMs: 1000 / 60,
        self,
        ready: true,
        speed: 0,
        running: false,
        trigger: false,
        dashStarted: false,
        remotes: [],
        heroPos: { x: 1000, y: 1000 },
        ...patch
    };
}

function createSynth(state: AudioContextState = 'running') {
    const ctx = new FakeAudioContext();
    ctx.state = state;
    const phaserDest = new FakeNode(ctx);
    const synth = new MusicSynth(ctx as unknown as AudioContext, phaserDest as unknown as AudioNode);
    return { ctx, phaserDest, synth };
}

test('MusicSynth: в suspended граф и ноты не создаются, после running стартуют штатно без нот в прошлом', () => {
    const { ctx, synth } = createSynth('suspended');
    const self = makeSelf();
    for (let i = 0; i < 20; i++) {
        synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);
        synth.update(makeUpdate(self));
        ctx.currentTime += 1 / 60;
    }
    assert.equal(ctx.nodes.length, 0, 'до разблокировки автоплея граф не строится');
    assert.equal(ctx.sources.length, 0);

    ctx.state = 'running';
    for (let i = 0; i < 30; i++) {
        synth.update(makeUpdate(self, { running: true, speed: 540 }));
        ctx.currentTime += 1 / 60;
    }
    assert.ok(ctx.sources.length > 0, 'после запуска контекста ноты планируются');
    assert.ok(ctx.sources.every((s) => s.startCalls === 1 && s.stopCalls === 1 && s.stopAt > s.startAt));
    synth.destroy();
});

test('MusicSynth: 10 минут непрерывного боя — потолок 24 голосов, очистка нод и параметров без утечек', () => {
    const { ctx, synth } = createSynth();
    const frames = 60 * 60 * 10; // 10 минут при 60 FPS
    let persistentParams: FakeParam[] = [];
    for (let f = 0; f < frames; f++) {
        const self = makeSelf({ hp: 25, stamina: 10 });
        if (f % 2 === 0) {
            synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);
        }
        synth.update(makeUpdate(self, { dashStarted: f % 30 === 0, running: true, speed: 540, trigger: true }));
        if (persistentParams.length === 0) {
            persistentParams = [
                ...ctx.gains.slice(0, 5).map((g) => g.gain),
                ...ctx.filters.slice(0, 2).map((fl) => fl.frequency)
            ];
        }
        ctx.currentTime += 1 / 60;
        assert.ok(ctx.liveCount <= 7 + 24 * 2, `кадр ${f}: соединённых нод ${ctx.liveCount} > 55`);
        for (const p of persistentParams) {
            assert.ok(p.liveEvents <= 2, `постоянный параметр накапливает события: liveEvents=${p.liveEvents}`);
        }
        if (f % 120 === 0) {
            for (const source of ctx.sources) {
                if (source.stopAt <= ctx.currentTime - 0.05) {
                    assert.equal(source.connected, false, 'завершённый давно источник отключён от графа');
                    assert.ok(source.target instanceof FakeGain);
                    assert.equal(source.target.connected, false, 'огибающая завершённого источника отключена');
                }
            }
        }
    }
    synth.update(makeUpdate(makeSelf()));
    for (const source of ctx.sources) {
        if (source.stopAt <= ctx.currentTime + 1e-6) {
            assert.equal(source.connected, false, 'завершённый источник отключён к следующему кадру');
        }
    }
    synth.destroy();
});

test('MusicSynth: скачок currentTime и фоновая пауза не вызывают залп пропущенных нот', () => {
    const { ctx, synth } = createSynth();
    const self = makeSelf();
    for (let i = 0; i < 60; i++) {
        synth.update(makeUpdate(self, { running: true, speed: 540, trigger: true }));
        ctx.currentTime += 1 / 60;
    }
    const before = ctx.sources.length;
    ctx.currentTime += 30;
    (synth as unknown as { lastWallMs: number }).lastWallMs = performance.now() - 15_000;
    synth.update(makeUpdate(self, { running: true, speed: 540, trigger: true }));
    const createdInCatchUp = ctx.sources.length - before;
    assert.ok(createdInCatchUp <= 16, `за один тик после паузы создано нот ${createdInCatchUp} (> 16)`);
    synth.destroy();
});

test('MusicSynth: baseline не даёт всплеск, смерть и офлайн прекращают планирование новых нот', () => {
    const { ctx, synth } = createSynth();
    let self = makeSelf();
    for (let i = 0; i < 60; i++) {
        synth.update(makeUpdate(self, { running: true, speed: 540 }));
        ctx.currentTime += 1 / 60;
    }
    const masterParam = ctx.gains[0].gain;
    assert.ok(masterParam.value > 0.09 && masterParam.value <= 0.12, `master до baseline/death=${masterParam.value}`);

    synth.handleSnapshot(makeSnapshot(self, loudEvents(self), true), { x: self.x, y: self.y }, true);
    const adrenalineBeforeBaselineUpdate = moodOf(synth).adrenaline;
    synth.update(makeUpdate(self));
    assert.equal(moodOf(synth).impulse, 0, 'baseline не должен заполнять импульс событиями');
    assert.ok(
        moodOf(synth).adrenaline <= adrenalineBeforeBaselineUpdate,
        'baseline не должен добавлять всплеск адреналина'
    );
    self = makeSelf({ isDead: true, hp: 0 });
    synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);

    const beforeDead = ctx.sources.length;
    for (let i = 0; i < 60; i++) {
        synth.update(makeUpdate(self, { deltaMs: 50 }));
        ctx.currentTime += 0.05;
    }
    assert.equal(ctx.sources.length, beforeDead, 'после смерти новые голоса не планируются');
    assert.equal(masterParam.value, 0, `мастер-громкость ушла в 0: ${masterParam.value}`);
    synth.destroy();
});

function moodOf(synth: unknown): { adrenaline: number; impulse: number; master: number } {
    return (synth as { mood: { adrenaline: number; impulse: number; master: number } }).mood;
}

test('MusicSynth: Alt+Tab (suspended) и фриз main-потока снимают будущие ноты и сбрасывают боевой настрой', () => {
    const { ctx, synth } = createSynth();
    const self = makeSelf();
    for (let i = 0; i < 60; i++) {
        synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);
        synth.update(makeUpdate(self, { trigger: true }));
        ctx.currentTime += 1 / 60;
    }
    assert.ok(moodOf(synth).adrenaline > 0.3, 'перед паузой адреналин высокий');
    const futureBefore = ctx.sources.filter((s) => s.startAt > ctx.currentTime);
    assert.ok(futureBefore.length > 0, 'есть отложенные на горизонт look-ahead ноты');

    ctx.state = 'suspended';
    synth.update(makeUpdate(self));
    assert.ok(
        futureBefore.every((s) => !s.connected && s.stopCalls >= 2),
        'будущие ноты сняты при suspended, а не пережидают паузу'
    );
    assert.equal(moodOf(synth).adrenaline, 0);
    assert.equal(moodOf(synth).impulse, 0);
    assert.equal(moodOf(synth).master, 0);

    ctx.state = 'running';
    for (let i = 0; i < 30; i++) {
        synth.update(makeUpdate(self, { trigger: false, speed: 0 }));
        ctx.currentTime += 1 / 60;
    }
    assert.ok(
        moodOf(synth).adrenaline < 0.05,
        `после возврата боевой настрой не воскресает: ${moodOf(synth).adrenaline}`
    );
    assert.ok(
        futureBefore.every((s) => !s.connected),
        'старые отложенные ноты не звучат поверх новых'
    );

    // Разрыв wall-clock > 500 мс при работающем контексте (фриз main-потока) тоже снимает будущие ноты.
    for (let i = 0; i < 30; i++) {
        synth.update(makeUpdate(self, { running: true, speed: 540, trigger: true }));
        ctx.currentTime += 1 / 60;
    }
    (synth as unknown as { lastWallMs: number }).lastWallMs = performance.now() - 5000;
    const futureBeforeFreeze = ctx.sources.filter((s) => s.startAt > ctx.currentTime);
    synth.update(makeUpdate(self, { trigger: false, speed: 0 }));
    assert.ok(
        futureBeforeFreeze.every((s) => !s.connected),
        'будущие ноты сняты и при разрыве wall-clock > 500 мс'
    );
    synth.destroy();
});

test('MusicSynth: destroy() идемпотентен, освобождает всё и не трогает ноды Phaser или AudioContext', () => {
    const { ctx, phaserDest, synth } = createSynth();
    const self = makeSelf();
    for (let i = 0; i < 30; i++) {
        synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);
        synth.update(makeUpdate(self, { trigger: true }));
        ctx.currentTime += 1 / 60;
    }
    synth.destroy();
    synth.destroy();

    assert.ok(
        ctx.nodes.every((n) => !n.connected),
        'все созданные музыкой ноды отключены'
    );
    assert.ok(
        ctx.sources.every((s) => s.stopCalls >= 1),
        'все источники остановлены'
    );
    assert.equal(phaserDest.connected, false);
    assert.equal(phaserDest.disconnectCalls, 0, 'destination Phaser не отключался');
    assert.equal(ctx.closeCalls, 0, 'AudioContext игры не закрывался');

    const nodesAfter = ctx.nodes.length;
    synth.update(makeUpdate(self));
    synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), { x: self.x, y: self.y }, true);
    assert.equal(ctx.nodes.length, nodesAfter, 'после destroy() новые ноды не создаются');
});

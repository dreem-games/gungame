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

    exponentialRampToValueAtTime(value: number, time: number): FakeParam {
        if (!(value > 0)) throw new Error('Экспоненциальная рампа требует положительной цели');
        return this.setValueAtTime(value, time);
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
    target: FakeNode | FakeParam | null = null;
    connected = false;
    disconnectCalls = 0;
    protected readonly ctx: FakeAudioContext;

    constructor(ctx: FakeAudioContext) {
        this.ctx = ctx;
    }

    connect(target: FakeNode | FakeParam): FakeNode | FakeParam {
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
    detune = new FakeParam();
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

    createDelay() {
        const node = Object.assign(new FakeNode(this), { delayTime: new FakeParam() });
        this.nodes.push(node);
        return node;
    }
    createDynamicsCompressor() {
        const node = Object.assign(new FakeNode(this), {
            threshold: new FakeParam(),
            knee: new FakeParam(),
            ratio: new FakeParam(),
            attack: new FakeParam(),
            release: new FakeParam()
        });
        this.nodes.push(node);
        return node;
    }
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
    const state = synth as unknown as {
        graph: { nodes: FakeNode[] };
        voices: { endAt: number; nodes: FakeNode[]; sources: FakeSource[] }[];
    };
    const self = makeSelf({ hp: 25, stamina: 10 });
    const input = makeUpdate(self, { running: true, speed: 540, trigger: true });
    synth.update(makeUpdate(null, { ready: false }));
    const permanent = state.graph.nodes;
    const params = permanent.flatMap((node) =>
        Object.values(node).filter((v): v is FakeParam => v instanceof FakeParam)
    );
    assert.equal(permanent.length, ctx.nodes.length);
    let previous = state.voices.slice();
    for (let f = 0; f < frames; f++) {
        if (f % 2 === 0) synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), self, true);
        input.dashStarted = f % 30 === 0;
        synth.update(input);
        for (const voice of previous) {
            if (voice.endAt > ctx.currentTime) continue;
            for (const node of voice.nodes) assert.equal(node.connected, false);
            for (const source of voice.sources) assert.equal(source.stopAt, voice.endAt);
        }
        previous = state.voices.slice();
        assert.ok(previous.length <= 24);
        let live = permanent.length;
        for (const voice of previous) {
            assert.ok(voice.nodes.length <= 5 && voice.sources.length <= 2);
            live += voice.nodes.length;
        }
        assert.equal(ctx.liveCount, live, 'нет подключённых нод вне текущих голосов и графа');
        for (const p of params) assert.ok(p.liveEvents <= 2);
        ctx.currentTime += 1 / 60;
    }
    assert.ok(ctx.sources.length > 10000);
    assert.ok(
        ctx.gains.some((g) => g.target instanceof FakeParam),
        'FM подключена к AudioParam'
    );
    ctx.currentTime += 5;
    synth.update(makeUpdate(null, { ready: false }));
    assert.equal(ctx.liveCount, permanent.length);
    assert.ok(ctx.nodes.slice(permanent.length).every((n) => !n.connected && n.disconnectCalls === 1));
    assert.ok(ctx.sources.every((n) => n.stopCalls === 1 && n.stopAt <= ctx.currentTime));
    synth.destroy();
});

test('MusicSynth: всплеск посреди такта вводит ударные только со следующего такта', () => {
    const { ctx, synth } = createSynth();
    const self = makeSelf();
    synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), self, true);
    synth.update(makeUpdate(self));
    assert.equal(moodOf(synth).impulse, 0);
    const state = synth as unknown as { stepIndex: number };
    while (state.stepIndex < 16 && ctx.currentTime < 4) {
        ctx.currentTime += 1 / 60;
        if (state.stepIndex >= 4) synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), self, true);
        synth.update(makeUpdate(self));
    }
    assert.equal(state.stepIndex, 16);
    assert.ok(moodOf(synth).adrenaline > 0.8);
    assert.ok(ctx.sources.every((source) => !source.buffer));
    ctx.currentTime += 0.12;
    synth.update(makeUpdate(self));
    assert.ok(ctx.sources.some((source) => source.buffer));
    synth.handleSnapshot(makeSnapshot({ ...self, teleportSeq: 1 }, loudEvents(self)), self, true);
    assert.equal(moodOf(synth).adrenaline, 0);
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
    assert.ok(masterParam.value > 0.25 && masterParam.value <= 0.34, `master до baseline/death=${masterParam.value}`);

    synth.handleSnapshot(makeSnapshot(self, []), self, true);
    synth.handleSnapshot(makeSnapshot(self, loudEvents(self)), self, true);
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

test('MusicSynth: volumeScale масштабирует master gain из меню, а 0 глушит и останавливает планирование нот', async () => {
    const { MUSIC } = await loadSrcModule<typeof import('../../../src/view/musicMood.ts')>('src/view/musicMood.ts');
    const { ctx, synth } = createSynth();
    const self = makeSelf();

    const input = makeUpdate(self, { running: true, trigger: true, speed: 540 });
    for (let i = 0; i < 180; i++) {
        synth.update(input);
        ctx.currentTime += 1 / 60;
    }
    const masterParam = ctx.gains[0].gain;
    assert.ok(masterParam.value > 0.2, `мастер-гейн на 100% слышен (${masterParam.value})`);

    synth.update({ ...input, volumeScale: 0.5 });
    assert.ok(
        Math.abs(masterParam.value - MUSIC.masterMaxGain * moodOf(synth).master * 0.5) < 1e-12,
        `при volumeScale=0.5 гейн равен половине базы (${masterParam.value})`
    );

    synth.update({ ...input, volumeScale: 0 });
    assert.equal(masterParam.value, 0, 'при volumeScale=0 master gain = 0');
    const sourcesAtZero = ctx.sources.length;
    for (let i = 0; i < 30; i++) {
        synth.update({ ...input, volumeScale: 0 });
        ctx.currentTime += 1 / 60;
    }
    assert.equal(ctx.sources.length, sourcesAtZero, 'при 0% громкости новые голоса не планируются');

    for (let i = 0; i < 30; i++) {
        synth.update({ ...input, volumeScale: 1 });
        ctx.currentTime += 1 / 60;
    }
    assert.ok(ctx.sources.length > sourcesAtZero, 'после возврата к 100% ноты снова планируются');
    synth.destroy();
});

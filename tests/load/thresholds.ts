export const LOAD_WINDOW_SEC = 30;
export const WARMUP_SEC = 3;
export const BOTS_COUNT = 100;
export const BOT_VIEW_RADIUS = 2715;

export const MIN_MEDIAN_TICK_HZ = 58;
export const MIN_1S_WINDOW_TICK_HZ = 55;
export const MIN_MEDIAN_SNAPSHOTS_PER_SEC = 26;
export const MAX_INTERVAL_P95_MS = 55;
export const MAX_INTERVAL_P99_MS = 100;
export const MAX_EVENT_LOOP_P95_MS = 20;
export const MAX_CPU_PERCENT = 150;
export const MIN_SHOTS_FIRED = 1000;
export const MAX_WELCOME_AVG_MS = 5000;
export const MAX_RSS_GROWTH_MB = 64;
export const MIN_CENTRAL_MEAN_VISIBLE_OTHERS = 1;
export const MAX_INBOUND_KB_PER_SEC = 628;

export type LoadMetrics = {
    medianTickHz: number;
    minWindow1sTickHz: number;
    medianSnapshotsPerSec: number;
    intervalP95Ms: number;
    intervalP99Ms: number;
    maxWindowEventLoopP95Ms: number;
    cpuDeltaSec: number;
    cpuPercent: number;
    cpuCount: number;
    shotsDelta: number;
    playerShotEvents: number;
    damagedEvents: number;
    meanCentralVisibleOthers: number;
    minCentralVisibleOthersPeak: number;
    centralPlayerEntriesTotal: number;
    meanCentralVisibleObjects: number;
    outOfRadiusViolations: number;
    welcomeAvgMs: number;
    unexpectedCloses: number;
    inboundKbPerSecMean: number;
    inboundKbPerSecMedian: number;
    inboundKbPerSecMax: number;
    rssGrowthMb: number;
};

export function evaluateLoadMetrics(m: LoadMetrics): string[] {
    const failures: string[] = [];
    const check = (ok: boolean, label: string): void => {
        if (!ok) failures.push(label);
    };
    check(
        m.medianTickHz >= MIN_MEDIAN_TICK_HZ,
        `median tick rate ${m.medianTickHz.toFixed(2)} < ${MIN_MEDIAN_TICK_HZ} Hz`
    );
    check(
        m.minWindow1sTickHz >= MIN_1S_WINDOW_TICK_HZ,
        `min 1s tick rate ${m.minWindow1sTickHz.toFixed(2)} < ${MIN_1S_WINDOW_TICK_HZ} Hz`
    );
    check(
        m.medianSnapshotsPerSec >= MIN_MEDIAN_SNAPSHOTS_PER_SEC,
        `median snapshot rate ${m.medianSnapshotsPerSec.toFixed(2)} < ${MIN_MEDIAN_SNAPSHOTS_PER_SEC}/s`
    );
    check(
        m.intervalP95Ms <= MAX_INTERVAL_P95_MS,
        `snapshot interval p95 ${m.intervalP95Ms.toFixed(2)} > ${MAX_INTERVAL_P95_MS} ms`
    );
    check(
        m.intervalP99Ms <= MAX_INTERVAL_P99_MS,
        `snapshot interval p99 ${m.intervalP99Ms.toFixed(2)} > ${MAX_INTERVAL_P99_MS} ms`
    );
    check(
        m.maxWindowEventLoopP95Ms < MAX_EVENT_LOOP_P95_MS,
        `event loop p95 ${m.maxWindowEventLoopP95Ms.toFixed(2)} >= ${MAX_EVENT_LOOP_P95_MS} ms`
    );
    check(
        m.cpuDeltaSec > 0 && m.cpuPercent <= MAX_CPU_PERCENT,
        `CPU usage ${m.cpuPercent.toFixed(1)}% (delta ${m.cpuDeltaSec.toFixed(3)}s) invalid`
    );
    check(m.shotsDelta >= MIN_SHOTS_FIRED, `shots fired in window ${m.shotsDelta} < ${MIN_SHOTS_FIRED}`);
    check(m.playerShotEvents > 0, `playerShot events received by clients ${m.playerShotEvents} == 0`);
    check(m.damagedEvents > 0, `playerDamaged events received by clients ${m.damagedEvents} == 0`);
    check(
        m.meanCentralVisibleOthers >= MIN_CENTRAL_MEAN_VISIBLE_OTHERS,
        `mean central visible others ${m.meanCentralVisibleOthers.toFixed(2)} < ${MIN_CENTRAL_MEAN_VISIBLE_OTHERS}`
    );
    check(
        m.minCentralVisibleOthersPeak > 0,
        `some central bot never saw another player (min peak ${m.minCentralVisibleOthersPeak})`
    );
    check(
        m.centralPlayerEntriesTotal > 0,
        `stream players entries for central bots ${m.centralPlayerEntriesTotal} == 0 (M-B mutant)`
    );
    check(
        m.meanCentralVisibleObjects > 0,
        `mean central visible objects ${m.meanCentralVisibleObjects.toFixed(2)} == 0`
    );
    check(m.outOfRadiusViolations === 0, `players outside radius+100px: ${m.outOfRadiusViolations}`);
    check(
        m.welcomeAvgMs < MAX_WELCOME_AVG_MS,
        `mean connect->welcome ${m.welcomeAvgMs.toFixed(1)} ms >= ${MAX_WELCOME_AVG_MS} ms`
    );
    check(m.unexpectedCloses === 0, `unexpected socket closes during combat: ${m.unexpectedCloses}`);
    check(
        m.inboundKbPerSecMedian <= MAX_INBOUND_KB_PER_SEC,
        `inbound KB/s median ${m.inboundKbPerSecMedian.toFixed(1)} > ${MAX_INBOUND_KB_PER_SEC}`
    );
    check(m.rssGrowthMb <= MAX_RSS_GROWTH_MB, `RSS growth ${m.rssGrowthMb.toFixed(1)} MB > ${MAX_RSS_GROWTH_MB} MB`);
    return failures;
}

export function median(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = values.toSorted((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function percentile(values: readonly number[], p: number): number {
    if (values.length === 0) return 0;
    const sorted = values.toSorted((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[idx];
}

export function parseProcCpuSeconds(statText: string, clkTck: number): number {
    const closeIdx = statText.lastIndexOf(')');
    if (closeIdx < 0) throw new Error('Invalid /proc stat format');
    const fields = statText
        .slice(closeIdx + 2)
        .trim()
        .split(/\s+/);
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime) || clkTck <= 0) throw new Error('Invalid CPU counters');
    return (utime + stime) / clkTck;
}

export function parseVmRssKb(statusText: string): number {
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(statusText);
    if (!match) throw new Error('VmRSS not found in /proc status');
    return Number(match[1]);
}

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { defineConfig } from '@playwright/test';

function allocateFreePort(): number {
    const script = [
        'const net = require("node:net");',
        'const srv = net.createServer();',
        'srv.listen(0, "127.0.0.1", () => {',
        '  const addr = srv.address();',
        '  process.stdout.write(String(typeof addr === "object" && addr ? addr.port : 0));',
        '  srv.close();',
        '});'
    ].join('\n');
    return Number(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim());
}

function sharedFreePort(envKey: string): number {
    const existing = process.env[envKey];
    if (existing) return Number(existing);
    const port = allocateFreePort();
    process.env[envKey] = String(port);
    return port;
}

const devPort = sharedFreePort('GUNGAME_E2E_DEV_PORT');
const previewPort = sharedFreePort('GUNGAME_E2E_PREVIEW_PORT');
const devBaseURL = `http://127.0.0.1:${devPort}`;
const previewBaseURL = `http://127.0.0.1:${previewPort}`;
const chromeExecutable =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
    (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const strictNoBlood = process.env.GUNGAME_E2E_BLOOD === '0';

export default defineConfig({
    testDir: './tests/e2e',
    timeout: 60_000,
    expect: { timeout: 12_000 },
    fullyParallel: false,
    workers: process.env.PLAYWRIGHT_WORKERS ? Number(process.env.PLAYWRIGHT_WORKERS) : 1,
    retries: process.env.CI ? 1 : 0,
    forbidOnly: Boolean(process.env.CI),
    reporter: process.env.CI ? [['list'], ['github']] : 'list',
    use: {
        browserName: 'chromium',
        headless: true,
        launchOptions: {
            executablePath: chromeExecutable,
            args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
        },
        trace: 'retain-on-failure',
        video: 'off',
        screenshot: 'only-on-failure'
    },
    webServer: [
        {
            command: `npm run dev -- --host 127.0.0.1 --port ${devPort} --strictPort`,
            url: `${devBaseURL}/`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: { GUNGAME_BOSSES: '0' },
            stdout: 'pipe',
            stderr: 'pipe'
        },
        {
            command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${previewPort} --strictPort`,
            url: `${previewBaseURL}/`,
            reuseExistingServer: false,
            timeout: 180_000,
            env: { GUNGAME_BOSSES: '0' },
            stdout: 'pipe',
            stderr: 'pipe'
        }
    ],
    projects: [
        {
            name: 'dev',
            testIgnore: strictNoBlood
                ? ['**/prod-preview.spec.ts', '**/pierce-blood.spec.ts']
                : '**/prod-preview.spec.ts',
            use: { baseURL: devBaseURL }
        },
        { name: 'prod-preview', testMatch: '**/prod-preview.spec.ts', use: { baseURL: previewBaseURL } }
    ]
});

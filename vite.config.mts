import { execFileSync } from 'node:child_process';
import type http from 'node:http';

import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

import { createGameServer, zombieAutoScaleFromEnv, zombieCountFromEnv } from './server/GameServer.ts';
import type { GameServer } from './server/GameServer.ts';

export function gameWs(options: { allowedOrigins?: string[] } = {}): Plugin {
    const instances = new Map<http.Server, GameServer>();

    const attach = (httpServer: http.Server | null): void => {
        if (!httpServer || instances.has(httpServer)) return;
        const instance = createGameServer({
            server: httpServer,
            embedded: true,
            bossCount: process.env.GUNGAME_BOSSES === '0' ? 0 : 1,
            zombieCount: zombieCountFromEnv(),
            autoScaleZombies: zombieAutoScaleFromEnv(),
            ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {})
        });
        instances.set(httpServer, instance);
        void instance.start();
        httpServer.once('close', () => {
            void instance.stop().finally(() => {
                instances.delete(httpServer);
            });
        });
    };

    const detachAll = async (): Promise<void> => {
        const pending = [...instances.entries()].map(async ([httpServer, instance]) => {
            await instance.stop();
            instances.delete(httpServer);
        });
        await Promise.all(pending);
    };

    return {
        name: 'gungame-ws',
        configureServer(server) {
            attach(server.httpServer as unknown as http.Server | null);
        },
        configurePreviewServer(server) {
            attach(server.httpServer as unknown as http.Server | null);
        },
        closeServer() {
            return detachAll();
        },
        closePreviewServer() {
            return detachAll();
        }
    };
}

const assetVersion = Date.now().toString(36);

export function resolveCommitHash(env: NodeJS.ProcessEnv = process.env): string {
    for (const candidate of [env.VITE_COMMIT_HASH, env.GITHUB_SHA]) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim().slice(0, 7);
        }
    }
    try {
        const sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        return sha.length > 0 ? sha.slice(0, 7) : 'dev';
    } catch {
        return 'dev';
    }
}

const commitHash = resolveCommitHash();

export function buildVersionPlugin(): Plugin {
    const json = JSON.stringify({ build: assetVersion });
    return {
        name: 'gungame-build-version',
        generateBundle() {
            this.emitFile({ type: 'asset', fileName: 'version.json', source: `${json}\n` });
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url?.split('?')[0] !== '/version.json') {
                    next();
                    return;
                }
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store');
                res.end(json);
            });
        }
    };
}

export default defineConfig({
    plugins: [gameWs(), buildVersionPlugin()],
    define: {
        'import.meta.env.VITE_ASSET_VERSION': JSON.stringify(assetVersion),
        'import.meta.env.VITE_COMMIT_HASH': JSON.stringify(commitHash)
    },
    build: {
        chunkSizeWarningLimit: 1400,
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [{ name: 'phaser', test: /node_modules[\\/]phaser/ }]
                }
            }
        }
    }
});

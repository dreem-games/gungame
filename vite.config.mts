import type http from 'node:http';

import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

import { createGameServer } from './server/GameServer.ts';
import type { GameServer } from './server/GameServer.ts';

export function gameWs(options: { allowedOrigins?: string[] } = {}): Plugin {
    const instances = new Map<http.Server, GameServer>();

    const attach = (httpServer: http.Server | null): void => {
        if (!httpServer || instances.has(httpServer)) return;
        const instance = createGameServer({
            server: httpServer,
            embedded: true,
            bossCount: process.env.GUNGAME_BOSSES === '0' ? 0 : 1,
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

export default defineConfig({
    plugins: [gameWs()],
    define: {
        'import.meta.env.VITE_ASSET_VERSION': JSON.stringify(Date.now().toString(36))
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

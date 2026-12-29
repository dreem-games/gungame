import { createGameServer, parseAllowedOrigins, zombieAutoScaleFromEnv, zombieCountFromEnv } from './GameServer.ts';

const gameServer = createGameServer({
    host: process.env.HOST ?? '127.0.0.1',
    port: process.env.PORT !== undefined ? Number(process.env.PORT) : 8080,
    allowedOrigins: parseAllowedOrigins(process.env.ALLOWED_ORIGINS),
    bossCount: process.env.GUNGAME_BOSSES === '0' ? 0 : 1,
    zombieCount: zombieCountFromEnv(),
    autoScaleZombies: zombieAutoScaleFromEnv()
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await gameServer.stop();
}

function onSignal(): void {
    void shutdown().then(() => {
        process.exitCode = 0;
    });
}

process.on('SIGTERM', onSignal);
process.on('SIGINT', onSignal);

gameServer
    .start()
    .then(({ port }) => {
        console.log(JSON.stringify({ event: 'listening', port }));
    })
    .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    });

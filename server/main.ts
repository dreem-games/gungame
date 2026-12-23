import { createGameServer } from './GameServer.ts';

const gameServer = createGameServer({
    host: process.env.HOST ?? '127.0.0.1',
    port: process.env.PORT !== undefined ? Number(process.env.PORT) : 8080
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    await gameServer.stop();
}

process.on('SIGTERM', () => {
    void shutdown();
});
process.on('SIGINT', () => {
    void shutdown();
});

gameServer
    .start()
    .then(({ port }) => {
        console.log(JSON.stringify({ event: 'listening', port }));
    })
    .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    });

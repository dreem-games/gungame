import type Matter from 'matter-js';

import type { BallisticsSystem } from './ballisticsSystem.ts';
import type { BossSystem } from './bossSystem.ts';
import type { ExplosionSystem } from './explosionSystem.ts';
import type { PlayerSystem } from './playerSystem.ts';
import type { TickEvents } from './tickEvents.ts';
import type { WeaponSystem } from './weaponSystem.ts';
import type { WorldObjectsSystem } from './worldObjectsSystem.ts';
import type { ZombieSystem } from './zombieSystem.ts';

export interface SimulationContext {
    readonly engine: Matter.Engine;
    readonly worldSize: number;
    rng: () => number;
    readonly tick: number;
    readonly lastNowMs: number;
    enemyHpScale: number;
    shotsFired: number;
    readonly tickEvents: TickEvents;
    readonly playerLife: PlayerSystem;
    readonly weapons: WeaponSystem;
    readonly ballistics: BallisticsSystem;
    readonly explosions: ExplosionSystem;
    readonly bosses: BossSystem;
    readonly hordes: ZombieSystem;
    readonly mapObjects: WorldObjectsSystem;
    syncEnemyHpScale(): void;
}

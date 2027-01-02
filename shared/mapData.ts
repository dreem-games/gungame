export interface Point2D {
    x: number;
    y: number;
}

export interface MapData {
    worldSize: number;
    playerRadius: number;
    spawns: readonly Point2D[];
}

// 8 spread-out spawn points: at least 1400 px apart, outside the inner wall band [0..128].
export const MAP_DATA: MapData = {
    worldSize: 6144,
    playerRadius: 30,
    spawns: [
        { x: 1100, y: 1100 },
        { x: 3072, y: 1000 },
        { x: 5044, y: 1100 },
        { x: 1100, y: 3072 },
        { x: 5044, y: 3072 },
        { x: 1100, y: 5044 },
        { x: 3072, y: 5144 },
        { x: 5044, y: 5044 }
    ]
};

export const MIN_SPAWN_SEPARATION_PX = 1400;

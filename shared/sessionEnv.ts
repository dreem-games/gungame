export const TOKEN_STORAGE_KEY = 'gungame.sessionToken';

export type TokenStorage = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
};

export function createMemoryStorage(): TokenStorage {
    const map = new Map<string, string>();
    return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => void map.set(key, value),
        removeItem: (key) => void map.delete(key)
    };
}

export function defaultTokenStorage(): TokenStorage {
    try {
        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('__probe__', '1');
            sessionStorage.removeItem('__probe__');
            return sessionStorage;
        }
    } catch {
        // Хранилище недоступно — используем память.
    }
    return createMemoryStorage();
}

let fallbackLocalStorage: TokenStorage | null = null;

export function defaultLocalStorage(): TokenStorage {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('__local_probe__', '1');
            localStorage.removeItem('__local_probe__');
            return localStorage;
        }
    } catch {
        // Хранилище недоступно — используем общую память на время жизни вкладки.
    }
    fallbackLocalStorage ??= createMemoryStorage();
    return fallbackLocalStorage;
}

export function defaultWebSocketUrl(envUrl?: string): string {
    if (envUrl) return envUrl;
    if (typeof location !== 'undefined' && location.host) {
        return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    }
    return 'ws://127.0.0.1/ws';
}

export function extractMessageText(data: unknown): string | null {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
    return null;
}

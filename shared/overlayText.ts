export type OverlayState = { text: string; visible: boolean };
export type OverlayInput = {
    state: string;
    isReady: boolean;
    isDead: boolean;
    respawnRemainingMs: number;
    manualDisconnect?: boolean;
};

export function computeOverlayState(input: OverlayInput): OverlayState {
    if (!input.isReady) {
        if (input.state === 'replaced')
            return {
                text: 'Сессия открыта в другом подключении — обновите страницу (F5), чтобы вернуться',
                visible: true
            };
        if (input.state === 'version-mismatch')
            return { text: 'Версия игры обновилась — обновите страницу (F5)', visible: true };
        if (input.state === 'server-full')
            return { text: 'Сервер переполнен — нажмите ENTER или A, чтобы повторить', visible: true };
        if (input.manualDisconnect)
            return { text: 'Вы отключились — нажмите ENTER или A на геймпаде, чтобы вернуться', visible: true };
        if (input.state === 'reconnecting')
            return { text: 'Соединение потеряно — нажмите ENTER или A на геймпаде', visible: true };
        return { text: 'Подключение к серверу…', visible: true };
    }
    if (input.isDead) {
        if (input.respawnRemainingMs > 0) {
            return {
                text: `Вы погибли — возрождение через ${Math.ceil(input.respawnRemainingMs / 1000)} с`,
                visible: true
            };
        }
        return { text: 'Вы погибли — нажмите ENTER или A на геймпаде для возрождения', visible: true };
    }
    return { text: '', visible: false };
}

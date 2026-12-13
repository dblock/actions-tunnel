import { openBore } from './bore.js';
import { openPinggy } from './pinggy.js';
export const TUNNELS = {
    pinggy: { name: 'pinggy', server: 'a.pinggy.io', expiresMinutes: 60, open: openPinggy },
    bore: { name: 'bore', server: 'bore.pub', open: openBore },
};
// Reads the tunnel input, a kind such as `pinggy`, or a kind and a server such as `bore://bore.example.com`.
export function parseTunnel(value) {
    const text = value.trim();
    const invalid = (reason) => new Error(`Input tunnel must be a kind or kind://server, not "${value}"; ${reason}.`);
    const [name = '', server, ...rest] = text.split('://');
    const kind = Object.hasOwn(TUNNELS, name) ? TUNNELS[name] : undefined;
    if (!kind)
        throw invalid(`the kinds are ${Object.keys(TUNNELS).join(', ')}`);
    if (server === undefined)
        return { kind, server: kind.server };
    if (rest.length > 0 || !/^[A-Za-z0-9.-]+$/.test(server))
        throw invalid('the server must be a host name');
    return { kind, server };
}

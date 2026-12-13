import { join } from 'node:path';
import * as tc from '@actions/tool-cache';
import { startTunnel } from './process.js';
// The version of bore that the host downloads.
export const BORE_VERSION = '0.6.0';
const TARGETS = {
    'linux-x64': 'x86_64-unknown-linux-musl',
    'linux-arm64': 'aarch64-unknown-linux-musl',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
};
// The URL of the bore release archive for a platform and architecture, as Node names them.
export function boreUrl(version, platform, arch) {
    const target = TARGETS[`${platform}-${arch}`];
    if (!target)
        throw new Error(`actions-tunnel cannot run bore on ${platform} ${arch}; use a Linux runner.`);
    return `https://github.com/ekzhang/bore/releases/download/v${version}/bore-v${version}-${target}.tar.gz`;
}
// Downloads bore once per runner and returns the path to its binary.
export async function installBore() {
    const cached = tc.find('bore', BORE_VERSION);
    if (cached)
        return join(cached, 'bore');
    const archive = await tc.downloadTool(boreUrl(BORE_VERSION, process.platform, process.arch));
    const dir = await tc.cacheDir(await tc.extractTar(archive), 'bore', BORE_VERSION);
    return join(dir, 'bore');
}
// Reads the public address from a line that bore logs, such as `INFO bore_cli::client: listening at bore.pub:41234`.
export function parseBoreAddress(line) {
    const match = /listening at ([^\s:]+):(\d+)/.exec(line);
    return match ? { host: match[1], port: Number(match[2]) } : undefined;
}
// Opens a tunnel through a bore server.
export async function openBore(localPort, server, timeoutMs) {
    const args = ['local', String(localPort), '--to', server];
    return startTunnel('bore', await installBore(), args, parseBoreAddress, timeoutMs);
}

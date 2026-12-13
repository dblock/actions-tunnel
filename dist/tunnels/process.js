import { spawn } from 'node:child_process';
// Removes the terminal colors that some tunnel commands log with.
export function stripColors(line) {
    // eslint-disable-next-line no-control-regex -- matches ANSI color codes.
    return line.replace(/\x1b\[[0-9;]*m/g, '');
}
// Runs a tunnel command and resolves once it prints a public address, which parse reads from a line of its output.
export function startTunnel(label, command, args, parse, timeoutMs) {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => {
        child.kill();
    };
    return new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => {
            stop();
            reject(new Error(`${label} did not report a public address within ${timeoutMs / 1000}s.${tail(output)}`));
        }, timeoutMs);
        const read = (chunk) => {
            output += chunk.toString('utf8');
            for (const line of output.split('\n')) {
                const address = parse(stripColors(line));
                if (!address)
                    continue;
                clearTimeout(timer);
                resolve({ ...address, stop });
                return;
            }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('error', (error) => {
            clearTimeout(timer);
            reject(new Error(`Could not start ${label}: ${error.message}`));
        });
        child.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`${label} exited with ${code} before reporting a public address.${tail(output)}`));
        });
    });
}
function tail(output) {
    const text = output.trim();
    return text ? `\n${text.split('\n').slice(-10).join('\n')}` : '';
}

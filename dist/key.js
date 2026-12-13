import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { makeCertificate } from './certificate.js';
import { checkScope, DEFAULT_SCOPE } from './scope.js';
// The file that holds the key while it is saved or restored, in the workspace. The cache ties entries to their paths,
// so the path is the same on every system, which a path outside the workspace is not.
export function keyPath(scope = DEFAULT_SCOPE) {
    return `.${scope}-key/key`;
}
// Each attempt of a run has a key of its own, under the host's name, since a run can have several.
export function keyName(id, run = process.env.GITHUB_RUN_ID ?? '0', attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1', scope = DEFAULT_SCOPE) {
    return `${scope}-key-${id}:${run}-${attempt}`;
}
function keyFile(workspace, scope) {
    return join(workspace, keyPath(scope));
}
// Makes the client certificate and its key and saves them in the cache for the workers of this attempt of the run. The
// file is gone when this returns, so that nothing a later step runs can read it.
export async function saveKey(id, cache, workspace = process.env.GITHUB_WORKSPACE ?? process.cwd(), scope = DEFAULT_SCOPE) {
    checkScope(scope);
    const credential = await makeCertificate(new Date(), `${scope}-worker`);
    const file = keyFile(workspace, scope);
    await mkdir(dirname(file), { recursive: true });
    try {
        await writeFile(file, JSON.stringify(credential), { mode: 0o600 });
        if ((await cache.save([keyPath(scope)], keyName(id, undefined, undefined, scope))) < 0) {
            throw new Error('The host could not save the key that workers prove themselves with in the Actions cache, so it runs nothing rather than leave the service open; set auth to none to run without it.');
        }
    }
    finally {
        await rm(dirname(file), { recursive: true, force: true });
    }
    return credential;
}
// Restores the certificate and key that the host saved for this attempt of the run.
export async function restoreKey(id, cache, options = {}) {
    const { workspace = process.env.GITHUB_WORKSPACE ?? process.cwd(), attempts = 5, delayMs = 2000 } = options;
    const scope = checkScope(options.scope ?? DEFAULT_SCOPE);
    const file = keyFile(workspace, scope);
    try {
        for (let attempt = 1; attempt <= attempts; attempt++) {
            if ((await cache.restore([keyPath(scope)], keyName(id, undefined, undefined, scope))) !== undefined) {
                const credential = parseCredential(await readFile(file, 'utf8'));
                if (credential)
                    return credential;
                throw new Error('The Actions cache holds no key where the host saved one for this run.');
            }
            if (attempt < attempts)
                await sleep(delayMs);
        }
    }
    finally {
        await rm(dirname(file), { recursive: true, force: true });
    }
    throw new Error('This worker could not restore the key that the host saved in the Actions cache to prove that it belongs to the run.');
}
// What a file in the cache holds, if it is a certificate and its private key, in PEM.
function parseCredential(text) {
    try {
        const { cert, key } = JSON.parse(text);
        if (typeof cert === 'string' && typeof key === 'string' && CERT.test(cert) && PRIVATE_KEY.test(key)) {
            return { cert, key };
        }
    }
    catch {
        // Anything that is not JSON is not a credential.
    }
    return undefined;
}
const CERT = /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/;
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+-----END PRIVATE KEY-----\n$/;
// The lines of a private key that a job's logs must never show: GitHub masks a secret that spans lines only line by line.
export function secretLines(key) {
    return key.split('\n').filter((line) => /^[A-Za-z0-9+/=]{8,}$/.test(line));
}
// The answer to a challenge. The gate has already checked the client's certificate in the TLS handshake, so the answer
// only says that the client has one.
export const certificateAnswer = () => Promise.resolve('certificate');
// Accepts that answer, from a client that showed the certificate of this run in the TLS handshake. A gate that lets
// clients without it go on, as one with allowed logins does, is where the context says that it did not.
export const certificateVerifier = (answer, _challenge, { authorized }) => {
    if (answer !== 'certificate')
        return Promise.reject(new Error('The client did not answer with the certificate of this run.'));
    return authorized
        ? Promise.resolve()
        : Promise.reject(new Error('The client did not show the certificate of this run.'));
};

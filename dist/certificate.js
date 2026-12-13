import 'reflect-metadata';
import { createHash, KeyObject, randomBytes, webcrypto, X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { DEFAULT_SCOPE } from './scope.js';
// A run lasts hours, not days, and the key is thrown away with it.
const LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;
// Runners' clocks differ a little, so the certificate is valid from before it was made.
const BACKDATE_MS = 60 * 60 * 1000;
x509.cryptoProvider.set(webcrypto);
// The SHA-256 fingerprint of a certificate, in lower case hexadecimal, as the gate and an ssh signature name it.
export function certificateFingerprint(pem) {
    return createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');
}
// Makes a certificate and its key: an Ed25519 key pair, and an X.509 certificate that it signed itself. The certificate
// has no extensions, which a certificate that is trusted by name does not need.
export async function makeCertificate(now = new Date(), commonName = DEFAULT_SCOPE) {
    const keys = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']));
    // A positive number with no leading zero byte, so that its encoding is the shortest.
    const serial = randomBytes(16);
    serial.writeUInt8((serial.readUInt8(0) & 0x7f) | 0x01, 0);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: serial.toString('hex'),
        name: `CN=${commonName}`,
        notBefore: new Date(now.getTime() - BACKDATE_MS),
        notAfter: new Date(now.getTime() + LIFETIME_MS),
        signingAlgorithm: { name: 'Ed25519' },
        keys,
        extensions: [],
    });
    return {
        // The library ends its PEM without a newline, which the endpoint's check and most tools expect.
        cert: `${certificate.toString('pem').replace(/\r\n/g, '\n').trimEnd()}\n`,
        key: KeyObject.from(keys.privateKey).export({ type: 'pkcs8', format: 'pem' }),
    };
}

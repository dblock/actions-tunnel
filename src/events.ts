// What a channel reports as it runs, as typed events, so that a program that uses the library does not read log lines.
// An event holds public facts only: never a signature, a challenge, a token, a certificate or any key material.

// The key that signs an ssh answer, on the client's side, as far as its public part says.
export interface KeyEvent {
  type: 'key';
  // The GitHub login that the key signs as, when known.
  login?: string;
  keyType: 'ssh-ed25519' | 'ssh-rsa';
  // The SHA256: fingerprint, as ssh-keygen -l prints it.
  fingerprint: string;
  // The comment of the public key, when it is known. A private key file has one only when a .pub file is next to it.
  comment?: string;
  // Whether ssh-agent holds the key, or a key file was given.
  source: 'agent' | 'key-file';
}

// Why the gate refuses an answer. The codes are stable, and a gate may refuse for a reason that is not here yet.
export type AuthReason =
  // The answer is not of the form that the gate expects.
  | 'malformed-answer'
  // The ssh login is not one of the allowed logins.
  | 'login-not-allowed'
  // The signature does not match the message, or cannot be read.
  | 'bad-signature'
  // The key is an ssh-rsa key of fewer bits than the gate accepts.
  | 'weak-rsa-key'
  // The key is of a type that the gate cannot check.
  | 'unsupported-key'
  // The key is not one that GitHub lists for the login.
  | 'key-not-listed'
  // The gate could not read the keys that GitHub lists for the login.
  | 'keys-unavailable'
  // The OIDC token is not valid for this challenge.
  | 'token-invalid'
  // The OIDC token is of a job of another run, or another attempt.
  | 'wrong-run'
  // The client did not show the certificate of this run.
  | 'no-certificate'
  // Any other refusal.
  | 'refused';

// The gate decided on an authentication attempt, which counts once for each connection.
export interface AuthEvent {
  type: 'auth';
  accepted: boolean;
  // The ssh login that the answer claims, or that was accepted. Jobs of the run have none.
  login?: string;
  // The fingerprint of the ssh key that signed, when it could be read.
  fingerprint?: string;
  // The code for a refusal.
  reason?: AuthReason;
}

// A connection that the gate let through to a service, and the end of it.
export interface ConnectionEvent {
  type: 'connection';
  state: 'open' | 'close';
  service?: string;
  // The ssh login that the connection authenticated as, which jobs of the run do not have.
  login?: string;
  // On close: how long the connection lasted, and how many bytes went to and came from the service.
  durationMs?: number;
  bytesIn?: number;
  bytesOut?: number;
}

// The host's tunnel. The public address is not in the event.
export interface TunnelStateEvent {
  type: 'tunnel';
  state: 'starting' | 'ready' | 'closed';
  // The kind of tunnel, such as pinggy.
  provider: string;
}

export type TunnelEvent = KeyEvent | AuthEvent | ConnectionEvent | TunnelStateEvent;

// Called with each event. An error that it throws, or a promise that it rejects, is ignored, so that it cannot break
// the channel.
export type EventHandler = (event: TunnelEvent) => void | Promise<void>;

// Wraps a handler so that nothing it does reaches the caller.
export function emitter(onEvent: EventHandler | undefined): (event: TunnelEvent) => void {
  return (event) => {
    if (onEvent === undefined) return;
    try {
      void Promise.resolve(onEvent(event)).catch(() => undefined);
    } catch {
      // A handler that throws must not break the tunnel.
    }
  };
}

// A refusal that says why, with what is known of who asked, for the gate's event. Its message is for the host's log.
export class Refusal extends Error {
  constructor(
    text: string,
    readonly reason: AuthReason,
    readonly who: { login?: string; fingerprint?: string } = {},
    options?: ErrorOptions,
  ) {
    super(text, options);
  }
}

// Who a verifier found, for the events of an accepted answer.
export interface Identity {
  login?: string;
  fingerprint?: string;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} second(s)`;

// One readable sentence for an event of the host's job log, or nothing for an event that it does not log. It holds only
// what the event holds, which is never a secret.
export function describeEvent(event: TunnelEvent): string | undefined {
  switch (event.type) {
    case 'auth': {
      const who = event.login === undefined ? 'a client' : event.login;
      const key = event.fingerprint === undefined ? '' : ` with the key ${event.fingerprint}`;
      return event.accepted
        ? `Accepted ${who}${key}.`
        : `Refused ${who}${key}, because of ${event.reason ?? 'refused'}.`;
    }
    case 'connection': {
      const to = event.service === undefined ? '' : ` to ${event.service}`;
      const as = event.login === undefined ? '' : ` for ${event.login}`;
      if (event.state === 'open') return `Opened a connection${to}${as}.`;
      const length = event.durationMs === undefined ? '' : ` after ${seconds(event.durationMs)}`;
      const bytes = `${event.bytesIn ?? 0} byte(s) in and ${event.bytesOut ?? 0} byte(s) out`;
      return `Closed a connection${to}${as}${length}, with ${bytes}.`;
    }
    case 'tunnel':
      return `The ${event.provider} tunnel is ${event.state}.`;
    case 'key':
      return undefined;
  }
}

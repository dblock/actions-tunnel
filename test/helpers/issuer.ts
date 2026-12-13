import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

// Stands in for GitHub's token service and its keys: it signs a token for each audience that a job asks for, as the
// run that it is told to be, and publishes the public key where the gate looks for it. It listens when this returns.
export async function issuer(run: () => Record<string, string>): Promise<Server> {
  const pair = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256' };
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, 'http://127.0.0.1');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/.well-known/jwks') return response.end(JSON.stringify({ keys: [jwk] }));
      const value = await new SignJWT(run())
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(`http://127.0.0.1:${(server.address() as { port: number }).port}`)
        .setAudience(url.searchParams.get('audience')!)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(pair.privateKey);
      response.end(JSON.stringify({ value }));
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

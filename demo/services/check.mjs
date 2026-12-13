// Shares Valkey and MongoDB through one tunnel: VALKEY_PORT and MONGO_PORT are the local ports of the two services, and
// both checks run at once, so that one connection to the gate carries traffic for both.
import { shareMongo } from '../mongodb/check.mjs';
import { shareValkey } from '../valkey/check.mjs';

try {
  const name = process.env.RUNNER_OS;
  await Promise.all([
    shareValkey(Number(process.env.VALKEY_PORT), name),
    shareMongo(Number(process.env.MONGO_PORT), name),
  ]);
} catch (error) {
  console.error(`The services demo failed: ${error.message}`);
  process.exit(1);
}

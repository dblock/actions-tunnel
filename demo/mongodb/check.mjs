// Shares a standalone MongoDB at the local port in PORT, as the system in RUNNER_OS: it inserts a document with its
// system, and waits until the collection holds three documents with distinct systems. `directConnection` makes the
// driver use the one address of the tunnel, and skip the discovery of a replica set, whose members advertise their own
// host names.
import { MongoClient } from 'mongodb';
import { waitForAll } from '../share.mjs';

export async function shareMongo(port, name) {
  const client = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
    serverSelectionTimeoutMS: 30_000,
  });
  try {
    const systems = client.db('demo').collection('systems');
    await systems.insertOne({ os: name });
    const seen = await waitForAll(async () => (await systems.find().toArray()).map((document) => document.os));
    console.log(`MongoDB on port ${port} holds documents from ${seen.join(', ')}.`);
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  try {
    await shareMongo(Number(process.env.PORT), process.env.RUNNER_OS);
  } catch (error) {
    console.error(`The MongoDB demo failed: ${error.message}`);
    process.exit(1);
  }
}

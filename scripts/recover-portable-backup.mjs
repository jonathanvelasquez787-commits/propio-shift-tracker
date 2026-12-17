import fs from 'node:fs/promises';
import { decryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { readRecoveryManifest, recoveryParts } from '../lib/recovery-files.js';
const [input, keyPath, output] = process.argv.slice(2);
if (!input || !keyPath) throw new Error('Usage: node scripts/recover-portable-backup.mjs backup.encrypted.json|backup-folder recovery-private-key.pem [output.json]');
const TABLES = ['auth_users','auth_identities','profiles','user_data','calls','daily_backups'];
const check = data => {
  if (data.format !== 'pst-backup-v1') throw new Error('BACKUP_FORMAT_INVALID');
  for (const table of TABLES) if (!Array.isArray(data[table])) throw new Error('BACKUP_INCOMPLETE');
  // Months of shifts and pauses: a backup made before they existed has none.
  if (data.event_months !== undefined && !Array.isArray(data.event_months)) throw new Error('BACKUP_INCOMPLETE');
};
const privateKey = await fs.readFile(keyPath, 'utf8');
if ((await fs.stat(input)).isDirectory()) {
  // A folder with manifest.json and its parts: every part is decrypted and counted.
  if (output) throw new Error('OUTPUT_NOT_SUPPORTED_FOR_PARTS');
  const manifest = await readRecoveryManifest(input);
  let parts = 0, accounts = 0, calls = 0, eventMonths = 0;
  for await (const bundle of recoveryParts(input, manifest, privateKey)) {
    check(bundle); parts++; accounts += bundle.auth_users.length; calls += bundle.calls.length;
    eventMonths += bundle.event_months?.length ?? 0;
  }
  console.log(JSON.stringify({ verified: true, createdAt: manifest.created_at, parts, accounts, calls, eventMonths }));
} else {
  const data = decryptRecoveryBundle(JSON.parse(await fs.readFile(input, 'utf8')), privateKey);
  check(data);
  if (output) await fs.writeFile(output, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ verified: true, createdAt: data.created_at, accounts: data.auth_users.length,
    calls: data.calls.length, eventMonths: data.event_months?.length ?? 0, hasSchemaManifest: Boolean(data.schema_manifest), recoveredTo: output || null }));
}

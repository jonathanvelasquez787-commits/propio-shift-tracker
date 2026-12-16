import fs from 'node:fs/promises';
import pg from 'pg';
import { decryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { restoreRecoveryParts } from '../lib/restore-recovery.js';
import { readRecoveryManifest, recoveryParts } from '../lib/recovery-files.js';
const [input,keyPath,confirmation]=process.argv.slice(2);
if(!input||!keyPath||confirmation!=='--empty-recovery-target'||!process.env.RECOVERY_DATABASE_URL)
  throw new Error('Usage: set RECOVERY_DATABASE_URL for a migrated empty recovery project, then node scripts/restore-portable-backup.mjs backup.encrypted.json|backup-folder private-key.pem --empty-recovery-target');
const url=new URL(process.env.RECOVERY_DATABASE_URL);
if(url.href.includes('ccqlvcrsoluxoymuhxnl'))throw new Error('PRODUCTION_RESTORE_FORBIDDEN');
const privateKey=await fs.readFile(keyPath,'utf8');
// A folder holds manifest.json and its parts; they are restored together or not at all.
const parts=(await fs.stat(input)).isDirectory()
  ? recoveryParts(input,await readRecoveryManifest(input),privateKey)
  : [decryptRecoveryBundle(JSON.parse(await fs.readFile(input,'utf8')),privateKey)];
const client=new pg.Client({connectionString:process.env.RECOVERY_DATABASE_URL,
  ssl:{rejectUnauthorized:true, ...(process.env.RECOVERY_DATABASE_CA_PATH
    ? {ca:await fs.readFile(process.env.RECOVERY_DATABASE_CA_PATH,'utf8')} : {})}});
await client.connect();
try { console.log(JSON.stringify({restored:true,counts:await restoreRecoveryParts(client,parts)})); }
finally { await client.end(); }

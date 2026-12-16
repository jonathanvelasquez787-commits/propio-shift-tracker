// A downloaded backup is one file (a day saved before the parts existed, or a
// single part) or a folder with manifest.json and every part it lists.
import fs from 'node:fs/promises';
import path from 'node:path';
import { decryptRecoveryBundle } from './recovery-crypto.js';
import { parsePart } from './recovery-run.js';

export async function readRecoveryManifest(folder) {
  const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8'));
  if (manifest?.format !== 'pst-backup-manifest-v1' || manifest.complete !== true
      || !Array.isArray(manifest.parts) || !manifest.parts.length) throw new Error('BACKUP_MANIFEST_INVALID');
  manifest.parts.forEach((part, position) => {
    if (parsePart(part.pathname)?.index !== position + 1) throw new Error('BACKUP_MANIFEST_INVALID');
  });
  return manifest;
}

// Decrypts the parts one at a time. The account and call counts of the manifest
// are checked after the last one, so a missing or damaged part is never silent.
export async function* recoveryParts(folder, manifest, privateKey) {
  let accounts = 0, calls = 0;
  for (const part of manifest.parts) {
    const text = await fs.readFile(path.join(folder, path.basename(part.pathname)), 'utf8');
    if (Buffer.byteLength(text) !== part.size) throw new Error(`BACKUP_PART_DAMAGED ${path.basename(part.pathname)}`);
    const bundle = decryptRecoveryBundle(JSON.parse(text), privateKey);
    accounts += bundle.auth_users?.length ?? 0;
    calls += bundle.calls?.length ?? 0;
    yield bundle;
  }
  if (accounts !== manifest.accounts || calls !== manifest.calls) throw new Error('BACKUP_PARTS_INCOMPLETE');
}

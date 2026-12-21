import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

test('unrecognized signing sources cannot execute', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'signer-pin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'node_modules/solsaver-cli/cli');
  await mkdir(cli, { recursive: true });
  await copyFile(new URL('bulk.js', import.meta.resolve('solsaver-sdk')), join(dir, 'bulk.mjs'));
  await writeFile(join(cli, 'solsaver.mjs'), 'export const claim = true;');
  await writeFile(join(cli, 'authority.mjs'), 'export default {};');
  const { loadClient } = await import(pathToFileURL(join(dir, 'bulk.mjs')));
  await assert.rejects(loadClient(Error), /CLI_UNAVAILABLE_OR_CHANGED/);
});

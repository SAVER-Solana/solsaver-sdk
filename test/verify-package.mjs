import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  cpSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const tmp = mkdtempSync(join(tmpdir(), 'verify-sdk-'));
try {
  const [pkg] = JSON.parse(
    execFileSync(
      'npm',
      ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp],
      {
        encoding: 'utf8',
      },
    ),
  );
  for (const f of pkg.files)
    assert.match(
      f.path,
      /^(?:LICENSE|README\.md|SECURITY\.md|package\.json|index\.d\.ts|server\.json|(?:auto|bulk|deposits|eligibility|index|mcp|modules|routes)\.js|operator\/(?:README\.md|(?:index|cli|verify|creator|direct|finds|kamino|order-books|save|tokens)\.mjs)|examples\/[a-z]+\.mjs)$/,
    );
  const run = (cmd, args) =>
    execFileSync(cmd, args, { cwd: tmp, stdio: 'inherit' });
  writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
  run('npm', [
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    join(tmp, pkg.filename),
  ]);
  cpSync('test', join(tmp, 'test'), { recursive: true });
  run('node', ['--test', 'test/*.test.js']);
  for (const f of pkg.files.filter((f) => f.path.endsWith('.mjs')))
    run('node', ['--check', 'node_modules/solsaver-sdk/' + f.path]);
  for (const [, code] of readFileSync('README.md', 'utf8').matchAll(
    /```js\n([\s\S]*?)```/g,
  )) {
    writeFileSync(join(tmp, 'doc.mjs'), code);
    run('node', ['--check', 'doc.mjs']);
  }
  writeFileSync(
    join(tmp, 'types.mts'),
    "import {getUsage, scanSmart, scanFull, scanChanges} from 'solsaver-sdk'; const usage = await getUsage({integrationKey: 'fixture'}); console.log(usage.remaining); const s=await scanSmart('wallet'); if(s.mode==='full')console.log(s.result.coverage,s.checkpoint); const r=await scanFull('wallet'); console.log(r.recoverySummary,r.routes.modules); for await(const e of scanChanges([]))if('checkpoint' in e) console.log(e.findingsChanged);",
  );
  run(process.argv[2] || 'tsc', [
    '--strict',
    '--noEmit',
    '--target',
    'es2022',
    '--module',
    'nodenext',
    'types.mts',
  ]);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

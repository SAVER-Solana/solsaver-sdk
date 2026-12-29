import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { rayAction, pumpAction, checkTokenReceipt } from './creator.mjs';
import { verify, hash } from './verify.mjs';
const sample = () =>
  JSON.parse(readFileSync(new URL('./ray.fixture.json', import.meta.url)));
test('CPMM matches the exact unsigned plan and caps both tokens and deposits', () => {
  const { pol, plan, states } = sample();
  const build = () => rayAction(pol, plan, states, 2039280);
  const a = build();
  assert.equal(verify(pol, plan, a, 5000).net, -8162120);
  pol.maxDepositLamports = 8157119;
  assert.throws(build, /DEPOSIT_LIMIT/);
  pol.maxDepositLamports = 9000000;
  pol.assets[1].maxServiceRaw = '399';
  assert.throws(build, /TOKEN_LIMIT/);
  pol.assets[1].maxServiceRaw = '400';
  pol.assets[1].minNetRaw = '1601';
  assert.throws(build, /TOKEN_LIMIT/);
  pol.assets[1].minNetRaw = '1600';
  states[5] = states[4];
  assert.throws(build, /RECEIVER_EXISTS/);
  states[5] = null;
  plan.assets[0].serviceAccount = pol.wallet;
  assert.throws(build, /ASSET_MISMATCH/);
});
test('CPMM simulation rejects changed principal and checks finalized balance deltas', () => {
  const { pol, plan, states } = sample(),
    a = rayAction(pol, plan, states, 2039280);
  const after = structuredClone(states),
    pool = Buffer.from(after[2].data[0], 'base64');
  pool.fill(0, 397, 413);
  after[2].data[0] = pool.toString('base64');
  const keys = [],
    meta = { preTokenBalances: [], postTokenBalances: [] };
  for (const [i, o] of a.outputs.entries()) {
    const j = 3 + 4 * i;
    const make = (owner, quantity) => {
      const v = structuredClone(states[j + 1]),
        data = Buffer.from(v.data[0], 'base64');
      new PublicKey(owner).toBuffer().copy(data, 32);
      data.writeBigUInt64LE(quantity, 64);
      v.data[0] = data.toString('base64');
      return v;
    };
    const authority = 'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL';
    const left = 100000n - BigInt(o.netRaw) - BigInt(o.serviceRaw);
    after[j + 1] = make(authority, left);
    after[j + 2] = make(pol.wallet, BigInt(o.netRaw));
    after[j + 3] = make(pol.serviceWallet, BigInt(o.serviceRaw));
    for (const [k, owner, quantity] of [
      [o.vault, authority, left],
      [o.account, pol.wallet, o.netRaw],
      [o.service, pol.serviceWallet, o.serviceRaw],
    ]) {
      const row = {
        accountIndex: keys.push(k) - 1,
        owner,
        mint: o.mint,
        uiTokenAmount: { decimals: 6, amount: String(quantity) },
      };
      meta.postTokenBalances.push(row);
      if (k === o.vault)
        meta.preTokenBalances.push({
          ...row,
          uiTokenAmount: { decimals: 6, amount: '100000' },
        });
    }
  }
  a.check(after);
  checkTokenReceipt(
    { ...pol, recipient: pol.serviceWallet, outputs: a.outputs },
    keys,
    meta,
  );
  meta.postTokenBalances[1].uiTokenAmount.amount = '0';
  assert.throws(
    () =>
      checkTokenReceipt(
        { ...pol, recipient: pol.serviceWallet, outputs: a.outputs },
        keys,
        meta,
      ),
    /TOKEN_SETTLEMENT/,
  );
  pool[333] ^= 1;
  after[2].data[0] = pool.toString('base64');
  assert.throws(() => a.check(after), /POOL_MUTATED/);
});
test('Pump creator vault must belong to the approved wallet and preserve rent', () => {
  const { pol } = sample(),
    program = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
  const vault = PublicKey.findProgramAddressSync(
    [Buffer.from('creator-vault'), new PublicKey(pol.wallet).toBuffer()],
    program,
  )[0];
  const v = {
    owner: String(SystemProgram.programId),
    executable: false,
    data: ['', 'base64'],
    lamports: 4000000,
  };
  const p = {
    ...pol,
    account: String(vault),
    dataHash: hash(Buffer.alloc(0)),
    grossLamports: 3109120,
  };
  const ix = pumpAction(p, v, 890880);
  assert.equal(ix.data.toString('hex'), '1416567bc61cdb84');
  assert.equal(String(ix.keys[0].pubkey), pol.wallet);
  assert.throws(() => pumpAction(p, v, 890881));
  assert.throws(() =>
    pumpAction({ ...p, wallet: pol.serviceWallet }, v, 890880),
  );
});

test('native creator claims preserve vault rent and close only a fresh temporary ATA', async () => {
  const { payoutKeys, payoutAction } = await import('./creator.mjs');
  const key = (s) => new PublicKey(s),
    user = key(sample().pol.wallet),
    token = key('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  const mint = key('So11111111111111111111111111111111111111112'),
    sys = SystemProgram.programId;
  const launch = key('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj'),
    amm = key('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'),
    dbc = key('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN');
  const pump = key('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
  const derive = (program, ...seeds) =>
    PublicKey.findProgramAddressSync(
      seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s.toBuffer())),
      program,
    )[0];
  const row = (program, b, lamports = 2039280) => ({
    owner: String(program),
    executable: false,
    data: [b.toString('base64'), 'base64'],
    lamports,
  });
  const tag = (name) =>
    Buffer.from(hash('account:' + name).slice(0, 16), 'hex');
  for (const type of [
    'launch-sol',
    'legacy',
    'pump-creator',
    'combined',
    'dbc-surplus',
  ]) {
    const swap = ['pump-creator', 'combined'].includes(type),
      surplus = type === 'dbc-surplus',
      combined = type === 'combined';
    const b = Buffer.alloc(165),
      pool = Buffer.alloc(424),
      config = Buffer.alloc(1048);
    const auth = swap
      ? derive(amm, 'creator_vault', user)
      : surplus
        ? derive(dbc, 'pool_authority')
        : key('9sHpTfmVpCfP2zexRNK6j38NBchMv1RWpdXPK5NEcZan');
    mint.toBuffer().copy(b);
    auth.toBuffer().copy(b, 32);
    b[108] = 1;
    b[109] = 1;
    b.writeBigUInt64LE(2039280n, 113);
    b.writeBigUInt64LE(2000000n, 64);
    const vault = row(token, b, 4039280);
    let account = swap
      ? derive(pump, 'creator-vault', user)
      : type === 'legacy'
        ? derive(launch, user, mint)
        : derive(launch, 'creator_fee_vault_seed', user, mint);
    if (surplus) {
      const c = launch,
        base = amm;
      account = derive(
        dbc,
        'pool',
        c,
        ...[mint, base].sort((a, b) =>
          Buffer.compare(b.toBuffer(), a.toBuffer()),
        ),
      );
      tag('VirtualPool').copy(pool);
      tag('PoolConfig').copy(config);
      mint.toBuffer().copy(config, 8);
      config[245] = 100;
      c.toBuffer().copy(pool, 72);
      user.toBuffer().copy(pool, 104);
      base.toBuffer().copy(pool, 136);
      derive(dbc, 'token_vault', base, account).toBuffer().copy(pool, 168);
      derive(dbc, 'token_vault', mint, account).toBuffer().copy(pool, 200);
      pool[305] = 1;
      pool.writeBigUInt64LE(2500000n, 240);
    }
    const p = {
      kind: swap ? 'pump-creator' : surplus ? 'dbc-surplus' : 'launch-sol',
      wallet: String(user),
      account: String(account),
      includePumpSwap: swap,
      ammDataHash: hash(b),
      configDataHash: hash(config),
      dataHash: hash(swap ? Buffer.alloc(0) : surplus ? pool : b),
      maxDepositLamports: 2100000,
      grossLamports: combined ? 3000000 : 2000000,
    };
    const rows = [
      null,
      null,
      ...(swap
        ? [combined ? row(sys, Buffer.alloc(0), 1890880) : null]
        : surplus
          ? [row(dbc, pool), row(dbc, config)]
          : []),
      vault,
      null,
    ];
    const keys = [p.wallet, String(sys), p.account, ...payoutKeys(p, rows[2])];
    const run = () => payoutAction(p, keys, rows, 2039280, 890880);
    const a = run();
    assert.equal(
      a.debits.reduce((n, d) => n + d.amount, 0),
      p.grossLamports,
    );
    const after = rows.slice();
    const empty = Buffer.from(b);
    empty.writeBigUInt64LE(0n, 64);
    after[after.length - 2] = row(token, empty);
    if (surplus) {
      const changed = Buffer.from(pool);
      changed[310] = 1;
      after[2] = row(dbc, changed);
    }
    if (combined) after[2] = row(sys, Buffer.alloc(0), 890880);
    a.check(after);
    assert.throws(() => a.check(rows));
    p.grossLamports++;
    assert.throws(run);
    p.grossLamports--;
    rows[rows.length - 1] = vault;
    assert.throws(run, /TEMP_ACCOUNT_REQUIRED/);
  }
});

test('DBC trading fees pin both mints, pool, vaults and entitlement, leaving principal intact', () => {
  const { pol, plan, states } = sample(),
    dbc = new PublicKey('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN');
  const pda = (name, ...keys) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from(name), ...keys.map((k) => k.toBuffer())],
      dbc,
    )[0];
  const mints = pol.assets.map((a) => new PublicKey(a.mint)),
    config = new PublicKey(pol.account),
    user = new PublicKey(pol.wallet);
  const pool = pda(
    'pool',
    config,
    ...[...mints].sort((a, b) => Buffer.compare(b.toBuffer(), a.toBuffer())),
  );
  const b = Buffer.alloc(424);
  Buffer.from(hash('account:VirtualPool'), 'hex').copy(b, 0, 0, 8);
  config.toBuffer().copy(b, 72);
  user.toBuffer().copy(b, 104);
  mints[0].toBuffer().copy(b, 136);
  const authority = pda('pool_authority');
  for (const [i, mint] of mints.entries()) {
    pda('token_vault', mint, pool)
      .toBuffer()
      .copy(b, 168 + i * 32);
    b.writeBigUInt64LE(BigInt(plan.assets[i].claimedRaw), 352 + 8 * i);
    const v = states[4 + 4 * i],
      d = Buffer.from(v.data[0], 'base64');
    authority.toBuffer().copy(d, 32);
    v.data[0] = d.toString('base64');
  }
  pol.kind = 'dbc-creator';
  pol.dataHash = hash(b);
  pol.account = String(pool);
  states[2].owner = String(dbc);
  states[2].data[0] = b.toString('base64');
  const run = () => rayAction(pol, plan, states, 2039280);
  const a = run();
  assert.equal(String(a.instructions[2].programId), String(dbc));
  assert.equal(
    a.instructions[2].data.subarray(8).toString('hex'),
    b.subarray(352, 368).toString('hex'),
  );
  const after = structuredClone(states);
  after[2].data[0] = Buffer.from(b).fill(0, 352, 368).toString('base64');
  for (const [i, o] of a.outputs.entries()) {
    const j = 4 + i * 4;
    const make = (owner, n) => {
      const r = structuredClone(states[j]);
      const d = Buffer.from(r.data[0], 'base64');
      new PublicKey(owner).toBuffer().copy(d, 32);
      d.writeBigUInt64LE(BigInt(n), 64);
      r.data[0] = d.toString('base64');
      return r;
    };
    after[j] = make(authority, 100000n - BigInt(plan.assets[i].claimedRaw));
    after[j + 1] = make(pol.wallet, o.netRaw);
    after[j + 2] = make(pol.serviceWallet, o.serviceRaw);
  }
  a.check(after);
  states[5] = structuredClone(after[5]);
  assert.throws(run, /RECEIVER_EXISTS/);
  pol.allowExistingDestinations = true;
  plan.accountDepositLamports -= 2039280;
  plan.customerSolChangeLamports += 2039280;
  const recurring = run();
  assert.throws(() => recurring.check(after), /RECEIVER_CHANGED/);
  const updated = Buffer.from(after[5].data[0], 'base64');
  updated.writeBigUInt64LE(1600n, 64);
  after[5].data[0] = updated.toString('base64');
  recurring.check(after);
  after[4].lamports--;
  assert.throws(() => recurring.check(after), /BAD_DBC_DEBIT/);
  plan.assets[0].claimedRaw = '999';
  assert.throws(run, /TOKEN_LIMIT/);
  b[104] ^= 1;
  pol.dataHash = hash(b);
  states[2].data[0] = b.toString('base64');
  assert.throws(run, /BAD_DBC_POOL/);
});

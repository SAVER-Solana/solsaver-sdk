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

// Quick and full observations are independent. Drop addresses removed by the operator.
export function checkpoints(saved, wallets, mode) {
  if (!Array.isArray(saved)) throw Error('Invalid checkpoint file.');
  const byMode = { quick: new Map(), full: new Map() };
  for (const item of saved) {
    if (!item || !Object.hasOwn(byMode, item.mode) || typeof item.wallet !== 'string')
      throw Error('Invalid checkpoint entry.');
    if (!wallets.includes(item.wallet)) continue;
    const group = byMode[item.mode];
    if (group.has(item.wallet)) throw Error('Duplicate checkpoint entry.');
    group.set(item.wallet, item);
  }
  return {
    previous: byMode[mode],
    serialize: () => JSON.stringify([...byMode.quick.values(), ...byMode.full.values()]),
  };
}

// Same decision table as the server. A candidate still requires a fresh simulation.
export function bulkKind(row, protectedAccounts) {
  if (protectedAccounts.has(row.account) || row.isNative || row.tokenOwnerMatches === false)
    return null;
  if (row.status === 'candidate') {
    return !row.closureBlocked &&
      row.closeAuthorityMatches !== false &&
      Number.isSafeInteger(row.lamports) &&
      row.lamports > 0
      ? 'token'
      : null;
  }
  return row.excessEligible === true &&
    Number.isSafeInteger(row.excessLamports) &&
    row.excessLamports > 0 &&
    Number.isSafeInteger(row.lamports) &&
    row.excessLamports <= row.lamports
    ? 'token-excess'
    : null;
}

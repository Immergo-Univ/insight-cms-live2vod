/**
 * Per-account destinations inside a clip syndication branch (`clips[].syndication.<platform>`).
 * `accountIds` limits publishing to the chosen accounts; older specs without it publish to every
 * active account. `accountOptions[accountId]` overrides the branch `options` for one account.
 */

/**
 * @param {Record<string, unknown> | null | undefined} branch
 * @param {string} accountId
 */
export function isSyndicationDestination(branch, accountId) {
  const ids = Array.isArray(branch?.accountIds) ? branch.accountIds.map((id) => String(id)) : null;
  return !ids || ids.includes(String(accountId));
}

/**
 * @param {Record<string, unknown> | null | undefined} branch
 * @param {Record<string, unknown>} opt
 * @param {string} accountId
 * @returns {Record<string, unknown>}
 */
export function destinationPublishOptions(branch, opt, accountId) {
  const map = branch?.accountOptions;
  const own = map && typeof map === "object" && !Array.isArray(map) ? map[accountId] : null;
  return own && typeof own === "object" && !Array.isArray(own) ? { ...opt, ...own } : opt;
}

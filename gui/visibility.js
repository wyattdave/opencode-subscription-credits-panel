/**
 * @param {readonly string[]} hidden
 * @param {string} id
 * @param {boolean} visible
 * @returns {string[]}
 */
function setProviderVisible(hidden, id, visible) {
  const next = hidden.filter((value) => value !== id)
  return visible ? next : [...next, id]
}

/**
 * @template {{ id: string }} T
 * @param {readonly T[]} providers
 * @param {readonly string[]} hidden
 * @returns {T[]}
 */
function visibleProviders(providers, hidden) {
  if (!Array.isArray(providers)) return []
  const hiddenList = Array.isArray(hidden) ? hidden : []
  return providers.filter((provider) => !hiddenList.includes(provider.id))
}

module.exports = { setProviderVisible, visibleProviders }

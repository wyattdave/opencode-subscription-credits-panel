/** @type {Record<string, string>} */
const PLAN_LABELS = {
  plus: 'ChatGPT Plus',
  pro: 'ChatGPT Pro',
  free: 'Free',
  team: 'ChatGPT Team',
  business: 'ChatGPT Business',
  enterprise: 'ChatGPT Enterprise',
  individual: 'Copilot Individual',
  individual_max: 'Copilot Max',
  copilot_pro: 'Copilot Pro',
  copilot_business: 'Copilot Business',
  copilot_enterprise: 'Copilot Enterprise',
  max: 'Claude Max',
}

/**
 * @param {string | null | undefined} plan
 * @returns {string | null}
 */
function planLabel(plan) {
  if (!plan) return null
  const key = plan.toLowerCase()
  if (PLAN_LABELS[key]) return PLAN_LABELS[key]
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase())
}

/**
 * @param {string} status
 * @returns {string}
 */
function statusLabel(status) {
  switch (status) {
    case 'ok':
      return 'Live'
    case 'expired':
      return 'Sign in'
    case 'signin':
      return 'Not connected'
    case 'error':
      return 'Error'
    case 'unavailable':
      return 'Unavailable'
    default:
      return 'Loading'
  }
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatNumber(value) {
  const rounded = Math.round(value * 10) / 10
  if (typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
    return new Intl.NumberFormat(undefined, {
      maximumFractionDigits: rounded < 100 ? 1 : 0,
    }).format(rounded)
  }
  return String(rounded < 100 ? rounded : Math.round(rounded))
}

/**
 * @param {string} iso
 * @param {number} [nowMs]
 * @returns {string}
 */
function relativeTime(iso, nowMs = Date.now()) {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return 'just now'
  const seconds = Math.max(0, Math.round((nowMs - then) / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

/**
 * @param {string | null | undefined} iso
 * @param {number} [nowMs]
 * @returns {string}
 */
function resetText(iso, nowMs = Date.now()) {
  if (!iso) return ''
  const target = new Date(iso).getTime()
  if (!Number.isFinite(target)) return ''
  const diff = target - nowMs
  if (diff <= 0) return 'Resets soon'
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return 'Resets in <1m'
  if (minutes < 60) return `Resets in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours < 24) return `Resets in ${hours}h${rest ? ` ${rest}m` : ''}`
  const days = Math.floor(hours / 24)
  if (days <= 7) return `Resets in ${days}d`
  return `Resets ${new Date(target).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

/**
 * Only an official OpenAI authorization page can be opened by the Codex sign-in action.
 * @param {string | null | undefined} url
 * @returns {boolean}
 */
function isAllowedAuthUrl(url) {
  if (typeof url !== 'string') return false
  const prefix = 'https://auth.openai.com/oauth/authorize'
  if (!url.startsWith(prefix)) return false
  const next = url[prefix.length]
  return next === undefined || next === '?' || next === '#'
}

/**
 * Split inline backtick-delimited code spans into rich text segments.
 * @param {string} text
 * @returns {Array<{ text: string, code: boolean }>}
 */
function parseCodeSegments(text) {
  return String(text || '')
    .split(/(`[^`]+`)/g)
    .filter(Boolean)
    .map((part) =>
      part.startsWith('`') && part.endsWith('`')
        ? { text: part.slice(1, -1), code: true }
        : { text: part, code: false },
    )
}

module.exports = {
  planLabel,
  statusLabel,
  formatNumber,
  relativeTime,
  resetText,
  isAllowedAuthUrl,
  parseCodeSegments,
}

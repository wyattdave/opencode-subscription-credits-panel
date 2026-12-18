const plugin = require('@opencode/plugin')
const ui = require('@opencode/ui')
const { usedText } = require('./usage-text')
const { setProviderVisible, visibleProviders } = require('./visibility')
const {
  planLabel,
  statusLabel,
  formatNumber,
  relativeTime,
  resetText,
  isAllowedAuthUrl,
  parseCodeSegments,
} = require('./format')

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   usedPercent: number | null,
 *   remainingPercent: number | null,
 *   remaining: number | null,
 *   entitlement: number | null,
 *   resetAt: string | null,
 *   unlimited: boolean,
 *   detail: string | null,
 * }} UsageWindow
 *
 * @typedef {{
 *   id: 'codex' | 'copilot' | 'claude' | 'go' | 'cursor',
 *   name: string,
 *   status: 'ok' | 'expired' | 'signin' | 'error' | 'loading' | 'unavailable',
 *   plan: string | null,
 *   account: string | null,
 *   source: string | null,
 *   windows: UsageWindow[],
 *   note: string | null,
 *   message: string | null,
 *   command: string | null,
 *   updatedAt: string,
 * }} Provider
 *
 * @typedef {{
 *   providers: Provider[],
 *   fetchedAt: string,
 *   ageMs: number,
 * }} Snapshot
 *
 * @typedef {{
 *   status: 'idle' | 'starting' | 'pending' | 'complete' | 'error',
 *   verificationUrl: string | null,
 *   expiresAt: string | null,
 *   message: string | null,
 * }} LoginState
 */

const RPC_ID = 'opencode-credits-panel'

/** @type {Record<Provider['id'], string>} */
const ICONS = {
  codex: 'terminal',
  copilot: 'github',
  claude: 'brain',
  go: 'terminal',
  cursor: 'terminal',
}

const PROVIDERS = [
  { id: 'codex', name: 'ChatGPT / Codex' },
  { id: 'copilot', name: 'GitHub Copilot' },
  { id: 'claude', name: 'Claude Code' },
  { id: 'go', name: 'OpenCode Go' },
  { id: 'cursor', name: 'Cursor' },
]

const ROOT_SCROLL = Object.freeze({ w: 'full', h: 'full', fill: 'bg-base', scrollY: true })
const PANEL_COL = Object.freeze({ w: 'full', pad: 14, gap: 12 })
const CARD_STYLE = Object.freeze({ w: 'full', pad: 12, gap: 10, fill: 'surface-1', border: 'border-weak', radius: 10 })
const ALERT_STYLE = Object.freeze({ w: 'full', pad: 8, fill: 'surface-2', border: 'border-weak', radius: 6 })
const ERROR_BANNER_STYLE = Object.freeze({ w: 'full', pad: 10, fill: 'status-danger-bg', border: 'status-danger', radius: 8 })
const GLYPH_STYLE = Object.freeze({ w: 28, h: 28, radius: 7, fill: 'surface-2', border: 'border-weak', center: true })
const METER_TRACK_STYLE = Object.freeze({ w: 'full', h: 6, radius: 999, fill: 'surface-3', clip: true })

/**
 * @param {string} text
 * @param {Color} color
 */
function renderCodeText(text, color) {
  const segments = parseCodeSegments(text)
  /** @type {UiRichItem[]} */
  const items = segments.map((part) =>
    part.code
      ? { text: part.text, mono: true, color: 'text-interactive' }
      : { text: part.text, color },
  )
  return ui.rich(items, { size: 12, color, wrap: true })
}

/**
 * @param {Provider['status']} status
 * @returns {{ fill: Color, text: Color }}
 */
function badgeColors(status) {
  switch (status) {
    case 'ok':
      return { fill: 'status-success-bg', text: 'status-success' }
    case 'expired':
    case 'signin':
      return { fill: 'status-warning-bg', text: 'status-warning' }
    case 'error':
      return { fill: 'status-danger-bg', text: 'status-danger-strong' }
    default:
      return { fill: 'surface-2', text: 'text-weak' }
  }
}

/**
 * @param {UsageWindow} item
 */
function renderUsageRow(item) {
  const remaining = item.unlimited
    ? 100
    : (item.remainingPercent ??
      (item.usedPercent === null ? null : 100 - item.usedPercent))

  /** @type {Color} */
  let fillColor = 'surface-4'
  if (remaining !== null) {
    if (remaining <= 10) fillColor = 'status-danger'
    else if (remaining <= 25) fillColor = 'status-warning'
    else fillColor = 'status-success'
  }

  let remainingText = '—'
  if (item.unlimited) {
    remainingText = 'Unlimited'
  } else if (item.remaining !== null && item.entitlement) {
    remainingText = `${formatNumber(item.remaining)} of ${formatNumber(item.entitlement)} left`
  } else if (remaining !== null) {
    remainingText = `${Math.round(remaining)}% left`
  }

  const clamped = remaining === null ? 0 : Math.max(0, Math.min(100, Math.round(remaining)))
  const used = usedText(item)
  const reset = resetText(item.resetAt)

  return ui.col({ key: `win-${item.id}`, w: 'full', gap: 4 }, [
    ui.row({ w: 'full', justify: 'between', align: 'center', gap: 8 }, [
      ui.text(item.label, { size: 12, color: 'text-base', truncate: true, grow: 1, shrink: true }),
      ui.text(remainingText, { size: 12, weight: 'semibold', tabular: true, color: 'text-strong', noWrap: true }),
    ]),
    ui.box(METER_TRACK_STYLE, { label: `${item.label}: ${remainingText}` }, [
      ui.box({ w: `${clamped}%`, h: 'full', radius: 999, fill: fillColor }),
    ]),
    ...(used || reset
      ? [
          ui.row({ w: 'full', justify: 'between', align: 'center', gap: 8 }, [
            ui.text(used, { size: 11, tabular: true, color: 'text-weak', truncate: true, grow: 1, shrink: true }),
            ui.text(reset, { size: 11, color: 'text-weaker', noWrap: true }),
          ]),
        ]
      : []),
  ])
}

module.exports = plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService('Layout')
  const Sessions = ctx.GetService('Sessions')
  const Server = ctx.GetService('Server')
  const Store = ctx.GetService('Store')
  const System = ctx.GetService('System')
  const Toast = ctx.GetService('Toast')
  const I18n = ctx.GetService('I18n')

  const visibilityStore = Store.Value('visibility', /** @type {{ hidden: string[] }} */ ({ hidden: [] }))
  const changed = ctx.CreateSignal()

  /** @type {Snapshot | null} */
  let snapshot = null
  let busy = false
  let error = ''
  let settingsOpen = false
  let started = false
  let disposed = false
  let activeDirectory = ''

  /** @type {LoginState | null} */
  let login = null
  let loginBusy = false
  let loginError = ''
  let loginChecking = false
  let loginCompleted = false
  let loginRevision = 0

  /** @type {TaskHandle | null} */
  let refreshLoopHandle = null
  /** @type {TaskHandle | null} */
  let loginPollHandle = null

  ctx.BindHotState(
    () => ({ snapshot, settingsOpen, login }),
    (saved) => {
      if (!saved || typeof saved !== 'object') return
      if (saved.snapshot && Array.isArray(saved.snapshot.providers)) snapshot = saved.snapshot
      if (typeof saved.settingsOpen === 'boolean') settingsOpen = saved.settingsOpen
      if (saved.login) login = saved.login
    },
  )

  visibilityStore.Changed.Connect(() => {
    changed.Fire()
  })

  ctx.Disposing.Connect(() => {
    disposed = true
    if (refreshLoopHandle) {
      task.cancel(refreshLoopHandle)
      refreshLoopHandle = null
    }
    if (loginPollHandle) {
      task.cancel(loginPollHandle)
      loginPollHandle = null
    }
  })

  /** @returns {string[]} */
  function getHidden() {
    const value = visibilityStore.Get()
    return value && Array.isArray(value.hidden) ? value.hidden : []
  }

  /**
   * @param {string} id
   * @param {boolean} visible
   */
  function setVisible(id, visible) {
    visibilityStore.Set({ hidden: setProviderVisible(getHidden(), id, visible) })
    changed.Fire()
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} input
   * @param {string} [directory]
   */
  async function rpc(method, input, directory) {
    const options = directory ? { directory } : undefined
    const res = await Server.RpcAsync(RPC_ID, method, input, options)
    if (!res.ok) {
      const detail =
        res.error ||
        (res.json && typeof res.json.message === 'string' ? res.json.message : '') ||
        res.text ||
        `RPC ${method} failed (${res.status})`
      throw new Error(detail)
    }
    const body = res.json
    return body && typeof body === 'object' && 'output' in body ? body.output : body
  }

  /**
   * @param {boolean} force
   * @param {string} [directory]
   */
  async function load(force, directory) {
    if (busy || disposed) return
    const targetDir = directory || activeDirectory
    busy = true
    error = ''
    changed.Fire()
    try {
      /** @type {Snapshot} */
      const next = await rpc(force ? 'refresh' : 'snapshot', {}, targetDir)
      if (disposed) return
      if (!next || !Array.isArray(next.providers)) {
        throw new Error('Unexpected usage snapshot response from server.')
      }
      snapshot = next
      changed.Fire()
      const stale = next.ageMs > 60_000 || next.providers.some((item) => item.status !== 'ok')
      if (!force && stale) {
        /** @type {Snapshot} */
        const fresh = await rpc('refresh', {}, targetDir)
        if (!disposed && fresh && Array.isArray(fresh.providers)) {
          snapshot = fresh
          changed.Fire()
        }
      }
    } catch (caught) {
      if (!disposed) {
        error = caught instanceof Error ? caught.message : String(caught)
        changed.Fire()
      }
    } finally {
      if (!disposed) {
        busy = false
        changed.Fire()
      }
    }
  }

  function stopLoginPolling() {
    if (loginPollHandle) {
      task.cancel(loginPollHandle)
      loginPollHandle = null
    }
  }

  function ensureLoginPolling() {
    if (disposed || loginPollHandle) return
    loginPollHandle = task.spawn(async () => {
      try {
        while (!disposed) {
          await task.wait(2)
          if (disposed) break
          if (!login || (login.status !== 'pending' && login.status !== 'starting')) break
          await checkCodexLogin(activeDirectory)
        }
      } finally {
        loginPollHandle = null
      }
    })
  }

  /** @param {string} [directory] */
  async function checkCodexLogin(directory) {
    if (loginChecking || loginBusy || disposed) return
    loginChecking = true
    const currentRevision = loginRevision
    try {
      /** @type {LoginState} */
      const next = await rpc('codexLoginStatus', {}, directory || activeDirectory)
      if (disposed || loginRevision !== currentRevision) return
      login = next
      loginError = ''
      changed.Fire()
      if (next.status === 'pending' || next.status === 'starting') {
        ensureLoginPolling()
      } else {
        stopLoginPolling()
      }
      if (next.status === 'complete' && !loginCompleted) {
        loginCompleted = true
        await load(true, directory || activeDirectory)
        if (!disposed) {
          Toast.Success('ChatGPT connected')
        }
      }
    } catch {
      if (!disposed && login && login.status === 'pending') {
        loginError = 'Unable to check sign-in. Retrying…'
        changed.Fire()
      }
    } finally {
      loginChecking = false
    }
  }

  function openCodexBrowser() {
    const url = login && login.verificationUrl
    if (!isAllowedAuthUrl(url)) return
    try {
      System.OpenExternal(/** @type {string} */ (url))
    } catch {
      if (!disposed) {
        loginError = 'Could not open your browser. Use Copy sign-in link below to open it manually.'
        changed.Fire()
      }
    }
  }

  async function startCodexLogin() {
    if (loginBusy || disposed) return
    loginBusy = true
    loginError = ''
    loginCompleted = false
    loginRevision++
    changed.Fire()
    try {
      /** @type {LoginState} */
      const next = await rpc('codexLoginStart', {}, activeDirectory)
      if (disposed) return
      login = next
      changed.Fire()
      if (next.status === 'pending') {
        openCodexBrowser()
        ensureLoginPolling()
      } else if (next.status === 'starting') {
        ensureLoginPolling()
      }
    } catch {
      if (!disposed) {
        loginError = 'Could not start sign-in. Please retry.'
        changed.Fire()
      }
    } finally {
      if (!disposed) {
        loginBusy = false
        changed.Fire()
      }
    }
  }

  async function cancelCodexLogin() {
    if (disposed) return
    loginBusy = true
    loginRevision++
    stopLoginPolling()
    changed.Fire()
    try {
      /** @type {LoginState} */
      const next = await rpc('codexLoginCancel', {}, activeDirectory)
      if (!disposed) {
        login = next
        loginError = ''
        changed.Fire()
      }
    } catch {
      if (!disposed) {
        loginError = 'Could not cancel sign-in. Please retry.'
        changed.Fire()
      }
    } finally {
      if (!disposed) {
        loginBusy = false
        changed.Fire()
      }
    }
  }

  /** @param {string} directory */
  function ensureStarted(directory) {
    if (directory) activeDirectory = directory
    if (started || disposed) return
    started = true
    task.defer(() => {
      if (disposed) return
      task.spawn(async () => {
        await load(false, activeDirectory)
        await checkCodexLogin(activeDirectory)
      })
      refreshLoopHandle = task.spawn(async () => {
        while (!disposed) {
          await task.wait(90)
          if (disposed) break
          const routed = Sessions.Routed()
          if (routed && Layout.PanelState('credits', routed.id) === 'visible') {
            await load(true, routed.directory || activeDirectory)
          }
        }
      })
    })
  }

  function openPanel() {
    const session = Sessions.Routed()
    if (session) {
      Layout.OpenPanel('credits', { sessionId: session.id })
      return
    }
    Toast.Show({
      title: I18n.T('panel.title'),
      description: 'Open a session to use the account usage panel.',
    })
  }

  /**
   * @param {View} view
   * @param {Provider} provider
   */
  function renderCodexSignIn(view, provider) {
    const isPending = Boolean(login && login.status === 'pending')
    if (provider.status === 'ok' && !isPending) return null

    const alertText = loginError || (login && login.status === 'error' ? login.message || '' : '')

    return ui.col({ w: 'full', gap: 8, pt: 4 }, [
      ...(isPending
        ? [
            ui.text('Finish signing in on the ChatGPT page. Usage refreshes automatically.', {
              size: 11,
              color: 'text-weak',
            }),
            ui.text('No device code or security-setting change needed.', {
              size: 11,
              color: 'text-weaker',
            }),
            ui.row({ w: 'full', gap: 8, wrap: true }, [
              ui.button({
                text: 'Open browser',
                variant: 'primary',
                size: 'small',
                onPress: view.Handler(() => openCodexBrowser()),
              }),
              ui.button({
                text: 'Cancel',
                variant: 'outline',
                size: 'small',
                disabled: loginBusy,
                onPress: view.Handler(() => cancelCodexLogin()),
              }),
            ]),
            ui.button({
              text: 'Copy sign-in link',
              icon: 'copy',
              variant: 'ghost',
              size: 'small',
              disabled: !(login && login.verificationUrl),
              onPress: view.Handler(() => {
                const url = login && login.verificationUrl
                if (!url) return
                try {
                  System.CopyText(url)
                  Toast.Success('Sign-in link copied')
                } catch {
                  loginError = 'Could not copy the sign-in link. Please retry opening the browser.'
                  changed.Fire()
                }
              }),
            }),
          ]
        : [
            ui.text('Connect in your browser. No Codex installation or terminal needed.', {
              size: 11,
              color: 'text-weak',
            }),
            ui.button({
              text: loginBusy ? 'Opening sign-in…' : 'Sign in with ChatGPT',
              variant: 'primary',
              size: 'small',
              loading: loginBusy,
              disabled: loginBusy,
              onPress: view.Handler(() => startCodexLogin()),
            }),
          ]),
      ...(alertText
        ? [ui.col(ALERT_STYLE, [ui.text(alertText, { size: 12, color: 'status-danger-strong' })])]
        : []),
    ])
  }

  /**
   * @param {View} view
   * @param {Provider} provider
   */
  function renderProviderCard(view, provider) {
    const badge = badgeColors(provider.status)
    const showAlert = Boolean(
      provider.message &&
        !(provider.id === 'codex' && (provider.status === 'expired' || provider.status === 'signin')),
    )
    const codexBlock = provider.id === 'codex' ? renderCodexSignIn(view, provider) : null

    return ui.col(CARD_STYLE, { key: `card-${provider.id}` }, [
      ui.row({ w: 'full', justify: 'between', align: 'center', gap: 8 }, [
        ui.row({ gap: 8, align: 'center', grow: 1, shrink: true }, [
          ui.box(GLYPH_STYLE, [
            ui.icon(ICONS[provider.id] || 'terminal', { size: 14, color: 'icon-base' }),
          ]),
          ui.col({ gap: 1, grow: 1, shrink: true }, [
            ui.text(provider.name, { size: 13, weight: 'semibold', color: 'text-strong', truncate: true }),
            ui.text(planLabel(provider.plan) ?? provider.source ?? 'No credentials', {
              size: 11,
              color: 'text-weak',
              truncate: true,
            }),
          ]),
        ]),
        ui.box({ px: 7, py: 2, radius: 999, fill: badge.fill }, [
          ui.text(statusLabel(provider.status), {
            size: 10,
            weight: 'semibold',
            color: badge.text,
            noWrap: true,
          }),
        ]),
      ]),
      ...(provider.account
        ? [ui.text(provider.account, { size: 11, color: 'text-weaker', truncate: true })]
        : []),
      ...(Array.isArray(provider.windows) && provider.windows.length > 0
        ? [ui.col({ w: 'full', gap: 8 }, provider.windows.map((item) => renderUsageRow(item)))]
        : []),
      ...(provider.note
        ? [ui.text(provider.note, { size: 11, color: 'text-weak' })]
        : []),
      ...(showAlert
        ? [ui.col(ALERT_STYLE, [renderCodeText(provider.message || '', 'text-base')])]
        : []),
      ...(codexBlock ? [codexBlock] : []),
      ...(provider.command && provider.id !== 'codex'
        ? [
            ui.button({
              text: provider.command,
              icon: 'copy',
              variant: 'outline',
              size: 'small',
              help: `Copy ${provider.command}`,
              onPress: view.Handler(() => {
                if (!provider.command) return
                try {
                  System.CopyText(provider.command)
                  Toast.Success('Command copied', provider.command)
                } catch {
                  // Command stays visible if the clipboard is unavailable.
                }
              }),
            }),
          ]
        : []),
    ])
  }

  /**
   * @param {View} view
   * @param {string[]} hidden
   */
  function renderSettings(view, hidden) {
    return ui.col(CARD_STYLE, { key: 'provider-settings' }, [
      ui.row({ w: 'full', justify: 'between', align: 'center', gap: 8 }, [
        ui.col({ gap: 2, grow: 1, shrink: true }, [
          ui.text('Visible providers', { size: 13, weight: 'semibold', color: 'text-strong' }),
          ui.text('Choose the accounts shown in this panel.', { size: 11, color: 'text-weak' }),
        ]),
        ui.button({
          text: 'Show all',
          variant: 'ghost',
          size: 'small',
          onPress: view.Handler(() => {
            visibilityStore.Set({ hidden: [] })
            changed.Fire()
          }),
        }),
      ]),
      ui.col(
        { w: 'full', gap: 6 },
        PROVIDERS.map((provider) =>
          ui.row({ key: `toggle-${provider.id}`, w: 'full', justify: 'between', align: 'center', py: 2 }, [
            ui.text(provider.name, { size: 12, color: 'text-base' }),
            ui.switch({
              checked: !hidden.includes(provider.id),
              label: provider.name,
              onChange: view.Handler((event) => {
                setVisible(provider.id, Boolean(event.checked))
              }),
            }),
          ]),
        ),
      ),
      ui.text(
        'Saved automatically for all sessions on this device. Hiding a card does not disconnect its account.',
        { size: 11, color: 'text-weaker' },
      ),
    ])
  }

  ctx.AddCommand({
    id: 'open',
    title: I18n.T('command.open'),
    run: openPanel,
  })

  ctx.AddPanel({
    id: 'credits',
    title: I18n.T('menu.title'),
    description: I18n.T('menu.description'),
    icon: 'window-analytics',
    fallback: true,
    launcher: true,
    mobile: {
      title: I18n.T('menu.title'),
      order: 60,
      kind: 'drawer',
      icon: 'window-analytics',
      cached: true,
    },
    onFocus: (props) => {
      ensureStarted(props.directory)
    },
    render: (view, props) => {
      ensureStarted(props.directory)
      const memoVersion = `${props.sessionId}:${changed.Version()}:${visibilityStore.Version()}:${view.dark}`

      return view.Memo('credits-panel', memoVersion, () => {
        const hidden = getHidden()
        const visible = visibleProviders(snapshot ? snapshot.providers : [], hidden)

        return ui.col(ROOT_SCROLL, [
          ui.col(PANEL_COL, [
            ui.row({ w: 'full', justify: 'between', align: 'start', gap: 8 }, [
              ui.col({ gap: 2, grow: 1, shrink: true }, [
                ui.text('ACCOUNTS', {
                  size: 10,
                  weight: 'semibold',
                  tracking: 0.8,
                  color: 'text-weaker',
                }),
                ui.text(I18n.T('panel.title'), {
                  size: 16,
                  weight: 'semibold',
                  color: 'text-strong',
                }),
                ui.text('Your subscriptions, at a glance', { size: 12, color: 'text-weak' }),
              ]),
              ui.row({ gap: 4, align: 'center' }, [
                ui.iconButton({
                  icon: 'settings-gear',
                  label: 'Provider settings',
                  help: 'Provider settings',
                  size: 'normal',
                  variant: settingsOpen ? 'neutral' : 'ghost',
                  pressed: settingsOpen,
                  onPress: view.Handler(() => {
                    settingsOpen = !settingsOpen
                    changed.Fire()
                  }),
                }),
                ui.iconButton({
                  icon: 'refresh',
                  label: I18n.T('panel.refresh'),
                  help: I18n.T('panel.refresh'),
                  size: 'normal',
                  disabled: busy,
                  onPress: view.Handler(() => load(true, props.directory)),
                }),
              ]),
            ]),

            ...(settingsOpen ? [renderSettings(view, hidden)] : []),

            ...(error
              ? [ui.col(ERROR_BANNER_STYLE, [renderCodeText(error, 'status-danger-strong')])]
              : []),

            ...(snapshot
              ? [
                  ui.row({ w: 'full', gap: 6, align: 'center' }, [
                    ...(busy ? [ui.loader({ size: 12 })] : []),
                    ui.text(
                      busy
                        ? 'Refreshing accounts…'
                        : `Updated ${relativeTime(snapshot.fetchedAt)}`,
                      { size: 11, color: 'text-weaker' },
                    ),
                  ]),
                  ...(visible.length === 0
                    ? [
                        ui.col(CARD_STYLE, { align: 'center', py: 18 }, [
                          ui.text('No providers shown', {
                            size: 13,
                            weight: 'semibold',
                            color: 'text-strong',
                          }),
                          ui.text('Your accounts are hidden, not disconnected.', {
                            size: 12,
                            color: 'text-weak',
                          }),
                          ui.button({
                            text: 'Choose providers',
                            variant: 'outline',
                            size: 'small',
                            onPress: view.Handler(() => {
                              settingsOpen = true
                              changed.Fire()
                            }),
                          }),
                        ]),
                      ]
                    : visible.map((provider) => renderProviderCard(view, provider))),
                ]
              : [
                  ui.row({ w: 'full', py: 20, gap: 8, align: 'center', justify: 'center' }, [
                    ui.loader({ size: 14 }),
                    ui.shimmer('Loading account usage…', { size: 12, color: 'text-weak' }),
                  ]),
                ]),

            ui.text(
              'Credentials stay on this machine and are sent only to their provider. Access tokens never enter this panel.',
              { size: 11, color: 'text-weaker' },
            ),
          ]),
        ])
      })
    },
  })
})

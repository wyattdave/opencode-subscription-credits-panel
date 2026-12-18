import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  planLabel,
  statusLabel,
  formatNumber,
  relativeTime,
  resetText,
  isAllowedAuthUrl,
  parseCodeSegments,
} from '../gui/format.js'

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)))

test('package.json exports ./gui-experimental pointing at ./gui/plugin.toml', () => {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./gui-experimental'], './gui/plugin.toml')
  assert.ok(pkg.files.includes('gui'))

  const toml = readFileSync(join(rootDir, 'gui', 'plugin.toml'), 'utf8')
  assert.match(toml, /^id = "opencode-credits-panel"$/m)
  assert.match(toml, /^contract = "1\.\d+"$/m)
  assert.match(toml, /^capabilities = \["server-write"\]$/m)
  assert.match(toml, /name = "visibility"/m)
})

test('format helpers normalize labels, times, code spans, and auth URLs', () => {
  assert.equal(planLabel('copilot_pro'), 'Copilot Pro')
  assert.equal(planLabel('custom_tier'), 'Custom Tier')
  assert.equal(planLabel(null), null)

  assert.equal(statusLabel('ok'), 'Live')
  assert.equal(statusLabel('expired'), 'Sign in')
  assert.equal(statusLabel('signin'), 'Not connected')
  assert.equal(statusLabel('unavailable'), 'Unavailable')

  assert.equal(formatNumber(42.34), '42.3')
  assert.equal(formatNumber(150.6), '151')

  const now = Date.UTC(2026, 5, 1, 12, 0, 0)
  assert.equal(relativeTime(new Date(now - 5_000).toISOString(), now), 'just now')
  assert.equal(relativeTime(new Date(now - 45_000).toISOString(), now), '45s ago')
  assert.equal(relativeTime(new Date(now - 5 * 60_000).toISOString(), now), '5m ago')
  assert.equal(resetText(new Date(now + 90 * 60_000).toISOString(), now), 'Resets in 1h 30m')
  assert.equal(resetText(new Date(now - 1000).toISOString(), now), 'Resets soon')

  assert.equal(isAllowedAuthUrl('https://auth.openai.com/oauth/authorize?client_id=abc'), true)
  assert.equal(isAllowedAuthUrl('https://auth.openai.com/oauth/authorize'), true)
  assert.equal(isAllowedAuthUrl('https://auth.openai.com/oauth/authorize.evil.com'), false)
  assert.equal(isAllowedAuthUrl('https://evil.example/oauth/authorize'), false)
  assert.equal(isAllowedAuthUrl(null), false)

  assert.deepEqual(parseCodeSegments('Run `claude` to sign in'), [
    { text: 'Run ', code: false },
    { text: 'claude', code: true },
    { text: ' to sign in', code: false },
  ])
})

test('gui/init.js registers command, panel, RPC calls, store, and cleanup on OpenCode 2.6 host', async () => {
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const originalLoad = Module._load

  const locales = JSON.parse(readFileSync(join(rootDir, 'gui', 'locales', 'en.json'), 'utf8'))
  const rpcCalls = []
  const openedPanels = []
  const copied = []
  const openedUrls = []
  const toasts = []

  const snapshotPayload = {
    fetchedAt: new Date().toISOString(),
    ageMs: 1000,
    providers: [
      {
        id: 'codex',
        name: 'ChatGPT / Codex',
        status: 'expired',
        plan: null,
        account: null,
        source: null,
        windows: [],
        note: null,
        message: 'Expired token',
        command: 'codex login',
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'copilot',
        name: 'GitHub Copilot',
        status: 'ok',
        plan: 'copilot_pro',
        account: 'dev@example.com',
        source: 'opencode',
        windows: [
          {
            id: 'premium',
            label: 'Premium requests',
            usedPercent: 25,
            remainingPercent: 75,
            remaining: 225,
            entitlement: 300,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
            unlimited: false,
            detail: '75 of 300 used',
          },
        ],
        note: null,
        message: null,
        command: null,
        updatedAt: new Date().toISOString(),
      },
    ],
  }

  function makeSignal() {
    let version = 0
    const listeners = []
    return {
      Connect(fn) {
        listeners.push(fn)
        return { Disconnect() {} }
      },
      Fire(...args) {
        version++
        for (const fn of listeners) fn(...args)
      },
      Version() {
        return version
      },
    }
  }

  const makeNode = (type) => (...args) => ({ type, args })
  const uiMock = new Proxy({}, { get: (_target, prop) => makeNode(String(prop)) })
  const pluginMock = { defineWindow: (setup) => ({ setup }) }

  const cancelled = []
  const prevTask = globalThis.task
  globalThis.task = {
    spawn(fn) {
      const handle = { id: Math.random(), cancel() { cancelled.push(handle) } }
      Promise.resolve().then(() => fn()).catch(() => {})
      return handle
    },
    defer(fn) {
      const handle = { id: Math.random(), cancel() { cancelled.push(handle) } }
      Promise.resolve().then(() => fn()).catch(() => {})
      return handle
    },
    wait() {
      return new Promise(() => {})
    },
    cancel(handle) {
      cancelled.push(handle)
    },
  }

  Module._load = function (request, parent, isMain) {
    if (request === '@opencode/plugin') return pluginMock
    if (request === '@opencode/ui') return uiMock
    return originalLoad.apply(this, arguments)
  }

  try {
    const entryPath = join(rootDir, 'gui', 'init.js')
    delete require.cache[entryPath]
    const half = require(entryPath)
    assert.equal(typeof half.setup, 'function')

    let storeVal = { hidden: [] }
    let storeVersion = 0
    const storeChanged = makeSignal()
    const disposing = makeSignal()

    const commands = []
    const panels = []

    const services = {
      Layout: {
        OpenPanel: (panelId, opts) => openedPanels.push({ panelId, opts }),
        PanelState: () => 'visible',
      },
      Sessions: {
        Routed: () => ({ id: 'ses_1', directory: '/repo' }),
      },
      Server: {
        RpcAsync: async (rpcId, method, input, options) => {
          rpcCalls.push({ rpcId, method, input, options })
          if (method === 'snapshot' || method === 'refresh') {
            return { ok: true, status: 200, json: { output: snapshotPayload }, text: '' }
          }
          if (method === 'codexLoginStatus') {
            return {
              ok: true,
              status: 200,
              json: { output: { status: 'idle', verificationUrl: null, expiresAt: null, message: null } },
              text: '',
            }
          }
          if (method === 'codexLoginStart') {
            return {
              ok: true,
              status: 200,
              json: {
                output: {
                  status: 'pending',
                  verificationUrl: 'https://auth.openai.com/oauth/authorize?client_id=test',
                  expiresAt: null,
                  message: null,
                },
              },
              text: '',
            }
          }
          return { ok: false, status: 404, text: 'not found' }
        },
      },
      Store: {
        Value: (_name, defaultVal) => {
          storeVal = defaultVal
          return {
            Get: () => storeVal,
            Set: (next) => {
              storeVal = next
              storeVersion++
              storeChanged.Fire(next)
            },
            Version: () => storeVersion,
            Changed: storeChanged,
          }
        },
      },
      System: {
        CopyText: (text) => copied.push(text),
        OpenExternal: (url) => openedUrls.push(url),
      },
      Toast: {
        Show: (spec) => toasts.push(spec),
        Success: (title, description) => toasts.push({ variant: 'success', title, description }),
      },
      I18n: {
        T: (key) => locales[key] ?? key,
      },
    }

    const ctx = {
      id: 'opencode-credits-panel',
      GetService: (name) => services[name],
      CreateSignal: makeSignal,
      BindHotState: () => {},
      AddCommand: (spec) => commands.push(spec),
      AddPanel: (spec) => panels.push(spec),
      Disposing: disposing,
    }

    half.setup(ctx)

    assert.equal(commands.length, 1)
    assert.equal(commands[0].id, 'open')
    commands[0].run()
    assert.deepEqual(openedPanels, [{ panelId: 'credits', opts: { sessionId: 'ses_1' } }])

    assert.equal(panels.length, 1)
    assert.equal(panels[0].id, 'credits')
    assert.equal(panels[0].icon, 'window-analytics')
    assert.equal(panels[0].launcher, true)

    const view = {
      dark: true,
      reducedMotion: false,
      Memo: (_k, _v, build) => build(),
      Handler: (fn) => fn,
    }

    const initialTree = panels[0].render(view, { sessionId: 'ses_1', directory: '/repo', active: true, placement: 'side', width: 360, height: 600 })
    assert.ok(initialTree)

    // Let async initial snapshot + refresh + codexLoginStatus settle.
    await new Promise((resolve) => setTimeout(resolve, 20))

    assert.ok(rpcCalls.some((c) => c.rpcId === 'opencode-credits-panel' && c.method === 'snapshot'))
    assert.ok(rpcCalls.some((c) => c.rpcId === 'opencode-credits-panel' && c.method === 'codexLoginStatus'))

    // Render after snapshot loads.
    const loadedTree = panels[0].render(view, { sessionId: 'ses_1', directory: '/repo', active: true, placement: 'side', width: 360, height: 600 })
    assert.ok(loadedTree)

    // Disposing cancels background poll tasks.
    disposing.Fire('reload')
    assert.ok(cancelled.length >= 1)
  } finally {
    Module._load = originalLoad
    globalThis.task = prevTask
  }
})

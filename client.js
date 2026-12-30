/**
 * 「千问积分」读数：只在会话选中「千问桌面端」（provider = qianwen）的模型时，
 * 紧贴模型选择器左侧显示当前千问账号可用积分。
 * 结构沿用同机已验证的千问办公桥接 client.js（conversation.input.right 槽位）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-qianwen-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const PROVIDER_ID = 'qianwen'
    const SEAT = 'conversation.input.right'
    const SEAT_ID = 'qianwen-credit-balance'
    const POLL_INTERVAL_MS = 120_000

    function formatCredit(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
      if (Number.isInteger(value)) return String(value)
      return value.toFixed(2).replace(/\.?0+$/u, '')
    }

    function CoinGlyph() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('ellipse', { cx: 8, cy: 4.7, rx: 4.7, ry: 1.25 }),
        h('path', { d: 'M3.3 4.7V10.7A4.7 1.25 0 0 0 12.7 10.7V4.7' }),
        h('path', { d: 'M3.3 7.7A4.7 1.25 0 0 0 12.7 7.7' }),
      )
    }

    async function readBalance(signal) {
      try {
        const res = await fetch('/plugins/dsh-qianwen-bridge/balance', {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          cache: 'no-store',
          signal,
        })
        if (!res.ok) return undefined
        const body = await res.json().catch(() => undefined)
        if (body === undefined || body.error !== undefined) return undefined
        const remaining = body.quota?.remaining
        const label = formatCredit(remaining)
        if (label === undefined) return undefined
        return {
          label,
          plan: typeof body.plan?.name === 'string' ? body.plan.name : '千问积分',
          exceeded: body.quota?.exceeded === true,
          fiveHour: body.fiveHour,
          weekly: body.weekly,
        }
      } catch {
        return undefined
      }
    }

    function CreditBalance({ directory }) {
      const selection = useSyncExternalStore(
        useCallback((listener) => directory.subscribe(listener), [directory]),
        useCallback(() => directory.getSnapshot(), [directory]),
        useCallback(() => directory.getSnapshot(), [directory]),
      ).current
      const mine = selection != null && selection.provider === PROVIDER_ID

      const [balance, setBalance] = useState(undefined)
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        if (!mine) {
          setBalance(undefined)
          return undefined
        }
        const controller = new AbortController()
        const read = async () => {
          const next = await readBalance(controller.signal)
          if (!mounted.current || controller.signal.aborted) return
          setBalance(next)
        }
        void read()
        const timer = window.setInterval(() => { void read() }, POLL_INTERVAL_MS)
        const onFocus = () => { void read() }
        window.addEventListener('focus', onFocus)
        return () => {
          mounted.current = false
          controller.abort()
          window.clearInterval(timer)
          window.removeEventListener('focus', onFocus)
        }
      }, [mine])

      if (!mine || balance === undefined) return null

      const extra = []
      if (balance.fiveHour) extra.push(`5小时窗口剩余 ${String(balance.fiveHour.remaining)}/${String(balance.fiveHour.total)}`)
      if (balance.weekly) extra.push(`周额度剩余 ${String(balance.weekly.remaining)}/${String(balance.weekly.total)}`)
      const title = `${balance.plan}｜可用积分 ${balance.label}${extra.length ? `（${extra.join('，')}）` : ''}`

      return h(
        'span',
        {
          title,
          'aria-label': title,
          style: {
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            whiteSpace: 'nowrap',
            color: balance.exceeded === true ? '#d9534f' : 'var(--dsw-alias-label-tertiary, inherit)',
            cursor: 'default',
            userSelect: 'none',
          },
        },
        h(CoinGlyph, null),
        h(
          'span',
          {
            style: {
              fontSize: 12,
              lineHeight: 1,
              fontVariantNumeric: 'tabular-nums',
            },
          },
          balance.label,
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.inject(['modelDirectories'], (scope) => {
          scope.slots.inject(SEAT, () =>
            scope.slots.register(
              {
                name: SEAT,
                id: SEAT_ID,
                order: -10,
                inject: (sessionId) => ({
                  directory: scope.modelDirectories.directoryFor(sessionId).store,
                }),
              },
              CreditBalance,
            ),
          )
        })
      },
    }
  },
})

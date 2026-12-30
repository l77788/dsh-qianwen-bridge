/**
 * dsh-qianwen-bridge 的 Web 客户端：
 *  1. 输入框积分读数：只在会话选中「千问桌面端」（provider = qianwen）的模型时显示。
 *  2. 设置 → 千问桌面端：与 Trae / WorkBuddy 同款结构的独立管理卡片
 *     （图标 + 标题说明 + 页签 账号 / 模型 / 设置 / 诊断 + 底部保存栏）。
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
    const SETTINGS_SECTION_ID = 'dsh-qianwen-bridge'
    const LOCALE_NS = 'settings.qianwen'
    const API = '/plugins/dsh-qianwen-bridge'
    const CONFIG_CHANGED_EVENT = 'dsh-qianwen-config-changed'

    const ZH = {
      navPanel: '千问桌面端',
      pageTitle: '接入使用千问积分与模型（dsh-qianwen-bridge）',
      pageIntro: '在 DSH 中使用千问桌面端模型并随时查看剩余积分；纯本地离线签名，无需运行千问客户端，也不需要调试端口。',
      tabAccount: '账号',
      tabModels: '模型',
      tabSettings: '设置',
      tabDiagnostics: '诊断',
      accountHeading: '账号与积分',
      accountHint: '本机千问桌面端登录态自动读取；更换账号后在千问客户端重新登录即可，无需重新配置。',
      accountSubline: '千问桌面端 · 纯本地离线签名，无需运行客户端',
      accountNameFallback: '千问桌面端账号',
      currentAccount: '当前账号',
      signedIn: '已登录',
      signedOut: '未登录',
      balanceLabel: '可用积分',
      exceeded: '额度已用尽',
      refreshAccount: '刷新账号与积分',
      refreshing: '刷新中…',
      balanceRefreshed: '积分已刷新',
      actionFailed: '操作失败：{msg}',
      balanceError: '读取积分失败：{msg}',
      signedOutHint: '未在本机找到千问桌面端登录凭据。请先打开千问桌面端并登录一次；之后千问可以关闭，回到这里点击「刷新账号与积分」即可。',
      offlineNote: '纯本地离线签名：无需运行千问桌面端，也不使用调试端口。更改账号后在千问客户端重新登录，本插件会自动重读本机账号文件。',
      fiveHour: '5 小时窗口剩余 {a} / {b}',
      weekly: '周额度剩余 {a} / {b}',
      modelsHeading: '模型',
      modelsEnabledCount: '已启用 {enabled} / {total} 个',
      modelsHint: '勾选要出现在 DSH 模型选择器里的模型；推理档位按各模型在千问面板里的实际配置显示。',
      effortSummary: '推理强度：{labels}（默认 {def}）',
      noReasoning: '无推理档位',
      modelsEmpty: '暂未读取到模型目录。',
      catalogError: '最近一次目录刷新失败：{msg}',
      catalogRefreshed: '模型目录已刷新：{n} 个模型',
      catalogRefreshFailed: '模型目录刷新失败：{msg}',
      refreshFromQianwen: '从千问刷新',
      contextWindowLabel: '最大上下文',
      maxTokensLabel: '最大输出',
      settingsDisplayHeading: '显示',
      settingsCatalogHeading: '模型目录',
      settingsDataHeading: '数据目录',
      settingShowCreditsBadge: '在输入框工具栏显示积分读数',
      settingShowCreditsBadgeDesc: '选中「千问桌面端」模型时，在输入框工具栏显示可用积分（悬停可见 5 小时窗口与周额度）。关闭后只在设置页查看积分。',
      settingIncludeThirdParty: '包含第三方模型',
      settingIncludeThirdPartyDesc: '在千问模型目录中显示 DeepSeek、GLM、Kimi、MiniMax 等非千问模型；关闭后目录只保留千问自家模型。',
      settingRefreshOnStart: '启动时自动刷新模型目录',
      settingRefreshOnStartDesc: 'DSH 启动时通过本机千问登录态读取最新目录；失败时回退到内置实测快照。',
      settingUserDataDir: '千问 userData 目录',
      settingUserDataDirDesc: '留空使用默认目录 %LOCALAPPDATA%\\Qianwen\\User Data。仅当千问数据目录被移动到别处时才需要填写。',
      settingUserDataDirPlaceholder: '%LOCALAPPDATA%\\Qianwen\\User Data',
      save: '保存',
      saving: '保存中…',
      discard: '放弃修改',
      saved: '设置已保存',
      saveFailed: '保存失败：{msg}',
      savedButCatalogFailed: '设置已保存，但模型目录刷新失败：{msg}',
      statusRefreshFailed: '设置已保存，但刷新页面状态失败：{msg}',
      unsaved: '有未保存的更改',
      configUnavailable: '当前环境不支持在此保存配置（缺少 configEditor 或配置项）。',
      diagnosticsHeading: '诊断信息',
      diagVersion: '插件版本',
      diagProvider: '供应商 ID',
      diagCatalog: '模型目录',
      diagCount: '模型数量',
      diagCredentialRead: '凭据读取时间',
      diagClient: '需要千问客户端运行',
      diagDebugPort: '需要调试端口',
      sourceLive: '千问模型面板（实时）',
      sourceBuiltin: '内置实测快照',
      no: '否',
      yes: '是',
      noPort: '不需要',
      loading: '加载中…',
      retry: '重试',
      loadFailed: '加载插件状态失败：{msg}',
      balancePlaceholder: '—',
      badgeTitle: '{plan}｜可用积分 {label}',
      badgeFiveHour: '5 小时窗口剩余 {a}/{b}',
      badgeWeekly: '周额度剩余 {a}/{b}',
    }

    const EN = {
      navPanel: 'Qianwen Desktop',
      pageTitle: 'Use Qianwen credits and models in DSH (dsh-qianwen-bridge)',
      pageIntro: 'Use Qianwen desktop models inside DSH and check remaining credits anytime. Pure local offline signing: the Qianwen client does not need to run and no debugging port is required.',
      tabAccount: 'Account',
      tabModels: 'Models',
      tabSettings: 'Settings',
      tabDiagnostics: 'Diagnostics',
      accountHeading: 'Account & credits',
      accountHint: 'The local Qianwen desktop sign-in is read automatically. After changing accounts, sign in again in Qianwen; no reconfiguration is needed.',
      accountSubline: 'Qianwen Desktop · pure local offline signing, no client process required',
      accountNameFallback: 'Qianwen desktop account',
      currentAccount: 'current account',
      signedIn: 'Signed in',
      signedOut: 'Not signed in',
      balanceLabel: 'credits available',
      exceeded: 'Quota exhausted',
      refreshAccount: 'Refresh account & credits',
      refreshing: 'Refreshing…',
      balanceRefreshed: 'Credits refreshed',
      actionFailed: 'Action failed: {msg}',
      balanceError: 'Could not read credits: {msg}',
      signedOutHint: 'No Qianwen desktop sign-in was found on this machine. Sign in once in the Qianwen desktop app; afterwards Qianwen can be closed and you can click "Refresh account & credits" here.',
      offlineNote: 'Pure local offline signing: the Qianwen desktop app does not need to run and no debugging port is used. After changing accounts, sign in again in Qianwen; this plugin re-reads the local account file automatically.',
      fiveHour: '5-hour window remaining {a} / {b}',
      weekly: 'Weekly quota remaining {a} / {b}',
      modelsHeading: 'Models',
      modelsEnabledCount: '{enabled} of {total} enabled',
      modelsHint: 'Tick the models that should appear in the DSH model picker. Reasoning levels reflect each model’s actual configuration in the Qianwen panel.',
      effortSummary: 'Reasoning levels: {labels} (default {def})',
      noReasoning: 'No reasoning levels',
      modelsEmpty: 'No model catalog has been loaded yet.',
      catalogError: 'Last catalog refresh failed: {msg}',
      catalogRefreshed: 'Model catalog refreshed: {n} models',
      catalogRefreshFailed: 'Model catalog refresh failed: {msg}',
      refreshFromQianwen: 'Refresh from Qianwen',
      contextWindowLabel: 'Max context',
      maxTokensLabel: 'Max output',
      settingsDisplayHeading: 'Display',
      settingsCatalogHeading: 'Model catalog',
      settingsDataHeading: 'Data directory',
      settingShowCreditsBadge: 'Show credits in the composer toolbar',
      settingShowCreditsBadgeDesc: 'When a Qianwen Desktop model is selected, show available credits in the composer toolbar (hover for the 5-hour window and weekly quota). When off, credits remain visible on this settings page.',
      settingIncludeThirdParty: 'Include third-party models',
      settingIncludeThirdPartyDesc: 'Include non-Qianwen models from the Qianwen catalog (DeepSeek, GLM, Kimi, MiniMax, …). When off, only Qianwen’s own models remain.',
      settingRefreshOnStart: 'Refresh model catalog on start',
      settingRefreshOnStartDesc: 'Read the latest catalog through the local Qianwen sign-in when DSH starts; fall back to the built-in snapshot on failure.',
      settingUserDataDir: 'Qianwen userData directory',
      settingUserDataDirDesc: 'Leave empty for the default %LOCALAPPDATA%\\Qianwen\\User Data. Only fill this in if the Qianwen data folder was moved elsewhere.',
      settingUserDataDirPlaceholder: '%LOCALAPPDATA%\\Qianwen\\User Data',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard changes',
      saved: 'Settings saved',
      saveFailed: 'Save failed: {msg}',
      savedButCatalogFailed: 'Settings saved, but model catalog refresh failed: {msg}',
      statusRefreshFailed: 'Settings saved, but refreshing page state failed: {msg}',
      unsaved: 'Unsaved changes',
      configUnavailable: 'Saving configuration is not available in this environment (missing configEditor or config entry).',
      diagnosticsHeading: 'Diagnostics',
      diagVersion: 'Plugin version',
      diagProvider: 'Provider ID',
      diagCatalog: 'Model catalog',
      diagCount: 'Model count',
      diagCredentialRead: 'Credential read at',
      diagClient: 'Requires Qianwen client running',
      diagDebugPort: 'Requires debugging port',
      sourceLive: 'Qianwen model panel (live)',
      sourceBuiltin: 'Built-in measured snapshot',
      no: 'No',
      yes: 'Yes',
      noPort: 'Not required',
      loading: 'Loading…',
      retry: 'Retry',
      loadFailed: 'Could not load plugin status: {msg}',
      balancePlaceholder: '—',
      badgeTitle: '{plan} | {label} credits available',
      badgeFiveHour: '5-hour window remaining {a}/{b}',
      badgeWeekly: 'Weekly quota remaining {a}/{b}',
    }

    function text(t, key, vars) {
      let value = ''
      try { value = String(t(key)) } catch { value = key }
      if (value === key) value = (ZH[key] ?? key)
      if (vars) value = value.replace(/\{(\w+)\}/g, (_, name) => (vars[name] === undefined ? '' : String(vars[name])))
      return value
    }

    function formatCredit(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
      if (Number.isInteger(value)) return String(value)
      return value.toFixed(2).replace(/\.?0+$/u, '')
    }

    function formatTokens(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—'
      if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M`
      if (value >= 1024) return `${Number((value / 1024).toFixed(1))}K`
      return String(Math.round(value))
    }

    function formatTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return undefined
      try { return new Date(ms).toLocaleString() } catch { return undefined }
    }

    function normalizeConfig(config) {
      const c = config && typeof config === 'object' ? config : {}
      return {
        userDataDir: typeof c.userDataDir === 'string' ? c.userDataDir : '',
        includeThirdPartyModels: c.includeThirdPartyModels !== false,
        refreshCatalogOnStart: c.refreshCatalogOnStart !== false,
        showCreditsBadge: c.showCreditsBadge !== false,
        disabledModelIds: Array.isArray(c.disabledModelIds) ? c.disabledModelIds.filter((id) => typeof id === 'string') : [],
      }
    }

    function sameStringArray(a, b) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
      return true
    }

    function sameConfig(a, b) {
      return a !== null && b !== null
        && a.userDataDir === b.userDataDir
        && a.includeThirdPartyModels === b.includeThirdPartyModels
        && a.refreshCatalogOnStart === b.refreshCatalogOnStart
        && a.showCreditsBadge === b.showCreditsBadge
        && sameStringArray(a.disabledModelIds, b.disabledModelIds)
    }

    function errorText(error) {
      const body = error && error.body
      if (body && typeof body.error === 'string' && body.error) return body.error
      if (error && typeof error.message === 'string' && error.message) return error.message
      return String(error)
    }

    async function requestJson(url, options) {
      const opts = options || {}
      const headers = { accept: 'application/json', ...(opts.headers || {}) }
      if (opts.body !== undefined) headers['content-type'] = 'application/json'
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...opts, headers })
      let body
      try { body = await res.json() } catch { body = undefined }
      if (!res.ok) {
        const error = new Error((body && typeof body.error === 'string' && body.error) || `HTTP ${res.status}`)
        error.status = res.status
        error.body = body
        throw error
      }
      return body
    }

    const S = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        width: '100%',
        maxWidth: 940,
        margin: '0 auto',
        padding: '8px 0 32px',
        boxSizing: 'border-box',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.55,
      },
      mainCard: {
        display: 'flex',
        flexDirection: 'column',
        padding: '18px 20px 16px',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 16,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      innerBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 12,
        background: 'var(--dsw-alias-bg-base)',
      },
      listBox: {
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 10,
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base)',
      },
      pageTitle: {
        margin: 0,
        fontSize: 18,
        fontWeight: 700,
        lineHeight: 1.4,
        color: 'var(--dsw-alias-label-primary)',
      },
      pageIntro: {
        margin: '2px 0 0',
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary)',
      },
      sectionHeading: {
        fontSize: 14,
        fontWeight: 600,
        lineHeight: 1.4,
      },
      subHeading: {
        margin: '16px 0 2px',
        fontSize: 13,
        fontWeight: 600,
        lineHeight: 1.4,
        color: 'var(--dsw-alias-label-primary)',
      },
      meta: {
        fontSize: 12,
        color: 'var(--dsw-alias-label-secondary)',
      },
      hint: {
        margin: 0,
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary)',
      },
      error: {
        margin: 0,
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-state-error-primary)',
        wordBreak: 'break-word',
      },
      success: {
        margin: 0,
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-state-success-primary)',
      },
      tag: {
        fontSize: 11,
        lineHeight: '18px',
        padding: '0 7px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-secondary)',
        whiteSpace: 'nowrap',
      },
      input: {
        width: '100%',
        height: 34,
        boxSizing: 'border-box',
        padding: '0 10px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'inherit',
        fontSize: 13,
        outline: 'none',
      },
    }

    function Button(props) {
      const disabled = props.disabled === true
      return h(
        'button',
        {
          type: 'button',
          title: props.title,
          disabled,
          onClick: props.onClick,
          style: {
            height: 32,
            padding: '0 12px',
            borderRadius: 8,
            border: props.primary ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l2)',
            background: props.primary ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: props.primary ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-primary)',
            fontFamily: 'inherit',
            fontSize: 13,
            fontWeight: 500,
            cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.55 : 1,
            whiteSpace: 'nowrap',
          },
        },
        props.children,
      )
    }

    function Switch(props) {
      const checked = props.checked === true
      const disabled = props.disabled === true
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': props.label,
          disabled,
          onClick: () => { if (!disabled && typeof props.onChange === 'function') props.onChange(!checked) },
          style: {
            width: 38,
            height: 22,
            padding: 2,
            display: 'inline-flex',
            alignItems: 'center',
            borderRadius: 999,
            border: 'none',
            background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
            cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.55 : 1,
            boxSizing: 'border-box',
            flexShrink: 0,
          },
        },
        h('span', {
          'aria-hidden': true,
          style: {
            display: 'block',
            width: 18,
            height: 18,
            borderRadius: '50%',
            background: 'var(--dsw-alias-label-primary)',
            transform: checked ? 'translateX(16px)' : 'translateX(0)',
            transition: 'transform 120ms ease',
          },
        }),
      )
    }

    function Checkbox(props) {
      const disabled = props.disabled === true
      return h('input', {
        type: 'checkbox',
        checked: props.checked === true,
        disabled,
        'aria-label': props.label,
        onChange: (event) => { if (!disabled && typeof props.onChange === 'function') props.onChange(event.target.checked) },
        style: {
          width: 16,
          height: 16,
          margin: 0,
          flexShrink: 0,
          accentColor: 'var(--dsw-alias-brand-primary)',
          cursor: disabled ? 'default' : 'pointer',
        },
      })
    }

    function TabBar(props) {
      return h(
        'div',
        {
          role: 'tablist',
          style: {
            display: 'flex',
            gap: 20,
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            marginBottom: 16,
          },
        },
        props.tabs.map((tab) => {
          const active = props.active === tab.id
          return h(
            'button',
            {
              key: tab.id,
              type: 'button',
              role: 'tab',
              'aria-selected': active,
              onClick: () => props.onChange(tab.id),
              style: {
                position: 'relative',
                border: 'none',
                background: 'transparent',
                padding: '2px 2px 10px',
                fontFamily: 'inherit',
                fontSize: 13,
                fontWeight: active ? 600 : 400,
                color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                cursor: 'pointer',
              },
            },
            tab.label,
            active
              ? h('span', {
                  'aria-hidden': true,
                  style: {
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    bottom: -1,
                    height: 2,
                    borderRadius: 2,
                    background: 'var(--dsw-alias-label-primary)',
                  },
                })
              : null,
          )
        }),
      )
    }

    function InfoRow(props) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 16,
            padding: '9px 0',
            borderTop: props.first === true ? 'none' : '1px solid var(--dsw-alias-border-l1)',
          },
        },
        h('span', { style: { color: 'var(--dsw-alias-label-secondary)', flexShrink: 0 } }, props.label),
        h('span', { style: { textAlign: 'right', wordBreak: 'break-word', fontVariantNumeric: 'tabular-nums' } }, props.value),
      )
    }

    function FieldRow(props) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 24,
            padding: '12px 0',
            borderTop: props.first === true ? 'none' : '1px solid var(--dsw-alias-border-l1)',
          },
        },
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontWeight: 500, fontSize: 13 } }, props.title),
          props.description ? h('div', { style: { ...S.hint, marginTop: 2 } }, props.description) : null,
        ),
        props.control ? h('div', { style: { flexShrink: 0, paddingTop: 1 } }, props.control) : null,
      )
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

    function QianwenBrandIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 36 36',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block', flexShrink: 0, opacity: props?.active === false ? 0.72 : 1 },
        },
        h(
          'defs',
          null,
          h(
            'linearGradient',
            { id: 'qwSettingsGrad', x1: 6, y1: 6, x2: 30, y2: 30, gradientUnits: 'userSpaceOnUse' },
            h('stop', { offset: 0, stopColor: '#5B7CFA' }),
            h('stop', { offset: 1, stopColor: '#7A5AF8' }),
          ),
        ),
        h('path', {
          d: 'M18 6.5C11.1 6.5 5.5 11.4 5.5 17.5C5.5 20.3 6.7 22.8 8.6 24.7L7.3 29.2L12.2 27.4C14 28.1 16 28.5 18 28.5C24.9 28.5 30.5 23.6 30.5 17.5C30.5 11.4 24.9 6.5 18 6.5Z',
          fill: 'url(#qwSettingsGrad)',
        }),
        h('path', {
          d: 'M17.2 11.8C13.7 11.8 11.1 14.2 11.1 17.5C11.1 20.8 13.7 23.2 17.2 23.2C19 23.2 20.5 22.7 21.6 21.8L23.5 23.7C24 24.2 24.8 24.2 25.3 23.7C25.8 23.2 25.8 22.4 25.3 21.9L23.6 20.2C23.9 19.4 24.1 18.5 24.1 17.5C24.1 14.2 21 11.8 17.2 11.8ZM17.2 14.5C19.3 14.5 20.8 15.7 20.8 17.5C20.8 18 20.7 18.5 20.5 18.9L19.7 18.1C19.2 17.6 18.4 17.6 17.9 18.1C17.4 18.6 17.4 19.4 17.9 19.9L18.6 20.6C18.2 20.7 17.7 20.8 17.2 20.8C15 20.8 14 19.5 14 17.5C14 15.5 15 14.5 17.2 14.5Z',
          fill: '#FFFFFF',
        }),
      )
    }

    async function readBalance(signal) {
      try {
        const res = await fetch(`${API}/balance`, {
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
          showCreditsBadge: body.showCreditsBadge !== false,
        }
      } catch {
        return undefined
      }
    }

    function CreditBalance({ directory, t }) {
      const translate = typeof t === 'function' ? t : ((key) => key)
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
        const onConfigChanged = () => { void read() }
        window.addEventListener('focus', onFocus)
        window.addEventListener(CONFIG_CHANGED_EVENT, onConfigChanged)
        return () => {
          mounted.current = false
          controller.abort()
          window.clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          window.removeEventListener(CONFIG_CHANGED_EVENT, onConfigChanged)
        }
      }, [mine])

      if (!mine || balance === undefined || balance.showCreditsBadge === false) return null

      const extra = []
      if (balance.fiveHour) extra.push(text(translate, 'badgeFiveHour', { a: String(balance.fiveHour.remaining), b: String(balance.fiveHour.total) }))
      if (balance.weekly) extra.push(text(translate, 'badgeWeekly', { a: String(balance.weekly.remaining), b: String(balance.weekly.total) }))
      const baseTitle = text(translate, 'badgeTitle', { plan: balance.plan, label: balance.label })
      const title = extra.length ? `${baseTitle} · ${extra.join(' · ')}` : baseTitle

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
            color: balance.exceeded === true ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)',
            cursor: 'default',
            userSelect: 'none',
          },
        },
        h(CoinGlyph, null),
        h('span', { style: { fontSize: 12, lineHeight: 1, fontVariantNumeric: 'tabular-nums' } }, balance.label),
      )
    }

    function ModelRow(props) {
      const { model, t, enabled, disabled, first } = props
      const efforts = Array.isArray(model.efforts) ? model.efforts : []
      const labels = efforts.map((e) => e.label || e.id).join(' / ')
      const def = efforts.find((e) => e.id === model.defaultEffort)
      const onToggle = props.onToggle
      return h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            padding: '12px 14px',
            borderTop: first ? 'none' : '1px solid var(--dsw-alias-border-l1)',
            cursor: disabled ? 'default' : 'pointer',
            opacity: enabled ? 1 : 0.55,
            background: enabled ? 'transparent' : 'var(--dsw-alias-bg-layer-1)',
          },
        },
        h(Checkbox, {
          checked: enabled,
          disabled,
          label: String(model.name || model.id),
          onChange: (value) => { if (typeof onToggle === 'function') onToggle(value) },
        }),
        h(
          'div',
          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontWeight: 600, fontSize: 13 } }, model.name || model.id),
            model.vendor ? h('span', { style: S.tag }, model.vendor) : null,
            h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', wordBreak: 'break-all' } }, model.id),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '2px 12px', flexWrap: 'wrap', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
            h('span', null, `${text(t, 'contextWindowLabel')} ${formatTokens(model.contextWindow)}`),
            h('span', null, `${text(t, 'maxTokensLabel')} ${formatTokens(model.maxTokens)}`),
            efforts.length > 0
              ? h('span', null, text(t, 'effortSummary', { labels, def: def ? (def.label || def.id) : '' }))
              : h('span', null, text(t, 'noReasoning')),
          ),
        ),
      )
    }

    function QianwenSettingsPage(props) {
      const t = props && typeof props.t === 'function' ? props.t : ((key) => key)
      const [status, setStatus] = useState(null)
      const [balance, setBalance] = useState(null)
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [busy, setBusy] = useState('')
      const [actionError, setActionError] = useState('')
      const [notice, setNotice] = useState('')
      const [draft, setDraft] = useState(null)
      const [saved, setSaved] = useState(null)
      const [saving, setSaving] = useState(false)
      const [saveMessage, setSaveMessage] = useState(null)
      const [activeTab, setActiveTab] = useState('account')
      const alive = useRef(true)
      const savedRef = useRef(null)

      function applyStatus(body, resetDraft) {
        setStatus(body)
        const next = normalizeConfig(body && body.config)
        const previousSaved = savedRef.current
        savedRef.current = next
        setSaved(next)
        setDraft((prev) => (prev === null || resetDraft || (previousSaved !== null && sameConfig(prev, previousSaved)) ? next : prev))
      }

      async function loadAll(resetDraft) {
        setLoading(true)
        setLoadError('')
        try {
          const s = await requestJson(`${API}/status`)
          if (!alive.current) return
          applyStatus(s, resetDraft)
        } catch (error) {
          if (alive.current) setLoadError(text(t, 'loadFailed', { msg: errorText(error) }))
        }
        try {
          const b = await requestJson(`${API}/balance`)
          if (alive.current) setBalance(b)
        } catch (error) {
          if (alive.current) setBalance({ error: errorText(error) })
        }
        if (alive.current) setLoading(false)
      }

      useEffect(() => {
        alive.current = true
        void loadAll(true)
        return () => { alive.current = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      async function onRefreshBalance() {
        if (busy !== '' || saving) return
        setBusy('balance')
        setActionError('')
        setNotice('')
        try {
          const b = await requestJson(`${API}/balance?force=1`)
          if (!alive.current) return
          setBalance(b)
          const s = await requestJson(`${API}/status`)
          if (!alive.current) return
          applyStatus(s, false)
          if (b && typeof b.error === 'string') setActionError(text(t, 'balanceError', { msg: b.error }))
          else setNotice(text(t, 'balanceRefreshed'))
        } catch (error) {
          if (alive.current) setActionError(text(t, 'actionFailed', { msg: errorText(error) }))
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function onRefreshCatalog() {
        if (busy !== '' || saving) return
        setBusy('catalog')
        setActionError('')
        setNotice('')
        try {
          const r = await requestJson(`${API}/refresh`)
          if (!alive.current) return
          const s = await requestJson(`${API}/status`)
          if (!alive.current) return
          applyStatus(s, false)
          const refreshed = r && r.refresh
          if (refreshed && refreshed.ok === true) setNotice(text(t, 'catalogRefreshed', { n: refreshed.count ?? s.catalogCount ?? 0 }))
          else setActionError(text(t, 'catalogRefreshFailed', { msg: (refreshed && refreshed.error) || (r && r.refreshError) || '' }))
          try {
            const b = await requestJson(`${API}/balance`)
            if (alive.current && b) setBalance(b)
          } catch {}
        } catch (error) {
          if (alive.current) setActionError(text(t, 'actionFailed', { msg: errorText(error) }))
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function onSave() {
        if (saving || busy !== '' || draft === null || sameConfig(draft, saved)) return
        setSaving(true)
        setSaveMessage(null)
        try {
          const body = await requestJson(`${API}/config`, { method: 'POST', body: JSON.stringify(draft) })
          // 服务端已经保存成功：即使设置页此刻被关闭，也要通知输入框积分读数重新读取显示开关。
          try { window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT)) } catch {}
          if (!alive.current) return
          const next = normalizeConfig(body && body.config)
          savedRef.current = next
          setSaved(next)
          setDraft(next)
          if (body && body.refresh && body.refresh.ok === false) {
            setSaveMessage({ kind: 'error', text: text(t, 'savedButCatalogFailed', { msg: body.refresh.error || '' }) })
          } else {
            setSaveMessage({ kind: 'success', text: text(t, 'saved') })
          }
          try {
            const s = await requestJson(`${API}/status`)
            if (alive.current) applyStatus(s, false)
          } catch (refreshError) {
            if (alive.current) setSaveMessage({ kind: 'error', text: text(t, 'statusRefreshFailed', { msg: errorText(refreshError) }) })
          }
          try {
            const b = await requestJson(`${API}/balance`)
            if (alive.current && b) setBalance(b)
          } catch {}
        } catch (error) {
          if (alive.current) setSaveMessage({ kind: 'error', text: text(t, 'saveFailed', { msg: errorText(error) }) })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      if (status === null && loading) {
        return h('div', { style: { ...S.page, maxWidth: 940 } }, h('div', { role: 'status', style: S.meta }, text(t, 'loading')))
      }

      if (status === null) {
        return h(
          'div',
          { style: { ...S.page, maxWidth: 940 } },
          h(
            'div',
            { style: S.mainCard },
            h('div', { style: S.innerBox },
              h('p', { role: 'alert', style: S.error }, loadError || text(t, 'loadFailed', { msg: '—' })),
              h('div', null, h(Button, { onClick: () => { void loadAll(true) } }, text(t, 'retry'))),
            ),
          ),
        )
      }

      const signedIn = status.signedIn === true
      const models = Array.isArray(status.models) ? status.models : []
      const quota = balance && balance.quota
      const balanceLabel = quota ? formatCredit(quota.remaining) : undefined
      const exceeded = Boolean(quota && quota.exceeded === true)
      const balanceError = balance && typeof balance.error === 'string' ? balance.error : undefined
      const editable = status.configEditable !== false
      const dirty = draft !== null && saved !== null && !sameConfig(draft, saved)
      const busyNow = busy !== '' || saving
      const config = draft || normalizeConfig(saved)
      const readAt = formatTime(status.credentialFileReadAtMs)
      const disabledSet = new Set(config.disabledModelIds)
      const enabledCount = models.filter((m) => !disabledSet.has(m.id)).length

      const updateDraft = (key, value) => {
        setSaveMessage(null)
        setDraft((prev) => ({ ...(prev || normalizeConfig(saved)), [key]: value }))
      }
      const toggleModel = (id, enabled) => {
        const next = new Set(config.disabledModelIds)
        if (enabled) next.delete(id)
        else next.add(id)
        updateDraft('disabledModelIds', Array.from(next).sort())
      }

      const extraQuota = []
      if (quota && balance.fiveHour) extraQuota.push(text(t, 'fiveHour', { a: String(balance.fiveHour.remaining), b: String(balance.fiveHour.total) }))
      if (quota && balance.weekly) extraQuota.push(text(t, 'weekly', { a: String(balance.weekly.remaining), b: String(balance.weekly.total) }))

      function renderAccountTab() {
        return h(
          'div',
          { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
            h(
              'div',
              null,
              h('div', { style: S.sectionHeading }, text(t, 'accountHeading')),
              h('div', { style: { ...S.hint, marginTop: 2 } }, text(t, 'accountHint')),
            ),
            h(Button, { disabled: busyNow, onClick: () => { void onRefreshBalance() } }, busy === 'balance' ? text(t, 'refreshing') : text(t, 'refreshAccount')),
          ),
          h(
            'div',
            { style: S.innerBox },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' } },
              h(
                'div',
                { style: { minWidth: 180, display: 'flex', flexDirection: 'column', gap: 4 } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { 'aria-hidden': true, style: { width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: signedIn ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)' } }),
                  h('span', { style: { fontWeight: 600, fontSize: 14 } }, signedIn ? (status.nickname || text(t, 'accountNameFallback')) : text(t, 'signedOut')),
                  signedIn ? h('span', { style: S.tag }, text(t, 'currentAccount')) : null,
                ),
                h('div', { style: S.hint }, text(t, 'accountSubline')),
              ),
              h(
                'div',
                { style: { textAlign: 'right', minWidth: 110 } },
                h('div', { style: S.meta }, text(t, 'balanceLabel')),
                h('div', { style: { fontSize: 30, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', color: exceeded ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)' } }, balanceLabel !== undefined ? balanceLabel : text(t, 'balancePlaceholder')),
                exceeded ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, text(t, 'exceeded')) : null,
              ),
            ),
            extraQuota.length > 0 ? h('div', { style: { ...S.hint, paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l1)' } }, extraQuota.join(' · ')) : null,
          ),
          balanceError ? h('p', { role: 'alert', style: S.error }, text(t, 'balanceError', { msg: balanceError })) : null,
          !signedIn ? h('p', { style: S.hint }, text(t, 'signedOutHint')) : null,
          status.error ? h('p', { role: 'alert', style: S.error }, String(status.error)) : null,
          actionError ? h('p', { role: 'alert', style: S.error }, actionError) : null,
          notice ? h('p', { role: 'status', style: S.success }, notice) : null,
          h('p', { style: S.hint }, text(t, 'offlineNote')),
        )
      }

      function renderModelsTab() {
        return h(
          'div',
          { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
            h(
              'div',
              null,
              h('div', { style: S.sectionHeading }, text(t, 'modelsHeading')),
              h('div', { style: { ...S.hint, marginTop: 2 } }, text(t, 'modelsEnabledCount', { enabled: enabledCount, total: models.length })),
            ),
            h(Button, { disabled: busyNow, onClick: () => { void onRefreshCatalog() } }, busy === 'catalog' ? text(t, 'refreshing') : text(t, 'refreshFromQianwen')),
          ),
          h('p', { style: S.hint }, text(t, 'modelsHint')),
          status.catalogError ? h('p', { role: 'alert', style: S.error }, text(t, 'catalogError', { msg: status.catalogError })) : null,
          actionError ? h('p', { role: 'alert', style: S.error }, actionError) : null,
          notice ? h('p', { role: 'status', style: S.success }, notice) : null,
          models.length === 0
            ? h('p', { style: S.hint }, text(t, 'modelsEmpty'))
            : h(
                'div',
                { style: S.listBox },
                models.map((m, index) => h(ModelRow, {
                  key: m.id || String(index),
                  model: m,
                  t,
                  enabled: !disabledSet.has(m.id),
                  disabled: !editable || busyNow,
                  first: index === 0,
                  onToggle: (value) => toggleModel(m.id, value),
                })),
              ),
        )
      }

      function renderSettingsTab() {
        return h(
          'div',
          { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column' } },
          !editable ? h('p', { role: 'alert', style: S.error }, text(t, 'configUnavailable')) : null,
          h('div', { style: { ...S.sectionHeading, marginBottom: 2 } }, text(t, 'settingsDisplayHeading')),
          h(FieldRow, {
            first: true,
            title: text(t, 'settingShowCreditsBadge'),
            description: text(t, 'settingShowCreditsBadgeDesc'),
            control: h(Switch, {
              checked: config.showCreditsBadge,
              disabled: !editable || busyNow,
              label: text(t, 'settingShowCreditsBadge'),
              onChange: (value) => updateDraft('showCreditsBadge', value),
            }),
          }),
          h('div', { style: S.subHeading }, text(t, 'settingsCatalogHeading')),
          h(FieldRow, {
            title: text(t, 'settingIncludeThirdParty'),
            description: text(t, 'settingIncludeThirdPartyDesc'),
            control: h(Switch, {
              checked: config.includeThirdPartyModels,
              disabled: !editable || busyNow,
              label: text(t, 'settingIncludeThirdParty'),
              onChange: (value) => updateDraft('includeThirdPartyModels', value),
            }),
          }),
          h(FieldRow, {
            title: text(t, 'settingRefreshOnStart'),
            description: text(t, 'settingRefreshOnStartDesc'),
            control: h(Switch, {
              checked: config.refreshCatalogOnStart,
              disabled: !editable || busyNow,
              label: text(t, 'settingRefreshOnStart'),
              onChange: (value) => updateDraft('refreshCatalogOnStart', value),
            }),
          }),
          h('div', { style: S.subHeading }, text(t, 'settingsDataHeading')),
          h(
            'div',
            { style: { paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l1)' } },
            h('label', { htmlFor: 'qianwen-user-data-dir', style: { display: 'block', fontWeight: 500, fontSize: 13 } }, text(t, 'settingUserDataDir')),
            h('div', { style: { ...S.hint, marginTop: 2 } }, text(t, 'settingUserDataDirDesc')),
            h('input', {
              id: 'qianwen-user-data-dir',
              type: 'text',
              value: config.userDataDir,
              placeholder: text(t, 'settingUserDataDirPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              disabled: !editable || busyNow,
              onChange: (event) => updateDraft('userDataDir', event.target.value),
              onFocus: (event) => {
                event.currentTarget.style.borderColor = 'var(--dsw-alias-brand-primary)'
                event.currentTarget.style.boxShadow = '0 0 0 1px var(--dsw-alias-brand-primary)'
              },
              onBlur: (event) => {
                event.currentTarget.style.borderColor = 'var(--dsw-alias-border-l2)'
                event.currentTarget.style.boxShadow = 'none'
              },
              style: { ...S.input, marginTop: 8 },
            }),
          ),
        )
      }

      function renderDiagnosticsTab() {
        return h(
          'div',
          { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: S.sectionHeading }, text(t, 'diagnosticsHeading')),
          h(
            'div',
            { style: { ...S.innerBox, gap: 0, padding: '0 14px' } },
            h(InfoRow, { first: true, label: text(t, 'diagVersion'), value: status.version || text(t, 'balancePlaceholder') }),
            h(InfoRow, { label: text(t, 'diagProvider'), value: 'qianwen' }),
            h(InfoRow, { label: text(t, 'diagCatalog'), value: status.catalogSource === 'live' ? text(t, 'sourceLive') : text(t, 'sourceBuiltin') }),
            h(InfoRow, { label: text(t, 'diagCount'), value: `${enabledCount} / ${models.length}` }),
            h(InfoRow, { label: text(t, 'diagCredentialRead'), value: readAt || text(t, 'balancePlaceholder') }),
            h(InfoRow, { label: text(t, 'diagClient'), value: status.clientRequired === true ? text(t, 'yes') : text(t, 'no') }),
            h(InfoRow, { label: text(t, 'diagDebugPort'), value: text(t, 'noPort') }),
          ),
          h('p', { style: S.hint }, text(t, 'offlineNote')),
        )
      }

      const footerMessage = saveMessage
        ? h('p', { role: saveMessage.kind === 'error' ? 'alert' : 'status', style: saveMessage.kind === 'error' ? S.error : S.success }, saveMessage.text)
        : dirty
          ? h('span', { style: S.meta }, text(t, 'unsaved'))
          : null

      return h(
        'div',
        { style: { ...S.page, maxWidth: 940 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
          h(QianwenBrandIcon, { size: 36 }),
          h(
            'div',
            { style: { minWidth: 0 } },
            h('h2', { style: S.pageTitle }, text(t, 'pageTitle')),
            h('p', { style: S.pageIntro }, text(t, 'pageIntro')),
          ),
        ),
        h(
          'div',
          { style: S.mainCard },
          h(TabBar, {
            active: activeTab,
            onChange: (id) => { setActiveTab(id); setSaveMessage(null) },
            tabs: [
              { id: 'account', label: text(t, 'tabAccount') },
              { id: 'models', label: text(t, 'tabModels') },
              { id: 'settings', label: text(t, 'tabSettings') },
              { id: 'diagnostics', label: text(t, 'tabDiagnostics') },
            ],
          }),
          h(
            'div',
            { style: { minHeight: 260 } },
            activeTab === 'account' ? renderAccountTab()
              : activeTab === 'models' ? renderModelsTab()
                : activeTab === 'settings' ? renderSettingsTab()
                  : renderDiagnosticsTab(),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginTop: 18,
                paddingTop: 12,
                borderTop: '1px solid var(--dsw-alias-border-l1)',
              },
            },
            h('div', { style: { flex: '1 1 220px', minWidth: 160 } }, footerMessage),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 } },
              dirty
                ? h(Button, {
                    disabled: saving || busy !== '',
                    onClick: () => { setSaveMessage(null); setDraft(saved); setNotice(''); setActionError('') },
                  }, text(t, 'discard'))
                : null,
              h(Button, {
                primary: true,
                disabled: !editable || !dirty || saving || busy !== '',
                onClick: () => { void onSave() },
              }, saving ? text(t, 'saving') : text(t, 'save')),
            ),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh: ZH, en: EN }), 'dsh-qianwen-bridge: locale dictionaries')
        const t = ctx.locale.bind(LOCALE_NS)

        // 设置 → 千问桌面端（独立设置页 + 导航图标）
        ctx.slots.inject('settings.section', () => {
          const disposers = []
          try {
            disposers.push(ctx.slots.register(
              {
                name: 'settings.section',
                id: SETTINGS_SECTION_ID,
                order: 36,
                label: () => t('navPanel'),
                locale: LOCALE_NS,
                inject: () => ({ t }),
              },
              QianwenSettingsPage,
            ))
            try {
              disposers.push(ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
                { name: 'settings.section.icon', id: SETTINGS_SECTION_ID, locale: LOCALE_NS },
                QianwenBrandIcon,
              )))
            } catch (error) {
              console.error('[dsh-qianwen-bridge] settings nav icon failed to register (page unaffected):', error)
            }
          } catch (error) {
            for (const dispose of disposers) { try { dispose() } catch {} }
            throw error
          }
          return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
        })

        // 会话输入框积分读数
        ctx.inject(['modelDirectories'], (scope) => {
          scope.slots.inject(SEAT, () => scope.slots.register(
            {
              name: SEAT,
              id: SEAT_ID,
              order: -10,
              inject: (sessionId) => ({
                directory: scope.modelDirectories.directoryFor(sessionId).store,
                t,
              }),
            },
            CreditBalance,
          ))
        })
      },
    }
  },
})

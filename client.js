window.__ModuleLoader__.load({
  id: '@local/dsh-model-catalog-autosync',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useId, useRef, useState } = React
    const NS = 'modelCatalogAutosync'
    const zh = {
      title: '发现模型目录更新', catalogTitle: '模型目录更新', launcher: '模型目录 · 检查更新',
      available: '模型目录 · 有更新', checkingShort: '模型目录 · 检查中…', failedShort: '模型目录 · 检查失败',
      close: '关闭', subtitle: 'OpenCode Go · Kimi Coding · OpenAI · 仅在你确认后应用', check: '重新检查', checking: '检查中…',
      view: '查看变更', hide: '收起变更', apply: '应用更新', applying: '应用中…', dismiss: '暂不更新',
      additions: '新增模型', updates: '元数据变更',
      unverified: '以下模型缺少可靠档位数据，将不提供档位控制：',
      applied: '更新已写入用户目录并重新加载模型目录。', appliedRestart: '更新已写入用户目录。请完全退出并重新打开 DSH 后生效。', error: '更新检查失败', retry: '重试',
      none: '当前没有待应用的更新', source: '数据来源：各供应商实时模型列表 + Models.dev 元数据',
    }
    const en = {
      title: 'Model catalog update available', catalogTitle: 'Model catalog updates', launcher: 'Model catalog · Check for updates',
      available: 'Model catalog · Update available', checkingShort: 'Model catalog · Checking…', failedShort: 'Model catalog · Check failed',
      close: 'Close', subtitle: 'OpenCode Go · Kimi Coding · OpenAI · applied only after your confirmation', check: 'Check again', checking: 'Checking…',
      view: 'View changes', hide: 'Hide changes', apply: 'Apply update', applying: 'Applying…', dismiss: 'Not now',
      additions: 'New models', updates: 'Metadata changes',
      unverified: 'These models have no reliable effort metadata and will have no effort control:',
      applied: 'Update saved in your user directory and the model catalog was reloaded.', appliedRestart: 'Update saved in your user directory. Fully quit and reopen DSH to activate it.', error: 'Update check failed', retry: 'Retry',
      none: 'No pending updates', source: 'Source: live model lists + Models.dev metadata',
    }
    const css = `
      .mca-root{display:inline-flex;flex:none;position:relative;min-width:0}
      .mca-trigger{display:inline-flex;align-items:center;gap:5px;flex:none;min-height:28px;padding:3px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
      .mca-trigger[aria-expanded=true],.mca-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
      .mca-trigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
      .mca-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(320px,calc(100vw - 24px));max-width:min(460px,calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 12px - max(12px,var(--dsh-frame-overlay-top,12px)));overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:max(12px,anchor(left));right:12px;position-try-fallbacks:--mca-window,--mca-opposite,--mca-wide-opposite,--mca-tall,--mca-viewport;align-self:end;justify-self:start;height:fit-content;min-height:0;margin:0}
      .mca-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;color:var(--dsw-alias-label-primary)}.mca-title{font-size:14px;font-weight:500;line-height:22px}.mca-subtitle{margin-top:3px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px}.mca-rule{margin:10px 0;border-top:.5px solid var(--dsw-alias-border-l2)}
      .mca-summary{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px}.mca-details{margin-top:10px;border-top:.5px solid var(--dsw-alias-border-l2);padding-top:8px;max-height:280px;overflow:auto}.mca-section{margin:6px 0}.mca-section-title{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:600;line-height:18px}.mca-row{padding:4px 0;font-size:12px;line-height:18px}.mca-id{font-family:var(--dsw-font-mono,monospace);font-size:11px;overflow-wrap:anywhere}.mca-change{color:var(--dsw-alias-label-secondary);padding-left:8px;overflow-wrap:anywhere}.mca-plus{color:var(--dsw-alias-state-success-primary)}.mca-warning{margin-top:8px;color:var(--dsw-alias-state-warning-primary);font-size:11px;line-height:17px}.mca-source{margin-top:10px;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:15px}
      .mca-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;margin-top:12px}.mca-button{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-fill-l1);color:var(--dsw-alias-label-primary);padding:5px 10px;font:inherit;font-size:12px;cursor:pointer}.mca-button:hover{background:var(--dsw-alias-interactive-bg-hover)}.mca-button:disabled{opacity:.5;cursor:default}.mca-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}.mca-quiet{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
      @position-try --mca-window{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:12px;right:12px;margin:0;align-self:safe end;justify-self:safe end}
      @position-try --mca-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;align-self:start}
      @position-try --mca-wide-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;left:12px;right:12px;align-self:start;justify-self:safe end}
      @position-try --mca-tall{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:12px;left:max(12px,anchor(left));right:12px;margin:0;align-self:safe start;justify-self:start}
      @position-try --mca-viewport{position-area:none;inset:max(12px,var(--dsh-frame-overlay-top,12px)) 12px 12px;margin:0;align-self:safe start;justify-self:safe end}
    `
    const fallback = (key, vars) => {
      let text = zh[key] ?? key
      for (const [name, value] of Object.entries(vars ?? {})) text = text.replaceAll(`{${name}}`, String(value))
      return text
    }
    const mapText = (value) => {
      if (value === undefined) return '默认'
      if (value === null) return '移除'
      if (typeof value !== 'object') return String(value)
      const levels = Object.entries(value).filter(([, mapped]) => mapped !== null).map(([level]) => level.toUpperCase())
      return levels.length > 0 ? levels.join(' / ') : '无档位控制'
    }
    const valueText = (change, side) => {
      const value = change[side]
      return change.field === 'thinkingLevelMap' ? mapText(value) : value === undefined ? '默认' : String(value)
    }
    const requestJson = async (url, options) => {
      const response = await fetch(url, options)
      const text = await response.text()
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${text.slice(0, 160) || 'empty response'}`)
      if (text.trim().length === 0) throw new Error(`Empty JSON response from ${url}`)
      try { return JSON.parse(text) } catch { throw new Error(`Invalid JSON response from ${url}: ${text.slice(0, 160)}`) }
    }

    function UpdateCard({ t: translate }) {
      const t = translate ?? fallback
      const [state, setState] = useState({ loading: true })
      const [expanded, setExpanded] = useState(false)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      const rootRef = useRef(null)
      const panelRef = useRef(null)
      const alive = useRef(true)
      const anchorName = `--mca-${useId().replaceAll(':', '')}`
      useEffect(() => () => { alive.current = false }, [])
      const load = useCallback(async () => {
        try {
          const data = await requestJson('/model-catalog-autosync/status', { cache: 'no-store' })
          if (alive.current) setState(data)
        } catch (error) {
          if (alive.current) setState({ error: error instanceof Error ? error.message : String(error) })
        }
      }, [])
      useEffect(() => {
        void load()
        const timer = setInterval(() => void load(), 30000)
        return () => clearInterval(timer)
      }, [load])
      useEffect(() => {
        if (!open) return undefined
        const outside = (event) => {
          if (rootRef.current?.contains(event.target) || panelRef.current?.contains(event.target)) return
          setOpen(false)
        }
        const escape = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('pointerdown', outside, true)
        document.addEventListener('keydown', escape)
        return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape) }
      }, [open])
      const action = useCallback(async (kind) => {
        setBusy(true)
        try {
          const data = await requestJson(`/model-catalog-autosync/${kind}`, { method: 'POST', cache: 'no-store' })
          if (!alive.current) return
          setState(data)
          if (kind === 'apply' && data.applied) setNotice(t(data.restartRequired ? 'appliedRestart' : 'applied'))
          if (kind === 'dismiss') { setExpanded(false); setOpen(false) }
        } catch (error) {
          if (alive.current) setState({ error: error instanceof Error ? error.message : String(error) })
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [t])
      const pending = state.pending
      const updates = pending?.updates ?? []
      const additions = pending?.additions ?? []
      const unverified = pending?.unverified ?? []
      const changeCount = updates.reduce((sum, item) => sum + item.changes.length, 0)
      const triggerText = busy ? t('checkingShort') : pending ? t('available') : state.error ? t('failedShort') : t('launcher')
      const panel = open && typeof document !== 'undefined' ? createPortal(
        h('div', { ref: panelRef, className: 'mca-panel', style: { positionAnchor: anchorName }, role: 'dialog', 'aria-label': pending ? t('title') : t('catalogTitle') },
          h('div', { className: 'mca-head' },
            h('div', null,
              h('div', { className: 'mca-title' }, notice ? t('catalogTitle') : pending ? t('title') : t('catalogTitle')),
              h('div', { className: 'mca-subtitle' }, t('subtitle')),
            ),
            h('button', { className: 'mca-button mca-quiet', type: 'button', disabled: busy, onClick: () => void action('check') }, busy ? t('checking') : t('check')),
          ),
          h('div', { className: 'mca-rule' }),
          notice
            ? h('div', { className: 'mca-summary', role: 'status' }, notice)
            : pending
              ? h('div', { className: 'mca-summary' }, `${t('additions')} ${additions.length} · ${t('updates')} ${updates.length} (${changeCount})`)
              : h('div', { className: 'mca-summary' }, state.error ? `${t('error')}: ${state.error}` : t('none')),
          !notice && pending && h('div', { className: 'mca-actions' },
            h('button', { className: 'mca-button', type: 'button', onClick: () => setExpanded((value) => !value) }, expanded ? t('hide') : t('view')),
            h('button', { className: 'mca-button mca-primary', type: 'button', disabled: busy, onClick: () => void action('apply') }, busy ? t('applying') : t('apply')),
            h('button', { className: 'mca-button mca-quiet', type: 'button', disabled: busy, onClick: () => void action('dismiss') }, t('dismiss')),
          ),
          !notice && pending && expanded && h('div', { className: 'mca-details' },
            additions.length > 0 && h('div', { className: 'mca-section' },
              h('div', { className: 'mca-section-title' }, t('additions')),
              additions.map((item) => h('div', { className: 'mca-row', key: `add-${item.id}` }, h('span', { className: 'mca-plus' }, '+ '), h('span', { className: 'mca-id' }, `${item.provider} / ${item.id}`), ` · ${item.api}`)),
            ),
            updates.length > 0 && h('div', { className: 'mca-section' },
              h('div', { className: 'mca-section-title' }, t('updates')),
              updates.map((item) => h('div', { className: 'mca-row', key: `update-${item.id}` },
                h('div', { className: 'mca-id' }, `${item.provider} / ${item.id}`),
                item.changes.map((change, index) => h('div', { className: 'mca-change', key: `${item.id}-${change.field}-${index}` }, `${change.field}: ${valueText(change, 'from')} → ${valueText(change, 'to')}`)),
              )),
            ),
            unverified.length > 0 && h('div', { className: 'mca-warning' }, `${t('unverified')} ${unverified.map((item) => `${item.provider}/${item.id}`).join(', ')}`),
            h('div', { className: 'mca-source' }, t('source')),
          ),
          !notice && state.error && pending && h('div', { className: 'mca-warning' }, `${t('error')}: ${state.error}`),
          h('div', { className: 'mca-actions' },
            h('button', { className: 'mca-button mca-quiet', type: 'button', onClick: () => setOpen(false) }, t('close')),
          ),
        ), document.body,
      ) : null
      return h('span', { ref: rootRef, style: { anchorName }, className: 'mca-root', 'data-composer-stat': 'model-catalog' },
        h('style', null, css),
        h('button', { className: 'mca-trigger', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-label': triggerText, onClick: () => { const next = !open; setOpen(next); if (next) void action('check') } }, triggerText),
        panel,
      )
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'model-catalog-autosync: locale')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'model-catalog-autosync-update', order: 0, locale: NS,
        }, UpdateCard))
      },
    }
  },
})

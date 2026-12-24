import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileText,
  KeyRound,
  Layers,
  Link2,
  Moon,
  Play,
  Plus,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  GlassActionButton,
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassStyles,
  GlassSurfaceProvider,
  GlassTabs,
} from '@/components/liquid-glass'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import {
  formatBytes,
  getExt,
  isTauriEnv,
  loadLocalFilePaths,
  pickLocalFiles,
  resolveApiBase,
  saveExportBytes,
  subscribeTauriDragDrop,
  type LicenseStatus,
  type PackResponse,
  type RedactRule,
} from '@/api'

type ViewMode = 'workspace' | 'rules'
type ChunkOption = '0' | '4000' | '8000' | '16000' | '32000'
type PreviewMode = 'full' | 'chunks'

const PII_LABELS: Record<string, string> = {
  cn_mobile: '手机号',
  email: '邮箱',
  cn_id_card: '身份证',
  bank_card: '银行卡',
  ipv4: 'IPv4',
  api_key: 'API 密钥',
}

function renderHighlightedPreview(text: string) {
  const parts = text.split(/(\[已脱敏_[^\]]+\])/g)
  return parts.map((part, i) =>
    part.startsWith('[已脱敏_') && part.endsWith(']') ? (
      <span
        key={i}
        className="inline-block rounded px-1.5 py-0.2 bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/25 font-medium"
      >
        {part}
      </span>
    ) : (
      <span key={i}>{part}</span>
    ),
  )
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('cp_theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })
  const [apiBase, setApiBase] = useState('')
  const [engineMeta, setEngineMeta] = useState('100% 本地离线引擎')
  const [view, setView] = useState<ViewMode>('workspace')

  const [enablePii, setEnablePii] = useState(true)
  const [chunkTokens, setChunkTokens] = useState<ChunkOption>('0')
  const [urlOpen, setUrlOpen] = useState(false)
  const [urlsText, setUrlsText] = useState('')

  const [files, setFiles] = useState<File[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [fileError, setFileError] = useState('')
  const [result, setResult] = useState<PackResponse | null>(null)
  const [previewMode, setPreviewMode] = useState<PreviewMode>('full')
  const [chunkIndex, setChunkIndex] = useState(0)

  const [license, setLicense] = useState<LicenseStatus>({
    active: false,
    plan: 'trial',
    license_id: null,
    trial_max_items: 3,
    trial_daily_limit: 3,
    trial_used_today: 0,
    trial_remaining_today: 3,
  })
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [licenseInput, setLicenseInput] = useState('')
  const [licenseError, setLicenseError] = useState('')
  const [licenseShake, setLicenseShake] = useState(false)
  const [licenseLoading, setLicenseLoading] = useState(false)

  const [rules, setRules] = useState<RedactRule[]>([])
  const [newTerm, setNewTerm] = useState('')
  const [newRepl, setNewRepl] = useState('[已脱敏_自定义]')
  const [newRegex, setNewRegex] = useState(false)
  const [savingRules, setSavingRules] = useState(false)

  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 2600)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('cp_theme', theme)
    } catch {
      // ignore storage errors
    }
  }, [theme])

  useEffect(() => {
    let alive = true
    ;(async () => {
      const base = await resolveApiBase((m) => alive && setEngineMeta(m))
      if (!alive) return
      setApiBase(base)
      try {
        const [licRes, rulesRes] = await Promise.all([
          fetch(`${base}/api/license`),
          fetch(`${base}/api/redact/rules`),
        ])
        if (alive && licRes.ok) setLicense(await licRes.json())
        if (alive && rulesRes.ok) {
          const d = await rulesRes.json()
          setRules(Array.isArray(d.rules) ? d.rules : [])
        }
      } catch {
        // ignore startup fetch error
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const urlList = useMemo(
    () =>
      urlsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    [urlsText],
  )
  const totalCount = files.length + urlList.length
  const dailyLimit = license.trial_daily_limit ?? license.trial_max_items ?? 3
  const remainingToday = license.trial_remaining_today ?? dailyLimit
  const overTrialLimit = !license.active && totalCount > remainingToday

  const itemResultMap = useMemo(() => {
    const map = new Map<string, PackResponse['items'][number]>()
    if (result?.items) {
      for (const it of result.items) {
        if (it.kind === 'file') map.set(it.source, it)
      }
    }
    return map
  }, [result])

  const addFiles = useCallback((list: FileList | File[] | null) => {
    const incoming = list ? Array.from(list) : []
    if (incoming.length === 0) return
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}::${f.size}::${f.lastModified}`))
      const next = [...prev]
      for (const f of incoming) {
        const sig = `${f.name}::${f.size}::${f.lastModified}`
        if (!seen.has(sig)) {
          seen.add(sig)
          next.push(f)
        }
      }
      return next
    })
  }, [])

  const openFilePicker = useCallback(async () => {
    setFileError('')
    if (isTauriEnv()) {
      const picked = await pickLocalFiles()
      if (picked) {
        if (picked.errors.length > 0) setFileError(picked.errors.join('；'))
        if (picked.files.length > 0) addFiles(picked.files)
        return
      }
    }
    fileInputRef.current?.click()
  }, [addFiles])

  useEffect(() => {
    const preventWindowDrag = (e: DragEvent) => {
      e.preventDefault()
    }
    window.addEventListener('dragover', preventWindowDrag)
    window.addEventListener('drop', preventWindowDrag)
    let disposed = false
    let unlisten: (() => void) | null = null
    if (isTauriEnv()) {
      subscribeTauriDragDrop({
        onEnter: () => setDragOver(true),
        onLeave: () => {
          dragDepthRef.current = 0
          setDragOver(false)
        },
        onDrop: (paths) => {
          dragDepthRef.current = 0
          setDragOver(false)
          if (!paths || paths.length === 0) return
          void loadLocalFilePaths(paths)
            .then(({ files: droppedFiles, errors }) => {
              if (disposed) return
              setFileError(errors.length > 0 ? errors.join('；') : '')
              if (droppedFiles.length > 0) addFiles(droppedFiles)
            })
            .catch((err) => {
              if (disposed) return
              setFileError(err instanceof Error ? err.message : String(err))
            })
        },
      })
        .then((fn) => {
          if (disposed) fn()
          else unlisten = fn
        })
        .catch((err) => {
          console.warn('[contextpack] drag-drop subscription failed', err)
        })
    }
    return () => {
      disposed = true
      window.removeEventListener('dragover', preventWindowDrag)
      window.removeEventListener('drop', preventWindowDrag)
      if (unlisten) unlisten()
    }
  }, [addFiles])

  const runPack = useCallback(async () => {
    if (files.length === 0 && urlList.length === 0) {
      showToast('请先添加至少一个文件或网页链接')
      throw new Error('EMPTY_QUEUE')
    }
    const fd = new FormData()
    for (const f of files) fd.append('files', f)
    fd.append('urls', urlList.join('\n'))
    fd.append('enable_pii', String(enablePii))
    fd.append('chunk_tokens', chunkTokens)

    const r = await fetch(`${apiBase}/api/pack`, { method: 'POST', body: fd })
    if (r.status === 402) {
      const err = await r.json().catch(() => ({}))
      setLicenseError(err.message || `免费体验版每天最多处理 ${dailyLimit} 份文件/网页，请激活早鸟卡密解锁无限批量。`)
      setLicenseOpen(true)
      try {
        const lr = await fetch(`${apiBase}/api/license`)
        if (lr.ok) setLicense(await lr.json())
      } catch {
        // ignore refresh failure
      }
      throw new Error('TRIAL_LIMIT')
    }
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      const msg = err.detail || err.message || `处理失败（HTTP ${r.status}）`
      showToast(msg)
      throw new Error(msg)
    }
    const data: PackResponse = await r.json()
    setResult(data)
    if (data.license) setLicense(data.license)
    setPreviewMode('full')
    setChunkIndex(0)
    showToast(`打包完成，共成功 ${data.summary.succeeded} 项`)
  }, [apiBase, chunkTokens, enablePii, files, showToast, urlList])

  const activeText = useMemo(() => {
    if (!result) return ''
    if (previewMode === 'chunks' && result.chunks.length > 0) {
      const idx = Math.max(0, Math.min(chunkIndex, result.chunks.length - 1))
      return result.chunks[idx] || ''
    }
    return result.llms_full_txt || ''
  }, [chunkIndex, previewMode, result])

  const displayPreviewText = useMemo(() => {
    const MAX = 36000
    if (activeText.length <= MAX) return activeText
    return `${activeText.slice(0, MAX)}\n\n…（预览已截断，完整内容请直接复制或导出）`
  }, [activeText])

  const handleCopy = async () => {
    if (!activeText) return
    try {
      await navigator.clipboard.writeText(activeText)
      showToast('已复制到剪贴板')
    } catch {
      const ta = document.createElement('textarea')
      ta.value = activeText
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
      showToast('已复制到剪贴板')
    }
  }

  const handleSaveTxt = async () => {
    if (!activeText) return
    const name =
      previewMode === 'chunks'
        ? `contextpack_chunk_${String(chunkIndex + 1).padStart(3, '0')}.md`
        : 'llms-full.txt'
    const saved = await saveExportBytes(name, new TextEncoder().encode(activeText), 'text/plain;charset=utf-8')
    if (saved) showToast(`已保存 ${saved}`)
  }

  const handleExportZip = async () => {
    if (!result) return
    try {
      const r = await fetch(`${apiBase}/api/export/zip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llms_full_txt: result.llms_full_txt || '',
          chunks: result.chunks || [],
          summary: result.summary || {},
          prefix: 'contextpack',
        }),
      })
      if (!r.ok) {
        showToast('导出 ZIP 失败')
        return
      }
      const bytes = new Uint8Array(await r.arrayBuffer())
      const saved = await saveExportBytes('contextpack-export.zip', bytes, 'application/zip')
      if (saved) showToast(`已导出 ${saved}`)
    } catch {
      showToast('导出 ZIP 失败')
    }
  }

  const triggerShake = () => {
    setLicenseShake(false)
    requestAnimationFrame(() => setLicenseShake(true))
  }

  const handleActivateLicense = async () => {
    const key = licenseInput.trim()
    if (!key) {
      setLicenseError('请粘贴 CP1- 开头的离线卡密。')
      triggerShake()
      return
    }
    setLicenseLoading(true)
    try {
      const r = await fetch(`${apiBase}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ license_key: key }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) {
        setLicenseError(data.detail || data.message || '卡密无效，请检查是否复制完整。')
        triggerShake()
        return
      }
      setLicense(data)
      setLicenseInput('')
      setLicenseError('')
      setLicenseOpen(false)
      showToast(`已激活 ${data.license_id || '早鸟正式版'}`)
    } catch {
      setLicenseError('无法连接本地引擎，请稍后重试。')
      triggerShake()
    } finally {
      setLicenseLoading(false)
    }
  }

  const handleDeactivateLicense = async () => {
    try {
      const r = await fetch(`${apiBase}/api/license`, { method: 'DELETE' })
      if (r.ok) {
        setLicense(await r.json())
        setLicenseOpen(false)
        showToast('已移除当前授权')
      }
    } catch {
      showToast('移除授权失败')
    }
  }

  const handleAddRule = () => {
    const term = newTerm.trim()
    if (!term) {
      showToast('请输入敏感词或正则表达式')
      return
    }
    setRules((prev) => [
      ...prev,
      {
        id: `rule_${Date.now().toString(36)}`,
        term,
        replacement: newRepl.trim() || '[已脱敏_自定义]',
        is_regex: newRegex,
        enabled: true,
      },
    ])
    setNewTerm('')
  }

  const handleSaveRules = async () => {
    setSavingRules(true)
    try {
      const r = await fetch(`${apiBase}/api/redact/rules`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) {
        showToast(data.detail || '保存失败，请检查正则表达式')
        return
      }
      if (Array.isArray(data.rules)) setRules(data.rules)
      showToast('脱敏词库已保存到本机')
    } catch {
      showToast('保存词库失败')
    } finally {
      setSavingRules(false)
    }
  }

  const piiEntries = useMemo(() => Object.entries(result?.summary.pii_redacted || {}), [result])
  const piiTotal = useMemo(() => piiEntries.reduce((s, [, v]) => s + Number(v || 0), 0), [piiEntries])

  const navOptions = useMemo(
    () =>
      [
        {
          value: 'workspace' as const,
          label: (
            <span className="inline-flex items-center gap-1.5">
              <span>工作台</span>
              <span className="font-mono text-[11px] opacity-60 tabular-nums">{totalCount}</span>
            </span>
          ),
          icon: <FileText className="size-3.5" />,
        },
        {
          value: 'rules' as const,
          label: (
            <span className="inline-flex items-center gap-1.5">
              <span>词库</span>
              <span className="font-mono text-[11px] opacity-60 tabular-nums">{rules.length}</span>
            </span>
          ),
          icon: <ShieldCheck className="size-3.5" />,
        },
      ] as const,
    [rules.length, totalCount],
  )

  const chunkOptions = useMemo(
    () =>
      [
        { value: '0' as const, label: '整份' },
        { value: '4000' as const, label: '4K' },
        { value: '8000' as const, label: '8K' },
        { value: '16000' as const, label: '16K' },
        { value: '32000' as const, label: '32K' },
      ] as const,
    [],
  )

  const previewTabOptions = useMemo(
    () =>
      [
        { value: 'full' as const, label: '全文' },
        { value: 'chunks' as const, label: '分片' },
      ] as const,
    [],
  )

  return (
    <GlassSurfaceProvider surface="hybrid">
      <GlassStyles />
      <div className="min-h-screen lg:h-screen w-full flex flex-col lg:flex-row gap-2.5 p-2.5 bg-[#ececef] dark:bg-[#0c0c0e] text-[#141416] dark:text-[#f2f2f5] lg:overflow-hidden">
        {/* 移动端顶部栏 */}
        <header className="flex lg:hidden items-center justify-between px-3 py-2 rounded-full bg-white/80 dark:bg-[#1a1a1e]/85 border border-black/8 dark:border-white/10 backdrop-blur-xl sticky top-2.5 z-30">
          <div className="flex items-center gap-2.5">
            <span className="size-8 rounded-[10px] inline-flex items-center justify-center bg-black/[0.04] dark:bg-white/[0.08] border border-black/8 dark:border-white/10">
              <Layers className="size-4" />
            </span>
            <span className="font-semibold text-sm tracking-tight">ContextPack</span>
          </div>
          <div className="flex items-center gap-2">
            <GlassButton
              size="sm"
              onClick={() => {
                setLicenseError('')
                setLicenseOpen(true)
              }}
            >
              <span
                className={`size-2 rounded-full ${license.active ? 'bg-emerald-500' : 'bg-amber-500'}`}
              />
              <span>{license.active ? '早鸟版' : `免费 · 剩 ${remainingToday}/${dailyLimit}`}</span>
            </GlassButton>
            <GlassButton
              size="sm"
              className="!px-2.5"
              aria-label="切换主题"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </GlassButton>
          </div>
        </header>

        {/* 左栏：桌面侧边栏 */}
        <aside className="w-full lg:w-[272px] shrink-0 flex flex-col gap-3.5 p-3.5 rounded-[20px] bg-[#f7f7f9] dark:bg-[#151518] border border-black/[0.08] dark:border-white/[0.08]">
          <div className="hidden lg:flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="size-8 rounded-[10px] inline-flex items-center justify-center bg-white dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/[0.1] shadow-xs shrink-0">
                <Layers className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold tracking-tight leading-tight">ContextPack</div>
                <div className="text-[11px] text-[#7c7c85] truncate">{engineMeta}</div>
              </div>
            </div>
            <GlassButton
              size="sm"
              className="!px-2.5"
              aria-label="切换亮暗主题"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </GlassButton>
          </div>

          {/* 官方 WebGL2 GlassTabs：Travel 放大镜滑动透镜导航 */}
          <GlassTabs
            aria-label="功能切换"
            size="md"
            options={navOptions}
            value={view}
            onValueChange={(v) => setView(v as ViewMode)}
            className="w-full"
          />

          {/* 参数配置区 */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden flex flex-col divide-y divide-black/[0.07] dark:divide-white/[0.07]">
            <div className="py-3 first:pt-1 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[13px] font-medium">中文隐私脱敏</div>
                <div className="text-[12px] text-[#7c7c85] leading-snug">
                  6 类内置规则与自定义词库
                </div>
              </div>
              {/* 官方真实 WebGL 膨胀液态玻璃开关 */}
              <Switch
                checked={enablePii}
                onChange={setEnablePii}
                label=""
                theme={theme}
                size="sm"
                color="#007AFF"
              />
            </div>

            <div className="py-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium">Token 分片</span>
                <span className="font-mono text-[11px] text-[#7c7c85] tabular-nums">
                  {chunkTokens === '0' ? '整份合并' : `${Number(chunkTokens) / 1000}K / 块`}
                </span>
              </div>
              {/* 官方 WebGL2 GlassTabs 5 档分片 */}
              <GlassTabs
                aria-label="Token 分片大小"
                size="sm"
                options={chunkOptions}
                value={chunkTokens}
                onValueChange={(v) => setChunkTokens(v as ChunkOption)}
                className="w-full"
              />
            </div>

            <div className="py-3 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => setUrlOpen((v) => !v)}
                className="w-full flex items-center justify-between px-3 h-9 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-[13px] font-medium transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Link2 className="size-3.5 opacity-70" />
                  <span>附加网页抓取</span>
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#7c7c85] tabular-nums">
                  <span>{urlList.length}</span>
                  <ChevronDown
                    className={`size-3.5 transition-transform duration-200 ${urlOpen ? 'rotate-180' : ''}`}
                  />
                </span>
              </button>
              {urlOpen && (
                <div className="flex flex-col gap-1.5">
                  <textarea
                    value={urlsText}
                    onChange={(e) => setUrlsText(e.target.value)}
                    rows={4}
                    placeholder="每行粘贴一个 https:// 链接"
                    className="w-full rounded-xl px-3 py-2 text-xs font-mono bg-white/80 dark:bg-white/[0.06] border border-black/10 dark:border-white/10 focus:outline-none focus:border-[#007AFF] resize-y"
                  />
                  <p className="text-[11px] text-[#7c7c85] leading-relaxed">
                    仅填写网页时本机直连抓取，本地文件全程离线处理。
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* 侧栏底部授权入口 */}
          <div className="hidden lg:block pt-2.5 border-t border-black/[0.07] dark:border-white/[0.07]">
            <button
              type="button"
              onClick={() => {
                setLicenseError('')
                setLicenseOpen(true)
              }}
              className="w-full text-left p-3 rounded-2xl bg-white/80 dark:bg-white/[0.06] hover:bg-white dark:hover:bg-white/[0.1] border border-black/[0.08] dark:border-white/[0.08] transition-colors flex flex-col gap-1"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`size-2 rounded-full shrink-0 ${license.active ? 'bg-emerald-500' : 'bg-amber-500'}`}
                />
                <span className="text-[13px] font-semibold">
                  {license.active ? (license.plan === 'pro' ? 'Pro 专业版' : '早鸟正式版') : '免费试用版'}
                </span>
                <span className="ml-auto text-xs font-medium text-[#007AFF] font-mono">
                  {license.active ? license.license_id || '已解锁' : '输入卡密'}
                </span>
              </div>
              <div className="text-[11px] text-[#7c7c85]">
                {license.active
                  ? '永久买断 · 离线验证有效 · 无限批量'
                  : `每天免费 ${dailyLimit} 份 · 今日剩余 ${remainingToday} 份`}
              </div>
            </button>
          </div>
        </aside>

        {/* 右侧主区域 */}
        {view === 'workspace' ? (
          <main className="flex-1 min-w-0 flex flex-col lg:flex-row gap-2.5 pb-20 lg:pb-0">
            {/* 中栏：文件队列 */}
            <section
              onDragEnter={(e) => {
                e.preventDefault()
                dragDepthRef.current += 1
                setDragOver(true)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={(e) => {
                e.preventDefault()
                dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
                if (dragDepthRef.current === 0) setDragOver(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                dragDepthRef.current = 0
                setDragOver(false)
                const dropped = Array.from(e.dataTransfer.files ?? [])
                if (dropped.length > 0) addFiles(dropped)
              }}
              className={`w-full lg:w-[344px] shrink-0 flex flex-col rounded-[20px] bg-white/90 dark:bg-[#17171b] border transition-colors ${
                dragOver
                  ? 'border-[#007AFF] ring-2 ring-[#007AFF]/20'
                  : 'border-black/[0.08] dark:border-white/[0.08]'
              }`}
            >
              <header className="h-[54px] px-4 flex items-center justify-between gap-2 border-b border-black/[0.07] dark:border-white/[0.07] shrink-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold">文件队列</h2>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono tabular-nums bg-black/[0.05] dark:bg-white/[0.08] text-[#525258] dark:text-[#a0a0a8]">
                    {totalCount} 项
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.docx,.doc,.xlsx,.xls,.pptx,.ppt,.md,.markdown,.txt,.csv,.html,.htm,.epub,.json,.xml,.log"
                    className="sr-only"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? [])
                      e.target.value = ''
                      if (picked.length > 0) addFiles(picked)
                    }}
                  />
                  <GlassButton
                    size="sm"
                    icon={<Plus className="size-3.5" />}
                    iconPosition="start"
                    onClick={() => void openFilePicker()}
                  >
                    添加文件
                  </GlassButton>
                  {files.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setFiles([])
                        setResult(null)
                      }}
                      className="h-8 px-2.5 rounded-full text-xs text-[#7c7c85] hover:text-[#141416] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                    >
                      清空
                    </button>
                  )}
                </div>
              </header>

              {fileError && (
                <div
                  role="alert"
                  className="mx-3 mt-2.5 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 flex items-start justify-between gap-2 text-xs text-red-600 dark:text-red-400"
                >
                  <span className="break-all">{fileError}</span>
                  <button
                    type="button"
                    aria-label="关闭错误提示"
                    onClick={() => setFileError('')}
                    className="shrink-0 opacity-70 hover:opacity-100"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )}

              {overTrialLimit && (
                <div className="mx-3 mt-2.5 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <span>
                    {remainingToday <= 0
                      ? `今日免费额度（${dailyLimit} 份）已用完`
                      : `已选 ${totalCount} 项，今日免费仅剩 ${remainingToday} 份`}
                  </span>
                  <GlassButton
                    size="sm"
                    className="!h-6 !px-2.5 !text-[11px]"
                    onClick={() => {
                      setLicenseError('')
                      setLicenseOpen(true)
                    }}
                  >
                    激活
                  </GlassButton>
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-2.5 flex flex-col min-h-[200px]">
                {files.length === 0 ? (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => void openFilePicker()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        void openFilePicker()
                      }
                    }}
                    className="flex-1 flex flex-col items-center justify-center text-center gap-2.5 p-6 cursor-pointer rounded-2xl hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                  >
                    <span className="size-12 rounded-full inline-flex items-center justify-center bg-black/[0.04] dark:bg-white/[0.07] border border-black/[0.07] dark:border-white/[0.09] text-[#525258] dark:text-[#a0a0a8]">
                      <Upload className="size-5" />
                    </span>
                    <div className="text-sm font-semibold">拖入文档，或点击添加</div>
                    <div className="font-mono text-[11px] text-[#7c7c85] whitespace-nowrap">
                      PDF / DOCX / XLSX / PPTX / MD / TXT / HTML
                    </div>
                  </div>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {files.map((f, idx) => {
                      const res = itemResultMap.get(f.name)
                      const isOk = res?.status === 'ok'
                      const isErr = res?.status === 'error'
                      let meta = formatBytes(f.size)
                      if (isOk && res) {
                        const pct =
                          res.raw_bytes > 0 && res.clean_bytes < res.raw_bytes
                            ? ` · -${(((res.raw_bytes - res.clean_bytes) / res.raw_bytes) * 100).toFixed(0)}%`
                            : ''
                        const pii = Object.values(res.pii_hits || {}).reduce((a, b) => a + b, 0)
                        meta = `${formatBytes(res.raw_bytes)} → ${formatBytes(res.clean_bytes)}${pct} · ${res.tokens} tok${pii > 0 ? ` · 脱敏 ${pii}` : ''}`
                      } else if (isErr && res) {
                        meta = res.error || '处理失败'
                      }
                      return (
                        <li
                          key={`${f.name}-${f.size}-${idx}`}
                          className="group flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.06]"
                        >
                          <span
                            className={`w-10 h-6.5 rounded-md shrink-0 inline-flex items-center justify-center font-mono text-[10px] font-semibold ${
                              isOk
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : isErr
                                  ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                                  : 'bg-black/[0.05] dark:bg-white/[0.08] text-[#525258] dark:text-[#a0a0a8]'
                            }`}
                          >
                            {getExt(f.name)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium truncate" title={f.name}>
                              {f.name}
                            </div>
                            <div
                              className={`text-[11px] truncate tabular-nums ${
                                isErr ? 'text-red-600 dark:text-red-400' : 'font-mono text-[#7c7c85]'
                              }`}
                            >
                              {meta}
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label="移除文件"
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className="size-6 rounded-full inline-flex items-center justify-center text-[#7c7c85] opacity-60 group-hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] hover:text-red-600 transition-colors"
                          >
                            <X className="size-3.5" />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </section>

            {/* 右栏：带 40px 折射微网格的实时检查器 + 悬浮 WebGL2 液态玻璃操作岛 */}
            <section className="relative flex-1 min-w-0 flex flex-col rounded-[20px] bg-[#f5f5f7] dark:bg-[#121215] border border-black/[0.08] dark:border-white/[0.08] overflow-hidden min-h-[380px]">
              {/* 40px 径向微网格：在真实 WebGL2 液态玻璃控件下方提供清晰光学折射基准 */}
              <div className="pointer-events-none absolute inset-x-0 top-[54px] bottom-0 lg-refract-grid" />

              <header className="relative z-10 min-h-[54px] px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 border-b border-black/[0.07] dark:border-white/[0.07] bg-white/70 dark:bg-[#17171b]/75 backdrop-blur-xl">
                {!result ? (
                  <span className="text-sm font-semibold">输出预览</span>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[#7c7c85]">瘦身率</span>
                      <span className="font-mono font-semibold text-sm text-[#007AFF] tabular-nums">
                        {Number(result.summary.size_reduction_pct || 0).toFixed(1)}%
                      </span>
                      <span className="font-mono text-[11px] text-[#7c7c85] tabular-nums">
                        {formatBytes(result.summary.raw_bytes)} → {formatBytes(result.summary.clean_bytes)}
                      </span>
                    </div>
                    <span className="h-3.5 w-px bg-black/10 dark:bg-white/10" />
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[#7c7c85]">Token</span>
                      <span className="font-mono font-semibold text-sm tabular-nums">
                        {Number(result.summary.total_tokens || 0).toLocaleString('en-US')}
                      </span>
                      <span className="font-mono text-[11px] text-[#7c7c85] tabular-nums">
                        {result.summary.chunk_count || 1} 块
                      </span>
                    </div>
                    <span className="h-3.5 w-px bg-black/10 dark:bg-white/10" />
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[#7c7c85]">成功/跳过</span>
                      <span className="font-mono font-semibold text-sm tabular-nums">
                        {result.summary.succeeded} / {result.summary.failed}
                      </span>
                    </div>
                    <span className="h-3.5 w-px bg-black/10 dark:bg-white/10" />
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[#7c7c85]">脱敏</span>
                      <span className="font-mono font-semibold text-sm text-amber-700 dark:text-amber-300 tabular-nums">
                        {piiTotal}
                      </span>
                    </div>
                  </div>
                )}

                {result && (
                  <div className="flex items-center gap-2">
                    <GlassTabs
                      aria-label="预览模式"
                      size="sm"
                      options={previewTabOptions}
                      value={previewMode}
                      onValueChange={(v) => setPreviewMode(v as PreviewMode)}
                    />
                    {previewMode === 'chunks' && result.chunks.length > 0 && (
                      <div className="inline-flex items-center gap-1">
                        <GlassButton
                          size="sm"
                          className="!px-2"
                          aria-label="上一分片"
                          onClick={() => setChunkIndex((i) => Math.max(0, i - 1))}
                        >
                          <ChevronLeft className="size-3.5" />
                        </GlassButton>
                        <span className="font-mono text-xs tabular-nums px-1 text-[#525258] dark:text-[#a0a0a8]">
                          {chunkIndex + 1} / {result.chunks.length}
                        </span>
                        <GlassButton
                          size="sm"
                          className="!px-2"
                          aria-label="下一分片"
                          onClick={() => setChunkIndex((i) => Math.min(result.chunks.length - 1, i + 1))}
                        >
                          <ChevronRight className="size-3.5" />
                        </GlassButton>
                      </div>
                    )}
                  </div>
                )}
              </header>

              {result && piiEntries.length > 0 && (
                <div className="relative z-10 px-4 py-2 flex flex-wrap items-center gap-1.5 border-b border-black/[0.06] dark:border-white/[0.06] bg-white/40 dark:bg-white/[0.02]">
                  {piiEntries.map(([k, v]) => (
                    <span
                      key={k}
                      className="px-2.5 py-0.5 rounded-full font-mono text-[11px] tabular-nums bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/20"
                    >
                      {PII_LABELS[k] || k.replace(/^custom:/, '自定义:')} {v}
                    </span>
                  ))}
                </div>
              )}

              {/* 全高滚动预览正文 */}
              <div className="relative z-10 flex-1 overflow-y-auto px-6 py-5 pb-28">
                {!result ? (
                  <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center gap-2.5">
                    <span className="size-12 rounded-full inline-flex items-center justify-center bg-white/80 dark:bg-white/[0.07] border border-black/[0.08] dark:border-white/[0.1] text-[#525258] dark:text-[#a0a0a8]">
                      <FileText className="size-5" />
                    </span>
                    <div className="text-sm font-semibold">等待本地清洗</div>
                    <div className="text-xs text-[#7c7c85] max-w-[320px] leading-relaxed">
                      在左侧队列添加文件后，点击底部液态玻璃按钮开始打包。
                    </div>
                  </div>
                ) : (
                  <div className="max-w-[840px]">
                    <div className="font-mono text-[11px] text-[#7c7c85] tabular-nums mb-3">
                      {previewMode === 'chunks'
                        ? `分片 ${chunkIndex + 1}/${result.chunks.length} · ${activeText.length.toLocaleString('en-US')} 字符`
                        : `完整 llms-full.txt · ${activeText.length.toLocaleString('en-US')} 字符 · ${activeText.split('\n').length.toLocaleString('en-US')} 行`}
                    </div>
                    <pre className="m-0 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap break-words">
                      {renderHighlightedPreview(displayPreviewText)}
                    </pre>
                  </div>
                )}
              </div>

              {/* 底部居中悬浮真实 WebGL2 液态玻璃操作区（ActionButton + ButtonGroup） */}
              <div className="fixed lg:absolute inset-x-0 bottom-4 lg:bottom-5 z-20 flex items-center justify-center gap-2.5 px-4 pointer-events-none">
                <div className="pointer-events-auto flex items-center gap-2.5 flex-wrap justify-center">
                  {/* 官方 GlassActionButton：点击时图标液滴融入本体，状态平滑过渡 */}
                  <GlassActionButton
                    material="tinted"
                    size="md"
                    className="bg-[#007AFF] text-white"
                    icon={<Play className="size-3.5 fill-current" />}
                    pendingLabel="本地清洗中"
                    successLabel="打包完成"
                    errorLabel="请重试"
                    resetAfter={1800}
                    onAction={runPack}
                  >
                    {totalCount > 0 ? `开始清洗打包 (${totalCount})` : '开始清洗打包'}
                  </GlassActionButton>

                  {/* 官方 GlassButtonGroup：复制 / 存为 .txt / 导出 ZIP 共享同一块 WebGL2 液态玻璃 */}
                  {result && (
                    <GlassButtonGroup size="md">
                      <GlassButtonGroupItem onClick={handleCopy}>
                        <Copy className="size-3.5" />
                        <span>复制</span>
                      </GlassButtonGroupItem>
                      <GlassButtonGroupSeparator />
                      <GlassButtonGroupItem onClick={handleSaveTxt}>
                        <Download className="size-3.5" />
                        <span>存为 .txt</span>
                      </GlassButtonGroupItem>
                      <GlassButtonGroupSeparator />
                      <GlassButtonGroupItem onClick={handleExportZip}>
                        <Archive className="size-3.5" />
                        <span>导出 ZIP</span>
                      </GlassButtonGroupItem>
                    </GlassButtonGroup>
                  )}
                </div>
              </div>
            </section>
          </main>
        ) : (
          /* 自定义脱敏词库视图 */
          <main className="flex-1 min-w-0 flex flex-col rounded-[20px] bg-white/90 dark:bg-[#17171b] border border-black/[0.08] dark:border-white/[0.08] overflow-hidden">
            <header className="h-[54px] px-4 flex items-center justify-between gap-2 border-b border-black/[0.07] dark:border-white/[0.07]">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">自定义脱敏词库</h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono tabular-nums bg-black/[0.05] dark:bg-white/[0.08] text-[#525258] dark:text-[#a0a0a8]">
                  {rules.length} 条
                </span>
              </div>
              <GlassButton
                material="tinted"
                size="sm"
                className="bg-[#007AFF] text-white"
                disabled={savingRules}
                onClick={handleSaveRules}
              >
                {savingRules ? '保存中' : '保存词库'}
              </GlassButton>
            </header>

            <div className="p-3.5 flex flex-wrap items-center gap-2.5 border-b border-black/[0.07] dark:border-white/[0.07]">
              <div className="flex-1 min-w-[200px]">
                <GlassInput
                  size="sm"
                  clearable
                  value={newTerm}
                  onChange={(e) => setNewTerm(e.target.value)}
                  placeholder="输入敏感词或正则，例如 华辰智造"
                />
              </div>
              <div className="flex-1 min-w-[160px]">
                <GlassInput
                  size="sm"
                  value={newRepl}
                  onChange={(e) => setNewRepl(e.target.value)}
                  placeholder="替换为"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 h-8 rounded-full bg-black/[0.04] dark:bg-white/[0.07] text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newRegex}
                  onChange={(e) => setNewRegex(e.target.checked)}
                  className="accent-[#007AFF]"
                />
                <span>正则</span>
              </label>
              <GlassButton size="sm" icon={<Plus className="size-3.5" />} iconPosition="start" onClick={handleAddRule}>
                添加规则
              </GlassButton>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5">
              {rules.length === 0 ? (
                <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center gap-2">
                  <div className="text-sm font-semibold">暂无自定义规则</div>
                  <div className="text-xs text-[#7c7c85] max-w-[320px]">
                    添加客户名称、项目代号或内部编号后，清洗时将优先于内置规则脱敏。
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {rules.map((rule, idx) => (
                    <div
                      key={rule.id || idx}
                      className="flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.06]"
                    >
                      <Switch
                        checked={rule.enabled !== false}
                        onChange={(v) =>
                          setRules((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, enabled: v } : item)),
                          )
                        }
                        label=""
                        theme={theme}
                        size="sm"
                        color="#007AFF"
                      />
                      <span className="font-mono text-[13px] font-medium min-w-[120px] break-all">
                        {rule.term}
                      </span>
                      <span className="font-mono text-xs text-[#7c7c85]">→</span>
                      <span className="px-2.5 py-0.5 rounded-full font-mono text-xs bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/20">
                        {rule.replacement || '[已脱敏_自定义]'}
                      </span>
                      {rule.is_regex && (
                        <span className="px-2 py-0.5 rounded-full font-mono text-[10px] bg-black/[0.06] dark:bg-white/[0.1] text-[#525258] dark:text-[#a0a0a8]">
                          正则
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="删除规则"
                        onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                        className="ml-auto size-7 rounded-full inline-flex items-center justify-center text-[#7c7c85] hover:text-red-600 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </main>
        )}
      </div>

      {/* 官方 38px 同心圆角 WebGL2 磨砂液态玻璃弹窗（原版 liquidglass.onemorethink.dev GlassDialog） */}
      <GlassDialog open={licenseOpen} onOpenChange={setLicenseOpen}>
        <GlassDialogContent>
          <GlassDialogTitle>{license.active ? '授权信息' : '激活早鸟正式版'}</GlassDialogTitle>
          <GlassDialogDescription>
            {license.active
              ? '本机已完成 Ed25519 本地离线签名校验，无需联网即可持续使用全部能力。'
              : `输入离线卡密立即解除每日 ${dailyLimit} 份限制，解锁无限批量清洗与纯净导出。`}
          </GlassDialogDescription>

          {!license.active ? (
            <div className="mt-4 flex flex-col gap-2">
              <GlassInput
                size="md"
                clearable
                shake={licenseShake}
                start={<KeyRound className="size-4 opacity-60" />}
                value={licenseInput}
                onChange={(e) => {
                  setLicenseInput(e.target.value)
                  setLicenseError('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleActivateLicense()
                }}
                placeholder="粘贴 CP1-... 离线卡密"
                inputClassName="font-mono text-xs"
              />
              {licenseError && (
                <p className="text-xs text-red-600 dark:text-red-400 px-2">{licenseError}</p>
              )}
            </div>
          ) : (
            <div className="mt-4 p-3.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex flex-col gap-2.5 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-[#7c7c85]">授权编号</span>
                <span className="font-mono font-medium tabular-nums">{license.license_id || '已激活'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#7c7c85]">授权版本</span>
                <span className="font-medium">
                  {license.plan === 'pro' ? 'Pro 专业买断版' : '早鸟买断版'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#7c7c85]">验证方式</span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  Ed25519 本地离线有效
                </span>
              </div>
            </div>
          )}

          <GlassDialogFooter>
            {!license.active ? (
              <>
                <GlassDialogClose variant="quiet">稍后再说</GlassDialogClose>
                <GlassDialogClose
                  variant="solid"
                  disabled={licenseLoading}
                  onClick={(e) => {
                    e.preventDefault()
                    handleActivateLicense()
                  }}
                >
                  {licenseLoading ? '验证中' : '立即激活'}
                </GlassDialogClose>
              </>
            ) : (
              <>
                <GlassDialogClose
                  variant="destructive"
                  onClick={(e) => {
                    e.preventDefault()
                    handleDeactivateLicense()
                  }}
                >
                  移除授权
                </GlassDialogClose>
                <GlassDialogClose variant="quiet">完成</GlassDialogClose>
              </>
            )}
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      {/* 极简底部悬浮 Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-5 bottom-20 lg:bottom-5 z-50 px-4 py-2 rounded-full text-[13px] font-medium bg-white/85 dark:bg-[#1e1e22]/90 border border-black/10 dark:border-white/12 shadow-lg backdrop-blur-xl"
        >
          {toast}
        </div>
      )}
    </GlassSurfaceProvider>
  )
}

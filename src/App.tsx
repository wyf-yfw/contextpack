import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Check,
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
  APP_DOWNLOAD_URL,
  APP_VERSION,
  checkAppUpdate,
  exportOriginalFile,
  formatBytes,
  getExt,
  isTauriEnv,
  loadLocalFilePaths,
  pickLocalFiles,
  resolveApiBase,
  saveExportBytes,
  subscribeTauriDragDrop,
  supportsOriginalExport,
  type LicenseStatus,
  type PackItemResult,
  type PackResponse,
  type RedactRule,
  type UpdateCheckResult,
} from '@/api'
import {
  clearWorkspace,
  deleteQueueFile,
  loadWorkspace,
  putQueueFile,
  putQueueFiles,
  saveLastResult,
  savePrefs,
  type StoredQueueFile,
} from '@/workspaceStore'

type ViewMode = 'workspace' | 'rules'
type ChunkOption = '0' | '4000' | '8000' | '16000' | '32000'
type PreviewMode = 'full' | 'files' | 'chunks'

interface QueueItem {
  id: string
  file: File
  selected: boolean
  addedAt: number
  cleaned?: PackItemResult
}

function fileToStoredQueueFile(item: QueueItem): StoredQueueFile {
  return {
    id: item.id,
    name: item.file.name,
    size: item.file.size,
    type: item.file.type,
    lastModified: item.file.lastModified,
    blob: item.file,
    selected: item.selected,
    addedAt: item.addedAt,
    ...(item.cleaned ? { cleaned: item.cleaned } : {}),
  }
}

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

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
}

async function exportTextFile(fileName: string, content: string): Promise<string | null> {
  return saveExportBytes(
    fileName,
    new TextEncoder().encode(content),
    'text/markdown;charset=utf-8',
  )
}

function truncatePreview(text: string): string {
  const MAX = 36000
  if (text.length <= MAX) return text
  return `${text.slice(0, MAX)}\n\n…（预览已截断，完整内容请直接复制或导出）`
}

function displayItemName(source: string): string {
  return String(source || '').split(/[\\/]/).filter(Boolean).pop() || String(source || 'unknown')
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

  const [queue, setQueue] = useState<QueueItem[]>([])
  const [activeFileId, setActiveFileId] = useState<string | null>(null)
  const [activeUrlSource, setActiveUrlSource] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [fileError, setFileError] = useState('')
  const [exportingOriginal, setExportingOriginal] = useState(false)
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

  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  const [rules, setRules] = useState<RedactRule[]>([])
  const [newTerm, setNewTerm] = useState('')
  const [newRepl, setNewRepl] = useState('[已脱敏_自定义]')
  const [newRegex, setNewRegex] = useState(false)
  const [savingRules, setSavingRules] = useState(false)

  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewScrollRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const queueRef = useRef<QueueItem[]>([])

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

  useEffect(() => {
    let alive = true
    const timer = window.setTimeout(() => {
      void checkAppUpdate().then((info) => {
        if (alive && info) setUpdateInfo(info)
      })
    }, 2000)
    return () => {
      alive = false
      window.clearTimeout(timer)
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
  const selectedCount = useMemo(() => queue.filter((item) => item.selected).length, [queue])
  const urlCount = urlList.length
  const packCount = selectedCount + urlCount
  const totalCount = queue.length + urlCount
  const dailyLimit = license.trial_daily_limit ?? license.trial_max_items ?? 3
  const remainingToday = license.trial_remaining_today ?? dailyLimit
  const overTrialLimit = !license.active && packCount > remainingToday
  const allSelected = queue.length > 0 && selectedCount === queue.length

  const urlItems = useMemo(
    () => (result?.items || []).filter((it) => it.kind === 'url'),
    [result],
  )
  const activeQueueItem = useMemo(
    () => queue.find((item) => item.id === activeFileId) || null,
    [queue, activeFileId],
  )
  const activeUrlItem = useMemo(
    () => (activeUrlSource ? urlItems.find((it) => it.source === activeUrlSource) || null : null),
    [urlItems, activeUrlSource],
  )
  const resolvedQueueItem = activeQueueItem || (!activeUrlItem ? queue[0] || null : null)
  const resolvedUrlItem = activeUrlItem || (!resolvedQueueItem ? urlItems[0] || null : null)
  const activeCleaned = resolvedQueueItem?.cleaned ?? null

  useEffect(() => {
    let alive = true
    void loadWorkspace()
      .then((ws) => {
        if (!alive) return
        const restored: QueueItem[] = []
        for (const record of ws.files) {
          if (!record || !record.id) continue
          try {
            const file = new File([record.blob], record.name, {
              type: record.type,
              lastModified: record.lastModified,
            })
            restored.push({
              id: record.id,
              file,
              selected: record.selected !== false,
              addedAt: typeof record.addedAt === 'number' ? record.addedAt : 0,
              cleaned: record.cleaned,
            })
          } catch {
            // skip malformed cache record
          }
        }
        restored.sort((a, b) => a.addedAt - b.addedAt)
        const current = queueRef.current
        const existing = new Set(current.map((item) => item.id))
        const merged = [...restored.filter((item) => !existing.has(item.id)), ...current].sort(
          (a, b) => a.addedAt - b.addedAt,
        )
        if (merged.length > 0) {
          queueRef.current = merged
          setQueue(merged)
        }
        if (ws.lastResult) setResult(ws.lastResult)
        if (ws.prefs) {
          if (typeof ws.prefs.enablePii === 'boolean') setEnablePii(ws.prefs.enablePii)
          const restoredChunk = String(ws.prefs.chunkTokens ?? 0)
          if (['0', '4000', '8000', '16000', '32000'].includes(restoredChunk)) {
            setChunkTokens(restoredChunk as ChunkOption)
          }
          if (typeof ws.prefs.urls === 'string') setUrlsText(ws.prefs.urls)
          if (
            ws.prefs.previewMode === 'full' ||
            ws.prefs.previewMode === 'files' ||
            ws.prefs.previewMode === 'chunks'
          ) {
            setPreviewMode(ws.prefs.previewMode)
          }
          const restoredActive =
            ws.prefs.activeFileId && merged.some((item) => item.id === ws.prefs.activeFileId)
              ? ws.prefs.activeFileId
              : null
          setActiveFileId(restoredActive)
        }
        setHydrated(true)
      })
      .catch(() => {
        if (alive) setHydrated(true)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    const timer = window.setTimeout(() => {
      void savePrefs({
        enablePii,
        chunkTokens: Number(chunkTokens) || 0,
        urls: urlsText,
        previewMode,
        activeFileId,
      })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [hydrated, enablePii, chunkTokens, urlsText, previewMode, activeFileId])

  const addFiles = useCallback((list: FileList | File[] | null) => {
    const incoming = list ? Array.from(list) : []
    if (incoming.length === 0) return
    const prev = queueRef.current
    const seen = new Set(prev.map((item) => item.id))
    const next = [...prev]
    const added: QueueItem[] = []
    const base = Date.now()
    incoming.forEach((f, index) => {
      const id = `${f.name}::${f.size}::${f.lastModified}`
      if (seen.has(id)) return
      seen.add(id)
      const item: QueueItem = { id, file: f, selected: true, addedAt: base + index }
      next.push(item)
      added.push(item)
    })
    if (added.length === 0) return
    queueRef.current = next
    setQueue(next)
    void putQueueFiles(added.map(fileToStoredQueueFile))
  }, [])

  const setFileSelected = useCallback((id: string, selected: boolean) => {
    const prev = queueRef.current
    const target = prev.find((item) => item.id === id)
    if (!target || target.selected === selected) return
    const next = prev.map((item) => (item.id === id ? { ...item, selected } : item))
    queueRef.current = next
    setQueue(next)
    const updated = next.find((item) => item.id === id)
    if (updated) void putQueueFile(fileToStoredQueueFile(updated))
  }, [])

  const toggleSelectFile = useCallback(
    (id: string) => {
      const target = queueRef.current.find((item) => item.id === id)
      if (!target) return
      setFileSelected(id, !target.selected)
    },
    [setFileSelected],
  )

  const toggleSelectAll = useCallback(() => {
    const prev = queueRef.current
    if (prev.length === 0) return
    const nextSelected = !prev.every((item) => item.selected)
    const next = prev.map((item) =>
      item.selected === nextSelected ? item : { ...item, selected: nextSelected },
    )
    queueRef.current = next
    setQueue(next)
    void putQueueFiles(next.map(fileToStoredQueueFile))
  }, [])

  const removeQueueItem = useCallback((id: string) => {
    const prev = queueRef.current
    const index = prev.findIndex((item) => item.id === id)
    if (index < 0) return
    const next = prev.filter((item) => item.id !== id)
    queueRef.current = next
    setQueue(next)
    void deleteQueueFile(id)
    setActiveFileId((prevActive) => {
      if (prevActive !== id) return prevActive
      if (next.length === 0) return null
      return next[Math.min(index, next.length - 1)]?.id ?? next[0].id
    })
  }, [])

  const handleClearQueue = useCallback(() => {
    queueRef.current = []
    setQueue([])
    setResult(null)
    setActiveFileId(null)
    setActiveUrlSource(null)
    void clearWorkspace()
  }, [])

  const handleOpenFileCard = useCallback((item: QueueItem) => {
    setActiveFileId(item.id)
    setActiveUrlSource(null)
    setPreviewMode('files')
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
    const selectedItems = queueRef.current.filter((item) => item.selected)
    if (selectedItems.length === 0 && urlList.length === 0) {
      showToast('请先勾选至少一个文件或填写网页链接')
      throw new Error('EMPTY_QUEUE')
    }
    const targetIds = new Set(selectedItems.map((item) => item.id))
    const fd = new FormData()
    for (const item of selectedItems) fd.append('files', item.file)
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
    void saveLastResult(data)

    const bySource = new Map<string, PackItemResult>()
    for (const it of data.items || []) {
      if (it.kind === 'file' && !bySource.has(it.source)) bySource.set(it.source, it)
    }
    const currentQueue = queueRef.current
    const touched: QueueItem[] = []
    const nextQueue = currentQueue.map((item) => {
      if (!targetIds.has(item.id)) return item
      const match = bySource.get(item.file.name)
      if (!match) return item
      const updated: QueueItem = { ...item, cleaned: match }
      touched.push(updated)
      return updated
    })
    if (touched.length > 0) {
      queueRef.current = nextQueue
      setQueue(nextQueue)
      void putQueueFiles(touched.map(fileToStoredQueueFile))
    }

    if (data.license) setLicense(data.license)
    setPreviewMode((prev) => (prev === 'files' ? 'files' : 'full'))
    setChunkIndex(0)
    setActiveUrlSource(null)
    showToast(`打包完成，共成功 ${data.summary.succeeded} 项`)
  }, [apiBase, chunkTokens, enablePii, showToast, urlList])

  const activeText = useMemo(() => {
    if (!result) return ''
    if (previewMode === 'chunks' && result.chunks.length > 0) {
      const idx = Math.max(0, Math.min(chunkIndex, result.chunks.length - 1))
      return result.chunks[idx] || ''
    }
    return result.llms_full_txt || ''
  }, [chunkIndex, previewMode, result])

  const displayPreviewText = useMemo(() => truncatePreview(activeText), [activeText])

  useEffect(() => {
    if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0
  }, [previewMode, activeFileId, activeUrlSource, chunkIndex, result])

  const handleCopy = async () => {
    if (!activeText) return
    await copyTextToClipboard(activeText)
    showToast('已复制到剪贴板')
  }

  const handleCopyItem = async (item: PackItemResult | null | undefined) => {
    const text = item?.markdown || ''
    if (!text) return
    await copyTextToClipboard(text)
    showToast('已复制此文件')
  }

  const handleExportItem = async (item: PackItemResult | null | undefined) => {
    const text = item?.markdown || ''
    if (!text) return
    const base = displayItemName(item?.source || 'file')
    const stem = base.replace(/\.[^.]+$/, '') || 'file'
    const safeStem = stem.replace(/[\\/:*?"<>|]+/g, '_')
    const saved = await exportTextFile(`${safeStem}_clean.md`, text)
    if (saved) showToast(`已保存 ${saved}`)
  }

  const handleExportOriginal = async (file: File) => {
    if (exportingOriginal) return
    setFileError('')
    setExportingOriginal(true)
    try {
      const { blob, filename } = await exportOriginalFile(file, {
        enablePii,
        customRules: rules,
      })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const saved = await saveExportBytes(
        filename,
        bytes,
        blob.type || 'application/octet-stream',
      )
      if (saved) showToast(`已导出 ${saved}`)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : String(err))
    } finally {
      setExportingOriginal(false)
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

  const renderItemResultDetail = (
    item: PackItemResult,
    title: string,
    sourceFile?: File | null,
  ) => {
    const ok = item.status === 'ok'
    const originalExt = sourceFile ? supportsOriginalExport(sourceFile.name) : null
    const unsupportedHint =
      sourceFile && !originalExt
        ? `${getExt(sourceFile.name)} 暂导出为脱敏 .md`
        : ''
    const reduction =
      item.raw_bytes > 0 && item.clean_bytes < item.raw_bytes
        ? ` · 瘦身 ${(((item.raw_bytes - item.clean_bytes) / item.raw_bytes) * 100).toFixed(0)}%`
        : ''
    const piiPills = Object.entries(item.pii_hits || {}).filter(([, v]) => Number(v || 0) > 0)
    const canUse = ok && Boolean(item.markdown)
    return (
      <>
        <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] bg-white/75 dark:bg-white/[0.04] px-3.5 py-2.5 flex flex-wrap items-center gap-2.5">
          <div className="min-w-0 flex-1 flex flex-col gap-1">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`size-2 rounded-full shrink-0 ${ok ? 'bg-emerald-500' : 'bg-red-500'}`}
              />
              <span className="text-[13px] font-semibold truncate" title={title}>
                {title}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-mono text-[#7c7c85] tabular-nums">
                {formatBytes(item.raw_bytes)} → {formatBytes(item.clean_bytes)}
                {reduction} · {Number(item.tokens || 0).toLocaleString('en-US')} tok
              </span>
              {piiPills.map(([k, v]) => (
                <span
                  key={k}
                  className="px-2 py-0.5 rounded-full font-mono text-[10px] tabular-nums bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/20"
                >
                  {PII_LABELS[k] || k.replace(/^custom:/, '自定义:')} {v}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            <GlassButton size="sm" disabled={!canUse} onClick={() => void handleCopyItem(item)}>
              <Copy className="size-3.5" />
              <span>复制此文件</span>
            </GlassButton>
            <GlassButton size="sm" disabled={!canUse} onClick={() => void handleExportItem(item)}>
              <Download className="size-3.5" />
              <span>导出 .md</span>
            </GlassButton>
            {sourceFile && originalExt && (
              <GlassButton
                size="sm"
                material="tinted"
                className="!bg-[#007AFF]/12 !text-[#007AFF] border border-[#007AFF]/30 dark:!bg-[#0A84FF]/20 dark:!text-[#64B5FF]"
                disabled={exportingOriginal}
                onClick={() => void handleExportOriginal(sourceFile)}
              >
                <Download className="size-3.5" />
                <span>{exportingOriginal ? '导出中...' : `导出原格式 (${originalExt})`}</span>
              </GlassButton>
            )}
            {unsupportedHint && (
              <span className="text-[11px] text-[#8e8e93] dark:text-[#8e8e93] whitespace-nowrap">
                {unsupportedHint}
              </span>
            )}
          </div>
        </div>

        {item.status === 'error' ? (
          <div className="rounded-2xl border border-red-500/25 bg-red-500/[0.06] px-4 py-3">
            <div className="text-xs font-semibold text-red-600 dark:text-red-400 mb-1">
              该文件处理失败，未生成清洗正文
            </div>
            <div className="text-xs text-red-600/90 dark:text-red-400/90 break-all">
              {item.error || '未知错误'}
            </div>
          </div>
        ) : (
          <div>
            <div className="font-mono text-[11px] text-[#7c7c85] tabular-nums mb-2">
              {displayItemName(item.source)} · {Number(item.tokens || 0).toLocaleString('en-US')} Token ·{' '}
              {formatBytes(item.clean_bytes)}
            </div>
            <pre className="m-0 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap break-words">
              {renderHighlightedPreview(truncatePreview(item.markdown || ''))}
            </pre>
          </div>
        )}
      </>
    )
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

  const refreshUpdateInfo = async () => {
    setCheckingUpdate(true)
    try {
      const info = await checkAppUpdate()
      setUpdateInfo(info)
    } finally {
      setCheckingUpdate(false)
    }
  }

  const handleOpenUpdateDialog = () => {
    setUpdateOpen(true)
    if (!updateInfo?.has_update) void refreshUpdateInfo()
  }

  const handleOpenDownloadPage = () => {
    const url = updateInfo?.download_url || APP_DOWNLOAD_URL
    try {
      const link = document.createElement('a')
      link.href = url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch {
      // 由「复制下载页链接」兜底
    }
  }

  const handleCopyDownloadLink = async () => {
    const url = updateInfo?.download_url || APP_DOWNLOAD_URL
    await copyTextToClipboard(url)
    showToast('已复制下载页链接')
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
        { value: 'files' as const, label: '按文件' },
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
            <div className="mt-2 px-1 flex items-center justify-between gap-2">
              {updateInfo?.has_update ? (
                <button
                  type="button"
                  onClick={handleOpenUpdateDialog}
                  className="inline-flex items-center gap-1.5 h-7 pl-2.5 pr-3 rounded-full bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 text-[#007AFF] dark:text-[#64B5FF] border border-[#007AFF]/25 text-[11px] font-semibold transition-colors hover:bg-[#007AFF]/18 dark:hover:bg-[#0A84FF]/30"
                >
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex size-full rounded-full bg-[#007AFF] opacity-60 animate-ping" />
                    <span className="relative inline-flex size-2 rounded-full bg-[#007AFF]" />
                  </span>
                  <span>发现新版 v{updateInfo.latest_version}</span>
                </button>
              ) : (
                <>
                  <span className="font-mono text-[11px] text-[#8e8e93] tabular-nums">
                    v{APP_VERSION}
                  </span>
                  <button
                    type="button"
                    onClick={handleOpenUpdateDialog}
                    disabled={checkingUpdate}
                    className="text-[11px] font-medium text-[#7c7c85] hover:text-[#141416] dark:hover:text-[#f2f2f5] transition-colors disabled:opacity-50"
                  >
                    {checkingUpdate ? '检查中…' : '检查更新'}
                  </button>
                </>
              )}
            </div>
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
              <header className="min-h-[54px] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.07] dark:border-white/[0.07] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-sm font-semibold">文件队列</h2>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono tabular-nums bg-black/[0.05] dark:bg-white/[0.08] text-[#525258] dark:text-[#a0a0a8]">
                    已选 {selectedCount}/{queue.length}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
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
                  {queue.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className="h-8 px-2.5 rounded-full text-[11px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[#525258] dark:text-[#a0a0a8] hover:bg-black/[0.07] dark:hover:bg-white/[0.1] transition-colors"
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </button>
                  )}
                  <GlassButton
                    size="sm"
                    icon={<Plus className="size-3.5" />}
                    iconPosition="start"
                    onClick={() => void openFilePicker()}
                  >
                    添加文件
                  </GlassButton>
                  {queue.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearQueue}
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
                      : `已选 ${packCount} 项，今日免费仅剩 ${remainingToday} 份`}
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
                {queue.length === 0 ? (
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
                    {queue.map((item) => {
                      const cleaned = item.cleaned
                      const isOk = cleaned?.status === 'ok'
                      const isErr = cleaned?.status === 'error'
                      const isActive = previewMode === 'files' && resolvedQueueItem?.id === item.id
                      let meta = `${formatBytes(item.file.size)} · 待清洗`
                      if (cleaned) {
                        if (cleaned.status === 'error') {
                          meta = cleaned.error || '处理失败'
                        } else {
                          const pct =
                            cleaned.raw_bytes > 0 && cleaned.clean_bytes < cleaned.raw_bytes
                              ? (((cleaned.raw_bytes - cleaned.clean_bytes) / cleaned.raw_bytes) * 100).toFixed(0)
                              : '0'
                          meta = `${formatBytes(cleaned.raw_bytes)} → ${formatBytes(cleaned.clean_bytes)} · 瘦身 ${pct}% · ${cleaned.tokens} tok`
                        }
                      }
                      return (
                        <li
                          key={item.id}
                          className={`group flex items-center gap-2 px-2 py-2 rounded-xl border transition-colors ${
                            isActive
                              ? 'ring-1 ring-[#007AFF]/60 border-[#007AFF]/50 bg-white dark:bg-white/[0.1]'
                              : 'bg-black/[0.025] dark:bg-white/[0.04] border-black/[0.06] dark:border-white/[0.06] hover:bg-black/[0.045] dark:hover:bg-white/[0.07]'
                          }`}
                        >
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={item.selected}
                            aria-label={item.selected ? '取消勾选文件' : '勾选文件'}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleSelectFile(item.id)
                            }}
                            className={`size-[18px] shrink-0 rounded-[6px] border inline-flex items-center justify-center transition-colors ${
                              item.selected
                                ? 'bg-[#007AFF] border-[#007AFF] text-white'
                                : 'border-black/20 dark:border-white/25 text-transparent hover:border-[#007AFF]/60 bg-white/60 dark:bg-white/[0.04]'
                            }`}
                          >
                            <Check className="size-3 stroke-[2.5]" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenFileCard(item)}
                            className="min-w-0 flex-1 flex items-center gap-2.5 text-left rounded-lg outline-none cursor-pointer"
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
                              {getExt(item.file.name)}
                            </span>
                            <span className="min-w-0 flex-1 block">
                              <span
                                className="block text-[13px] font-medium truncate"
                                title={item.file.name}
                              >
                                {item.file.name}
                              </span>
                              <span
                                className={`block text-[11px] truncate tabular-nums ${
                                  isErr ? 'text-red-600 dark:text-red-400' : 'font-mono text-[#7c7c85]'
                                }`}
                              >
                                {meta}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label="移除文件"
                            onClick={(e) => {
                              e.stopPropagation()
                              removeQueueItem(item.id)
                            }}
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

                {(result || queue.length > 0) && (
                  <div className="flex items-center gap-2">
                    <GlassTabs
                      aria-label="预览模式"
                      size="sm"
                      options={previewTabOptions}
                      value={previewMode}
                      onValueChange={(v) => setPreviewMode(v as PreviewMode)}
                    />
                    {result && previewMode === 'chunks' && result.chunks.length > 0 && (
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
              <div ref={previewScrollRef} className="relative z-10 flex-1 overflow-y-auto px-6 py-5 pb-28">
                {previewMode === 'files' && (queue.length > 0 || urlItems.length > 0) ? (
                  <div className="max-w-[840px] flex flex-col gap-3">
                    <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1">
                      {queue.map((item) => {
                        const cleaned = item.cleaned
                        const isOk = cleaned?.status === 'ok'
                        const isErr = cleaned?.status === 'error'
                        const active = resolvedQueueItem?.id === item.id
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setActiveFileId(item.id)
                              setActiveUrlSource(null)
                              setPreviewMode('files')
                            }}
                            className={`h-8 px-2.5 rounded-full inline-flex items-center gap-1.5 text-xs border transition-colors shrink-0 ${
                              active
                                ? 'bg-white dark:bg-white/[0.1] border-[#007AFF]/50 ring-1 ring-[#007AFF]/50'
                                : 'bg-black/[0.03] dark:bg-white/[0.05] border-black/[0.06] dark:border-white/[0.07] hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                            }`}
                            title={item.file.name}
                          >
                            <span
                              className={`size-1.5 rounded-full shrink-0 ${
                                isOk
                                  ? 'bg-emerald-500'
                                  : isErr
                                    ? 'bg-red-500'
                                    : 'bg-black/25 dark:bg-white/30'
                              }`}
                            />
                            <span className="max-w-[190px] truncate font-medium">
                              {item.file.name}
                            </span>
                            <span className="font-mono text-[10px] text-[#7c7c85] tabular-nums">
                              {cleaned
                                ? cleaned.status === 'ok'
                                  ? `${cleaned.tokens} tok`
                                  : '失败'
                                : '待清洗'}
                            </span>
                          </button>
                        )
                      })}
                      {urlItems.map((it, idx) => {
                        const active = resolvedUrlItem === it
                        const isOk = it.status === 'ok'
                        return (
                          <button
                            key={`${it.source}-${idx}`}
                            type="button"
                            onClick={() => {
                              setActiveUrlSource(it.source)
                              setActiveFileId(null)
                              setPreviewMode('files')
                            }}
                            className={`h-8 px-2.5 rounded-full inline-flex items-center gap-1.5 text-xs border transition-colors shrink-0 ${
                              active
                                ? 'bg-white dark:bg-white/[0.1] border-[#007AFF]/50 ring-1 ring-[#007AFF]/50'
                                : 'bg-black/[0.03] dark:bg-white/[0.05] border-black/[0.06] dark:border-white/[0.07] hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                            }`}
                            title={it.source}
                          >
                            <span
                              className={`size-1.5 rounded-full shrink-0 ${
                                isOk ? 'bg-emerald-500' : 'bg-red-500'
                              }`}
                            />
                            <span className="max-w-[190px] truncate font-medium">
                              {displayItemName(it.source)}
                            </span>
                            <span className="font-mono text-[10px] text-[#7c7c85] tabular-nums">
                              {it.tokens} tok
                            </span>
                          </button>
                        )
                      })}
                    </div>

                    {resolvedQueueItem ? (
                      activeCleaned ? (
                        renderItemResultDetail(
                          activeCleaned,
                          resolvedQueueItem.file.name,
                          resolvedQueueItem.file,
                        )
                      ) : (
                        <div className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] bg-white/75 dark:bg-white/[0.04] px-4 py-7 flex flex-col items-center text-center gap-2.5">
                          <span className="size-10 rounded-full inline-flex items-center justify-center bg-black/[0.04] dark:bg-white/[0.07] border border-black/[0.07] dark:border-white/[0.09] text-[#525258] dark:text-[#a0a0a8]">
                            <FileText className="size-4" />
                          </span>
                          <div className="text-sm font-semibold break-all">
                            {resolvedQueueItem.file.name}
                          </div>
                          <div className="text-xs text-[#7c7c85] max-w-[360px] leading-relaxed">
                            该文件尚未清洗 — 勾选后点击底部「开始清洗打包」即可生成独立清洗预览
                          </div>
                          {!resolvedQueueItem.selected && (
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-[#007AFF] text-white"
                              onClick={() => setFileSelected(resolvedQueueItem.id, true)}
                            >
                              勾选此文件
                            </GlassButton>
                          )}
                        </div>
                      )
                    ) : resolvedUrlItem ? (
                      renderItemResultDetail(resolvedUrlItem, resolvedUrlItem.source)
                    ) : null}
                  </div>
                ) : !result ? (
                  <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center gap-2.5">
                    <span className="size-12 rounded-full inline-flex items-center justify-center bg-white/80 dark:bg-white/[0.07] border border-black/[0.08] dark:border-white/[0.1] text-[#525258] dark:text-[#a0a0a8]">
                      <FileText className="size-5" />
                    </span>
                    <div className="text-sm font-semibold">等待本地清洗</div>
                    <div className="text-xs text-[#7c7c85] max-w-[320px] leading-relaxed">
                      在左侧队列添加文件后，点击底部液态玻璃按钮开始打包。
                    </div>
                  </div>
                ) : previewMode === 'files' ? (
                  <div className="text-sm text-[#7c7c85] py-8 text-center">本次没有已处理的文件或网页</div>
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
                    disabled={packCount === 0}
                    onAction={runPack}
                  >
                    {packCount > 0 ? `开始清洗打包 (${packCount})` : '开始清洗打包'}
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

      {/* 轻量版本更新弹窗 */}
      <GlassDialog open={updateOpen} onOpenChange={setUpdateOpen}>
        <GlassDialogContent>
          <GlassDialogTitle>
            {updateInfo?.has_update
              ? `发现新版本 v${updateInfo.latest_version}`
              : '版本更新'}
          </GlassDialogTitle>
          <GlassDialogDescription>
            仅只读查询公开版本号，不上传任何文档或设备信息。
          </GlassDialogDescription>

          <div className="mt-4 flex flex-col gap-3">
            <div className="p-3.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex flex-col gap-2 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-[#7c7c85]">当前版本</span>
                <span className="font-mono font-medium tabular-nums">
                  v{updateInfo?.current_version || APP_VERSION}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#7c7c85]">最新版本</span>
                <span
                  className={`font-mono font-medium tabular-nums ${
                    updateInfo?.has_update ? 'text-[#007AFF]' : ''
                  }`}
                >
                  v{updateInfo?.latest_version || APP_VERSION}
                </span>
              </div>
              {updateInfo?.has_update && updateInfo.released_at && (
                <div className="flex items-center justify-between">
                  <span className="text-[#7c7c85]">发布日期</span>
                  <span className="font-mono font-medium tabular-nums">
                    {updateInfo.released_at}
                  </span>
                </div>
              )}
            </div>

            {checkingUpdate ? (
              <p className="text-xs text-[#7c7c85] px-1">正在检查最新版本…</p>
            ) : updateInfo?.offline ? (
              <p className="text-xs text-[#7c7c85] leading-relaxed px-1">
                {updateInfo.message || '当前离线或无法连接更新源，不影响本地离线使用'}
              </p>
            ) : updateInfo?.has_update ? (
              Array.isArray(updateInfo.notes) && updateInfo.notes.length > 0 ? (
                <div className="p-3.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06]">
                  <div className="text-xs font-semibold mb-2">更新内容</div>
                  <ul className="flex flex-col gap-1.5 text-xs text-[#5c5c66] dark:text-[#b4b4be] leading-relaxed max-h-40 overflow-y-auto">
                    {updateInfo.notes.map((note, idx) => (
                      <li key={idx} className="flex gap-1.5">
                        <span className="text-[#007AFF]">•</span>
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null
            ) : (
              <p className="text-xs text-[#7c7c85] px-1">当前已是最新版本</p>
            )}
          </div>

          <GlassDialogFooter>
            {updateInfo?.has_update ? (
              <>
                <GlassDialogClose
                  variant="quiet"
                  onClick={(e) => {
                    e.preventDefault()
                    void handleCopyDownloadLink()
                  }}
                >
                  复制下载页链接
                </GlassDialogClose>
                <GlassDialogClose variant="solid" onClick={handleOpenDownloadPage}>
                  前往砖块儿下载新版
                </GlassDialogClose>
              </>
            ) : (
              <>
                <GlassDialogClose variant="quiet">关闭</GlassDialogClose>
                <GlassDialogClose
                  variant="solid"
                  disabled={checkingUpdate}
                  onClick={(e) => {
                    e.preventDefault()
                    void refreshUpdateInfo()
                  }}
                >
                  {checkingUpdate ? '检查中…' : '重新检查'}
                </GlassDialogClose>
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

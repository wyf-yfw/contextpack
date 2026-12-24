export interface LicenseStatus {
  active: boolean
  plan: string
  license_id: string | null
  trial_max_items: number
  trial_daily_limit?: number
  trial_used_today?: number
  trial_remaining_today?: number
  message?: string
}

export interface RedactRule {
  id: string
  term: string
  replacement: string
  is_regex: boolean
  enabled: boolean
}

export interface PackItemResult {
  source: string
  kind: 'file' | 'url'
  status: 'ok' | 'error'
  raw_bytes: number
  clean_bytes: number
  tokens: number
  pii_hits: Record<string, number>
  error?: string | null
  markdown?: string
}

export interface ChunkMeta {
  index: number
  total: number
  tokens: number
  chars: number
  content?: string
}

export interface PackResponse {
  summary: {
    total_items: number
    succeeded: number
    failed: number
    raw_bytes: number
    clean_bytes: number
    size_reduction_pct: number
    total_tokens: number
    chunk_count: number
    pii_redacted: Record<string, number>
  }
  items: PackItemResult[]
  llms_full_txt: string
  chunks: string[]
  chunk_meta?: ChunkMeta[]
  license?: LicenseStatus
}

declare global {
  interface Window {
    __TAURI__?: {
      core?: {
        invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
      }
      event?: {
        listen: <T = unknown>(
          event: string,
          handler: (event: { payload: T }) => void,
        ) => Promise<() => void>
      }
      webview?: {
        getCurrentWebview?: () => {
          onDragDropEvent?: (
            handler: (event: { payload: { type: string; paths?: string[] } }) => void,
          ) => Promise<() => void>
        }
      }
    }
  }
}

export function isTauriEnv(): boolean {
  return Boolean(window.__TAURI__?.core?.invoke)
}

export async function resolveApiBase(onStatus?: (msg: string) => void): Promise<string> {
  if (!isTauriEnv()) {
    onStatus?.('100% 本地离线引擎')
    return ''
  }
  onStatus?.('本地引擎启动中')
  for (let i = 0; i < 120; i++) {
    try {
      const base = await window.__TAURI__!.core!.invoke<string>('get_api_base')
      if (base) {
        const clean = String(base).replace(/\/$/, '')
        const res = await fetch(`${clean}/api/health`)
        if (res.ok) {
          onStatus?.('桌面端 · 本地引擎就绪')
          return clean
        }
      }
    } catch {
      // keep polling until sidecar ready
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  onStatus?.('本地引擎连接超时')
  return ''
}

export function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

export function getExt(name: string): string {
  const m = String(name || '').match(/\.([a-zA-Z0-9]+)$/)
  return m ? m[1].toUpperCase().slice(0, 5) : 'FILE'
}

function extractBaseName(path: string): string {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || String(path || 'unknown')
}

function guessMime(filename: string): string {
  const ext = (filename.match(/\.([a-zA-Z0-9]+)$/)?.[1] || '').toLowerCase()
  switch (ext) {
    case 'pdf':
      return 'application/pdf'
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case 'doc':
      return 'application/msword'
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case 'xls':
      return 'application/vnd.ms-excel'
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case 'ppt':
      return 'application/vnd.ms-powerpoint'
    case 'md':
    case 'markdown':
      return 'text/markdown'
    case 'txt':
    case 'log':
      return 'text/plain'
    case 'csv':
      return 'text/csv'
    case 'html':
    case 'htm':
      return 'text/html'
    case 'json':
      return 'application/json'
    case 'xml':
      return 'application/xml'
    case 'epub':
      return 'application/epub+zip'
    default:
      return 'application/octet-stream'
  }
}

function normalizeBytes(raw: unknown): Uint8Array {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (raw instanceof Uint8Array) return raw
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  }
  if (Array.isArray(raw)) return new Uint8Array(raw as number[])
  return new Uint8Array(0)
}

export async function loadLocalFilePaths(
  paths: string[],
): Promise<{ files: File[]; errors: string[] }> {
  const files: File[] = []
  const errors: string[] = []
  const invoke = window.__TAURI__?.core?.invoke
  if (!invoke) {
    return { files, errors: ['当前环境不支持本地文件读取'] }
  }
  for (const path of paths) {
    const filename = extractBaseName(path)
    try {
      const raw = await invoke<ArrayBuffer | Uint8Array | number[]>('read_local_file', { path })
      const bytes = normalizeBytes(raw)
      files.push(new File([bytes as BlobPart], filename, { type: guessMime(filename) }))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      errors.push(`${filename}: ${message}`)
    }
  }
  return { files, errors }
}

export async function pickLocalFiles(): Promise<{ files: File[]; errors: string[] } | null> {
  if (!isTauriEnv()) return null
  try {
    const paths = await window.__TAURI__!.core!.invoke<string[]>('pick_files')
    if (!Array.isArray(paths) || paths.length === 0) {
      return { files: [], errors: [] }
    }
    return await loadLocalFilePaths(paths)
  } catch (err) {
    console.warn('[contextpack] pick_files failed, falling back to <input type=file>', err)
    return null
  }
}

export async function subscribeTauriDragDrop(callbacks: {
  onEnter: () => void
  onLeave: () => void
  onDrop: (paths: string[]) => void
}): Promise<() => void> {
  const view = window.__TAURI__?.webview?.getCurrentWebview?.()
  if (view?.onDragDropEvent) {
    try {
      const unlisten = await view.onDragDropEvent((event) => {
        const type = event?.payload?.type
        const paths = event?.payload?.paths
        if (type === 'enter' || type === 'over') {
          callbacks.onEnter()
        } else if (type === 'leave') {
          callbacks.onLeave()
        } else if (type === 'drop') {
          callbacks.onLeave()
          callbacks.onDrop(Array.isArray(paths) ? paths : [])
        }
      })
      return () => {
        try {
          unlisten()
        } catch {
          // ignore unlisten failure
        }
      }
    } catch (err) {
      console.warn('[contextpack] webview drag-drop subscription failed', err)
    }
  }

  const listen = window.__TAURI__?.event?.listen
  if (listen) {
    try {
      const unlisteners: Array<() => void> = []
      unlisteners.push(await listen('tauri://drag-enter', () => callbacks.onEnter()))
      unlisteners.push(await listen('tauri://drag-over', () => callbacks.onEnter()))
      unlisteners.push(await listen('tauri://drag-leave', () => callbacks.onLeave()))
      unlisteners.push(
        await listen<{ paths?: string[] } | string[]>('tauri://drag-drop', (event) => {
          const payload = event?.payload
          const paths = Array.isArray(payload)
            ? payload.filter((item): item is string => typeof item === 'string')
            : Array.isArray(payload?.paths)
              ? payload.paths.filter((item): item is string => typeof item === 'string')
              : []
          callbacks.onLeave()
          callbacks.onDrop(paths)
        }),
      )
      return () => {
        for (const unlisten of unlisteners) {
          try {
            unlisten()
          } catch {
            // ignore unlisten failure
          }
        }
      }
    } catch (err) {
      console.warn('[contextpack] event drag-drop subscription failed', err)
    }
  }

  return () => {}
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)))
  }
  return btoa(bin)
}

export async function saveExportBytes(
  defaultName: string,
  bytes: Uint8Array,
  mime: string,
): Promise<string | null> {
  if (isTauriEnv()) {
    try {
      const savedPath = await window.__TAURI__!.core!.invoke<string | null>('save_export_file', {
        defaultName,
        base64Content: uint8ToBase64(bytes),
      })
      return savedPath ?? null
    } catch {
      // fall through to browser download
    }
  }
  const blob = new Blob([bytes as BlobPart], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = defaultName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return defaultName
}

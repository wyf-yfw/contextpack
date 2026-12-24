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

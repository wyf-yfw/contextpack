import type { PackItemResult, PackResponse } from '@/api'

export interface StoredQueueFile {
  id: string
  name: string
  size: number
  type: string
  lastModified: number
  blob: Blob
  selected: boolean
  addedAt: number
  cleaned?: PackItemResult
}

export interface WorkspacePrefs {
  enablePii: boolean
  chunkTokens: number
  urls: string
  previewMode: 'full' | 'files' | 'chunks'
  activeFileId: string | null
}

export interface LoadedWorkspace {
  files: StoredQueueFile[]
  lastResult: PackResponse | null
  prefs: WorkspacePrefs | null
}

const DB_NAME = 'contextpack_workspace_v1'
const DB_VERSION = 1

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      try {
        const db = request.result
        if (!db.objectStoreNames.contains('files')) {
          db.createObjectStore('files', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' })
        }
      } catch {
        // ignore upgrade errors
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function unwrapMeta<T>(raw: unknown): T | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)) {
    const value = (raw as { value?: unknown }).value
    return (value ?? null) as T | null
  }
  return raw as T
}

export async function loadWorkspace(): Promise<{
  files: StoredQueueFile[]
  lastResult: PackResponse | null
  prefs: WorkspacePrefs | null
}> {
  const empty: LoadedWorkspace = { files: [], lastResult: null, prefs: null }
  const db = await openDb()
  if (!db) return empty
  try {
    const tx = db.transaction(['files', 'meta'], 'readonly')
    const filesReq = tx.objectStore('files').getAll()
    const lastReq = tx.objectStore('meta').get('lastResult')
    const prefsReq = tx.objectStore('meta').get('prefs')
    const data = await new Promise<LoadedWorkspace>((resolve, reject) => {
      tx.oncomplete = () => {
        const files = Array.isArray(filesReq.result) ? (filesReq.result as StoredQueueFile[]) : []
        files.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0))
        resolve({
          files,
          lastResult: unwrapMeta<PackResponse>(lastReq.result),
          prefs: unwrapMeta<WorkspacePrefs>(prefsReq.result),
        })
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    return data
  } catch {
    return empty
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function putQueueFile(record: StoredQueueFile): Promise<void> {
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').put(record)
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function putQueueFiles(records: StoredQueueFile[]): Promise<void> {
  if (!records || records.length === 0) return
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction('files', 'readwrite')
    const store = tx.objectStore('files')
    for (const record of records) store.put(record)
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function deleteQueueFile(id: string): Promise<void> {
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').delete(id)
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function saveLastResult(result: PackResponse | null): Promise<void> {
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction('meta', 'readwrite')
    tx.objectStore('meta').put({ key: 'lastResult', value: result })
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function savePrefs(prefs: WorkspacePrefs): Promise<void> {
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction('meta', 'readwrite')
    tx.objectStore('meta').put({ key: 'prefs', value: prefs })
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

export async function clearWorkspace(): Promise<void> {
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction(['files', 'meta'], 'readwrite')
    tx.objectStore('files').clear()
    tx.objectStore('meta').delete('lastResult')
    await txDone(tx)
  } catch {
    // silently degrade when IndexedDB is unavailable
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

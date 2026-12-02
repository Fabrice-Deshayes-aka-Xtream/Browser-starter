export interface StorageAdapter {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>

  remove(key: string): Promise<void>

  keys(): Promise<string[]>

  /** Notifies when the key is changed from another page of the extension (or tab). */
  subscribe(key: string, listener: (value: string | null) => void): () => void
}

const hasExtensionStorage = () => typeof chrome !== 'undefined' && !!chrome.storage?.local

const extensionStorage: StorageAdapter = {
  async get(key) {
    const result = await chrome.storage.local.get(key)
    return (result[key] as string | undefined) ?? null
  },
  async set(key, value) {
    await chrome.storage.local.set({ [key]: value })
  },
  async remove(key) {
    await chrome.storage.local.remove(key)
  },
  async keys() {
    return Object.keys(await chrome.storage.local.get(null))
  },
  subscribe(key, listener) {
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && key in changes) {
        listener((changes[key]!.newValue as string | undefined) ?? null)
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  },
}

const webStorage: StorageAdapter = {
  async get(key) {
    return localStorage.getItem(key)
  },
  async set(key, value) {
    localStorage.setItem(key, value)
  },
  async remove(key) {
    localStorage.removeItem(key)
  },
  async keys() {
    return Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)!)
  },
  subscribe(key, listener) {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key) listener(event.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  },
}

/** Uses `chrome.storage.local` inside the extension, `localStorage` otherwise (dev server, tests). */
export function getStorageAdapter(): StorageAdapter {
  return hasExtensionStorage() ? extensionStorage : webStorage
}

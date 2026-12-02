import {defineStore} from 'pinia'
import {computed, ref, watch} from 'vue'
import {useConfigStore} from '@/core/stores/configStore'
import {parseConfig, serializeConfig} from '@/core/config/serialization'
import {getStorageAdapter} from '@/core/storage/storageAdapter'
import {i18n} from '@/shared/i18n'
import {AuthRequiredError, googleAuth} from './googleAuth'
import {createDriveClient, type DriveClient} from './driveClient'
import {countRemoteWorkspaces, runSync} from './syncEngine'
import type {SyncMode} from './syncMerge'
import {workspaceHash, workspacesSignature} from './syncPayload'
import {
  clearSyncState,
  createInitialSyncState,
  loadSyncState,
  saveSyncState,
  SYNC_BACKUP_KEY,
} from './syncState'

const SYNC_INTERVAL_MS = 5 * 60_000
const CHANGE_DEBOUNCE_MS = 5_000
const MAX_ATTEMPTS = 3

export type SyncStatus = 'off' | 'idle' | 'syncing' | 'error' | 'reauth'
/** `merge` keeps the local workspaces and adds the remote ones; `replace` overwrites the local ones. */
export type EnableMode = 'merge' | 'replace'

function withLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  return locks ? locks.request('browser-starter-sync', task) : task()
}

export const useSyncStore = defineStore('sync', () => {
  const configStore = useConfigStore()
  const storage = getStorageAdapter()
  const enabled = ref(false)
  const email = ref<string | null>(null)
  const status = ref<SyncStatus>('off')
  const error = ref<string | null>(null)
  const lastSyncAt = ref<number | null>(null)
  const hasBackup = ref(false)
  const available = computed(() => googleAuth.isAvailable())

  let drive: DriveClient | undefined
  let pendingEmail: string | null = null
  let running = false
  let interval: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let stopWatching: (() => void) | undefined
  const hashes = new Map<string, string>()
  let orderKey = ''

  const getDrive = () =>
    (drive ??= createDriveClient({
      getToken: () => googleAuth.getToken(),
      invalidateToken: () => googleAuth.invalidate(),
    }))

  function trackHashes() {
    hashes.clear()
    for (const w of configStore.config.workspaces) hashes.set(w.id, workspaceHash(w))
    orderKey = configStore.config.workspaces.map((w) => w.id).join('|')
  }

  /** Stamps the modification time of edited workspaces; returns whether anything changed. */
  function stampChanges(): boolean {
    let changed = false
    const present = new Set<string>()
    for (const w of configStore.config.workspaces) {
      present.add(w.id)
      const hash = workspaceHash(w)
      if (hashes.get(w.id) !== hash) {
        w.updatedAt = Date.now()
        hashes.set(w.id, hash)
        changed = true
      }
    }
    for (const id of hashes.keys()) {
      if (!present.has(id)) {
        hashes.delete(id)
        changed = true
      }
    }
    const key = configStore.config.workspaces.map((w) => w.id).join('|')
    if (key !== orderKey) {
      orderKey = key
      changed = true
    }
    return changed
  }

  function describe(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure)
  }

  async function syncNow(mode: SyncMode = 'sync'): Promise<void> {
    if (running || !enabled.value) return
    running = true
    status.value = 'syncing'
    error.value = null
    try {
      await withLock(async () => {
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          const state = await loadSyncState()
          if (!state.enabled) return
          const snapshot = [...configStore.config.workspaces]
          const signature = workspacesSignature(snapshot)
          const result = await runSync({
            drive: getDrive(),
            workspaces: snapshot,
            state,
            mode,
            confirmDeletions: (count) =>
              window.confirm(i18n.global.t('sync.confirmDeletions', {count})),
          })
          // Edited while syncing: discard the result and start over from the new content.
          if (workspacesSignature(configStore.config.workspaces) !== signature) continue
          if (result.localChanged) configStore.applySyncedWorkspaces(result.workspaces)
          trackHashes()
          await saveSyncState(result.state)
          lastSyncAt.value = result.state.lastSyncAt
          return
        }
      })
      status.value = 'idle'
    } catch (failure) {
      if (failure instanceof AuthRequiredError) {
        status.value = 'reauth'
      } else {
        status.value = 'error'
        error.value = describe(failure)
      }
    } finally {
      running = false
    }
  }

  function startTriggers() {
    stopTriggers()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncNow()
    }
    document.addEventListener('visibilitychange', onVisible)
    interval = setInterval(() => void syncNow(), SYNC_INTERVAL_MS)
    const stopWatch = watch(
      () => configStore.config.workspaces,
      () => {
        if (!stampChanges()) return
        clearTimeout(debounce)
        debounce = setTimeout(() => void syncNow(), CHANGE_DEBOUNCE_MS)
      },
      {deep: true},
    )
    stopWatching = () => {
      document.removeEventListener('visibilitychange', onVisible)
      stopWatch()
    }
  }

  function stopTriggers() {
    stopWatching?.()
    stopWatching = undefined
    clearInterval(interval)
    clearTimeout(debounce)
  }

  /** Restores the sync state of a previous session; does nothing for users who never enabled it. */
  async function init() {
    hasBackup.value = (await storage.get(SYNC_BACKUP_KEY)) !== null
    const state = await loadSyncState()
    if (!state.enabled) return
    enabled.value = true
    email.value = state.email
    lastSyncAt.value = state.lastSyncAt
    status.value = 'idle'
    trackHashes()
    startTriggers()
    await syncNow()
  }

  /**
   * First step of the activation, to be called from a click: asks for the permission, signs in
   * and tells how many workspaces already exist on Drive.
   */
  async function connect(): Promise<number> {
    error.value = null
    if (typeof chrome !== 'undefined' && chrome.permissions) {
      const granted = await chrome.permissions.request({permissions: ['identity']})
      if (!granted) throw new Error(i18n.global.t('sync.permissionDenied'))
    }
    pendingEmail = await googleAuth.signIn()
    try {
      return await countRemoteWorkspaces(getDrive())
    } catch (failure) {
      await googleAuth.signOut()
      throw failure
    }
  }

  async function cancelConnect() {
    pendingEmail = null
    await googleAuth.signOut()
  }

  /** Final step of the activation, once the user has chosen how to deal with existing Drive data. */
  async function enable(mode: EnableMode) {
    if (mode === 'replace') {
      await storage.set(SYNC_BACKUP_KEY, serializeConfig(configStore.config))
      hasBackup.value = true
    }
    await saveSyncState({...createInitialSyncState(), enabled: true, email: pendingEmail})
    enabled.value = true
    email.value = pendingEmail
    trackHashes()
    await syncNow(mode === 'replace' ? 'replace' : 'sync')
    if (status.value === 'error' || status.value === 'reauth') {
      const message = error.value
      await disable()
      throw new Error(message ?? i18n.global.t('sync.failed'))
    }
    startTriggers()
  }

  /** Stops syncing; local workspaces and Drive files are kept as they are. */
  async function disable() {
    stopTriggers()
    enabled.value = false
    email.value = null
    status.value = 'off'
    error.value = null
    lastSyncAt.value = null
    pendingEmail = null
    await clearSyncState()
    await googleAuth.signOut()
  }

  /** Signs in again after the silent renewal failed, then syncs. */
  async function reconnect() {
    const signedIn = await googleAuth.signIn()
    if (email.value && signedIn !== email.value) {
      await googleAuth.signOut()
      status.value = 'reauth'
      error.value = i18n.global.t('sync.wrongAccount', {email: email.value})
      return
    }
    await syncNow()
  }

  /** Brings back the configuration saved before the remote one replaced it; this disables sync. */
  async function restoreBackup() {
    const backup = await storage.get(SYNC_BACKUP_KEY)
    if (!backup) return
    const restored = parseConfig(backup)
    await disable()
    configStore.replaceConfig(restored)
    await dismissBackup()
  }

  async function dismissBackup() {
    await storage.remove(SYNC_BACKUP_KEY)
    hasBackup.value = false
  }

  return {
    enabled,
    email,
    status,
    error,
    lastSyncAt,
    hasBackup,
    available,
    init,
    connect,
    cancelConnect,
    enable,
    disable,
    reconnect,
    syncNow,
    restoreBackup,
    dismissBackup,
  }
})

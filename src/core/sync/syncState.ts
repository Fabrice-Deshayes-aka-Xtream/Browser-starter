import {getStorageAdapter} from '@/core/storage/storageAdapter'
import type {SyncRecord} from './syncMerge'

export const SYNC_STATE_KEY = 'browser-starter.sync'
export const SYNC_BACKUP_KEY = 'browser-starter.config.backup-presync'

export interface SyncState {
  enabled: boolean
  email: string | null
  lastSyncAt: number | null
  records: Record<string, SyncRecord>
  index: { fileId: string | null; order: string[]; updatedAt: number } | null
}

export function createInitialSyncState(): SyncState {
  return {enabled: false, email: null, lastSyncAt: null, records: {}, index: null}
}

export async function loadSyncState(): Promise<SyncState> {
  const stored = await getStorageAdapter().get(SYNC_STATE_KEY)
  if (!stored) return createInitialSyncState()
  try {
    return {...createInitialSyncState(), ...(JSON.parse(stored) as Partial<SyncState>)}
  } catch {
    return createInitialSyncState()
  }
}

export async function saveSyncState(state: SyncState): Promise<void> {
  await getStorageAdapter().set(SYNC_STATE_KEY, JSON.stringify(state))
}

export async function clearSyncState(): Promise<void> {
  await getStorageAdapter().remove(SYNC_STATE_KEY)
}

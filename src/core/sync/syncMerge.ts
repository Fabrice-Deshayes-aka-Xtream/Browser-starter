export interface LocalEntry {
  id: string
  hash: string
  updatedAt: number
}

export interface RemoteEntry {
  id: string
  fileId: string
  hash: string
  updatedAt: number
}

/** What was identical on both sides at the end of the last successful sync. */
export interface SyncRecord {
  fileId: string
  hash: string
  updatedAt: number
}

export type SyncAction =
  | { type: 'upload'; id: string }
  | { type: 'download'; id: string }
  | { type: 'deleteLocal'; id: string }
  | { type: 'deleteRemote'; id: string }
  /** Same content on both sides: only the sync record needs updating. */
  | { type: 'link'; id: string }

export type SyncMode = 'sync' | 'replace'

/** Decides the winner between two diverged versions; deterministic so every device converges. */
function localWins(local: LocalEntry, remote: RemoteEntry): boolean {
  if (local.updatedAt !== remote.updatedAt) return local.updatedAt > remote.updatedAt
  return local.hash > remote.hash
}

/**
 * Three-way comparison of local and remote workspaces against the last synced state.
 * An edit always wins over a deletion done on the other side, so nothing is lost silently.
 *
 * `replace` is used when enabling sync on an existing remote space: the remote content wins.
 */
export function planSync(
  local: LocalEntry[],
  remote: RemoteEntry[],
  records: Record<string, SyncRecord>,
  mode: SyncMode = 'sync',
): SyncAction[] {
  const localById = new Map(local.map((e) => [e.id, e]))
  const remoteById = new Map(remote.map((e) => [e.id, e]))
  const ids = [...new Set([...localById.keys(), ...remoteById.keys()])]
  const actions: SyncAction[] = []

  for (const id of ids) {
    const l = localById.get(id)
    const r = remoteById.get(id)
    const record = records[id]

    if (mode === 'replace') {
      if (r) actions.push(l && l.hash === r.hash ? {type: 'link', id} : {type: 'download', id})
      else actions.push({type: 'deleteLocal', id})
    } else if (l && !r) {
      const editedSinceSync = !record || l.hash !== record.hash
      actions.push({type: editedSinceSync ? 'upload' : 'deleteLocal', id})
    } else if (!l && r) {
      const editedSinceSync = !record || r.hash !== record.hash
      actions.push({type: editedSinceSync ? 'download' : 'deleteRemote', id})
    } else if (l && r) {
      if (l.hash === r.hash) {
        if (!record || record.hash !== l.hash || record.fileId !== r.fileId) {
          actions.push({type: 'link', id})
        }
        continue
      }
      const localChanged = !record || l.hash !== record.hash
      const remoteChanged = !record || r.hash !== record.hash
      if (localChanged && !remoteChanged) actions.push({type: 'upload', id})
      else if (remoteChanged && !localChanged) actions.push({type: 'download', id})
      else actions.push({type: localWins(l, r) ? 'upload' : 'download', id})
    }
  }
  return actions
}

export interface GuardedPlan {
  actions: SyncAction[]
  /** Number of local workspaces about to be deleted because they vanished remotely. */
  localDeletions: number
  /** True when the deletions are large enough to require the user's confirmation. */
  needsConfirmation: boolean
}

/**
 * Protects against catastrophic deletions: the last workspace is never deleted, and removing
 * half of the local workspaces or more needs a confirmation.
 */
export function guardDeletions(
  actions: SyncAction[],
  localIds: string[],
  mode: SyncMode = 'sync',
): GuardedPlan {
  const local = new Set(localIds)
  const deletions = actions.filter((a) => a.type === 'deleteLocal')
  const created = actions.filter((a) => a.type === 'download' && !local.has(a.id)).length
  if (deletions.length > 0 && local.size - deletions.length + created <= 0) {
    // Keep the local workspaces: they are re-uploaded instead of deleted.
    const kept = actions.map((a) =>
      a.type === 'deleteLocal' ? ({type: 'upload', id: a.id} as SyncAction) : a,
    )
    return {actions: kept, localDeletions: 0, needsConfirmation: false}
  }
  const needsConfirmation =
    mode === 'sync' && deletions.length > 1 && deletions.length * 2 >= local.size
  return {actions, localDeletions: deletions.length, needsConfirmation}
}

export interface OrderInput {
  /** Local workspace ids, in display order, once the actions are applied. */
  localIds: string[]
  remote: { order: string[]; updatedAt: number } | null
  synced: { order: string[]; updatedAt: number } | null
}

const key = (ids: string[]) => ids.join('|')

/** Merges the display order of the workspaces; a local reorder wins over a remote one. */
export function resolveOrder({localIds, remote, synced}: OrderInput) {
  if (!remote) return {order: localIds, pushIndex: true}
  const localSet = new Set(localIds)
  const syncedKnown = synced ? synced.order.filter((id) => localSet.has(id)) : []
  const syncedSet = new Set(syncedKnown)
  const localKnown = localIds.filter((id) => syncedSet.has(id))
  const localReordered = !synced || key(localKnown) !== key(syncedKnown)

  let order = localIds
  if (!localReordered) {
    const remoteSet = new Set(remote.order)
    order = [
      ...remote.order.filter((id) => localSet.has(id)),
      ...localIds.filter((id) => !remoteSet.has(id)),
    ]
  }
  return {order, pushIndex: key(order) !== key(remote.order)}
}

/** Fast non-cryptographic string hash (cyrb53), enough to detect content changes. */
export function hashString(value: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** JSON with sorted keys, so equal content always yields the same string. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

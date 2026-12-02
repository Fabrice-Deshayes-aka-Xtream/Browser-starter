import type {Workspace} from '@/core/config/schema'
import type {DriveClient, DriveFile} from './driveClient'
import {
  guardDeletions,
  type LocalEntry,
  planSync,
  type RemoteEntry,
  resolveOrder,
  type SyncMode,
  type SyncRecord,
} from './syncMerge'
import {
  parseIndex,
  parseRemoteWorkspace,
  serializeIndex,
  serializeRemoteWorkspace,
  workspaceHash,
} from './syncPayload'
import type {SyncState} from './syncState'

const INDEX_NAME = 'index.json'

export interface SyncInput {
  drive: DriveClient
  /** Snapshot of the local workspaces, in display order. */
  workspaces: Workspace[]
  state: SyncState
  mode?: SyncMode
  now?: number
  /** Asked before removing many local workspaces because they disappeared remotely. */
  confirmDeletions?: (count: number) => boolean
}

export interface SyncOutput {
  workspaces: Workspace[]
  state: SyncState
  /** False when the local workspaces are untouched and nothing has to be applied. */
  localChanged: boolean
}

const newest = (a: DriveFile, b: DriveFile) =>
  Number(b.appProperties.updatedAt ?? 0) - Number(a.appProperties.updatedAt ?? 0)

/** Reads the Drive listing; duplicated files (concurrent creations) are reduced to the newest. */
async function readRemote(drive: DriveClient) {
  const files = await drive.list()
  const byWorkspace = new Map<string, DriveFile[]>()
  const indexes: DriveFile[] = []
  for (const file of files) {
    if (file.appProperties.kind === 'workspace' && file.appProperties.wsId) {
      const list = byWorkspace.get(file.appProperties.wsId) ?? []
      list.push(file)
      byWorkspace.set(file.appProperties.wsId, list)
    } else if (file.name === INDEX_NAME) {
      indexes.push(file)
    }
  }
  const entries: RemoteEntry[] = []
  for (const [id, list] of byWorkspace) {
    list.sort(newest)
    const [winner, ...extras] = list as [DriveFile, ...DriveFile[]]
    for (const extra of extras) await drive.remove(extra.id).catch(() => undefined)
    entries.push({
      id,
      fileId: winner.id,
      hash: winner.appProperties.hash ?? '',
      updatedAt: Number(winner.appProperties.updatedAt ?? 0),
    })
  }
  indexes.sort(newest)
  const [index, ...extraIndexes] = indexes
  for (const extra of extraIndexes) await drive.remove(extra.id).catch(() => undefined)
  return {entries, index}
}

/**
 * One synchronization round: compares local and remote workspaces, pushes and pulls the
 * differences, and returns the new local list and sync state. Nothing local is modified here;
 * the caller applies the result.
 */
export async function runSync(input: SyncInput): Promise<SyncOutput> {
  const {drive, state, mode = 'sync', now = Date.now()} = input
  const {entries: remote, index: remoteIndexFile} = await readRemote(drive)
  const remoteById = new Map(remote.map((e) => [e.id, e]))

  const byId = new Map(input.workspaces.map((w) => [w.id, w]))
  const local: LocalEntry[] = input.workspaces.map((w) => ({
    id: w.id,
    hash: workspaceHash(w),
    updatedAt: w.updatedAt ?? 0,
  }))

  const plan = guardDeletions(
    planSync(local, remote, state.records, mode),
    input.workspaces.map((w) => w.id),
    mode,
  )
  let actions = plan.actions
  if (plan.needsConfirmation && !(input.confirmDeletions?.(plan.localDeletions) ?? false)) {
    actions = actions.map((a) => (a.type === 'deleteLocal' ? {type: 'upload', id: a.id} : a))
  }

  const records: Record<string, SyncRecord> = {...state.records}
  const downloaded: string[] = []

  for (const action of actions) {
    const {id} = action
    const entry = remoteById.get(id)
    if (action.type === 'upload') {
      const source = byId.get(id)!
      const workspace = source.updatedAt === undefined ? {...source, updatedAt: now} : source
      byId.set(id, workspace)
      const hash = workspaceHash(workspace)
      const props = {
        kind: 'workspace',
        wsId: id,
        updatedAt: String(workspace.updatedAt),
        hash,
      }
      const content = serializeRemoteWorkspace(workspace)
      let fileId = entry?.fileId
      if (fileId) await drive.update(fileId, content, props)
      else fileId = await drive.create(`ws-${id}.json`, content, props)
      records[id] = {fileId, hash, updatedAt: workspace.updatedAt!}
    } else if (action.type === 'download') {
      try {
        const workspace = parseRemoteWorkspace(await drive.read(entry!.fileId), byId.get(id))
        if (!byId.has(id)) downloaded.push(id)
        byId.set(id, workspace)
        records[id] = {
          fileId: entry!.fileId,
          hash: entry!.hash || workspaceHash(workspace),
          updatedAt: workspace.updatedAt ?? entry!.updatedAt,
        }
      } catch (error) {
        // Unreadable or unsupported file (e.g. written by a newer version): leave it untouched.
        console.warn(`Skipping remote workspace ${id}`, error)
      }
    } else if (action.type === 'deleteLocal') {
      byId.delete(id)
      delete records[id]
    } else if (action.type === 'deleteRemote') {
      await drive.remove(entry!.fileId).catch(() => undefined)
      delete records[id]
    } else {
      records[id] = {
        fileId: entry!.fileId,
        hash: byId.has(id) ? workspaceHash(byId.get(id)!) : entry!.hash,
        updatedAt: entry!.updatedAt,
      }
    }
  }
  for (const id of Object.keys(records)) {
    if (!byId.has(id) && !remoteById.has(id)) delete records[id]
  }

  const remoteOrder = remoteIndexFile
    ? {
      order: parseIndex(await drive.read(remoteIndexFile.id).catch(() => '{}')),
      updatedAt: Number(remoteIndexFile.appProperties.updatedAt ?? 0),
    }
    : null
  const syncedIndex = mode === 'replace' ? remoteOrder : state.index
  const kept = input.workspaces.map((w) => w.id).filter((id) => byId.has(id))
  const orderResult = resolveOrder({
    localIds: [...kept, ...downloaded],
    remote: remoteOrder,
    synced: syncedIndex,
  })

  let index: SyncState['index']
  if (orderResult.pushIndex) {
    const props = {kind: 'index', updatedAt: String(now)}
    const content = serializeIndex(orderResult.order)
    let fileId = remoteIndexFile?.id ?? null
    if (fileId) await drive.update(fileId, content, props)
    else fileId = await drive.create(INDEX_NAME, content, props)
    index = {fileId, order: orderResult.order, updatedAt: now}
  } else {
    index = {
      fileId: remoteIndexFile?.id ?? null,
      order: orderResult.order,
      updatedAt: remoteOrder?.updatedAt ?? now,
    }
  }

  const workspaces = orderResult.order.map((id) => byId.get(id)!)
  const localChanged =
    workspaces.length !== input.workspaces.length ||
    workspaces.some((w, i) => w !== input.workspaces[i])
  return {
    workspaces,
    localChanged,
    state: {...state, records, index, lastSyncAt: now},
  }
}

/** Lists the workspaces stored remotely, used to warn before replacing the local ones. */
export async function countRemoteWorkspaces(drive: DriveClient): Promise<number> {
  return (await readRemote(drive)).entries.length
}

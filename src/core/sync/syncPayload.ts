import {BROWSER_ENGINE_ID} from '@/core/config/defaultEngines'
import {CONFIG_VERSION, type Workspace} from '@/core/config/schema'
import {parseWorkspace} from '@/core/config/serialization'
import {hashString, stableStringify} from './syncMerge'

/**
 * The part of a workspace that is shared between devices: everything except the modification
 * time and the default search engine, which stays local to each browser.
 */
function syncableContent(workspace: Workspace) {
  const {updatedAt: _updatedAt, search, ...rest} = workspace
  const {defaultEngineId: _defaultEngineId, ...sharedSearch} = search
  return {...rest, search: sharedSearch}
}

export function workspaceHash(workspace: Workspace): string {
  return hashString(stableStringify(syncableContent(workspace)))
}

/** Hash of the whole syncable configuration, to detect edits made while a sync is running. */
export function workspacesSignature(workspaces: Workspace[]): string {
  return hashString(workspaces.map((w) => `${w.id}:${workspaceHash(w)}`).join('|'))
}

export function serializeRemoteWorkspace(workspace: Workspace): string {
  return JSON.stringify({
    version: CONFIG_VERSION,
    workspace: {...syncableContent(workspace), updatedAt: workspace.updatedAt},
  })
}

/**
 * Parses a remote workspace file. Throws when the file is invalid or comes from another
 * configuration version, so the caller can leave it untouched.
 */
export function parseRemoteWorkspace(json: string, local?: Workspace): Workspace {
  const raw = JSON.parse(json) as { workspace?: { search?: Record<string, unknown> } }
  if (raw.workspace?.search) raw.workspace.search.defaultEngineId = BROWSER_ENGINE_ID
  const parsed = parseWorkspace(JSON.stringify(raw))
  // The default engine is a local choice: keep it while the engine still exists in the synced list.
  const localDefault = local?.search.defaultEngineId
  if (localDefault && parsed.search.engines.some((e) => e.id === localDefault)) {
    parsed.search.defaultEngineId = localDefault
  }
  return parsed
}

export function serializeIndex(order: string[]): string {
  return JSON.stringify({version: 1, order})
}

export function parseIndex(json: string): string[] {
  const raw = JSON.parse(json) as { order?: unknown }
  if (!Array.isArray(raw.order)) return []
  return raw.order.filter((id): id is string => typeof id === 'string')
}

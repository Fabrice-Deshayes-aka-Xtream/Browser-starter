import {describe, expect, it} from 'vitest'
import {createDefaultWorkspace} from '@/core/config/defaults'
import type {Workspace} from '@/core/config/schema'
import type {DriveClient, DriveFile} from './driveClient'
import {runSync} from './syncEngine'
import {createInitialSyncState, type SyncState} from './syncState'
import {parseRemoteWorkspace, serializeRemoteWorkspace, workspaceHash} from './syncPayload'

function createFakeDrive() {
  const files = new Map<string, DriveFile & { content: string }>()
  let counter = 0
  const drive: DriveClient = {
    async list() {
      return [...files.values()].map(({id, name, appProperties}) => ({id, name, appProperties}))
    },
    async read(fileId) {
      return files.get(fileId)!.content
    },
    async create(name, content, appProperties) {
      const id = `file-${++counter}`
      files.set(id, {id, name, content, appProperties})
      return id
    },
    async update(fileId, content, appProperties) {
      files.set(fileId, {...files.get(fileId)!, content, appProperties})
    },
    async remove(fileId) {
      files.delete(fileId)
    },
  }
  return {drive, files}
}

class Device {
  state: SyncState = {...createInitialSyncState(), enabled: true}
  clock = 0

  constructor(
    readonly drive: DriveClient,
    public workspaces: Workspace[],
  ) {
  }

  edit(id: string, mutate: (w: Workspace) => void, time: number) {
    const workspace = this.workspaces.find((w) => w.id === id)!
    mutate(workspace)
    workspace.updatedAt = time
  }

  async sync(mode: 'sync' | 'replace' = 'sync', now = 1000) {
    const result = await runSync({
      drive: this.drive,
      workspaces: this.workspaces,
      state: this.state,
      mode,
      now,
      confirmDeletions: () => true,
    })
    this.workspaces = result.workspaces
    this.state = result.state
    return result
  }

  names() {
    return this.workspaces.map((w) => w.name)
  }
}

const named = (name: string, id = name): Workspace => ({...createDefaultWorkspace(name), id})

describe('runSync', () => {
  it('uploads local workspaces to an empty Drive without changing them', async () => {
    const {drive, files} = createFakeDrive()
    const a = named('A')
    a.updatedAt = 5
    const device = new Device(drive, [a])
    const result = await device.sync()
    expect(files.size).toBe(2)
    expect(result.workspaces[0]).toBe(a)
    expect(result.localChanged).toBe(false)
  })

  it('stamps legacy workspaces (without updatedAt) when uploading them', async () => {
    const {drive} = createFakeDrive()
    const device = new Device(drive, [named('A')])
    const result = await device.sync('sync', 42)
    expect(result.workspaces[0]!.updatedAt).toBe(42)
    expect(result.localChanged).toBe(true)
  })

  it('propagates additions, edits and deletions in both directions', async () => {
    const {drive} = createFakeDrive()
    const pc1 = new Device(drive, [named('Home'), named('Work')])
    await pc1.sync()
    const pc2 = new Device(drive, [named('Local only')])
    await pc2.sync()
    expect(pc2.names().sort()).toEqual(['Home', 'Local only', 'Work'])
    await pc1.sync()
    expect(pc1.names().sort()).toEqual(['Home', 'Local only', 'Work'])

    pc1.edit('Work', (w) => (w.name = 'Job'), 2000)
    pc2.workspaces = pc2.workspaces.filter((w) => w.id !== 'Home')
    pc2.workspaces.push(named('New'))
    await pc1.sync('sync', 2001)
    await pc2.sync('sync', 2002)
    await pc1.sync('sync', 2003)

    expect(pc1.names().sort()).toEqual(['Job', 'Local only', 'New'])
    expect(pc2.names().sort()).toEqual(['Job', 'Local only', 'New'])
  })

  it('resolves concurrent edits with the most recent one, on both devices', async () => {
    const {drive} = createFakeDrive()
    const pc1 = new Device(drive, [named('A')])
    await pc1.sync()
    const pc2 = new Device(drive, [])
    await pc2.sync()

    pc1.edit('A', (w) => (w.name = 'from pc1'), 3000)
    pc2.edit('A', (w) => (w.name = 'from pc2'), 4000)
    await pc1.sync('sync', 4001)
    await pc2.sync('sync', 4002)
    await pc1.sync('sync', 4003)

    expect(pc1.names()).toEqual(['from pc2'])
    expect(pc2.names()).toEqual(['from pc2'])
  })

  it('never shares the default search engine, but keeps the engine list', async () => {
    const {drive, files} = createFakeDrive()
    const a = named('A')
    a.search.engines.push({id: 'duck', name: 'Duck', urlTemplate: 'https://d.go/?q={query}'})
    a.search.defaultEngineId = 'duck'
    const pc1 = new Device(drive, [a])
    await pc1.sync()
    const content = [...files.values()].find((f) => f.name === 'ws-A.json')!.content
    expect(content).not.toContain('defaultEngineId')

    const pc2 = new Device(drive, [])
    await pc2.sync()
    const copy = pc2.workspaces[0]!
    expect(copy.search.engines.some((e) => e.id === 'duck')).toBe(true)
    expect(copy.search.defaultEngineId).not.toBe('duck')

    copy.search.defaultEngineId = 'duck'
    const remoteVersion = parseRemoteWorkspace(serializeRemoteWorkspace(a), copy)
    expect(remoteVersion.search.defaultEngineId).toBe('duck')
    expect(workspaceHash(copy)).toBe(workspaceHash(a))
  })

  it('replaces local workspaces by the remote ones when asked to', async () => {
    const {drive} = createFakeDrive()
    await new Device(drive, [named('Remote')]).sync()
    const pc = new Device(drive, [named('Mine 1'), named('Mine 2')])
    await pc.sync('replace')
    expect(pc.names()).toEqual(['Remote'])
  })

  it('merges local and remote workspaces when enabling', async () => {
    const {drive} = createFakeDrive()
    await new Device(drive, [named('Remote')]).sync()
    const pc = new Device(drive, [named('Mine')])
    await pc.sync('sync')
    expect(pc.names().sort()).toEqual(['Mine', 'Remote'])
  })

  it('never deletes the last local workspace', async () => {
    const {drive, files} = createFakeDrive()
    const pc1 = new Device(drive, [named('A')])
    await pc1.sync()
    for (const [id, file] of files) if (file.appProperties.kind === 'workspace') files.delete(id)
    const result = await pc1.sync()
    expect(pc1.names()).toEqual(['A'])
    expect(result.workspaces).toHaveLength(1)
  })

  it('skips remote files it cannot read and leaves them untouched', async () => {
    const {drive, files} = createFakeDrive()
    await drive.create('ws-X.json', '{"version":999}', {
      kind: 'workspace',
      wsId: 'X',
      updatedAt: '1',
      hash: 'h',
    })
    const pc = new Device(drive, [named('A')])
    const warn = console.warn
    console.warn = () => undefined
    await pc.sync()
    console.warn = warn
    expect(pc.names()).toEqual(['A'])
    expect([...files.values()].some((f) => f.name === 'ws-X.json')).toBe(true)
  })

  it('is stable: a second sync without changes does nothing', async () => {
    const {drive} = createFakeDrive()
    const pc = new Device(drive, [named('A'), named('B')])
    await pc.sync()
    const result = await pc.sync()
    expect(result.localChanged).toBe(false)
  })

  it('synchronizes the order of the workspaces', async () => {
    const {drive} = createFakeDrive()
    const pc1 = new Device(drive, [named('A'), named('B'), named('C')])
    await pc1.sync()
    const pc2 = new Device(drive, [])
    await pc2.sync()
    pc1.workspaces = [pc1.workspaces[2]!, pc1.workspaces[0]!, pc1.workspaces[1]!]
    await pc1.sync('sync', 2000)
    await pc2.sync('sync', 2001)
    expect(pc2.names()).toEqual(['C', 'A', 'B'])
  })
})

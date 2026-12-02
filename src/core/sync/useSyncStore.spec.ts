import {beforeEach, describe, expect, it, vi} from 'vitest'
import {createPinia, setActivePinia} from 'pinia'
import {createDefaultWorkspace} from '@/core/config/defaults'
import {serializeConfig} from '@/core/config/serialization'
import {useConfigStore} from '@/core/stores/configStore'
import type {DriveClient, DriveFile} from './driveClient'
import {SYNC_BACKUP_KEY, SYNC_STATE_KEY} from './syncState'
import {useSyncStore} from './useSyncStore'

const fake = vi.hoisted(() => ({
  files: new Map<string, {
    id: string;
    name: string;
    appProperties: Record<string, string>;
    content: string
  }>(),
}))

vi.mock('./googleAuth', () => ({
  AuthRequiredError: class extends Error {
  },
  googleAuth: {
    isAvailable: () => true,
    signIn: async () => 'me@example.com',
    getToken: async () => 'token',
    invalidate: async () => undefined,
    signOut: async () => undefined,
  },
}))

vi.mock('./driveClient', () => {
  let counter = 0
  const drive: DriveClient = {
    async list() {
      return [...fake.files.values()].map(
        ({id, name, appProperties}): DriveFile => ({id, name, appProperties}),
      )
    },
    async read(id) {
      return fake.files.get(id)!.content
    },
    async create(name, content, appProperties) {
      const id = `f${++counter}`
      fake.files.set(id, {id, name, content, appProperties})
      return id
    },
    async update(id, content, appProperties) {
      fake.files.set(id, {...fake.files.get(id)!, content, appProperties})
    },
    async remove(id) {
      fake.files.delete(id)
    },
  }
  return {createDriveClient: () => drive}
})

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  }
}

describe('useSyncStore', () => {
  beforeEach(() => {
    fake.files.clear()
    vi.stubGlobal('localStorage', createMemoryStorage())
    setActivePinia(createPinia())
  })

  it('does nothing for users who never enabled the sync', async () => {
    const config = useConfigStore()
    await config.load()
    const before = localStorage.length
    const sync = useSyncStore()
    await sync.init()
    expect(sync.enabled).toBe(false)
    expect(sync.status).toBe('off')
    expect(localStorage.length).toBe(before)
  })

  it('uploads the local workspaces without any prompt when Drive is empty', async () => {
    const config = useConfigStore()
    await config.load()
    config.addWorkspace('Second')
    const sync = useSyncStore()
    expect(await sync.connect()).toBe(0)
    await sync.enable('merge')
    expect(sync.enabled).toBe(true)
    expect(sync.status).toBe('idle')
    expect(config.config.workspaces).toHaveLength(2)
    expect([...fake.files.values()].filter((f) => f.appProperties.kind === 'workspace')).toHaveLength(2)
    expect(localStorage.getItem(SYNC_BACKUP_KEY)).toBeNull()
  })

  it('backs up the local configuration before replacing it, and can restore it', async () => {
    const other = useConfigStore()
    await other.load()
    other.config.workspaces[0]!.name = 'From Drive'
    other.config.settings.theme = 'dark'
    const remoteSync = useSyncStore()
    await remoteSync.connect()
    await remoteSync.enable('merge')

    localStorage.clear()
    setActivePinia(createPinia())
    const config = useConfigStore()
    await config.load()
    config.config.workspaces[0] = {...createDefaultWorkspace('Local'), id: 'local-1'}
    config.config.activeWorkspaceId = 'local-1'
    config.config.settings.theme = 'light'
    const sync = useSyncStore()
    expect(await sync.connect()).toBe(1)
    const original = serializeConfig(config.config)
    await sync.enable('replace')

    expect(config.config.workspaces.map((w) => w.name)).toEqual(['From Drive'])
    expect(config.config.settings.theme).toBe('light')
    expect(sync.hasBackup).toBe(true)
    expect(localStorage.getItem(SYNC_BACKUP_KEY)).toBe(original)

    await sync.restoreBackup()
    expect(config.config.workspaces.map((w) => w.name)).toEqual(['Local'])
    expect(sync.enabled).toBe(false)
    expect(localStorage.getItem(SYNC_STATE_KEY)).toBeNull()
    expect(sync.hasBackup).toBe(false)
  })

  it('keeps the local workspaces when sync is disabled', async () => {
    const config = useConfigStore()
    await config.load()
    const sync = useSyncStore()
    await sync.connect()
    await sync.enable('merge')
    await sync.disable()
    expect(config.config.workspaces).toHaveLength(1)
    expect(fake.files.size).toBeGreaterThan(0)
    expect(sync.status).toBe('off')
  })
})

import {beforeEach, describe, expect, it, vi} from 'vitest'
import {createDriveClient} from './driveClient'
import {AuthRequiredError, createGoogleAuth} from './googleAuth'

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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}})

describe('driveClient', () => {
  const options = (fetchImpl: typeof fetch) => ({
    getToken: async () => 'tok',
    invalidateToken: vi.fn<() => Promise<void>>(async () => undefined),
    fetchImpl,
    sleep: async () => undefined,
  })

  it('lists files across pages', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({files: [{id: '1', name: 'a'}], nextPageToken: 'n'}))
      .mockResolvedValueOnce(json({files: [{id: '2', name: 'b', appProperties: {k: 'v'}}]}))
    const files = await createDriveClient(options(fetchImpl)).list()
    expect(files).toEqual([
      {id: '1', name: 'a', appProperties: {}},
      {id: '2', name: 'b', appProperties: {k: 'v'}},
    ])
    expect(fetchImpl.mock.calls[0]![0]).toContain('spaces=appDataFolder')
  })

  it('renews the token once after a 401', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', {status: 401}))
      .mockResolvedValueOnce(new Response('content'))
    const opts = options(fetchImpl)
    expect(await createDriveClient(opts).read('id')).toBe('content')
    expect(opts.invalidateToken).toHaveBeenCalledTimes(1)
  })

  it('retries on 429 then gives up', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response('', {status: 429}))
    await expect(createDriveClient(options(fetchImpl)).read('id')).rejects.toThrow('429')
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('creates files in the appDataFolder', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({id: 'new'}))
    const id = await createDriveClient(options(fetchImpl)).create('a.json', '{}', {k: 'v'})
    expect(id).toBe('new')
    const init = fetchImpl.mock.calls[0]![1] as RequestInit
    expect(init.method).toBe('POST')
    expect(String(init.body)).toContain('"parents":["appDataFolder"]')
  })
})

describe('googleAuth', () => {
  const launchWebAuthFlow =
    vi.fn<(options: { url: string; interactive: boolean }) => Promise<string>>()
  let now = 1_000_000

  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    launchWebAuthFlow.mockReset()
    vi.stubGlobal('chrome', {
      runtime: {id: 'ext'},
      identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/',
        launchWebAuthFlow,
      },
    })
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(json({email: 'me@example.com'})))
  })

  const auth = () => createGoogleAuth({clientId: 'client', now: () => now})
  const redirect = (token: string) =>
    `https://ext.chromiumapp.org/#access_token=${token}&expires_in=3600&token_type=Bearer`

  it('signs in interactively and returns the email', async () => {
    launchWebAuthFlow.mockResolvedValue(redirect('t1'))
    expect(await auth().signIn()).toBe('me@example.com')
    expect(launchWebAuthFlow.mock.calls[0]![0].interactive).toBe(true)
    expect(await auth().getToken()).toBe('t1')
  })

  it('renews an expired token silently with the account hint', async () => {
    launchWebAuthFlow.mockResolvedValueOnce(redirect('t1')).mockResolvedValueOnce(redirect('t2'))
    await auth().signIn()
    now += 2 * 3600 * 1000
    expect(await auth().getToken()).toBe('t2')
    const second = launchWebAuthFlow.mock.calls[1]![0]
    expect(second.interactive).toBe(false)
    expect(second.url).toContain('prompt=none')
    expect(second.url).toContain('login_hint=me%40example.com')
  })

  it('asks to sign in again when the silent renewal fails', async () => {
    launchWebAuthFlow.mockResolvedValueOnce(redirect('t1'))
    await auth().signIn()
    now += 2 * 3600 * 1000
    launchWebAuthFlow.mockRejectedValueOnce(new Error('interaction required'))
    await expect(auth().getToken()).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('requires a prior sign-in', async () => {
    await expect(auth().getToken()).rejects.toBeInstanceOf(AuthRequiredError)
  })
})

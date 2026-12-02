export interface DriveFile {
  id: string
  name: string
  appProperties: Record<string, string>
}

/** Minimal Google Drive access limited to the extension's private `appDataFolder`. */
export interface DriveClient {
  list(): Promise<DriveFile[]>

  read(fileId: string): Promise<string>

  create(name: string, content: string, appProperties: Record<string, string>): Promise<string>

  update(fileId: string, content: string, appProperties: Record<string, string>): Promise<void>

  remove(fileId: string): Promise<void>
}

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export interface DriveClientOptions {
  getToken: () => Promise<string>
  /** Called after a 401 so the token is renewed before the single retry. */
  invalidateToken: () => Promise<void>
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

const API = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const MAX_ATTEMPTS = 4

export function createDriveClient({
                                    getToken,
                                    invalidateToken,
                                    fetchImpl = (...args) => fetch(...args),
                                    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                                  }: DriveClientOptions): DriveClient {
  async function request(url: string, init: RequestInit = {}): Promise<Response> {
    let renewed = false
    for (let attempt = 1; ; attempt++) {
      const response = await fetchImpl(url, {
        ...init,
        headers: {...init.headers, Authorization: `Bearer ${await getToken()}`},
      })
      if (response.ok) return response
      if (response.status === 401 && !renewed) {
        renewed = true
        await invalidateToken()
        continue
      }
      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt < MAX_ATTEMPTS) {
        await sleep(2 ** attempt * 500)
        continue
      }
      throw new DriveError(`Google Drive request failed (${response.status})`, response.status)
    }
  }

  function multipart(metadata: object, content: string) {
    const boundary = `bs-${Math.random().toString(36).slice(2)}`
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n` +
      `--${boundary}--`
    return {body, headers: {'Content-Type': `multipart/related; boundary=${boundary}`}}
  }

  return {
    async list() {
      const files: DriveFile[] = []
      let pageToken: string | undefined
      do {
        const params = new URLSearchParams({
          spaces: 'appDataFolder',
          pageSize: '1000',
          fields: 'nextPageToken,files(id,name,appProperties)',
        })
        if (pageToken) params.set('pageToken', pageToken)
        const data = (await (await request(`${API}?${params}`)).json()) as {
          files?: { id: string; name: string; appProperties?: Record<string, string> }[]
          nextPageToken?: string
        }
        for (const f of data.files ?? []) {
          files.push({id: f.id, name: f.name, appProperties: f.appProperties ?? {}})
        }
        pageToken = data.nextPageToken
      } while (pageToken)
      return files
    },

    async read(fileId) {
      return (await request(`${API}/${encodeURIComponent(fileId)}?alt=media`)).text()
    },

    async create(name, content, appProperties) {
      const {body, headers} = multipart({name, parents: ['appDataFolder'], appProperties}, content)
      const response = await request(`${UPLOAD}?uploadType=multipart&fields=id`, {
        method: 'POST',
        body,
        headers,
      })
      return ((await response.json()) as { id: string }).id
    },

    async update(fileId, content, appProperties) {
      const {body, headers} = multipart({appProperties}, content)
      await request(`${UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id`, {
        method: 'PATCH',
        body,
        headers,
      })
    },

    async remove(fileId) {
      await request(`${API}/${encodeURIComponent(fileId)}`, {method: 'DELETE'})
    },
  }
}

import {getStorageAdapter} from '@/core/storage/storageAdapter'

const TOKEN_KEY = 'browser-starter.sync.token'
const SCOPES = [
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.email',
]
const EXPIRY_MARGIN_MS = 60_000

/** Thrown when the user has to sign in again (interactively). */
export class AuthRequiredError extends Error {
}

export interface GoogleAuth {
  isAvailable(): boolean

  /** Opens the Google sign-in / consent window and returns the account email. */
  signIn(): Promise<string>

  /** Returns a valid access token, renewing it silently when needed. */
  getToken(): Promise<string>

  /** Drops the cached access token (e.g. after a 401) so the next call renews it. */
  invalidate(): Promise<void>

  signOut(): Promise<void>
}

interface StoredToken {
  accessToken: string | null
  expiresAt: number
  email: string | null
}

export interface GoogleAuthOptions {
  clientId: string
  now?: () => number
}

const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? ''

export function isSyncConfigured(): boolean {
  return clientId !== ''
}

async function readToken(): Promise<StoredToken | null> {
  const stored = await getStorageAdapter().get(TOKEN_KEY)
  if (!stored) return null
  try {
    return JSON.parse(stored) as StoredToken
  } catch {
    return null
  }
}

async function writeToken(token: StoredToken) {
  await getStorageAdapter().set(TOKEN_KEY, JSON.stringify(token))
}

function buildAuthUrl(id: string, redirectUri: string, params: Record<string, string>) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: id,
    response_type: 'token',
    redirect_uri: redirectUri,
    scope: SCOPES.join(' '),
    include_granted_scopes: 'true',
    ...params,
  }).toString()
  return url.toString()
}

function parseRedirect(redirect: string): { accessToken: string; expiresIn: number } {
  const params = new URLSearchParams(new URL(redirect).hash.slice(1))
  const accessToken = params.get('access_token')
  if (!accessToken) throw new AuthRequiredError(params.get('error') ?? 'No access token')
  return {accessToken, expiresIn: Number(params.get('expires_in') ?? 3600)}
}

async function fetchEmail(accessToken: string): Promise<string> {
  const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: {Authorization: `Bearer ${accessToken}`},
  })
  if (!response.ok) throw new Error(`Cannot read the Google account (${response.status})`)
  return ((await response.json()) as { email?: string }).email ?? ''
}

async function runFlow(url: string, interactive: boolean): Promise<string> {
  try {
    const redirect = await chrome.identity.launchWebAuthFlow({url, interactive})
    if (!redirect) throw new AuthRequiredError('Sign-in cancelled')
    return redirect
  } catch (error) {
    if (error instanceof AuthRequiredError) throw error
    throw new AuthRequiredError(error instanceof Error ? error.message : 'Sign-in failed')
  }
}

/**
 * OAuth 2.0 implicit flow through `chrome.identity.launchWebAuthFlow`, the only identity API
 * available on every Chromium browser. The password is only ever typed on Google's own page.
 * Access tokens last about one hour: they are renewed silently (`prompt=none`) while the
 * browser keeps a Google session, otherwise the user is asked to sign in again.
 */
export function createGoogleAuth({clientId: id, now = Date.now}: GoogleAuthOptions): GoogleAuth {
  const redirectUri = () => chrome.identity.getRedirectURL()
  const storeToken = async (
    flow: { accessToken: string; expiresIn: number },
    email: string | null,
  ) => {
    await writeToken({
      accessToken: flow.accessToken,
      expiresAt: now() + flow.expiresIn * 1000,
      email,
    })
  }

  return {
    isAvailable: () =>
      id !== '' && typeof chrome !== 'undefined' && !!chrome.runtime?.id,

    async signIn() {
      const flow = parseRedirect(
        await runFlow(buildAuthUrl(id, redirectUri(), {prompt: 'select_account'}), true),
      )
      const email = await fetchEmail(flow.accessToken)
      await storeToken(flow, email)
      return email
    },

    async getToken() {
      const token = await readToken()
      if (!token) throw new AuthRequiredError('Not signed in')
      if (token.accessToken && token.expiresAt - EXPIRY_MARGIN_MS > now()) return token.accessToken
      const params: Record<string, string> = {prompt: 'none'}
      if (token.email) params.login_hint = token.email
      const flow = parseRedirect(await runFlow(buildAuthUrl(id, redirectUri(), params), false))
      await storeToken(flow, token.email)
      return flow.accessToken
    },

    async invalidate() {
      const token = await readToken()
      if (token) await writeToken({...token, accessToken: null, expiresAt: 0})
    },

    async signOut() {
      const token = await readToken()
      await getStorageAdapter().remove(TOKEN_KEY)
      if (token?.accessToken) {
        try {
          await fetch(
            `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token.accessToken)}`,
            {method: 'POST'},
          )
        } catch {
          // Revocation is best-effort: the token expires by itself.
        }
      }
    },
  }
}

export const googleAuth = createGoogleAuth({clientId})

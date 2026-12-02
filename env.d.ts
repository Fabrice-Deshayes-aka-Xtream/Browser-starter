/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** OAuth client ID (type "Web application") used for the Google Drive sync. */
  readonly VITE_GOOGLE_CLIENT_ID?: string
}

declare const __BUILD_DATE__: string

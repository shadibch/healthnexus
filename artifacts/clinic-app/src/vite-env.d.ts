/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VAPI_PUBLIC_KEY: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

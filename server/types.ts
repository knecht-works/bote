export type SourceAdvisory = {
  sourceId: string
  kind: 'advisory' | 'release_signal'
  packages: { ecosystem: string; name: string; affected: string | null; patched: string | null }[]
  severity: string | null
  ids: string[]
  cwes: string[]
  title: string | null
  url: string
  publishedAt: string | null
  updatedAt: string | null
  withdrawnAt: string | null
}

export type HttpResponse = { body: string; headers: Headers }

export type Http = {
  get(url: string, options?: { headers?: Record<string, string>; conditional?: boolean }): Promise<HttpResponse | null>
}

export type FetchContext = { http: Http; cursor: string | null }

export type Fetched = { payload: unknown; cursor?: string } | null

export type Adapter<C> = {
  type: string
  fetch(config: C, context: FetchContext): Promise<Fetched>
  parse(payload: unknown, config: C): SourceAdvisory[]
}

export type SourceOptions = {
  id: string
  vendor: boolean
  license: string
  snapshot: boolean
  minIntervalMinutes: number
  enabled?: boolean
}

export type Source = Required<SourceOptions> & {
  fetch(context: FetchContext): Promise<Fetched>
  parse(payload: unknown): SourceAdvisory[]
}

export function defineSource<C>(adapter: Adapter<C>, config: C, options: SourceOptions): Source {
  return {
    enabled: true,
    ...options,
    fetch: context => adapter.fetch(config, context),
    parse: payload => adapter.parse(payload, config),
  }
}

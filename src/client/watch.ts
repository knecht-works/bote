import type { Notice } from '../types.ts'
import { loadNotices } from './load.ts'
import type { LoadOptions } from './load.ts'
import { subscribe } from './subscribe.ts'
import type { SubscribeOptions } from './subscribe.ts'

export type WatchOptions = Omit<LoadOptions, 'ecosystems'> & Pick<SubscribeOptions, 'silenceTimeoutMs' | 'maxBackoffMs'> & {
  // Replays the notices after this sequence number through onNotice, to catch up on what was missed.
  since?: number
  // A notice that is new, changed or withdrawn, after the current list holds it.
  onNotice?(notice: Notice): void
  onError?(error: Error): void
}

// The active notices, loaded once and kept current over the stream.
export function watchNotices(options: WatchOptions = {}): { notices(): Promise<Notice[]>; close(): void } {
  const byId = new Map<string, Notice>()
  // The same array until a notice changes it, so a consumer can tell a change from a call.
  let list: Notice[] | null = null
  let subscription: { close(): void } | null = null
  let closed = false

  const ready = loadNotices(options).then((loaded) => {
    for (const notice of loaded) byId.set(notice.id, notice)
    if (closed) return
    const latest = loaded.reduce((max, n) => Math.max(max, n.seq), 0)
    subscription = subscribe({
      ...options,
      since: Math.min(options.since ?? latest, latest),
      onNotice: (notice) => {
        if (notice.withdrawn) byId.delete(notice.id)
        else byId.set(notice.id, notice)
        list = null
        options.onNotice?.(notice)
      },
      onError: error => options.onError?.(error),
    })
  })

  return {
    notices: () => ready.then(() => (list ??= [...byId.values()])),
    close: () => {
      closed = true
      subscription?.close()
    },
  }
}

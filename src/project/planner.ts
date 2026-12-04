import { Worker } from 'node:worker_threads'
import type { Ecosystem, Notice } from '../types.ts'
import type { ProjectFiles, ProjectPlan } from './project.ts'
import type { PlanRequest } from './worker.ts'

export type PlannerOptions = { versionsTtlMs?: number }

// planProject on a worker thread: planning a large lockfile computes for seconds, which would stall a server.
// The worker keeps the releases it loaded for versionsTtlMs and receives the notices only when the array changes.
export function createPlanner(options: PlannerOptions = {}): { plan(files: ProjectFiles, opts: { notices: Notice[]; ecosystems?: Ecosystem[] }): Promise<ProjectPlan>; close(): void } {
  const versionsTtlMs = options.versionsTtlMs ?? 60 * 60 * 1000
  const pending = new Map<number, { resolve(plan: ProjectPlan): void; reject(error: Error): void }>()
  let worker: Worker | null = null
  let sent: Notice[] | null = null
  let nextId = 0

  const start = () => {
    const self = new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url))
    self.unref()
    self.on('message', (message: { id: number; plan?: ProjectPlan; error?: string }) => {
      const request = pending.get(message.id)
      pending.delete(message.id)
      if (pending.size === 0) self.unref()
      if (message.plan) request?.resolve(message.plan)
      else request?.reject(new Error(message.error))
    })
    // A crashed worker fails what it was planning; the next plan starts a new one.
    self.on('error', (error) => {
      for (const request of pending.values()) request.reject(error)
      pending.clear()
      worker = null
      sent = null
    })
    return self
  }

  return {
    plan(files, opts) {
      worker ??= start()
      const id = nextId++
      const request: PlanRequest = { id, files, versionsTtlMs, ...(opts.ecosystems ? { ecosystems: opts.ecosystems } : {}), ...(sent === opts.notices ? {} : { notices: opts.notices }) }
      sent = opts.notices
      worker.ref()
      const result = new Promise<ProjectPlan>((resolve, reject) => pending.set(id, { resolve, reject }))
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker, not a window
      worker.postMessage(request)
      return result
    },
    close() {
      void worker?.terminate()
      worker = null
    },
  }
}

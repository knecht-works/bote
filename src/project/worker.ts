// oxlint-disable unicorn/require-post-message-target-origin -- a worker port, not a window
import { parentPort } from 'node:worker_threads'
import { loadVersions } from '../plan/versions.ts'
import type { Release } from '../plan/versions.ts'
import type { Ecosystem, Notice } from '../types.ts'
import { planProject } from './project.ts'
import type { ProjectFiles } from './project.ts'

export type PlanRequest = { id: number; files: ProjectFiles; ecosystems?: Ecosystem[]; notices?: Notice[]; versionsTtlMs: number }

let notices: Notice[] = []
const versions = new Map<string, { at: number; value: Promise<Release[]> }>()

parentPort!.on('message', async (request: PlanRequest) => {
  if (request.notices) notices = request.notices
  const cachedVersions = (ecosystem: Ecosystem, name: string) => {
    const key = `${ecosystem}:${name}`
    const hit = versions.get(key)
    if (hit && Date.now() - hit.at < request.versionsTtlMs) return hit.value
    const value = loadVersions(ecosystem, name)
    value.catch(() => versions.delete(key))
    versions.set(key, { at: Date.now(), value })
    return value
  }
  try {
    const plan = await planProject(request.files, { notices, versions: cachedVersions, ...(request.ecosystems ? { ecosystems: request.ecosystems } : {}) })
    parentPort!.postMessage({ id: request.id, plan })
  }
  catch (error) {
    parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
})

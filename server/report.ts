import * as Sentry from '@sentry/node'

export type Reporter = {
  error(error: unknown, tags: Record<string, string>): void
  warning(message: string, tags: Record<string, string>, extra: Record<string, unknown>): void
}

export function initReporting(dsn: string | undefined): Reporter {
  if (dsn) {
    Sentry.init({
      dsn,
      tracesSampleRate: 0,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
      integrations: defaults => defaults.filter(integration => integration.name !== 'Http'),
    })
  }
  else {
    console.warn('SENTRY_DSN is not set, errors are only written to stderr')
  }
  return {
    error(error, tags) {
      console.error(JSON.stringify(tags), error)
      Sentry.captureException(error, { tags })
    },
    warning(message, tags, extra) {
      console.warn(message, JSON.stringify({ ...tags, ...extra }))
      Sentry.captureMessage(message, { level: 'warning', tags, extra, fingerprint: [message, ...Object.values(tags)] })
    },
  }
}

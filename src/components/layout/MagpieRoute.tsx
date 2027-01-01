import { useContext, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../../lib/api'
import { Language } from '../../lib/i18n'
import { magpieMessages } from '../../lib/magpie-messages'
import {
  type MagpieRoute as MagpieRouteInfo,
  type MagpieRouteResponse,
  type ModelRef,
  magpieProvider,
  magpieRouteResponseSchema,
} from '../../shared/protocol'

const ROUTE_WAIT_SECONDS = 15
const RETURN_DELAY_MS = 1000

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const abort = () => {
      clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

export function MagpieRoute({ id, model, busy }: { id: string; model: ModelRef; busy: boolean }) {
  const p = magpieMessages[useContext(Language)]
  const enabled = model.provider === magpieProvider
  const [route, setRoute] = useState<MagpieRouteInfo | null>()
  const seq = useRef(0)
  const last = useRef('')

  useEffect(() => {
    if (!enabled) {
      last.current = ''
      setRoute(undefined)
      return
    }
    if (last.current !== id) {
      last.current = id
      seq.current = 0
      setRoute(undefined)
    }
    const controller = new AbortController()
    const { signal } = controller
    let active = true
    async function follow() {
      while (active) {
        const params = new URLSearchParams()
        if (busy) {
          params.set('after', String(seq.current))
          params.set('wait', String(ROUTE_WAIT_SECONDS))
        }
        let next: MagpieRouteResponse
        try {
          next = await apiFetch(
            `/api/sessions/${encodeURIComponent(id)}/magpie/route?${params}`,
            magpieRouteResponseSchema,
            { signal },
          )
        } catch {
          if (active) setRoute(undefined)
          return
        }
        if (!active) return
        if (next.seq > seq.current) seq.current = next.seq
        setRoute(next.route)
        if (!busy) return
        // An empty answer can be a gateway timeout rather than a failure; wait briefly before asking again.
        if (!next.route) await pause(RETURN_DELAY_MS, signal)
      }
    }
    void follow()
    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, id, busy])

  if (!enabled || !route) return null
  const current = route.served ?? route.model
  const finished = !busy || !!route.done
  const headline =
    finished && current
      ? p.route.served(current)
      : current
        ? p.route.current(current)
        : route.asked
          ? p.route.current(route.asked)
          : p.route.title
  const attempts = (route.tries ?? []).filter((attempt) => attempt.fail || attempt.error)
  return (
    <div className="magpie-route" role="status" aria-label={p.route.title} data-done={route.done ? 'true' : undefined}>
      <div className="magpie-route-head">
        <strong>{headline}</strong>
        {route.status && <span>{p.route.status(route.status)}</span>}
        {route.group && <span>{p.route.group(route.group)}</span>}
        {route.rule && <span>{p.route.rule(route.rule)}</span>}
        {route.pick && <span>{p.route.pick(route.pick)}</span>}
      </div>
      {attempts.length > 0 && (
        <div className="magpie-route-tries">
          <span>{p.route.attempts}</span>
          <ul>
            {attempts.map((attempt) => (
              <li key={`${attempt.model ?? 'try'}:${attempt.account ?? ''}:${attempt.fail ?? attempt.error ?? ''}`}>
                {p.route.attempt(
                  attempt.model ?? p.route.unknownModel,
                  attempt.fail ?? attempt.error ?? attempt.status ?? '',
                )}
                {attempt.account && ` · ${p.route.account(attempt.account)}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

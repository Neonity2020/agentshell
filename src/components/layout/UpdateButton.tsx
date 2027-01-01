import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useMessages } from '../../lib/i18n'
import { Icon } from './Icon'

const updateStateSchema = z.object({ version: z.string().min(1) }).nullable()

/** Sidebar entry for a downloaded update; the desktop shell keeps the archive and owns the install prompt. */
export function UpdateButton() {
  const t = useMessages()
  const [version, setVersion] = useState('')

  useEffect(() => {
    const bridge = window.agentShell
    if (!bridge?.onUpdate) return
    return bridge.onUpdate((update) => {
      const parsed = updateStateSchema.safeParse(update)
      setVersion(parsed.success && parsed.data ? parsed.data.version : '')
    })
  }, [])

  if (!version) return null
  const label = t.updateAvailable(version)
  return (
    <button
      type="button"
      className="update-available"
      title={t.updateReady(version)}
      aria-label={label}
      onClick={() => void window.agentShell?.installUpdate().catch(() => {})}
    >
      <Icon name="update" size={16} />
      {label}
    </button>
  )
}

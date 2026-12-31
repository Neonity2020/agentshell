import { useEffect, useState } from 'react'
import { useMessages } from '../../lib/i18n'
import { pathParam } from '../../shared/protocol'
import { Icon } from './Icon'

interface Props {
  cwd?: string
  projects: string[]
  select(path: string): void
}

export function ProjectOptions({ cwd, projects, select }: Props) {
  const t = useMessages()
  const [lastFolder, setLastFolder] = useState('')
  const [failure, setFailure] = useState<'invalidProjectPath' | 'pickerError'>()
  const paths = new Set(projects)
  if (lastFolder) paths.add(lastFolder)

  useEffect(() => {
    const desktop = window.agentShell
    if (!desktop) return
    let cancelled = false
    if (cwd) desktop.rememberFolder(cwd)
    void desktop
      .lastFolder()
      .then((path) => {
        if (!cancelled) setLastFolder(path ?? '')
      })
      .catch(() => console.warn('Could not restore the last folder.'))
    return () => {
      cancelled = true
    }
  }, [cwd])

  function choose(path: string) {
    setFailure(undefined)
    select(path)
  }

  async function browse() {
    try {
      const path = await window.agentShell?.pickFolder()
      if (path) choose(path)
    } catch {
      setFailure('pickerError')
    }
  }

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const value = new FormData(event.currentTarget).get('path')
          const path = pathParam.safeParse(typeof value === 'string' ? value.trim() : value)
          if (!path.success) return setFailure('invalidProjectPath')
          choose(path.data)
        }}
      >
        <input
          key={cwd}
          name="path"
          aria-label={t.projectPath}
          aria-invalid={failure === 'invalidProjectPath'}
          onChange={() => setFailure(undefined)}
          placeholder={window.agentShell?.platform === 'win32' ? 'C:\\path\\to\\project' : '/path/to/project'}
          defaultValue={cwd}
          required
        />
        <button type="submit">{t.usePath}</button>
      </form>
      {window.agentShell && (
        <button type="button" onClick={browse}>
          <Icon name="folder" /> {t.browse}
        </button>
      )}
      {failure && <p role="alert">{t[failure]}</p>}
      {Array.from(paths, (path) => (
        <button type="button" key={path} onClick={() => choose(path)} title={path} aria-pressed={path === cwd}>
          <Icon name="folder" />
          <span>{path}</span>
          {path === cwd && <Icon name="check" />}
        </button>
      ))}
    </>
  )
}

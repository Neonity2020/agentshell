import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { apiRequest } from '../../lib/api'
import { useMessages } from '../../lib/i18n'

export const SessionPath = createContext('')

export function PreviewImage({ blob, file }: { blob: Blob; file: string }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(blob)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return src ? <img src={src} alt={file} /> : null
}

export function Attachment({ file, label }: { file: string; label: string }) {
  const slot = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!slot.current) return
    // The file endpoint serves the full image, so keep only visible thumbnails mounted.
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting))
    observer.observe(slot.current)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={slot} className="thumbnail">
      {visible ? <SavedImage file={file} label={label} /> : <small>{label}</small>}
    </span>
  )
}

function SavedImage({ file, label }: { file: string; label: string }) {
  const t = useMessages()
  const path = useContext(SessionPath)
  const { data, error } = useQuery({
    queryKey: ['attachment', path, file],
    queryFn: async ({ signal }) => {
      const res = await apiRequest(`${path}/file?${new URLSearchParams({ path: file })}`, { signal })
      if (!res.headers.get('content-type')?.startsWith('image/')) throw new Error('Image unavailable')
      return res.blob()
    },
    retry: false,
    gcTime: 0,
  })
  return data ? <PreviewImage blob={data} file={label} /> : <small>{error ? t.imageUnavailable : label}</small>
}

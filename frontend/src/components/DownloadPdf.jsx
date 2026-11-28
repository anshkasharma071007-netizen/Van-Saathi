import { Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import api from '../api/client'
import { useLanguage } from '../i18n'

export default function DownloadPdf({ path, reference }) {
  const { t, lang } = useLanguage()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [path])

  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setFailed(false)
    try {
      const { data } = await api.get(path, { params: { lang }, responseType: 'blob', signal: controller.signal })
      if (controller.signal.aborted) return
      if (data.type !== 'application/pdf') throw new Error('Unexpected document format')
      const url = URL.createObjectURL(data)
      const link = document.createElement('a')
      link.href = url
      link.download = `Forest-Guard-${String(reference).replace(/[^a-zA-Z0-9-]/g, '-')}.pdf`
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (request.current === controller) {
        request.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }

  return <div>
    <button type="button" className="btn btn-outline" disabled={busy} aria-busy={busy} onClick={download}>
      <Download size={16} aria-hidden="true" />{t(busy ? 'Preparing PDF…' : 'Download PDF')}
    </button>
    {failed && <p role="alert" className="mt-1 text-sm text-danger-2">{t('Could not download the PDF. Try again.')}</p>}
  </div>
}

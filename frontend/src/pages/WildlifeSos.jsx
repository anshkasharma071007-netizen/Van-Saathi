import { useEffect, useRef, useState } from 'react'
import { Copy, MapPin, Phone, ShieldAlert } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../api/client'
import DownloadPdf from '../components/DownloadPdf'
import MapView from '../components/MapView'
import RefreshButton from '../components/RefreshButton'
import { SOS_CHANGED } from '../components/SosIndicator'
import { Badge, ErrorBox, PageHeader } from '../components/ui'
import { useApi } from '../hooks/useApi'
import { useLanguage } from '../i18n'

export default function WildlifeSos() {
  const { t, term, dateTime, errorText } = useLanguage()
  const [params, setParams] = useSearchParams()
  const [offset, setOffset] = useState(0)
  const selected = params.get('id')
  const queue = useApi(`/api/sos?offset=${offset}`, { interval: 5000 })
  const detail = useApi(selected ? `/api/sos/${encodeURIComponent(selected)}` : null, { interval: 5000 })
  return <div className="space-y-4">
    <PageHeader title={t('Emergency SOS')} actions={<RefreshButton onClick={() => { queue.reload(); detail.reload() }} loading={queue.loading || detail.loading} />} />
    {queue.error && <ErrorBox message={errorText(queue.error)} onRetry={queue.reload} />}
    <section className="space-y-2" aria-label={t('Emergency queue')}>
      {queue.data?.items.map(item => <button key={item.id} type="button" aria-pressed={selected === item.id}
        className={`flex w-full flex-wrap items-center gap-3 rounded-xl border p-4 text-left ${item.status === 'pending'
          ? 'border-danger-line-1 bg-danger-surface-1 text-danger-2' : 'border-line-6 bg-raised text-ink'}`}
        onClick={() => setParams({ id: item.id })}>
        <ShieldAlert size={21} aria-hidden="true" />
        <span className="min-w-36 flex-1"><strong className="block">{item.citizen_name}</strong>
          <span className="break-all text-xs">{item.reference_code} · {dateTime(item.submitted_at)}</span></span>
        {item.delayed && <Badge tone="warning">{t('Delayed SOS')}</Badge>}
        <Badge tone={item.status === 'pending' ? 'danger' : item.status === 'resolved' ? 'success' : 'warning'}>{term('sosStatus', item.status)}</Badge>
      </button>)}
      {queue.data?.items.length === 0 && <p className="rounded-xl border border-line-6 bg-raised p-4 text-sm text-muted-3">{t('No SOS records found.')}</p>}
      {(offset > 0 || queue.data?.next_offset != null) && <div className="flex gap-2">
        <button type="button" className="btn btn-outline" disabled={!offset} onClick={() => setOffset(value => Math.max(0, value - 25))}>{t('Previous')}</button>
        <button type="button" className="btn btn-outline" disabled={queue.data?.next_offset == null}
          onClick={() => setOffset(queue.data.next_offset)}>{t('Next')}</button>
      </div>}
    </section>
    {selected && detail.error && <ErrorBox message={errorText(detail.error)} onRetry={detail.reload} />}
    {selected && !detail.error && detail.data && <SosDetail key={selected} item={detail.data}
      refresh={async () => {
        window.dispatchEvent(new Event(SOS_CHANGED))
        await Promise.all([detail.reload(), queue.reload()])
      }} />}
  </div>
}

function SosDetail({ item, refresh }) {
  const { t, term, dateTime, errorText } = useLanguage()
  const [map, setMap] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [clipboard, setClipboard] = useState('')
  const hasFix = item.lat != null && item.lon != null
  const title = useRef(null)
  useEffect(() => { title.current?.focus() }, [])
  async function update(action) {
    setBusy(true)
    setError('')
    try {
      await api.patch(`/api/sos/${item.id}`, { action, note })
      setNote('')
      await refresh()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  async function copyPhone() {
    try {
      await navigator.clipboard.writeText(item.contact_phone)
      setClipboard('Phone number copied.')
    } catch {
      setClipboard('Could not copy the phone number.')
    }
  }
  return <section className="space-y-4 rounded-xl border border-line-6 bg-raised p-4 sm:p-6" aria-labelledby="emergency-details">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id="emergency-details" tabIndex={-1} ref={title} className="text-xl font-semibold text-ink">{t('Emergency details')}</h2>
        <p className="break-all text-sm text-muted-3">{item.reference_code}</p></div>
      <DownloadPdf path={`/api/sos/${item.id}/pdf`} reference={item.reference_code} />
    </div>
    {item.delayed && <Badge tone="warning">{t('Delayed SOS')}</Badge>}
    {!hasFix && <p className="text-sm text-danger-2">{t('Emergency location unavailable. Call the citizen to confirm their location.')}</p>}
    {hasFix && item.location_stale && <p className="text-sm text-danger-2">
      {t(item.location_source === 'recent' ? 'Recent GPS fix from before or during activation.' : 'GPS fix from the time of activation.')}
      {' '}{t('Call the citizen to confirm their current location.')}
    </p>}
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      {[
        [t('Citizen name'), item.citizen_name],
        [t('Phone number'), item.contact_phone],
        [t('Jurisdiction'), item.jurisdiction || t('Central administration')],
        [t('Status'), term('sosStatus', item.status)],
        ...(hasFix ? [
          [t('Location'), `${item.lat.toFixed(6)}, ${item.lon.toFixed(6)}`],
          [t('Location accuracy'), t('±{meters} m', { meters: Math.round(item.accuracy_m) })],
          [t('Location acquired'), dateTime(item.acquired_at)],
        ] : []),
        [t('Activated'), dateTime(item.event_at)],
        [t('Received by server'), dateTime(item.submitted_at)],
      ].map(([label, value]) => <div key={label}><dt className="text-muted-3">{label}</dt><dd className="font-semibold text-ink">{value}</dd></div>)}
    </dl>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn btn-outline" onClick={copyPhone}><Copy size={16} aria-hidden="true" />{t('Copy phone number')}</button>
      <a className="btn btn-outline" href={`tel:${item.contact_phone}`}><Phone size={16} aria-hidden="true" />{t('Call citizen')}</a>
      {hasFix && <button type="button" className="btn btn-outline" aria-expanded={map} onClick={() => setMap(value => !value)}>
        <MapPin size={16} aria-hidden="true" />{t(map ? 'Hide map' : 'View on map')}
      </button>}
      {clipboard && <span role="status" className="text-sm">{t(clipboard)}</span>}
    </div>
    {map && hasFix && <MapView label={t('Emergency location map')} focus={[item.lat, item.lon, 14]}
      selectedPosition={item} showLegend={false} height="300px" />}
    <div>
      <h3 className="font-semibold text-ink">{t('Activity history')}</h3>
      <ol className="mt-2 space-y-2 border-l border-line-6 pl-3 text-sm">
        {item.events.map(event => <li key={event.event}>
          <strong>{term('sosEvent', event.event)}</strong> · <time dateTime={event.at}>{dateTime(event.at)}</time>
          {event.officer && <p>{event.officer}</p>}
          {event.note && <p className="whitespace-pre-wrap break-words">{event.note}</p>}
        </li>)}
      </ol>
    </div>
    {item.status !== 'resolved' && <form className="space-y-3" onSubmit={event => {
      event.preventDefault()
      void update(item.status === 'pending' ? 'acknowledge' : 'resolve')
    }}>
      <label className="block text-sm font-semibold text-ink">{t('Officer remarks')}
        <textarea className="mt-1 block w-full rounded-lg border border-line-6 bg-sand p-2" value={note}
          maxLength={2000} rows={3} onChange={event => setNote(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-danger-2">{errorText(error)}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {t(item.status === 'pending' ? 'Acknowledge SOS' : 'Resolve SOS')}
      </button>
    </form>}
  </section>
}

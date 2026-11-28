import { useLanguage } from '../i18n'
import EvidenceImage from '../components/EvidenceImage'
import MapView from '../components/MapView'
import { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  Cpu,
  FileImage,
  Loader2,
  ScanSearch,
  ShieldCheck,
  UploadCloud,
  Video,
  X,
} from 'lucide-react'
import api, { errorMessage } from '../api/client'
import { useApi } from '../hooks/useApi'
import { DetectionTable, CameraStatusCard } from '../components/cards'
import {
  Badge,
  ErrorBox,
  Loading,
  PageHeader,
  SectionTitle,
  SpeciesTag,
} from '../components/ui'
import { confidencePercent } from '../utils/format'
import { useAuth } from '../context/AuthContext'

const STATION_LOCATION_LAYERS = { jurisdiction: true }

function StationForm({ onRegistered }) {
  const { t } = useLanguage()
  const jurisdictions = useApi('/api/operations/map/jurisdictions')
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [jurisdictionId, setJurisdictionId] = useState('')
  const [manual, setManual] = useState(false)
  const [coordinates, setCoordinates] = useState({ lat: '', lon: '' })
  const areas = jurisdictions.data?.items ?? []
  const jurisdiction = areas.find(area => String(area.id) === jurisdictionId) ?? areas[0]
  const lat = Number(coordinates.lat)
  const lon = Number(coordinates.lon)
  const hasLatitude = coordinates.lat.trim() !== '' && Number.isFinite(lat) && Math.abs(lat) <= 90
  const hasLongitude = coordinates.lon.trim() !== '' && Number.isFinite(lon) && Math.abs(lon) <= 180
  const position = hasLatitude && hasLongitude ? { lat, lon } : null

  async function register(event) {
    event.preventDefault()
    if (saving.current || !jurisdiction) return
    const name = new FormData(event.currentTarget).get('name').trim()
    if (!name) {
      setError('Enter a name for the camera station.')
      return
    }
    if (!position) {
      setError(!manual ? 'Select a station location on the map.'
        : !hasLatitude ? 'Enter a latitude between −90 and 90.'
          : 'Enter a longitude between −180 and 180.')
      return
    }
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const { data } = await api.post('/api/cameras', {
        name, ...position, jurisdiction_id: jurisdiction.id,
      })
      onRegistered(data.code)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <form onSubmit={register} noValidate className="mt-3 space-y-3 rounded-xl border border-line-8 p-3">
      {jurisdictions.loading && !jurisdictions.data && <Loading label={t('Loading jurisdictions…')} height="h-24" />}
      {jurisdictions.error && <ErrorBox message={jurisdictions.error} onRetry={jurisdictions.reload} />}
      {jurisdictions.data && !jurisdiction && <p className="text-sm">{t('No map jurisdiction is assigned or available.')}</p>}
      {jurisdiction && <>
        <fieldset disabled={busy} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="field-label">{t('Station name')}
              <input className="field" name="name" required maxLength={120} onChange={() => setError(null)} />
            </label>
            <label className="field-label">{t('Jurisdiction')}
              <select className="field" value={jurisdiction.id} onChange={event => {
                setJurisdictionId(event.target.value)
                setCoordinates({ lat: '', lon: '' })
                setError(null)
              }}>
                {areas.map(area => <option key={area.id} value={area.id}>{area.name}</option>)}
              </select>
            </label>
          </div>
          <p className="text-[11px] text-muted-9">{t('Use the actual camera location. Select a point inside the outlined jurisdiction.')}</p>
          <MapView jurisdiction={jurisdiction} layers={STATION_LOCATION_LAYERS} height="300px" showLegend={false}
            label={t('Camera station location map')} selectedPosition={position}
            onSelectPosition={busy ? undefined : point => {
              setCoordinates({ lat: point.lat.toFixed(7), lon: point.lon.toFixed(7) })
              setError(null)
            }} />
          {position && <p className="font-mono text-xs text-muted-3" aria-live="polite">
            {t('Selected coordinates · {lat}, {lon}', coordinates)}
          </p>}
          <button type="button" className="btn-ghost" aria-expanded={manual} onClick={() => {
            setManual(!manual)
            setError(null)
          }}>{t(manual ? 'Hide manual coordinates' : 'Enter coordinates manually')}</button>
          {manual && <div className="grid gap-3 sm:grid-cols-2">
            {[['lat', 'Latitude', 90], ['lon', 'Longitude', 180]].map(([key, label, limit]) => (
              <label key={key} className="field-label">{t(label)}
                <input className="field" name={key} inputMode="decimal" type="number" step="any" min={-limit} max={limit}
                  value={coordinates[key]} onChange={event => {
                    setCoordinates({ ...coordinates, [key]: event.target.value })
                    setError(null)
                  }} />
              </label>
            ))}
          </div>}
        </fieldset>
        <button type="submit" className="btn-outline" disabled={busy}>
          {busy ? t('Registering station…') : t('Register station')}
        </button>
      </>}
      {error && <div role="alert"><ErrorBox message={error} /></div>}
    </form>
  )
}

export default function LiveMonitoring() {
  const { t, dateTime, term } = useLanguage()
  const { canReview } = useAuth()
  const cameras = useApi('/api/cameras')
  const ai = useApi('/api/ai/status')
  const recent = useApi('/api/detections?page_size=8')
  const fileRef = useRef(null)
  const uploadInFlight = useRef(false)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [cameraCode, setCameraCode] = useState('')
  const [showStationForm, setShowStationForm] = useState(false)
  const [notes, setNotes] = useState('')
  const [dragging, setDragging] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [sent, setSent] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)

  const engine = ai.data
  const engineReady = engine?.loaded
  const checkingEngine = ai.loading && !engine
  const uploadLimit = engine?.upload_limit_mb ?? 25
  const hasStations = Boolean(cameras.data?.items?.length)
  const selectedStation = cameras.data?.items?.find((camera) => camera.code === cameraCode)
  const uploaded = result?.stored || []
  const isVideo = file?.type.startsWith('video/')

  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const selectFile = (next) => {
    if (!next || !engineReady || uploadInFlight.current) return
    setError(null)
    setResult(null)
    if (!next.size || next.size > uploadLimit * 1024 * 1024 || !engine?.allowed_media?.includes(next.type)) {
      setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      setError(!next.size ? 'The uploaded file was empty.' : next.size > uploadLimit * 1024 * 1024
        ? `File exceeds the ${uploadLimit} MB upload limit.`
        : 'Upload a JPEG/PNG/WebP image or MP4/MOV/WebM video.')
      return
    }
    setFile(next)
    if (!cameraCode && cameras.data?.items?.length === 1) setCameraCode(cameras.data.items[0].code)
  }

  const onDrop = (event) => {
    event.preventDefault()
    setDragging(false)
    selectFile(event.dataTransfer.files?.[0])
  }

  const clearFile = () => {
    setFile(null)
    setPreview(null)
    setResult(null)
    setError(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  const analyze = async () => {
    if (uploadInFlight.current || !engineReady || !file || !selectedStation || result) return
    uploadInFlight.current = true
    setAnalyzing(true)
    setError(null)
    setSent(false)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('camera_code', cameraCode)
      if (notes) form.append('notes', notes)
      const response = await api.post('/api/detections/upload', form, {
        onUploadProgress: ({ progress }) => {
          if (progress === 1) setSent(true)
        },
        timeout: 300000,
      })
      setResult(response.data)
      recent.reload()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      uploadInFlight.current = false
      setAnalyzing(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={t('Field inputs · AI inference')}
        title={t('From camera frame to risk signal')}
        description={t('Upload a camera-trap image or short video for real two-stage inference: open-vocabulary localisation followed by zero-shot animal classification.')}
        actions={
          <Badge tone={engineReady ? 'forest' : checkingEngine ? 'neutral' : 'warning'} dot>
            {engineReady ? t('AI engine ready · {device}', { device: engine.device })
              : t(checkingEngine ? 'Checking engine' : 'Engine unavailable')}
          </Badge>
        }
      />

      <div className="grid gap-4 xl:grid-cols-12">
        <section className="card p-5 xl:col-span-8">
          <SectionTitle
            title={t('Media analyser')}
            subtitle={t('JPEG, PNG, WebP or a short MP4/MOV/WebM clip')}
            action={<span className="font-mono text-[9.5px] uppercase tracking-wider text-muted-16">{t('max {size} MB', { size: uploadLimit })}</span>}
          />

          <div
            className={`mt-4 rounded-2xl border-2 border-dashed p-5 transition ${dragging ? 'border-forest-500 bg-success-surface-5' : 'border-control-line-1 bg-inset-13'
              }`}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            {file ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <div className="relative h-28 w-full overflow-hidden rounded-xl border border-control-line-7 bg-inset-4 sm:w-40">
                  {preview && !isVideo ? (
                    <img src={preview} alt={t('Selected upload preview')} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-1 text-muted-6">
                      <Video className="h-6 w-6" />
                      <span className="text-[10px] font-semibold uppercase tracking-wider">{t('Video file')}</span>
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <FileImage className="h-4 w-4 text-success-5" />
                    <span className="truncate text-[12.5px] font-semibold text-ink">{file.name}</span>
                  </div>
                  <div className="mt-1 text-[10.5px] text-muted-9">
                    {(file.size / (1024 * 1024)).toFixed(2)} MB · {file.type}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className="btn-outline !px-3 !py-1.5 !text-[11px]" disabled={analyzing || !engineReady} onClick={() => fileRef.current?.click()}>
                      {t('Replace')}
                    </button>
                    <button type="button" className="btn-ghost !px-3 !py-1.5 !text-[11px]" disabled={analyzing} onClick={clearFile}>
                      <X className="h-3 w-3" /> {t('Clear')}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!engineReady}
                onClick={() => fileRef.current?.click()}
                className="flex w-full flex-col items-center justify-center gap-2 py-6 text-center"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-raised text-success-7 shadow-sm">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <div className="text-[13px] font-semibold text-ink">{t('Drop an image or video, or browse files')}</div>
                <div className="max-w-sm text-[10.5px] leading-relaxed text-muted-9">
                  {t('Use a wildlife photo or video footage. Uploads and annotations are stored as private evidence.')}
                </div>
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept={engine?.allowed_media?.join(',')}
              disabled={analyzing || !engineReady}
              className="hidden"
              onChange={(event) => selectFile(event.target.files?.[0])}
            />
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="camera">
                {t('Attribute to station')}
              </label>
              <select id="camera" className="field" value={cameraCode} disabled={analyzing || !hasStations} onChange={(event) => setCameraCode(event.target.value)}>
                <option value="">{t('Choose a camera station')}</option>
                {cameras.data?.items?.map((camera) => (
                  <option key={camera.id} value={camera.code}>
                    {camera.code} · {camera.is_demo
                      ? t('Demonstration station {number} · {jurisdiction}', {
                        number: camera.code.split('-').at(-1), jurisdiction: camera.zone,
                      })
                      : camera.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="notes">
                {t('Field note (optional)')}
              </label>
              <input
                id="notes"
                className="field"
                value={notes}
                disabled={analyzing}
                onChange={(event) => setNotes(event.target.value)}
                placeholder={t('e.g. Night capture, buffer track')}
              />
            </div>
          </div>

          {selectedStation?.is_demo && <p className="mt-3 text-[11px] text-muted-9">
            {t('This demonstration station runs real AI. Its results are saved as demonstrations.')}
          </p>}

          {cameras.data && !hasStations && (
            <p className="mt-3 text-[11px] text-muted-9">
              {t(canReview ? 'No camera stations are available. Register a station to analyse media.'
                : 'No camera stations are available. Ask a range officer to register one.')}
            </p>
          )}
          {canReview && cameras.data && !analyzing && (
            <>
              <button type="button" className="btn-ghost mt-2" aria-expanded={showStationForm}
                onClick={() => setShowStationForm((show) => !show)}>
                {t(showStationForm ? 'Cancel' : 'Register a camera station')}
              </button>
              {showStationForm && <StationForm onRegistered={(code) => {
                setCameraCode(code)
                setShowStationForm(false)
                cameras.reload()
              }} />}
            </>
          )}

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-[10px] leading-relaxed text-muted-9">
              {t('Animal labels are only applied above a calibrated confidence floor. Low-confidence crops are recorded as')} <span className="font-semibold">{t('unidentified')}</span>.
            </div>
            <button type="button" className="btn-primary shrink-0" onClick={analyze} disabled={analyzing || !file || !engineReady || !selectedStation || Boolean(result) || showStationForm}>
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
              {analyzing ? t('Analysing…') : t('Run AI analysis')}
            </button>
          </div>

          {analyzing && (
            <div role="status" className="mt-4 rounded-xl border border-success-line-3 bg-success-surface-5 p-4">
              <div className="flex items-center gap-2 text-[11.5px] font-semibold text-success-9">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t(sent ? 'Analysing media and saving results…' : 'Uploading media…')}
              </div>
            </div>
          )}

          {error && (
            <div className="mt-4">
              <ErrorBox message={error} />
            </div>
          )}
        </section>

        <aside className="space-y-4 xl:col-span-4">
          <section className="card p-5">
            <SectionTitle title={t('Inference engine')} subtitle={t('Actual local model configuration')} />
            {checkingEngine ? (
              <Loading label={t('Loading engine status…')} height="h-40" />
            ) : engine ? (
              <div className="mt-3 space-y-2.5">
                <div className="flex items-center justify-between rounded-lg bg-inset-12 px-3 py-2">
                  <span className="text-[10.5px] text-muted-5">{t('Mode')}</span>
                  <span className="font-mono text-[10.5px] font-semibold text-success-8">{engine.mode}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-inset-12 px-3 py-2">
                  <span className="text-[10.5px] text-muted-5">{t('Weights loaded')}</span>
                  <span className="font-mono text-[10.5px] font-semibold text-success-8">
                    {engine.loaded ? t('yes') : t('Unavailable')}
                  </span>
                </div>
                {engine.device && (
                  <div className="flex items-center justify-between rounded-lg bg-inset-12 px-3 py-2">
                    <span className="text-[10.5px] text-muted-5">{t('Device')}</span>
                    <span className="font-mono text-[10.5px] font-semibold text-success-8">{engine.device}</span>
                  </div>
                )}
                <div className="rounded-lg border border-line-10 px-3 py-2">
                  <div className="text-[9px] uppercase tracking-[0.14em] text-muted-16">{t('Stage 1')}</div>
                  <div className="mt-0.5 text-[10.5px] font-medium leading-relaxed text-secondary-3">
                    {t(engine.detector || 'YOLO-World open-vocabulary animal localisation')}
                  </div>
                </div>
                <div className="rounded-lg border border-line-10 px-3 py-2">
                  <div className="text-[9px] uppercase tracking-[0.14em] text-muted-16">{t('Stage 2')}</div>
                  <div className="mt-0.5 text-[10.5px] font-medium leading-relaxed text-secondary-3">
                    {t(engine.classifier?.replace(/\bspecies\b/i, 'animal') || 'CLIP zero-shot animal classifier')}
                  </div>
                </div>
                {engine.message && (
                  <div className="rounded-lg border border-warning-line-2 bg-warning-surface-3 px-3 py-2 text-[10px] leading-relaxed text-warning-3">
                    {t(engine.message)}
                  </div>
                )}
                <div className="rounded-lg bg-forest-900 px-3 py-2.5 text-[9.5px] leading-relaxed text-forest-100/70">
                  {t(engine.confidence_note || engine.method)}
                </div>
              </div>
            ) : (
              <ErrorBox message="Engine status unavailable." onRetry={ai.reload} />
            )}
          </section>

          <section className="card p-5">
            <SectionTitle title={t('Validated classes')} subtitle={t('Only these labels are emitted')} />
            <div className="mt-3 flex flex-wrap gap-1.5">
              {ai.data?.supported_species?.map((species) => (
                <SpeciesTag key={species.key} species={species.key} name={species.name} color={species.color} />
              ))}
              <span className="inline-flex items-center gap-2 rounded-full border border-line-6 bg-raised/80 px-2.5 py-1 text-[11px] font-semibold text-secondary-12">
                <span className="h-2 w-2 rounded-full bg-[#64748B]" /> {t('Unidentified fallback')}
              </span>
            </div>
            <div className="mt-3 text-[9.5px] leading-relaxed text-muted-9">
              {t('The classifier is zero-shot: it can mislabel similar-looking animals. Always treat detections as decision support, not a confirmed identification.')}
            </div>
          </section>

          <section className="card-dark relative overflow-hidden p-5">
            <img src="/images/forest.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-20" />
            <div className="absolute inset-0 bg-gradient-to-t from-forest-950 to-forest-950/60" />
            <div className="relative z-10">
              <div className="flex items-center gap-2 text-[9px] font-semibold uppercase tracking-[0.18em] text-lime/80">
                <ShieldCheck className="h-3 w-3" /> {t('Storage & privacy')}
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-forest-100/70">
                {t('Monitoring evidence, exact detection coordinates and station locations are restricted to authorized accounts.')}
              </p>
            </div>
          </section>
        </aside>
      </div>

      {result && (
        <section className="card overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-line-10 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="eyebrow">{t('Analysis complete')}</div>
              <h2 className="mt-1 font-display text-[20px] text-ink">
                {result.analysis.detections?.length
                  ? term('species', result.analysis.detections[0].species) : t('No animal above threshold')}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="forest" dot>
                {result.analysis.elapsed_seconds}{t('s inference')}
              </Badge>
              <Badge tone="neutral">{t(isVideo ? 'Video' : 'Image')}</Badge>
              {result.camera?.is_demo && <Badge tone="warning">{t('Demonstration upload')}</Badge>}
              <Badge tone="warning">{t('not a live feed')}</Badge>
            </div>
          </div>
          <div className="grid gap-5 p-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <div className="overflow-hidden rounded-xl border border-control-line-7 bg-inset-4">
                {result.analysis.annotated_url ? (
                  <EvidenceImage
                    path={result.analysis.annotated_url}
                    alt={t('Annotated AI analysis result')}
                    unavailable={<p className="p-4 text-sm">{t('Annotated evidence could not be loaded.')}</p>}
                    className="max-h-[460px] w-full object-contain"
                  />
                ) : isVideo ? (
                  <video controls src={preview} className="max-h-[460px] w-full" aria-label={t('Uploaded media')} />
                ) : (
                  <img
                    src={preview}
                    alt={t('Uploaded media')}
                    className="max-h-[460px] w-full object-contain"
                  />
                )}
              </div>
              <div className="mt-2 flex items-center justify-between text-[9.5px] text-muted-13">
                <span>{result.analysis.annotated_url && (isVideo
                  ? t('Annotated sample · frame {frame}', { frame: result.analysis.annotated_frame })
                  : t('Annotated copy generated by the local pipeline.'))}</span>
                <span className="font-mono">{t('stored')} {uploaded.length} {t('record(s)')}</span>
              </div>
              {result.analysis.warnings?.length > 0 && (
                <div className="mt-2 rounded-lg border border-warning-line-2 bg-warning-surface-3 px-3 py-2 text-[10px] leading-relaxed text-warning-3">
                  {result.analysis.warnings.map((warning) => t(warning)).join(' ')}
                </div>
              )}
              {result.analysis.frame_samples?.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {result.analysis.frame_samples.map((frame) => (
                    <span key={frame.frame} className="rounded-md bg-inset-1 px-2 py-1 font-mono text-[9px] text-secondary-14">
                      {t('frame')} {frame.frame} · {frame.seconds}{t('s ·')} {frame.detections} {t('det.')}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="lg:col-span-5">
              <div className="text-[9px] font-semibold uppercase tracking-[0.16em] text-muted-16">{t('Detections returned')}</div>
              <div className="mt-2 space-y-2">
                {result.analysis.detections?.length ? (
                  result.analysis.detections.map((detection, index) => (
                    <div key={`${detection.species}-${index}`} className="rounded-xl border border-line-8 bg-raised/70 p-3">
                      <div className="flex items-center justify-between">
                        <SpeciesTag species={detection.species} />
                        <span className="font-mono text-[10px] font-semibold text-success-8">
                          {confidencePercent(detection.confidence)}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 text-[9.5px] text-muted-5">
                        <div>
                          {t('AI confidence')}
                          <div className="font-mono text-[10.5px] font-semibold text-ink">
                            {confidencePercent(detection.species_confidence)}
                          </div>
                        </div>
                        <div>
                          {t('Detector confidence')}
                          <div className="font-mono text-[10.5px] font-semibold text-ink">
                            {confidencePercent(detection.detector_confidence)}
                          </div>
                        </div>
                      </div>
                      <div className="mt-1.5 text-[9px] text-muted-13">
                        {detection.is_full_frame ? t('Full-frame classification fallback') : t('Localised bounding box')}
                        {isVideo && ` · ${t('Frame {frame} at {seconds} s', { frame: detection.frame_index, seconds: detection.video_seconds })}`}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-control-line-5 px-4 py-6 text-center text-[11px] text-muted-8">
                    {t('No animal was detected above the confidence floor. Nothing was stored as a detection.')}
                  </div>
                )}
              </div>
              {uploaded.length > 0 && (
                <div className="mt-3 rounded-xl border border-line-8 bg-inset-13 p-3">
                  <div className="text-[9px] font-semibold uppercase tracking-[0.16em] text-muted-16">
                    {t('Stored records')}
                  </div>
                  <div className="mt-1.5 space-y-1">
                    {uploaded.map((record) => (
                      <div key={record.id} className="flex items-center justify-between text-[10.5px]">
                        <span className="text-secondary-4">
                          <span className="font-mono">#{record.id}</span> · {term('species', record.species, record.species_name)}
                        </span>
                        <span className="font-mono text-[9.5px] text-muted-5">
                          {t('risk')} {Math.round(record.risk_score)} · {term('risk', record.risk_level)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-[9px] leading-relaxed text-muted-9">
                    {t('Stored at')} {dateTime(uploaded[0].detected_at)} {t('and included in the detection history.')}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      <section className="card p-5">
        <SectionTitle
          title={t('Camera station registry')}
          subtitle={t('Stations available to your authority account')}
          action={
            cameras.data ? (
              <div className="flex gap-1.5">
                <Badge tone="forest">{cameras.data.summary.online} {t('online')}</Badge>
                <Badge tone="warning">{cameras.data.summary.maintenance} {t('maintenance')}</Badge>
                <Badge tone="danger">{cameras.data.summary.offline} {t('offline')}</Badge>
              </div>
            ) : null
          }
        />
        {cameras.loading && !cameras.data ? (
          <div className="mt-4">
            <Loading label={t('Loading station registry…')} height="h-48" />
          </div>
        ) : cameras.error ? (
          <div className="mt-4">
            <ErrorBox message={cameras.error} onRetry={cameras.reload} />
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {cameras.data?.items?.map((camera) => (
              <CameraStatusCard key={camera.id} camera={camera} lastDetection={camera.last_detection_at} />
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-4 xl:grid-cols-12">
        <section className="card p-5 xl:col-span-8">
          <SectionTitle
            title={t('Recent detections')}
            subtitle={t('Every record carries source, confidence and risk context')}
            action={<Badge tone="neutral">{t('latest 8')}</Badge>}
          />
          <div className="mt-3">
            {recent.loading && !recent.data ? (
              <Loading height="h-64" />
            ) : recent.error ? (
              <ErrorBox message={recent.error} onRetry={recent.reload} />
            ) : (
              <DetectionTable items={recent.data?.items || []} />
            )}
          </div>
        </section>
        <section className="card p-5 xl:col-span-4">
          <SectionTitle title={t('Processing notes')} subtitle={t('What this module does and does not do')} />
          <div className="mt-3 space-y-2.5 text-[11px] leading-relaxed text-secondary-10">
            {[
              [t('Images'), t('One localisation and classification pass. An annotated copy is stored.')],
              [t('Video'), t('Up to five frames are sampled. This is not continuous tracking.')],
              [t('Confidence'), t('Animal labels require a calibrated CLIP floor; otherwise unidentified.')],
              [t('Tracking'), t('Inferred only from sequential camera records, never from GPS.')],
              [t('Privacy'), t('Exact camera and detection positions stay behind guard authentication.')],
            ].map(([title, detail]) => (
              <div key={title} className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-6" />
                <div>
                  <span className="font-semibold text-ink">{t(title)}. </span>
                  {detail}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 flex items-center gap-2 rounded-lg bg-inset-1 px-3 py-2 text-[9.5px] text-muted-5">
            <Cpu className="h-3.5 w-3.5" /> {t('Local CPU inference · on-premise execution')}
          </div>
        </section>
      </div>
    </div>
  )
}

import { ShieldAlert } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { NavLink } from 'react-router-dom'
import { useApi } from '../hooks/useApi'
import { useLanguage } from '../i18n'

export const SOS_CHANGED = 'fg-sos-changed'

export default function SosIndicator() {
  const { t } = useLanguage()
  const { data, reload } = useApi('/api/sos/count', { interval: 5000, pollWhenHidden: true })
  const latest = useRef(undefined)
  const audio = useRef(null)

  useEffect(() => {
    function unlock() {
      const AudioContext = window.AudioContext || window.webkitAudioContext
      if (!AudioContext) return
      try {
        audio.current ??= new AudioContext()
        if (audio.current.state !== 'running') void audio.current.resume().catch(() => {})
      } catch {
        // The visual count remains available when browser sound is blocked.
      }
    }
    window.addEventListener('click', unlock)
    window.addEventListener('keydown', unlock)
    window.addEventListener(SOS_CHANGED, reload)
    return () => {
      window.removeEventListener('click', unlock)
      window.removeEventListener('keydown', unlock)
      window.removeEventListener(SOS_CHANGED, reload)
      if (audio.current) void audio.current.close().catch(() => {})
      audio.current = null
    }
  }, [reload])

  useEffect(() => {
    if (!data) return
    const incoming = latest.current !== undefined && data.latest !== null && latest.current !== data.latest
      && data.latest_pending
    latest.current = data.latest
    const context = audio.current
    if (!incoming || context?.state !== 'running') return
    const start = context.currentTime
    for (const [index, frequency] of [660, 880, 660].entries()) {
      const tone = context.createOscillator()
      const envelope = context.createGain()
      const offset = start + index * 0.22
      tone.frequency.value = frequency
      envelope.gain.setValueAtTime(0, offset)
      envelope.gain.linearRampToValueAtTime(0.15, offset + 0.025)
      envelope.gain.linearRampToValueAtTime(0, offset + 0.18)
      tone.connect(envelope).connect(context.destination)
      tone.start(offset)
      tone.stop(offset + 0.18)
      tone.onended = () => { tone.disconnect(); envelope.disconnect() }
    }
  }, [data])

  return <NavLink to="/sos" className={`operations-control ${data?.pending ? 'sos-indicator-active' : ''}`}
    aria-label={data ? t('Wildlife SOS, {count} awaiting acknowledgement', { count: data.pending }) : t('Wildlife SOS')} title={t('Wildlife SOS')}>
    <ShieldAlert size={18} aria-hidden="true" /><span className="hidden text-xs font-semibold sm:inline">SOS</span>
    {data?.pending > 0 && <span className="text-xs font-semibold tabular-nums">{data.pending}</span>}
  </NavLink>
}

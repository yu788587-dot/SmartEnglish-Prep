import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate, useParams } from 'react-router-dom'
import { Button, Popover, Select, Slider, Spin, Typography } from 'antd'
import {
  ArrowLeftOutlined,
  CaretRightOutlined,
  ExpandOutlined,
  PauseOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { db, LOCAL_USER_ID, newId } from '@/db'
import {
  type ListeningPrefs,
  clampFontSize,
  clampLineHeight,
  loadListeningPrefs,
  saveListeningPrefs,
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  LINE_HEIGHT_MIN,
  LINE_HEIGHT_MAX,
} from '@/utils/listening-prefs'
import { estimateWordTimings, activeWordCount } from '@/utils/subtitle-timing'
import './listening.css'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

function fmt(t: number): string {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export default function ListeningWorkPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id = '' } = useParams()

  const material = useLiveQuery(() => db.listeningMaterials.get(id), [id])

  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [loopA, setLoopA] = useState<number | null>(null)
  const [loopB, setLoopB] = useState<number | null>(null)
  const [cueStarts, setCueStarts] = useState<Record<number, number>>({})

  // M17: 偏好(字号 / 字体 / 行距 / 沉浸默认)
  const [prefs, setPrefs] = useState<ListeningPrefs | null>(null)
  const [immersive, setImmersive] = useState(false)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const loopRef = useRef<{ a: number | null; b: number | null }>({ a: null, b: null })
  loopRef.current = { a: loopA, b: loopB }
  const mountedAt = useMemo(() => new Date().toISOString(), [])
  const trackRef = useRef<HTMLDivElement | null>(null)
  const prefsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 加载偏好
  useEffect(() => {
    void loadListeningPrefs().then((p) => {
      setPrefs(p)
      setImmersive(p.immersive)
    })
  }, [])

  // 偏好变更后防抖存盘(0.6s)
  const updatePrefs = useCallback((patch: Partial<ListeningPrefs>) => {
    setPrefs((prev) => {
      if (!prev) return prev
      const next = { ...prev, ...patch }
      if (prefsSaveTimer.current) clearTimeout(prefsSaveTimer.current)
      prefsSaveTimer.current = setTimeout(() => {
        void saveListeningPrefs(next)
      }, 600)
      return next
    })
  }, [])

  // 音频 Blob → object URL;卸载时回收
  useEffect(() => {
    if (!material?.audioBlob) return
    const url = URL.createObjectURL(material.audioBlob)
    setObjectUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [material?.audioBlob])

  useEffect(() => {
    const audio = audioRef.current
    if (audio) audio.playbackRate = speed
  }, [speed])

  // 未离开即记录精听时长
  useEffect(() => {
    return () => {
      const duration = Math.round((Date.now() - new Date(mountedAt).getTime()) / 1000)
      if (duration >= 5) {
        void db.studySessions.put({
          id: newId(),
          userId: LOCAL_USER_ID,
          module: 'listening',
          startAt: mountedAt,
          durationS: duration,
        })
      }
    }
  }, [mountedAt])

  // 字幕:SRT 有 end;纯文本行由 cueStarts(播放中钉入)补起点,end = 下一句起点
  const cues = useMemo(() => {
    if (!material) return []
    return material.cues
      .map((c, i) => ({ ...c, index: i }))
      .map((c) => {
        const start = c.start ?? cueStarts[c.index] ?? null
        return { ...c, start }
      })
      .sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity))
      .map((c, i, arr) => ({
        ...c,
        end: c.end ?? arr[i + 1]?.start ?? null,
      }))
  }, [material, cueStarts])

  const activeIdx = useMemo(() => {
    let idx = -1
    cues.forEach((c, i) => {
      if (c.start !== null && c.start <= time) idx = i
    })
    return idx
  }, [cues, time])

  // M17: 当前句逐词时间窗(按句长估算)
  const wordTimings = useMemo(() => {
    if (activeIdx < 0) return null
    const cue = cues[activeIdx]
    if (!cue) return null
    return estimateWordTimings(cue)
  }, [cues, activeIdx])

  const highlightedWords = useMemo(() => {
    if (!wordTimings) return 0
    return activeWordCount(wordTimings, time)
  }, [wordTimings, time])

  function seek(t: number) {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, t)
    setTime(audio.currentTime)
  }

  function togglePlay() {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => undefined)
    else audio.pause()
  }

  function sentenceLoop() {
    const cur = cues[activeIdx]
    if (!cur || cur.start === null) return
    const end = cur.end ?? cur.start + 5
    setLoopA(cur.start)
    setLoopB(end)
    seek(cur.start)
    void audioRef.current?.play().catch(() => undefined)
  }

  function pinStart(index: number) {
    setCueStarts((prev) => ({ ...prev, [index]: time }))
  }

  function onTimeUpdate() {
    const audio = audioRef.current
    if (!audio) return
    const t = audio.currentTime
    setTime(t)
    const { a, b } = loopRef.current
    if (a !== null && b !== null && t >= b) {
      audio.currentTime = a
      setTime(a)
    }
  }

  // M17: 沉浸轨道自动居中当前句
  useEffect(() => {
    if (!immersive) return
    const track = trackRef.current
    if (!track) return
    const activeEl = track.querySelector<HTMLButtonElement>('.listen-track-cue.is-active')
    if (activeEl) {
      const trackWidth = track.clientWidth
      const elLeft = activeEl.offsetLeft
      const elWidth = activeEl.offsetWidth
      const targetScroll = elLeft - trackWidth / 2 + elWidth / 2
      track.scrollTo({ left: targetScroll, behavior: 'smooth' })
    }
  }, [activeIdx, immersive])

  // M17: 一键横屏(含降级路径)
  const toggleLandscape = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else {
        await document.documentElement.requestFullscreen()
      }
    } catch {
      // 全屏 API 不可用时静默降级:沉浸模式不依赖全屏
    }
    // 尝试锁定横屏(部分移动 WebView 支持;桌面浏览器通常不支持)
    const orientation = screen.orientation as
      | (ScreenOrientation & { lock?: (o: string) => Promise<void> })
      | undefined
    if (orientation?.lock) {
      try {
        await orientation.lock('landscape')
      } catch {
        // 锁定失败:用户手动旋转设备即可,沉浸模式照常可用
      }
    }
  }, [])

  // 偏好面板内容
  const prefsPanel = useMemo(() => {
    if (!prefs) return null
    return (
      <div className="listen-prefs-panel">
        <div className="listen-prefs-row">
          <span className="listen-prefs-label">{t('listening.work.fontSize')}</span>
          <Slider
            min={FONT_SIZE_MIN}
            max={FONT_SIZE_MAX}
            step={1}
            value={prefs.fontSize}
            onChange={(v) => updatePrefs({ fontSize: clampFontSize(v) })}
            style={{ flex: 1, minWidth: 120 }}
            tooltip={{ formatter: (v) => `${v}px` }}
          />
          <span className="listen-prefs-value">{prefs.fontSize}px</span>
        </div>
        <div className="listen-prefs-row">
          <span className="listen-prefs-label">{t('listening.work.fontFamily')}</span>
          <Select
            size="small"
            value={prefs.fontFamily}
            onChange={(v: 'serif' | 'sans') => updatePrefs({ fontFamily: v })}
            style={{ width: 100 }}
            options={[
              { value: 'serif', label: t('listening.work.fontSerif') },
              { value: 'sans', label: t('listening.work.fontSans') },
            ]}
          />
        </div>
        <div className="listen-prefs-row">
          <span className="listen-prefs-label">{t('listening.work.lineHeight')}</span>
          <Slider
            min={LINE_HEIGHT_MIN}
            max={LINE_HEIGHT_MAX}
            step={0.1}
            value={prefs.lineHeight}
            onChange={(v) => updatePrefs({ lineHeight: clampLineHeight(v) })}
            style={{ flex: 1, minWidth: 120 }}
            tooltip={{ formatter: (v) => v?.toFixed(1) }}
          />
          <span className="listen-prefs-value">{prefs.lineHeight.toFixed(1)}</span>
        </div>
        <div className="listen-prefs-row">
          <span className="listen-prefs-label">{t('listening.work.immersive')}</span>
          <Button
            size="small"
            type={prefs.immersive ? 'primary' : 'default'}
            onClick={() => updatePrefs({ immersive: !prefs.immersive })}
          >
            {prefs.immersive ? t('listening.work.immersive') : t('listening.work.exitImmersive')}
          </Button>
        </div>
      </div>
    )
  }, [prefs, t, updatePrefs])

  // 字体样式(沉浸与竖向都用)
  const fontStyle = useMemo(() => {
    if (!prefs) return undefined
    return {
      fontFamily: prefs.fontFamily === 'serif' ? 'var(--font-serif)' : 'var(--font-sans)',
      fontSize: `${prefs.fontSize}px`,
      lineHeight: String(prefs.lineHeight),
    } as React.CSSProperties
  }, [prefs])

  if (!material || !prefs) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Spin />
      </div>
    )
  }

  const currentCue = activeIdx >= 0 ? cues[activeIdx] : null
  const prevCue = activeIdx > 0 ? cues[activeIdx - 1] : null
  const nextCue = activeIdx >= 0 && activeIdx < cues.length - 1 ? cues[activeIdx + 1] : cues[0] ?? null

  // ——— 沉浸模式:横屏滚动字幕轨道 ———
  if (immersive) {
    return (
      <div className="listen-immersive">
        <div className="listen-immersive-top">
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => {
              setImmersive(false)
              updatePrefs({ immersive: false })
            }}
          >
            {t('listening.work.exitImmersive')}
          </Button>
          <span className="listen-immersive-title">{material.title}</span>
          <span className="listen-immersive-time">
            {fmt(time)} / {duration ? fmt(duration) : '--:--'}
          </span>
        </div>

        <div className="listen-track-wrap" style={fontStyle}>
          <div className="listen-track" ref={trackRef}>
            {cues.map((c, i) => {
              const isActive = i === activeIdx
              return (
                <button
                  key={i}
                  type="button"
                  className={`listen-track-cue${isActive ? ' is-active' : ''}`}
                  onClick={() => c.start !== null && seek(c.start)}
                  style={fontStyle}
                >
                  {isActive && wordTimings ? (
                    wordTimings.map((wt, wi) => (
                      <span
                        key={wi}
                        className={wi < highlightedWords ? 'word-done' : 'word-todo'}
                      >
                        {wt.word}{' '}
                      </span>
                    ))
                  ) : (
                    c.text
                  )}
                </button>
              )
            })}
          </div>
        </div>

        <div className="listen-immersive-bottom">
          {wordTimings && (
            <Typography.Text className="listen-estimated" type="secondary">
              {t('listening.work.estimated')}
            </Typography.Text>
          )}
          <div className="listen-controls listen-immersive-controls">
            <Button
              type="primary"
              size="large"
              icon={playing ? <PauseOutlined /> : <CaretRightOutlined />}
              onClick={togglePlay}
              aria-label="play"
            />
            <Select
              value={speed}
              onChange={setSpeed}
              size="small"
              style={{ width: 80 }}
              options={SPEEDS.map((s) => ({ value: s, label: `×${s}` }))}
            />
            <Button size="small" onClick={() => seek(time - 5)}>−5s</Button>
            <Button size="small" onClick={() => seek(time + 5)}>+5s</Button>
            <span className="listen-divider" aria-hidden />
            <Button
              size="small"
              onClick={() => prevCue && prevCue.start !== null && seek(prevCue.start)}
              disabled={activeIdx <= 0}
            >
              {t('listening.work.prevSentence')}
            </Button>
            <Button
              size="small"
              onClick={() => nextCue && nextCue.start !== null && seek(nextCue.start)}
              disabled={!nextCue}
            >
              {t('listening.work.nextSentence')}
            </Button>
            <Button size="small" onClick={sentenceLoop}>
              {t('listening.work.loopSentence')}
            </Button>
            {(loopA !== null || loopB !== null) && (
              <Button
                size="small"
                onClick={() => {
                  setLoopA(null)
                  setLoopB(null)
                }}
              >
                {t('listening.work.clearLoop')}
              </Button>
            )}
            <span className="listen-divider" aria-hidden />
            <Button size="small" icon={<ExpandOutlined />} onClick={() => void toggleLandscape()}>
              {t('listening.work.landscape')}
            </Button>
            <Popover content={prefsPanel} trigger="click" placement="topRight">
              <Button size="small" icon={<SettingOutlined />}>
                {t('listening.work.fontSize')}
              </Button>
            </Popover>
          </div>
        </div>

        <audio
          ref={audioRef}
          src={objectUrl ?? undefined}
          onTimeUpdate={onTimeUpdate}
          onLoadedMetadata={() => setDuration(audioRef.current?.duration ?? 0)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
      </div>
    )
  }

  // ——— 标准模式:竖向字幕列表 + 当前句展示 ———
  return (
    <div className="listen-work">
      <header className="listen-header">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/listening')}>
          {t('listening.work.back')}
        </Button>
        <h1 className="listen-title">{material.title}</h1>
        <span className="listen-time">
          {fmt(time)} / {duration ? fmt(duration) : '--:--'}
        </span>
      </header>

      <div className="listen-now" style={fontStyle}>
        {currentCue ? (
          <>
            <p className="listen-now-prev">{prevCue?.text ?? ''}</p>
            <p className="listen-now-main">{currentCue.text}</p>
            <p className="listen-now-next">{nextCue?.text ?? ''}</p>
          </>
        ) : (
          <p className="listen-now-hint">{t('listening.work.pressPlay')}</p>
        )}
      </div>

      <div className="listen-controls">
        <Button
          type="primary"
          icon={playing ? <PauseOutlined /> : <CaretRightOutlined />}
          onClick={togglePlay}
          aria-label="play"
        />
        <Select
          value={speed}
          onChange={setSpeed}
          size="small"
          style={{ width: 92 }}
          options={SPEEDS.map((s) => ({ value: s, label: `×${s}` }))}
        />
        <Button size="small" onClick={() => seek(time - 5)}>−5s</Button>
        <Button size="small" onClick={() => seek(time + 5)}>+5s</Button>
        <span className="listen-divider" aria-hidden />
        <Button
          size="small"
          onClick={() => prevCue && prevCue.start !== null && seek(prevCue.start)}
          disabled={activeIdx <= 0}
        >
          {t('listening.work.prevSentence')}
        </Button>
        <Button
          size="small"
          onClick={() => nextCue && nextCue.start !== null && seek(nextCue.start)}
          disabled={!nextCue}
        >
          {t('listening.work.nextSentence')}
        </Button>
        <Button size="small" onClick={sentenceLoop}>
          {t('listening.work.loopSentence')}
        </Button>
        {(loopA !== null || loopB !== null) && (
          <Button
            size="small"
            onClick={() => {
              setLoopA(null)
              setLoopB(null)
            }}
          >
            {t('listening.work.clearLoop')} ({loopA !== null ? fmt(loopA) : '·'}–
            {loopB !== null ? fmt(loopB) : '·'})
          </Button>
        )}
        <span className="listen-divider" aria-hidden />
        <Button
          size="small"
          type="primary"
          ghost
          icon={<ExpandOutlined />}
          onClick={() => {
            setImmersive(true)
            if (!prefs.immersive) updatePrefs({ immersive: true })
          }}
        >
          {t('listening.work.immersive')}
        </Button>
        <Popover content={prefsPanel} trigger="click" placement="bottomRight">
          <Button size="small" icon={<SettingOutlined />}>
            {t('listening.work.fontSize')}
          </Button>
        </Popover>
      </div>

      <audio
        ref={audioRef}
        src={objectUrl ?? undefined}
        onTimeUpdate={onTimeUpdate}
        onLoadedMetadata={() => setDuration(audioRef.current?.duration ?? 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />

      <div className="listen-body">
        <aside className="listen-cues">
          <div className="section-label">{t('listening.work.cueList')}</div>
          {cues.map((c, i) => (
            <button
              key={i}
              type="button"
              className={`listen-cue${i === activeIdx ? ' is-active' : ''}`}
              onClick={() => c.start !== null && seek(c.start)}
            >
              <span className="listen-cue-time">
                {c.start !== null ? fmt(c.start) : t('listening.work.unpinned')}
              </span>
              <span className="listen-cue-text">{c.text}</span>
              {c.start === null && (
                <span
                  role="button"
                  tabIndex={0}
                  className="listen-cue-pin"
                  onClick={(e) => {
                    e.stopPropagation()
                    pinStart(c.index)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation()
                      pinStart(c.index)
                    }
                  }}
                >
                  {t('listening.work.pin')}
                </span>
              )}
            </button>
          ))}
        </aside>
        <div className="listen-side">
          <Typography.Text type="secondary" className="listen-hint">
            {t('listening.work.hint')}
          </Typography.Text>
          <Typography.Text type="secondary" className="listen-immersive-hint">
            {t('listening.work.immersiveHint')}
          </Typography.Text>
        </div>
      </div>
    </div>
  )
}

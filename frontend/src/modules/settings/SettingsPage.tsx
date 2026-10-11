import { useEffect, useState } from 'react'
import { Button, Card, Divider, Form, Input, Popconfirm, Radio, Select, Slider, Switch, Typography, message } from 'antd'
import { useTranslation } from 'react-i18next'
import i18n from '@/i18n'
import { db } from '@/db'
import { useSettings, type AiMode, type ThemeMode } from '@/stores/settings'
import { aiConfigSchema, type AiConfig, PROVIDER_PRESETS } from '@/schemas/ai-config'
import { AiNotConfiguredError, loadAiConfig } from '@/api/ai-client'
import { requestSpeech } from '@/api/tts'
import { isSpeechSupported, listEnglishVoices, loadVoices, speakFailureKey, speakWord } from '@/utils/speech'
import {
  DEFAULT_SPEECH_PREFS,
  loadSpeechPrefs,
  saveSpeechPrefs,
  type SpeechPrefs,
} from '@/utils/online-tts'
import { resetFabPosition } from '@/utils/fab-position'
import {
  ASR_LOCAL_MODEL_SIZES,
  DEFAULT_ASR_PREFS,
  loadAsrPrefs,
  saveAsrPrefs,
  type AsrPrefs,
} from '@/utils/asr-prefs'
import {
  CONTEXT_MAX,
  CONTEXT_MIN,
  clampContextTokens,
  loadTutorPrefs,
  saveTutorPrefs,
} from '@/utils/tutor-prefs'
import {
  getDomainMigrationInfo,
  redoDomainMigration,
  rollbackDomainMigration,
  type DomainMigrationInfo,
} from '@/utils/domain-migration'

const AI_SETTINGS_KEY = 'ai'

type PresetKey = keyof typeof PROVIDER_PRESETS | 'custom'

export default function SettingsPage() {
  const { t } = useTranslation()
  const [form] = Form.useForm<AiConfig>()
  const [preset, setPreset] = useState<PresetKey>('deepseek')
  const [loading, setLoading] = useState(true)
  const aiMode = useSettings((s) => s.aiMode)
  const setAiMode = useSettings((s) => s.setAiMode)
  const serverBaseUrl = useSettings((s) => s.serverBaseUrl)
  const setServerBaseUrl = useSettings((s) => s.setServerBaseUrl)
  const theme = useSettings((s) => s.theme)
  const setTheme = useSettings((s) => s.setTheme)
  const [contextTokens, setContextTokens] = useState(6000)

  // M24:语音自检 + 在线发音(默认关)
  const [englishVoices, setEnglishVoices] = useState<SpeechSynthesisVoice[]>([])
  const [speechPrefs, setSpeechPrefs] = useState<SpeechPrefs>(DEFAULT_SPEECH_PREFS)
  const [probe, setProbe] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle')
  const [onlineProbe, setOnlineProbe] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle')

  // M26:听力识别(ASR)偏好
  const [asrPrefs, setAsrPrefs] = useState<AsrPrefs>(DEFAULT_ASR_PREFS)

  // M30:考试域历史迁移状态(done / rolled-back / absent)
  const [migration, setMigration] = useState<DomainMigrationInfo | null>(null)
  const [migrating, setMigrating] = useState(false)

  useEffect(() => {
    void loadTutorPrefs().then((p) => setContextTokens(p.maxContextTokens))
    void loadVoices().then((v) => setEnglishVoices(listEnglishVoices(v)))
    void loadSpeechPrefs().then(setSpeechPrefs)
    void loadAsrPrefs().then(setAsrPrefs)
    void getDomainMigrationInfo().then(setMigration)
  }, [])

  const rollbackMigration = async () => {
    setMigrating(true)
    try {
      const r = await rollbackDomainMigration()
      setMigration(await getDomainMigrationInfo())
      message.success(t('settings.migration.rollbackDone', { n: r?.restored ?? 0 }))
    } finally {
      setMigrating(false)
    }
  }

  const redoMigration = async () => {
    setMigrating(true)
    try {
      const r = await redoDomainMigration()
      setMigration(await getDomainMigrationInfo())
      message.success(t('settings.migration.redoDone', { n: r.migrated }))
    } finally {
      setMigrating(false)
    }
  }

  /** 系统语音试听:在用户手势内调用,结果作为自检证据 */
  const probeSystemVoice = async () => {
    setProbe('testing')
    const r = await speakWord('hello', { lang: 'en-GB', rate: 0.9 })
    setProbe(r.ok ? 'ok' : 'fail')
    if (r.ok) message.success(t('settings.speech.probeOk'))
    else
      message.warning(
        t('settings.speech.probeFail', { reason: t(`speech.fail.${speakFailureKey(r.reason)}`) }),
      )
  }

  const saveSpeech = async (next: SpeechPrefs) => {
    setSpeechPrefs(next)
    await saveSpeechPrefs(next)
    message.success(t('settings.saved'))
  }

  const saveAsr = async (next: AsrPrefs) => {
    setAsrPrefs(next)
    await saveAsrPrefs(next)
    message.success(t('settings.saved'))
  }

  /** 云端模型名输入:逐字符落库但不弹提示,避免刷屏 */
  const updateAsrCloudModel = (value: string) => {
    const next = { ...asrPrefs, cloudModel: value }
    setAsrPrefs(next)
    void saveAsrPrefs(next)
  }

  /** 在线发音连通性测试(只验端点可用,不外发测试之外的任何内容) */
  const probeOnlineVoice = async () => {
    setOnlineProbe('testing')
    try {
      const config = await loadAiConfig()
      await requestSpeech(config, 'hello', {
        model: speechPrefs.ttsModel,
        voice: speechPrefs.voice,
      })
      setOnlineProbe('ok')
      message.success(t('settings.speech.onlineTestOk'))
    } catch (err) {
      setOnlineProbe('fail')
      message.warning(
        err instanceof AiNotConfiguredError
          ? t('settings.speech.notConfigured')
          : t('settings.speech.onlineTestFail'),
      )
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const row = await db.settings.get(AI_SETTINGS_KEY)
        if (row) {
          const parsed = aiConfigSchema.safeParse(JSON.parse(row.value))
          if (parsed.success) {
            form.setFieldsValue(parsed.data)
            setPreset(matchPreset(parsed.data.baseUrl))
          }
        }
      } catch {
        message.error(t('settings.loadFailed'))
      } finally {
        setLoading(false)
      }
    })()
  }, [form, t])

  const applyPreset = (key: PresetKey) => {
    setPreset(key)
    if (key !== 'custom') {
      const p = PROVIDER_PRESETS[key]
      // 本地推理预设(ollama/lmstudio)附带占位 Key(schema 要求非空)
      form.setFieldsValue({
        baseUrl: p.baseUrl,
        model: p.model,
        apiKey: 'apiKey' in p ? p.apiKey : form.getFieldValue('apiKey'),
      })
    }
  }

  const onFinish = async (values: AiConfig) => {
    const parsed = aiConfigSchema.parse(values)
    await db.settings.put({ key: AI_SETTINGS_KEY, value: JSON.stringify(parsed) })
    message.success(t('settings.saved'))
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <Card title={t('settings.theme.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.theme.hint')}</Typography.Paragraph>
        <Radio.Group
          value={theme}
          onChange={(e) => setTheme(e.target.value as ThemeMode)}
          optionType="button"
          options={[
            { value: 'system', label: t('settings.theme.system') },
            { value: 'day', label: t('settings.theme.day') },
            { value: 'night', label: t('settings.theme.night') },
          ]}
        />
      </Card>

      <Card title={t('settings.mode.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.mode.hint')}</Typography.Paragraph>
        <Radio.Group
          value={aiMode}
          onChange={(e) => setAiMode(e.target.value as AiMode)}
          options={[
            { value: 'local', label: t('settings.mode.local') },
            { value: 'server', label: t('settings.mode.server') },
          ]}
        />
        {aiMode === 'server' && (
          <div style={{ marginTop: 12 }}>
            <Typography.Text type="secondary">{t('settings.mode.serverUrl')}:</Typography.Text>
            <Input
              value={serverBaseUrl}
              onChange={(e) => setServerBaseUrl(e.target.value)}
              placeholder="http://localhost:8000"
              style={{ marginTop: 4 }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('settings.mode.serverHint')}
            </Typography.Text>
          </div>
        )}
      </Card>

      <Card
        title={t('settings.ai')}
        style={{ marginBottom: 16, opacity: aiMode === 'server' ? 0.65 : 1 }}
      >
        <Typography.Paragraph type="secondary">{t('settings.aiHint')}</Typography.Paragraph>
        <Form
          form={form}
          layout="vertical"
          onFinish={onFinish}
          disabled={loading || aiMode === 'server'}
          initialValues={{ baseUrl: PROVIDER_PRESETS.deepseek.baseUrl, model: PROVIDER_PRESETS.deepseek.model }}
        >
          <Form.Item label={t('settings.preset')} style={{ marginBottom: 16 }}>
            <Select<PresetKey> value={preset} onChange={applyPreset} options={presetOptions()} />
          </Form.Item>
          <Form.Item
            name="baseUrl"
            label={t('settings.baseUrl')}
            rules={[{ required: true }, { type: 'url' }]}
          >
            <Input placeholder="https://api.deepseek.com" />
          </Form.Item>
          <Form.Item
            name="apiKey"
            label={t('settings.apiKey')}
            rules={[{ required: true }]}
            extra={
              (preset === 'ollama' || preset === 'lmstudio') ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('settings.apiKeyLocal')}
                </Typography.Text>
              ) : undefined
            }
          >
            <Input.Password placeholder="sk-..." autoComplete="off" />
          </Form.Item>
          <Form.Item name="model" label={t('settings.model')} rules={[{ required: true }]}>
            <Input placeholder="deepseek-chat" />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            {t('settings.save')}
          </Button>
        </Form>
      </Card>

      <Card title={t('settings.tutor.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.tutor.hint')}</Typography.Paragraph>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Slider
            min={CONTEXT_MIN}
            max={CONTEXT_MAX}
            step={500}
            value={contextTokens}
            onChange={(v) => setContextTokens(v)}
            onAfterChange={(v) => {
              const next = { maxContextTokens: clampContextTokens(v) }
              void saveTutorPrefs(next).then(() => message.success(t('settings.saved')))
            }}
            style={{ flex: 1, minWidth: 180 }}
            tooltip={{ formatter: (v) => `${(v ?? 0) / 1000}k tokens` }}
          />
          <Typography.Text type="secondary" style={{ whiteSpace: 'nowrap' }}>
            {contextTokens} tokens
          </Typography.Text>
        </div>
      </Card>

      <Card title={t('settings.speech.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.speech.hint')}</Typography.Paragraph>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.speech.system')}</span>
          <Typography.Text type={isSpeechSupported() ? undefined : 'danger'}>
            {isSpeechSupported() ? t('settings.speech.supported') : t('settings.speech.unsupported')}
          </Typography.Text>
          <Button size="small" loading={probe === 'testing'} onClick={() => void probeSystemVoice()}>
            {t('settings.speech.probe')}
          </Button>
          {probe === 'ok' && <Typography.Text type="success">{t('settings.speech.probeOk')}</Typography.Text>}
          {probe === 'fail' && <Typography.Text type="warning">{t('settings.speech.probeFailShort')}</Typography.Text>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.speech.voices')}</span>
          {englishVoices.length > 0 ? (
            <Typography.Text type="secondary">
              {t('settings.speech.voicesCount', { n: englishVoices.length })} ·{' '}
              {englishVoices
                .slice(0, 3)
                .map((v) => `${v.name} (${v.lang})`)
                .join(' · ')}
            </Typography.Text>
          ) : (
            <Typography.Text type="warning">{t('settings.speech.voicesEmpty')}</Typography.Text>
          )}
        </div>

        <Divider style={{ margin: '12px 0' }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.speech.online')}</span>
          <Switch
            checked={speechPrefs.onlineTts}
            onChange={(v) => void saveSpeech({ ...speechPrefs, onlineTts: v })}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('settings.speech.onlineHint')}
          </Typography.Text>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.speech.onlineModel')}</span>
          <Input
            value={speechPrefs.ttsModel}
            onChange={(e) => setSpeechPrefs({ ...speechPrefs, ttsModel: e.target.value })}
            style={{ width: 200 }}
          />
          <span style={{ fontSize: 14 }}>{t('settings.speech.onlineVoice')}</span>
          <Input
            value={speechPrefs.voice}
            onChange={(e) => setSpeechPrefs({ ...speechPrefs, voice: e.target.value })}
            style={{ width: 160 }}
          />
          <Button size="small" onClick={() => void saveSpeech(speechPrefs)}>
            {t('settings.save')}
          </Button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Button size="small" loading={onlineProbe === 'testing'} onClick={() => void probeOnlineVoice()}>
            {t('settings.speech.onlineTest')}
          </Button>
          {onlineProbe === 'ok' && (
            <Typography.Text type="success">{t('settings.speech.onlineTestOk')}</Typography.Text>
          )}
          {onlineProbe === 'fail' && (
            <Typography.Text type="warning">{t('settings.speech.onlineTestFail')}</Typography.Text>
          )}
        </div>
      </Card>

      <Card title={t('settings.asr.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.asr.hint')}</Typography.Paragraph>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.asr.localModel')}</span>
          <Select
            size="small"
            value={asrPrefs.localModel}
            onChange={(v) => void saveAsr({ ...asrPrefs, localModel: v })}
            style={{ width: 220 }}
            options={[
              { value: 'tiny', label: t('settings.asr.modelTiny', { size: ASR_LOCAL_MODEL_SIZES.tiny }) },
              { value: 'base', label: t('settings.asr.modelBase', { size: ASR_LOCAL_MODEL_SIZES.base }) },
            ]}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.asr.source')}</span>
          <Select
            size="small"
            value={asrPrefs.modelSource}
            onChange={(v) => void saveAsr({ ...asrPrefs, modelSource: v })}
            style={{ width: 220 }}
            options={[
              { value: 'official', label: t('settings.asr.sourceOfficial') },
              { value: 'mirror', label: t('settings.asr.sourceMirror') },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('settings.asr.sourceHint')}
          </Typography.Text>
        </div>

        <Divider style={{ margin: '12px 0' }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.asr.cloud')}</span>
          <Switch
            checked={asrPrefs.cloudEnabled}
            onChange={(v) =>
              void saveAsr({ ...asrPrefs, cloudEnabled: v, engine: v ? asrPrefs.engine : 'local' })
            }
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('settings.asr.cloudHint')}
          </Typography.Text>
        </div>

        {asrPrefs.cloudEnabled && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ minWidth: 92, fontSize: 14 }}>{t('settings.asr.engine')}</span>
            <Radio.Group
              size="small"
              value={asrPrefs.engine}
              onChange={(e) => void saveAsr({ ...asrPrefs, engine: e.target.value as AsrPrefs['engine'] })}
              options={[
                { value: 'local', label: t('settings.asr.engineLocal') },
                { value: 'cloud', label: t('settings.asr.engineCloud') },
              ]}
            />
            {asrPrefs.engine === 'cloud' && (
              <>
                <span style={{ fontSize: 14 }}>{t('settings.asr.cloudModel')}</span>
                <Input
                  size="small"
                  value={asrPrefs.cloudModel}
                  onChange={(e) => updateAsrCloudModel(e.target.value)}
                  style={{ width: 160 }}
                />
              </>
            )}
          </div>
        )}
      </Card>

      <Card title={t('settings.migration.title')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('settings.migration.hint')}</Typography.Paragraph>
        {migration?.status === 'done' && migration.affected > 0 && (
          <>
            <Typography.Text>
              {t('settings.migration.done', { n: migration.affected })}
            </Typography.Text>
            <div style={{ marginTop: 8 }}>
              <Popconfirm
                title={t('settings.migration.rollbackConfirm')}
                onConfirm={() => void rollbackMigration()}
              >
                <Button size="small" danger loading={migrating}>
                  {t('settings.migration.rollback')}
                </Button>
              </Popconfirm>
            </div>
          </>
        )}
        {migration?.status === 'done' && migration.affected === 0 && (
          <Typography.Text type="secondary">{t('settings.migration.none')}</Typography.Text>
        )}
        {migration?.status === 'rolled-back' && (
          <>
            <Typography.Text>{t('settings.migration.rolledBack')}</Typography.Text>
            <div style={{ marginTop: 8 }}>
              <Button size="small" loading={migrating} onClick={() => void redoMigration()}>
                {t('settings.migration.redo')}
              </Button>
            </div>
          </>
        )}
        {migration?.status === 'absent' && (
          <Typography.Text type="secondary">{t('settings.migration.absent')}</Typography.Text>
        )}
      </Card>

      <Card title={t('settings.general')}>
        <Typography.Text type="secondary">
          {t('settings.language')}:切换右上角语言下拉即可 / Switch via the language selector in the
          header.
        </Typography.Text>
        <div style={{ marginTop: 12 }}>
          <Button
            size="small"
            onClick={() => {
              resetFabPosition()
              message.success(t('settings.resetFabDone'))
            }}
          >
            {t('settings.resetFab')}
          </Button>
          <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
            {t('settings.resetFabHint')}
          </Typography.Text>
        </div>
      </Card>
    </div>
  )
}

function presetOptions() {
  const t = i18n.t.bind(i18n)
  return [
    { value: 'deepseek' as const, label: t('settings.presetDeepSeek') },
    { value: 'siliconflow' as const, label: t('settings.presetSiliconFlow') },
    { value: 'ollama' as const, label: t('settings.presetOllama') },
    { value: 'lmstudio' as const, label: t('settings.presetLmStudio') },
    { value: 'custom' as const, label: t('settings.presetCustom') },
  ]
}

function matchPreset(baseUrl: string): PresetKey {
  for (const [key, p] of Object.entries(PROVIDER_PRESETS) as [
    keyof typeof PROVIDER_PRESETS,
    (typeof PROVIDER_PRESETS)[keyof typeof PROVIDER_PRESETS],
  ][]) {
    if (p.baseUrl === baseUrl) return key
  }
  return 'custom'
}

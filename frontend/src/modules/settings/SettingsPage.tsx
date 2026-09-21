import { useEffect, useState } from 'react'
import { Button, Card, Form, Input, Radio, Select, Slider, Typography, message } from 'antd'
import { useTranslation } from 'react-i18next'
import i18n from '@/i18n'
import { db } from '@/db'
import { useSettings, type AiMode, type ThemeMode } from '@/stores/settings'
import { aiConfigSchema, type AiConfig, PROVIDER_PRESETS } from '@/schemas/ai-config'
import {
  CONTEXT_MAX,
  CONTEXT_MIN,
  clampContextTokens,
  loadTutorPrefs,
  saveTutorPrefs,
} from '@/utils/tutor-prefs'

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

  useEffect(() => {
    void loadTutorPrefs().then((p) => setContextTokens(p.maxContextTokens))
  }, [])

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

      <Card title={t('settings.general')}>
        <Typography.Text type="secondary">
          {t('settings.language')}:切换右上角语言下拉即可 / Switch via the language selector in the
          header.
        </Typography.Text>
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

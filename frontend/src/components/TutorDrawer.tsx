import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useLocation } from 'react-router-dom'
import { Button, Drawer, Input, Modal, Select, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  BUILT_IN_ROLES,
  buildSystemPrompt,
  getBuiltInRole,
  type TutorMessage,
} from '@/schemas/roles'
import { AiNotConfiguredError } from '@/api/ai-client'
import { runTutorTurn } from '@/api/tutor-turn'
import type { DiffPreview } from '@/utils/tutor-tools'
import { wordKey } from '@/utils/words'
import {
  buildBudgetedMessages,
  estimateMessagesTokens,
  type BudgetMessage,
} from '@/utils/context-budget'
import {
  formatLocalEntry,
  looksLikeWordLookup,
  routeIntent,
  withIntentHint,
} from '@/utils/tutor-router'
import { loadTutorPrefs } from '@/utils/tutor-prefs'
import { db, LOCAL_USER_ID } from '@/db'
import { isExamDomain } from '@/utils/exam-domain'
import i18n from '@/i18n'
import './tutor.css'

const CUSTOM_ROLES_KEY = 'customRoles'

function conversationId(roleId: string): string {
  return `tutor:${roleId}`
}

interface Props {
  open: boolean
  onClose: () => void
}

export default function TutorDrawer({ open, onClose }: Props) {
  const { t } = useTranslation()
  const location = useLocation()
  // M30:域内路径取第二段(/ielts/reading → reading);共享页取第一段
  const segs = location.pathname.split('/').filter(Boolean)
  const sceneKey = (isExamDomain(segs[0]) ? segs[1] : segs[0]) || 'dashboard'

  const [roleId, setRoleId] = useState('default')
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<TutorMessage[]>([])
  const [streaming, setStreaming] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [maxContextTokens, setMaxContextTokens] = useState(6000)
  const listRef = useRef<HTMLDivElement | null>(null)

  const customRoles = useLiveQuery(async () => {
    const row = await db.settings.get(CUSTOM_ROLES_KEY)
    if (!row) return []
    try {
      const parsed = JSON.parse(row.value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }, [])

  // 会话按角色持久化:切换角色时载入;同时载入上下文预算
  useEffect(() => {
    if (!open) return
    void (async () => {
      const row = await db.aiConversations.get(conversationId(roleId))
      const msgs = row ? (row.messages as TutorMessage[]) : []
      setMessages(Array.isArray(msgs) ? msgs : [])
      setNotice(null)
    })()
    void loadTutorPrefs().then((p) => setMaxContextTokens(p.maxContextTokens))
  }, [open, roleId])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages, streaming])

  async function persist(msgs: TutorMessage[]) {
    await db.aiConversations.put({
      id: conversationId(roleId),
      userId: LOCAL_USER_ID,
      roleMode: roleId,
      messages: msgs,
      updatedAt: new Date().toISOString(),
    })
  }

  async function send() {
    const text = input.trim()
    if (!text || busy) return
    setInput('')
    setNotice(null)
    const role =
      roleId === 'default' || roleId === 'strict-examiner' || roleId === 'encouraging-tutor'
        ? getBuiltInRole(roleId)
        : { id: roleId, prompt: customRolesText() }

    const history: TutorMessage[] = [...messages, { role: 'user', content: text }]
    setMessages(history)
    setBusy(true)
    setStreaming('')

    try {
      // 本地词库缓存优先命中:单词条查询直接本地直答,零模型成本
      const lookupWord = looksLikeWordLookup(text)
      if (lookupWord) {
        const key = wordKey(lookupWord)
        const note = await db.notes
          .filter((n) => n.userId === LOCAL_USER_ID && !n.deletedAt && wordKey(n.word) === key)
          .first()
        if (note) {
          const done: TutorMessage[] = [
            ...history,
            { role: 'assistant', content: formatLocalEntry(note) },
          ]
          setMessages(done)
          await persist(done)
          setNotice(t('tutor.localHit'))
          return
        }
      }

      // 意图路由:给 system 附加行为提示(零成本)
      const intent = routeIntent(text)
      const system = withIntentHint(
        buildSystemPrompt(role.prompt, sceneKey, i18n.language),
        intent,
      )

      // 上下文预算:滑动窗口 + 本地摘要压缩
      const budgeted = buildBudgetedMessages(
        system,
        history.map((m) => ({ role: m.role, content: m.content })),
        maxContextTokens,
      )

      // 写操作 diff 确认:Modal 异步等待用户裁决
      const confirmWrite = (preview: DiffPreview) =>
        new Promise<boolean>((resolve) => {
          Modal.confirm({
            title: t('tutor.writeConfirmTitle'),
            content: (
              <div className="tutor-diff">
                <div className="tutor-diff-title">{preview.title}</div>
                {preview.rows.map((r, i) => (
                  <div key={i} className="tutor-diff-row">
                    <span className="tutor-diff-field">{r.field}</span>
                    <span className="tutor-diff-before">{r.before}</span>
                    <span className="tutor-diff-arrow">→</span>
                    <span className="tutor-diff-after">{r.after}</span>
                  </div>
                ))}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('tutor.writeConfirmHint')}
                </Typography.Text>
              </div>
            ),
            okText: t('tutor.writeConfirmOk'),
            cancelText: t('tutor.writeConfirmCancel'),
            onOk: () => resolve(true),
            onCancel: () => resolve(false),
          })
        })

      const { content, toolTrace } = await runTutorTurn({
        baseMessages: budgeted.map((m) => ({ role: m.role, content: m.content })),
        onStatus: (s) => setStreaming(t(`tutor.status.${s}`, { defaultValue: '…' })),
        confirmWrite,
      })

      const done: TutorMessage[] = [...history, { role: 'assistant', content }]
      setMessages(done)
      setStreaming('')
      await persist(done)
      if (toolTrace.length > 0) {
        setNotice(t('tutor.toolTrace', { tools: toolTrace.join(' → ') }))
      }
    } catch (e) {
      setStreaming('')
      setNotice(
        e instanceof AiNotConfiguredError
          ? t('tutor.needConfig')
          : `${t('reading.lens.error')}: ${e instanceof Error ? e.message : String(e)}`,
      )
    } finally {
      setBusy(false)
    }
  }

  function customRolesText(): string {
    const list = (customRoles ?? []) as { id: string; name: string; prompt: string }[]
    return list.find((r) => r.id === roleId)?.prompt ?? ''
  }

  const roleOptions = [
    ...BUILT_IN_ROLES.map((r) => ({ value: r.id, label: t(`tutor.roles.${r.id}`) })),
    ...(customRoles ?? []).map((r) => ({ value: r.id, label: r.name })),
  ]

  async function clearConversation() {
    await db.aiConversations.delete(conversationId(roleId))
    setMessages([])
  }

  // 上下文占用指示(粗估,供用户感知成本)
  const historyTokens = estimateMessagesTokens(
    messages.map((m) => ({ role: m.role, content: m.content })) as BudgetMessage[],
  )

  return (
    <Drawer
      placement="right"
      width={420}
      open={open}
      onClose={onClose}
      title={
        <span className="tutor-drawer-title">{t('tutor.title')}</span>
      }
      className="tutor-drawer"
      extra={
        <Button type="text" size="small" onClick={() => void clearConversation()}>
          {t('tutor.clear')}
        </Button>
      }
    >
      <div className="tutor-roles">
        <Select
          value={roleId}
          onChange={setRoleId}
          style={{ width: '100%' }}
          options={roleOptions}
        />
        <Typography.Text type="secondary" className="tutor-context-info">
          {t('tutor.contextInfo', { used: historyTokens, budget: maxContextTokens })}
        </Typography.Text>
      </div>

      <div className="tutor-list" ref={listRef}>
        {messages.length === 0 && !streaming && (
          <Typography.Text type="secondary" className="tutor-empty">
            {t('tutor.empty')}
          </Typography.Text>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div className="tutor-msg-user" key={i}>
              {m.content}
            </div>
          ) : (
            <div className="tutor-msg-assistant" key={i}>
              {m.content}
            </div>
          ),
        )}
        {streaming && <div className="tutor-msg-assistant is-streaming">{streaming}</div>}
        {notice && (
          <Typography.Text type="secondary" className="tutor-notice">
            {notice}
          </Typography.Text>
        )}
      </div>

      <div className="tutor-input">
        <Input.TextArea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t('tutor.placeholder')}
          autoSize={{ minRows: 1, maxRows: 4 }}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <Button type="primary" loading={busy} onClick={() => void send()}>
          {t('tutor.send')}
        </Button>
      </div>
    </Drawer>
  )
}

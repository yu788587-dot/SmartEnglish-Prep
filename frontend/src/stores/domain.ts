import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useParams } from 'react-router-dom'
import { isExamDomain, LEGACY_DEFAULT_DOMAIN, type ExamDomain } from '@/utils/exam-domain'

interface DomainState {
  domain: ExamDomain
  setDomain: (domain: ExamDomain) => void
}

/**
 * 考试域记忆(M30):独立 localStorage key `sep.exam-domain`,
 * 与 `sep.ui-settings`(i18n 引导硬编码读取)完全隔离,不得混用。
 */
export const useDomain = create<DomainState>()(
  persist(
    (set) => ({
      domain: LEGACY_DEFAULT_DOMAIN,
      setDomain: (domain) => set({ domain }),
    }),
    { name: 'sep.exam-domain' },
  ),
)

/**
 * 当前页面所属域:域内路由以 URL 段为准(DomainShell 会把 URL 同步进 store),
 * 共享页(单词/扫描/设置等)取记忆值。
 */
export function useCurrentDomain(): ExamDomain {
  const remembered = useDomain((s) => s.domain)
  const params = useParams()
  return isExamDomain(params.domain) ? params.domain : remembered
}
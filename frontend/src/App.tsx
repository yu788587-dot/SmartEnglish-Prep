import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import {
  HashRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom'
import { Button, Drawer, Grid, Layout, Menu, Segmented, Select, Spin } from 'antd'
import {
  BarChartOutlined,
  BookOutlined,
  CustomerServiceOutlined,
  DatabaseOutlined,
  EditOutlined,
  MenuOutlined,
  ReadOutlined,
  ScanOutlined,
  SearchOutlined,
  SettingOutlined,
  StarOutlined,
  TranslationOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { useSettings, type UiLang } from './stores/settings'
import { useCurrentDomain, useDomain } from './stores/domain'
import { SERIF_FONT } from './theme/tokens'
import {
  EXAM_DOMAINS,
  domainPath,
  domainSwitchTarget,
  isDomainNavKey,
  isExamDomain,
  legacyPathToDomainPath,
  type DomainNavKey,
  type ExamDomain,
} from './utils/exam-domain'
import { ensureDomainMigration } from './utils/domain-migration'
import TutorDrawer from './components/TutorDrawer'
import { useDraggableFab } from './components/useDraggableFab'
import { CustomerServiceOutlined as TutorIcon } from '@ant-design/icons'

const { Sider, Header, Content } = Layout

const DashboardPage = lazy(() => import('@/modules/dashboard/DashboardPage'))
const ReadingListPage = lazy(() => import('@/modules/reading/ReadingListPage'))
const ReadingSessionPage = lazy(() => import('@/modules/reading/ReadingSessionPage'))
const WritingListPage = lazy(() => import('@/modules/writing/WritingListPage'))
const WritingEditorPage = lazy(() => import('@/modules/writing/WritingEditorPage'))
const WritingReportPage = lazy(() => import('@/modules/writing/WritingReportPage'))
const DataPage = lazy(() => import('@/modules/data/DataPage'))
const TranslationListPage = lazy(() => import('@/modules/translation/TranslationListPage'))
const TranslationWorkPage = lazy(() => import('@/modules/translation/TranslationWorkPage'))
const ListeningListPage = lazy(() => import('@/modules/listening/ListeningListPage'))
const ListeningWorkPage = lazy(() => import('@/modules/listening/ListeningWorkPage'))
const ScanPage = lazy(() => import('@/modules/scan/ScanPage'))
const PaperListPage = lazy(() => import('@/modules/papers/PaperListPage'))
const PaperWorkPage = lazy(() => import('@/modules/papers/PaperWorkPage'))
const AnswerListPage = lazy(() => import('@/modules/papers/AnswerListPage'))
const AnswerImportPage = lazy(() => import('@/modules/papers/AnswerImportPage'))
const AnswerWorkPage = lazy(() => import('@/modules/papers/AnswerWorkPage'))
const SearchPage = lazy(() => import('@/modules/search/SearchPage'))
const SettingsPage = lazy(() => import('@/modules/settings/SettingsPage'))
const WordsPage = lazy(() => import('@/modules/words/WordsPage'))
const WordDetailPage = lazy(() => import('@/modules/words/WordDetailPage'))
const SkyPage = lazy(() => import('@/modules/sky/SkyPage'))
const DictationPage = lazy(() => import('@/modules/dictation/DictationPage'))

const NAV_KEYS = [
  'dashboard',
  'reading',
  'writing',
  'translation',
  'listening',
  'words',
  'scan',
  'search',
  'sky',
  'data',
  'settings',
] as const
type NavKey = (typeof NAV_KEYS)[number]

const NAV_ICONS: Record<NavKey, React.ReactNode> = {
  dashboard: <BarChartOutlined />,
  reading: <ReadOutlined />,
  writing: <EditOutlined />,
  translation: <TranslationOutlined />,
  listening: <CustomerServiceOutlined />,
  words: <BookOutlined />,
  scan: <ScanOutlined />,
  search: <SearchOutlined />,
  sky: <StarOutlined />,
  data: <DatabaseOutlined />,
  settings: <SettingOutlined />,
}

/** 侧边栏里走域前缀的模块 → 域内路径段(dashboard 无段)。共享模块不走域前缀。 */
const DOMAIN_SECTIONS: Record<DomainNavKey, string | undefined> = {
  dashboard: undefined,
  reading: 'reading',
  writing: 'writing',
  translation: 'translation',
  listening: 'listening',
}

function currentNav(pathname: string): NavKey {
  const segs = pathname.split('/').filter(Boolean)
  // 域内路径取第二段(/ielts/reading → reading)
  const first = (isExamDomain(segs[0]) ? segs[1] : segs[0]) ?? ''
  // 听写挂在独立路由上,但它是单词本的一种模式,高亮仍归「单词」;
  // 试卷与答案库同理归「阅读」(M19/M28:都是阅读判分的延伸)
  const key =
    first === 'dictation' ? 'words' : first === 'papers' || first === 'answers' ? 'reading' : first
  return (NAV_KEYS as readonly string[]).includes(key) ? (key as NavKey) : 'dashboard'
}

/** 域校验 + URL→记忆同步:非法域回落记忆域首页。 */
function DomainShell() {
  const { domain } = useParams()
  const remembered = useDomain((s) => s.domain)
  const setDomain = useDomain((s) => s.setDomain)
  const valid = isExamDomain(domain)
  useEffect(() => {
    if (valid && domain !== remembered) setDomain(domain)
  }, [valid, domain, remembered, setDomain])
  if (!valid) return <Navigate to={domainPath(remembered)} replace />
  return <Outlet />
}

/** 旧路径(M30 前书签)→ 当前记忆域对应页;`/`、`/dashboard` 回域首页。 */
function LegacyRedirect() {
  const domain = useDomain((s) => s.domain)
  const location = useLocation()
  return <Navigate to={legacyPathToDomainPath(location.pathname, domain)} replace />
}

function HomeRedirect() {
  return <Navigate to={domainPath(useCurrentDomain())} replace />
}

/** 顶栏考试域切换:域内页跳同模块列表页;共享页仅记忆不跳转。 */
function DomainSwitcher({ block }: { block?: boolean }) {
  const { t } = useTranslation()
  const domain = useDomain((s) => s.domain)
  const setDomain = useDomain((s) => s.setDomain)
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <Segmented
      size="small"
      block={block}
      value={domain}
      onChange={(value) => {
        const next = value as ExamDomain
        const target = domainSwitchTarget(location.pathname, next)
        setDomain(next)
        if (target) navigate(target)
      }}
      options={EXAM_DOMAINS.map((d) => ({ value: d, label: t(`domain.${d}`) }))}
    />
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const lang = useSettings((s) => s.lang)
  const setLang = useSettings((s) => s.setLang)
  const domain = useDomain((s) => s.domain)
  const selected = currentNav(location.pathname)
  const screens = Grid.useBreakpoint()
  const isMobile = !screens.md
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [tutorOpen, setTutorOpen] = useState(false)
  // M23:浮标可拖拽 + 贴边吸附 + 防遮挡 + 位置持久化(sep.tutor-fab)
  const fab = useDraggableFab({ onActivate: () => setTutorOpen(true) })

  // M30:历史数据一次性归域迁移(快照 + 可回退;非阻塞,设置页可回退)
  useEffect(() => {
    void ensureDomainMigration()
  }, [])

  const menuItems = useMemo(
    () =>
      NAV_KEYS.map((key) => ({
        key,
        icon: NAV_ICONS[key],
        label: t(`nav.${key}`),
      })),
    [t],
  )

  const langSelect = (
    <Select<UiLang>
      value={lang}
      onChange={setLang}
      style={{ width: 120 }}
      options={[
        { value: 'zh-CN', label: '简体中文' },
        { value: 'en', label: 'English' },
      ]}
    />
  )

  const menu = (
    <Menu
      mode="inline"
      selectedKeys={[selected]}
      items={menuItems}
      onClick={({ key }) => {
        const navKey = key as NavKey
        navigate(
          isDomainNavKey(navKey) ? domainPath(domain, DOMAIN_SECTIONS[navKey]) : `/${navKey}`,
        )
        setDrawerOpen(false)
      }}
      style={{ borderInlineEnd: 'none' }}
    />
  )

  return (
    <Layout style={{ minHeight: '100vh' }}>
      {isMobile ? (
        <>
          <Header
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              paddingInline: 12,
              borderBottom: '1px solid var(--hairline-soft)',
            }}
          >
            <Button
              type="text"
              icon={<MenuOutlined />}
              onClick={() => setDrawerOpen(true)}
              aria-label="menu"
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontFamily: SERIF_FONT,
                  fontWeight: 600,
                  fontSize: 16,
                  lineHeight: 1.2,
                  letterSpacing: '-0.01em',
                }}
              >
                {t('app.title')}
              </div>
            </div>
            {langSelect}
          </Header>
          <Drawer
            placement="left"
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            title={t('app.title')}
            width={240}
          >
            <div style={{ marginBottom: 12 }}>
              <DomainSwitcher block />
            </div>
            {menu}
          </Drawer>
        </>
      ) : (
        <Sider width={208} theme="light" style={{ borderRight: '1px solid var(--hairline-soft)' }}>
          <div style={{ padding: '20px 16px 12px' }}>
            <div
              role="heading"
              aria-level={1}
              style={{
                fontFamily: SERIF_FONT,
                fontWeight: 600,
                fontSize: 20,
                lineHeight: 1.25,
                letterSpacing: '-0.01em',
              }}
            >
              {t('app.title')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-soft)' }}>{t('app.tagline')}</div>
          </div>
          {menu}
        </Sider>
      )}
      <Layout>
        {!isMobile && (
          <Header
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 12,
              paddingInline: 24,
              borderBottom: '1px solid var(--hairline-soft)',
            }}
          >
            <DomainSwitcher />
            {langSelect}
          </Header>
        )}
        <Content style={{ padding: isMobile ? 16 : 24, overflow: 'auto' }}>
          <Suspense
            fallback={
              <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
                <Spin />
              </div>
            }
          >
            {children}
          </Suspense>
        </Content>
      </Layout>
      <button
        type="button"
        ref={fab.ref}
        className={fab.className ? `tutor-fab ${fab.className}` : 'tutor-fab'}
        style={fab.style}
        onPointerDown={fab.onPointerDown}
        onPointerMove={fab.onPointerMove}
        onPointerUp={fab.onPointerUp}
        onPointerCancel={fab.onPointerCancel}
        onClick={fab.onClick}
        aria-label={t('tutor.title')}
      >
        <TutorIcon />
        <span className="tutor-fab-label">{t('tutor.fab')}</span>
      </button>
      <TutorDrawer open={tutorOpen} onClose={() => setTutorOpen(false)} />
    </Layout>
  )
}

export default function App() {
  return (
    <HashRouter>
      <Shell>
        <Routes>
          {/* 跨域共享模块(静态段优先于 /:domain 动态段) */}
          <Route path="/words" element={<WordsPage />} />
          <Route path="/words/:id" element={<WordDetailPage />} />
          <Route path="/dictation" element={<DictationPage />} />
          <Route path="/scan" element={<ScanPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/sky" element={<SkyPage />} />
          <Route path="/data" element={<DataPage />} />
          <Route path="/settings" element={<SettingsPage />} />

          {/* 旧路径(M30 前书签)→ 当前记忆域对应页 */}
          <Route path="/" element={<LegacyRedirect />} />
          <Route path="/dashboard" element={<LegacyRedirect />} />
          <Route path="/reading/*" element={<LegacyRedirect />} />
          <Route path="/writing/*" element={<LegacyRedirect />} />
          <Route path="/translation/*" element={<LegacyRedirect />} />
          <Route path="/listening/*" element={<LegacyRedirect />} />
          <Route path="/papers/*" element={<LegacyRedirect />} />
          <Route path="/answers/*" element={<LegacyRedirect />} />

          {/* 域内页面(M30:雅思 / 六级 / 四级 三界面分域) */}
          <Route path="/:domain" element={<DomainShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="reading" element={<ReadingListPage />} />
            <Route path="reading/:passageId" element={<ReadingSessionPage />} />
            <Route path="writing" element={<WritingListPage />} />
            <Route path="writing/write/:topicId" element={<WritingEditorPage />} />
            <Route path="writing/report/:essayId" element={<WritingReportPage />} />
            <Route path="translation" element={<TranslationListPage />} />
            <Route path="translation/work/:id" element={<TranslationWorkPage />} />
            <Route path="listening" element={<ListeningListPage />} />
            <Route path="listening/work/:id" element={<ListeningWorkPage />} />
            <Route path="papers" element={<PaperListPage />} />
            <Route path="papers/:id" element={<PaperWorkPage />} />
            <Route path="answers" element={<AnswerListPage />} />
            <Route path="answers/import" element={<AnswerImportPage />} />
            <Route path="answers/:id" element={<AnswerWorkPage />} />
            {/* 域内未知子路径 → 域首页 */}
            <Route path="*" element={<HomeRedirect />} />
          </Route>

          {/* 非法域名(单段)或未知路径 → 域首页 */}
          <Route path="*" element={<HomeRedirect />} />
        </Routes>
      </Shell>
    </HashRouter>
  )
}
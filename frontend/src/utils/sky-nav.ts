/**
 * M32:词汇星空的「返回来源」与「视角持久化」。
 *
 * 两件事放在同一文件,因为它们同属「离开星空 → 回到星空」这一条链路:
 * 1) 来源标记:点星进词详情时带 `{ state: { from: 'sky' } }`,详情页据此决定
 *    「返回」回到星空而不是单词本;衍生词/关系词之间的跳转继续透传该标记。
 * 2) 视角快照:离开星空前把相机位姿与选中星序列化进 sessionStorage,回星空读回;
 *    解析不合法一律返回 null,由调用方降级为默认视角(刷新/存储不可用不报错)。
 *
 * 全部为纯函数(不碰 DOM 与 storage),storage 读写留在 SkyPage 内,便于 node 环境单测。
 */

/** sessionStorage 键:星空相机位姿 + 选中星(仅会话内有效,刷新即失效) */
export const SKY_VIEW_KEY = 'sep.sky.state'

/** 词详情的来源页 */
export type WordDetailFrom = 'sky' | 'words'

/** 星空视角快照:相机位置、轨道中心、上次选中的星(词条 id) */
export interface SkyView {
  cameraPos: [number, number, number]
  controlsTarget: [number, number, number]
  selectedId: string | null
}

/** 从路由 state 读来源页。非星空来源(含 undefined / 损坏值)一律回落单词本。 */
export function wordDetailFrom(state: unknown): WordDetailFrom {
  const from = (state as { from?: unknown } | null | undefined)?.from
  return from === 'sky' ? 'sky' : 'words'
}

/**
 * 进词详情时带的导航选项。来源为单词本时返回空对象(不写 state),
 * 保证「从单词本进详情」的链路与改动前完全一致。
 */
export function wordDetailNavOptions(from: WordDetailFrom): { state?: { from: 'sky' } } {
  return from === 'sky' ? { state: { from: 'sky' } } : {}
}

/**
 * M36:「返回来源」解析,带**刷新兜底**。
 *
 * 路由 state 优先(正常 SPA 跳转都带);详情页被刷新后 state 丢失,
 * 退而读星空视角快照 `sep.sky.state` 的 `selectedId` —— 上次离开星空时
 * 选中的星正是当前词,即判为星空来源。storage 注入式(默认 sessionStorage),
 * 环境无 storage / 值损坏一律静默回落 'words',绝不抛错。
 */
export function resolveWordDetailFrom(
  state: unknown,
  currentId: string | undefined | null,
  storage?: Pick<Storage, 'getItem'> | null,
): WordDetailFrom {
  if (wordDetailFrom(state) === 'sky') return 'sky'
  if (!currentId) return 'words'
  try {
    const store =
      storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
    if (!store) return 'words'
    const saved = parseSkyView(store.getItem(SKY_VIEW_KEY))
    return saved?.selectedId && saved.selectedId === currentId ? 'sky' : 'words'
  } catch {
    return 'words'
  }
}

function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n))
  )
}

export function serializeSkyView(view: SkyView): string {
  return JSON.stringify({
    cameraPos: view.cameraPos,
    controlsTarget: view.controlsTarget,
    selectedId: view.selectedId,
  })
}

/** 解析视角快照。JSON 损坏 / 向量缺失或含 NaN / 非三元数组 一律返回 null。 */
export function parseSkyView(raw: string | null | undefined): SkyView | null {
  if (!raw) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const { cameraPos, controlsTarget, selectedId } = data as Record<string, unknown>
  if (!isVec3(cameraPos) || !isVec3(controlsTarget)) return null
  return {
    cameraPos,
    controlsTarget,
    selectedId: typeof selectedId === 'string' && selectedId ? selectedId : null,
  }
}

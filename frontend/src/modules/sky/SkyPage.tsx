import { useEffect, useMemo, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { Button, Spin, Typography } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { db } from '@/db'
import type { Note } from '@/db/types'
import { wordKey } from '@/utils/words'
import { SKY_VIEW_KEY, parseSkyView, serializeSkyView, wordDetailNavOptions } from '@/utils/sky-nav'
import './sky.css'

/**
 * 单词关系星空图(M16 · 功能六 / M25 视觉重构)。
 *
 * 节点 = 单词本词条,边 = M13 的 wordLinks 关系。Three.js 走路由级 lazy chunk,
 * 不进主包。视觉映射:大小→熟练度,亮度→复习次数,颜色→掌握状态(陌生/学习中/已掌握)。
 *
 * M25 变更:
 * - 视觉:深黑→深蓝渐变夜空(两主题都保持黑底,由 CSS 渐变 + alpha 渲染器实现);
 *   第二组 Points 画 600 颗静态细星(低频正弦轻闪);主粒子改小而锐利的蓝光点
 *   (核心 ≤30% 半径 + 窄晕快速衰减、AdditiveBlending、屏上 6–20px)。
 *   根因修复:旧 shader 把「像素尺寸」直接当 aSize 用,又乘 300/-mv.z,
 *   相机距离 ~8 时精灵被放大到数百像素 → 这就是"大光斑光圈"。现按
 *   「初始相机距离下等于目标像素」换算世界尺度,并 clamp 到 [1, 56]px。
 * - 交互:rotateSpeed 0.6→1.15、dampingFactor 0.08→0.14(实测标定),关闭平移,
 *   单指旋转 + 双指缩放,拾取阈值随相机距离自适应,拖拽 >6px 不触发选星。
 * - 精致化:悬停/拾取焦点光环 +1.15×、其余微降亮;0.6s 入场"点亮"(逐点错峰的纯 uniform 动画)。
 *
 * 配色走 index.css 的 --sky-* 变量(两主题同名同值:星空是恒定夜空场景)。
 *
 * M32(返回导航 + 视角恢复):
 * - 点星跳词详情带 `{ state: { from: 'sky' } }`,详情页据此把「返回」送回星空;
 * - 离开星空前把相机位姿与选中星写 sessionStorage(仅用户真动过视角才写),
 *   回星空读回并高亮上次选中的星;解析失败降级默认视角,不报错。
 *
 * M33(亮度提升):主星亮度基准 0.6→0.85、晕系数 0.34→0.55、亮核 11%→13% 半径、
 * 尺寸下限 1.0→1.5px;背景星 alpha 0.7→0.95、尺寸 1.1–2.7→1.4–3.2px;
 * 三档蓝与连线色在 index.css 两主题同步提亮。仍是"黑底细密蓝点夜空",不回转大光斑。
 *
 * M41(三色区分 + 闪烁 + 再提亮):三状态色 = 蓝/橙/紫(用户定色,
 * 见 index.css --sky-node-*);主星加 aPhase(随机相位)+ aFreq(按状态 1.8/1.4/0.9,
 * 陌生躁动 → 已掌握沉稳)attributes 与 uTime uniform,亮度乘
 * (0.78 + 0.22·sin(uTime·aFreq + aPhase)) 轻闪 ±22%(reveal 在括号外,入场不受影响);
 * 主星亮度映射 0.85+rc·0.15 → 0.95+rc·0.25(>1 过曝亮核)、晕系数 0.55→0.70、
 * 亮核半径 0.13→0.16;背景星亮度基准 0.80→0.88。交互/拾取/单 draw call 不变。
 */

const NODE_CAP = 800
const RELAX_ITERS = 60
/** 静态细星数量(计划区间 300–800) */
const STAR_COUNT = 900 // M37:600 → 900,背景星增密(仍是 1 个 draw call)
/** 入场点亮时长 */
const REVEAL_MS = 600
/** 节点屏上尺寸区间(px,以初始相机距离为基准) */
const NODE_PX_MIN = 6
const NODE_PX_MAX = 20
/** 拾取容差(px,按相机距离换算成世界单位) */
const PICK_RADIUS_PX = 12
/** M41:主星闪烁频率按掌握状态区分 —— 陌生躁动、已掌握沉稳(rad/s) */
const TWINKLE_FREQ: Record<MasteryState, number> = { new: 1.8, learning: 1.4, mastered: 0.9 }

interface GraphNode {
  id: string
  word: string
  mastery: number
  reviews: number
  pos: THREE.Vector3
}

type MasteryState = 'new' | 'learning' | 'mastered'

function masteryState(mastery: number): MasteryState {
  if (mastery >= 4) return 'mastered'
  if (mastery >= 1) return 'learning'
  return 'new'
}

/** Fibonacci 球面(sunflower)分布:n 点在球壳上近似均匀,避免初始聚团。 */
function fibonacciSphere(i: number, n: number, radius: number, out: THREE.Vector3): void {
  const offset = 2 / n
  const inc = Math.PI * (3 - Math.sqrt(5))
  const y = i * offset - 1 + offset / 2
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const phi = i * inc
  out.set(Math.cos(phi) * r * radius, y * radius, Math.sin(phi) * r * radius)
}

/**
 * 力导向松弛(一次性,同步)。沿边弹簧拉近 + 近邻排斥散开。
 * O(n²) 距离计算,n≤800、60 轮 ≈ 38M 次,一次性可接受(~数百 ms)。
 * 早期步长大、后期收敛(decay),避免末段震荡。
 */
function relax(nodes: GraphNode[], edges: [number, number][], iters: number): void {
  const n = nodes.length
  if (n === 0) return
  const repRadius = 1.6
  const repRadius2 = repRadius * repRadius
  const springLen = 1.1
  const tmp = new THREE.Vector3()
  const force = new THREE.Vector3()
  for (let it = 0; it < iters; it++) {
    const decay = 1 - it / iters
    const step = 0.12 * decay
    for (let a = 0; a < n; a++) {
      force.set(0, 0, 0)
      const pa = nodes[a].pos
      for (let b = 0; b < n; b++) {
        if (a === b) continue
        tmp.subVectors(pa, nodes[b].pos)
        const d2 = tmp.lengthSq() || 1e-3
        if (d2 < repRadius2) {
          const f = (repRadius2 - d2) / d2
          tmp.multiplyScalar(f * step)
          force.add(tmp)
        }
      }
      pa.add(force)
    }
    for (const [a, b] of edges) {
      if (a >= n || b >= n) continue
      const pa = nodes[a].pos
      const pb = nodes[b].pos
      tmp.subVectors(pb, pa)
      const d = tmp.length() || 1e-3
      const f = ((d - springLen) / d) * 0.5 * step
      tmp.multiplyScalar(f)
      pa.add(tmp)
      pb.add(tmp)
    }
  }
}

function readVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

/** 静态细星:大球壳上的一次性随机分布(第二组 Points,与主粒子分开绘制) */
function buildStars(radius: number): { positions: Float32Array; sizes: Float32Array; phases: Float32Array } {
  const positions = new Float32Array(STAR_COUNT * 3)
  const sizes = new Float32Array(STAR_COUNT)
  const phases = new Float32Array(STAR_COUNT)
  const pxToWorld = radius / 300
  for (let i = 0; i < STAR_COUNT; i++) {
    // 球壳上均匀取向
    const u = Math.random() * 2 - 1
    const theta = Math.random() * Math.PI * 2
    const r = Math.sqrt(Math.max(0, 1 - u * u))
    const shell = radius * (0.85 + Math.random() * 0.3)
    positions[i * 3] = Math.cos(theta) * r * shell
    positions[i * 3 + 1] = u * shell
    positions[i * 3 + 2] = Math.sin(theta) * r * shell
    sizes[i] = (1.8 + Math.random() * 2.0) * pxToWorld // M37:1.4–3.2 → 1.8–3.8 CSS px(DPR 修正后按 CSS px 兑现)
    phases[i] = Math.random() * Math.PI * 2
  }
  return { positions, sizes, phases }
}

export default function SkyPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const notes = useLiveQuery(() => db.notes.toArray(), [])
  const links = useLiveQuery(() => db.wordLinks.toArray(), [])
  const containerRef = useRef<HTMLDivElement>(null)
  /** M32:用户是否真动过视角(旋转/缩放/点星飞行)——避免只挂载就写快照(dev StrictMode 双挂载) */
  const interactedRef = useRef(false)
  /** M32:最近一次点选的星(词条 id),随视角一起持久化 */
  const selectedIdRef = useRef<string | null>(null)

  const graph = useMemo(() => {
    const alive = (notes ?? []).filter((n: Note) => !n.deletedAt)
    // 节点上限 800:超出按熟悉度+复习次数截断,优先展示用户更关注的词
    const sorted = [...alive].sort(
      (a, b) => (b.mastery ?? 0) - (a.mastery ?? 0) || (b.reviewCount ?? 0) - (a.reviewCount ?? 0),
    )
    const capped = sorted.slice(0, NODE_CAP)
    const idxByKey = new Map<string, number>()
    const nodes: GraphNode[] = capped.map((n, i) => {
      idxByKey.set(wordKey(n.word), i)
      return {
        id: n.id,
        word: n.word,
        mastery: n.mastery ?? 0,
        reviews: n.reviewCount ?? 0,
        pos: new THREE.Vector3(),
      }
    })
    // 边:wordLinks 两端按 wordKey 映射到节点;去重无向边
    const edgeSet = new Set<string>()
    const edges: [number, number][] = []
    for (const l of links ?? []) {
      const a = idxByKey.get(wordKey(l.fromWord))
      const b = idxByKey.get(wordKey(l.toWord))
      if (a === undefined || b === undefined || a === b) continue
      const key = a < b ? `${a}-${b}` : `${b}-${a}`
      if (edgeSet.has(key)) continue
      edgeSet.add(key)
      edges.push([a, b])
    }
    // 初值:Fibonacci 球面,半径随节点数缩放
    const R = Math.max(2.5, Math.cbrt(nodes.length) * 0.9)
    nodes.forEach((node, i) => fibonacciSphere(i, nodes.length, R, node.pos))
    relax(nodes, edges, RELAX_ITERS)
    return { nodes, edges, R, total: alive.length }
  }, [notes, links])

  useEffect(() => {
    const el = containerRef.current
    if (!el || graph.nodes.length === 0) return
    let raf = 0
    const width = el.clientWidth || 1
    const height = el.clientHeight || 1
    const camDist = graph.R * 3.2
    /** 世界尺度 ↔ 屏上像素:初始相机距离下 1px 对应多少世界单位 */
    const worldPerPx = camDist / 300

    const scene = new THREE.Scene()

    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000)
    camera.position.set(0, 0, camDist)

    // alpha 渲染器:夜空渐变由 sky.css 提供(两主题都保持黑底)
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setClearColor(0x000000, 0)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)) // DPR 上限 2
    renderer.setSize(width, height)
    el.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true // 惯性
    controls.dampingFactor = 0.14 // M25:0.08 → 0.14(实测标定,更强的跟手阻尼)
    controls.rotateSpeed = 1.15 // M25:0.6 → 1.15(同位移旋转角约 1.9×)
    controls.zoomSpeed = 1.2
    controls.enablePan = false // 只转不挪,避免把星图推出视野
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE }
    controls.minDistance = graph.R * 1.2
    controls.maxDistance = graph.R * 8

    // M32:读回上次离开星空前的相机位姿与选中星(仅会话内);解析失败即用默认视角
    let restoredFocus = -1
    try {
      const saved = parseSkyView(sessionStorage.getItem(SKY_VIEW_KEY))
      if (saved) {
        camera.position.set(...saved.cameraPos)
        controls.target.set(...saved.controlsTarget)
        controls.update()
        const idx = graph.nodes.findIndex((nd) => nd.id === saved.selectedId)
        if (idx >= 0) {
          restoredFocus = idx
          selectedIdRef.current = saved.selectedId
        }
      }
    } catch {
      /* 存储不可用(隐私模式等)→ 保持默认视角 */
    }

    // 颜色:星空恒定配色(两主题同名同值,见 index.css --sky-*)。M41:三色 = 蓝/橙/紫
    const colNew = new THREE.Color(readVar('--sky-node-new', '#5aa9ff')) // 陌生:蓝
    const colLearning = new THREE.Color(readVar('--sky-node-learning', '#ffb84d')) // 学习中:橙
    const colMastered = new THREE.Color(readVar('--sky-node-mastered', '#b678ff')) // 已掌握:紫
    const colStar = new THREE.Color(readVar('--sky-star', '#dbe8ff'))

    const n = graph.nodes.length
    const positions = new Float32Array(n * 3)
    const sizes = new Float32Array(n)
    const colors = new Float32Array(n * 3)
    const brightness = new Float32Array(n)
    const indices = new Float32Array(n)
    const phases = new Float32Array(n) // M41:主星闪烁随机相位
    const freqs = new Float32Array(n) // M41:按掌握状态的闪烁频率
    graph.nodes.forEach((node, i) => {
      node.pos.toArray(positions, i * 3)
      // 屏上 6–20px(以初始相机距离为基准换算成世界尺度)
      const px = NODE_PX_MIN + (node.mastery / 5) * (NODE_PX_MAX - NODE_PX_MIN)
      sizes[i] = px * worldPerPx
      const st = masteryState(node.mastery)
      const c = st === 'mastered' ? colMastered : st === 'learning' ? colLearning : colNew
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
      const rc = Math.min(node.reviews, 10) / 10 // 亮度映射复习次数
      brightness[i] = 0.95 + rc * 0.25 // M41:0.85–1.0 → 0.95–1.20(>1 与 AdditiveBlending 形成过曝亮核)
      indices[i] = i
      phases[i] = Math.random() * Math.PI * 2 // 与 buildStars 相位生成同思路
      freqs[i] = TWINKLE_FREQ[st]
    })

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
    geo.setAttribute('aBright', new THREE.BufferAttribute(brightness, 1))
    geo.setAttribute('aIndex', new THREE.BufferAttribute(indices, 1))
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))
    geo.setAttribute('aFreq', new THREE.BufferAttribute(freqs, 1))

    // 主粒子:小而锐利的色光点 —— 核心 + 窄晕快速衰减,叠加混合;M41 加 uTime/aPhase/aFreq 轻闪
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uFocus: { value: restoredFocus }, // M32:回星空时高亮上次选中的星
        uReveal: { value: 0 },
        uTime: { value: 0 }, // M41:主星闪烁时钟(与背景星各自动画循环分别更新)
        uDpr: { value: renderer.getPixelRatio() }, // M37:gl_PointSize 单位是帧缓冲像素,乘 DPR 让设计尺寸按 CSS px 兑现
      },
      vertexShader: `
        attribute float aSize;
        attribute vec3 aColor;
        attribute float aBright;
        attribute float aIndex;
        attribute float aPhase;
        attribute float aFreq;
        uniform float uFocus;
        uniform float uReveal;
        uniform float uTime;
        uniform float uDpr;
        varying vec3 vColor;
        varying float vBright;
        varying float vFocus;
        void main() {
          vColor = aColor;
          vFocus = uFocus < -0.5 ? -1.0 : (abs(aIndex - uFocus) < 0.5 ? 1.0 : 0.0);
          float stagger = fract(sin(aIndex * 12.9898) * 43758.5453);
          float reveal = smoothstep(0.0, 1.0, clamp(uReveal * 1.3 - stagger * 0.3, 0.0, 1.0));
          float sizeMul = vFocus > 0.5 ? 1.15 : 1.0;               // 焦点星放大 1.15×
          float dim = vFocus < -0.5 ? 1.0 : (vFocus > 0.5 ? 1.0 : 0.72); // 有焦点时其余微降亮
          // M41:轻闪 ±22%(按 aFreq 分状态节奏);dim/reveal 在括号外 —— 不影响聚焦光环与入场
          vBright = aBright * dim * reveal * (0.78 + 0.22 * sin(uTime * aFreq + aPhase));
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          // M37:乘 uDpr 修正「帧缓冲像素 vs CSS 像素」单位错配(手机上星星曾只有设计尺寸的一半);clamp 上下限同步换算为 CSS px 语义
          gl_PointSize = clamp(aSize * (300.0 / -mv.z) * sizeMul * (0.8 + 0.2 * reveal) * uDpr, 2.0 * uDpr, 56.0 * uDpr);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vBright;
        varying float vFocus;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = smoothstep(0.16, 0.0, d);            // M41 亮核:0.13 → 0.16 半径
          float halo = smoothstep(0.5, 0.09, d) * 0.70;     // M41 晕系数:0.55 → 0.70
          float a = clamp(core + halo, 0.0, 1.0);
          if (vFocus > 0.5) a = clamp(a + smoothstep(0.5, 0.42, d) * 0.5, 0.0, 1.0); // 焦点细光环
          gl_FragColor = vec4(vColor * vBright, a);
        }
      `,
    })

    const points = new THREE.Points(geo, mat)
    scene.add(points)

    // 静态细星:第二组 Points,一次性生成,低频正弦轻闪
    const stars = buildStars(graph.R * 5)
    const starGeo = new THREE.BufferGeometry()
    starGeo.setAttribute('position', new THREE.BufferAttribute(stars.positions, 3))
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(stars.sizes, 1))
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(stars.phases, 1))
    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uReveal: { value: 0 },
        uColor: { value: colStar },
        uDpr: { value: renderer.getPixelRatio() }, // M37:同主星,DPR 单位修正
      },
      vertexShader: `
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        uniform float uReveal;
        uniform float uDpr;
        varying float vBright;
        void main() {
          vBright = (0.88 + 0.12 * sin(uTime * 0.9 + aPhase)) * uReveal; // M41:亮度基准 0.80 → 0.88,幅度收敛到 ±0.12(主星提亮后背景保持衬托地位)
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          // M37:乘 uDpr 修正单位错配;下限 1.5 CSS px,避免亚像素点被平均掉(「看不到星星」主因)
          gl_PointSize = clamp(aSize * (300.0 / -mv.z) * uDpr, 1.5 * uDpr, 8.0 * uDpr);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vBright;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float a = smoothstep(0.5, 0.0, d) * vBright * 0.95; // M33:0.7 → 0.95
          gl_FragColor = vec4(uColor, a);
        }
      `,
    })
    const starPoints = new THREE.Points(starGeo, starMat)
    scene.add(starPoints)

    // 关系边:低透明蓝灰细线
    let lineSeg: THREE.LineSegments | null = null
    let lineMat: THREE.LineBasicMaterial | null = null
    if (graph.edges.length) {
      const lp = new Float32Array(graph.edges.length * 6)
      graph.edges.forEach(([a, b], i) => {
        graph.nodes[a].pos.toArray(lp, i * 6)
        graph.nodes[b].pos.toArray(lp, i * 6 + 3)
      })
      const lg = new THREE.BufferGeometry()
      lg.setAttribute('position', new THREE.BufferAttribute(lp, 3))
      lineMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(readVar('--sky-link', '#5b7cab')),
        transparent: true,
        opacity: 0,
      })
      lineSeg = new THREE.LineSegments(lg, lineMat)
      scene.add(lineSeg)
    }

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()

    /** 拾取容差随相机距离自适应:屏上约 PICK_RADIUS_PX 像素 → 世界单位 */
    function setPickThreshold(): void {
      const dist = camera.position.distanceTo(controls.target)
      const worldPerPxNow = (2 * Math.tan((camera.fov * Math.PI) / 360) * dist) / (el?.clientHeight || height)
      raycaster.params.Points.threshold = worldPerPxNow * PICK_RADIUS_PX
    }

    function pickAt(clientX: number, clientY: number): GraphNode | null {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1
      setPickThreshold()
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObject(points)
      if (hits.length > 0 && typeof hits[0].index === 'number') {
        return graph.nodes[hits[0].index] ?? null
      }
      return null
    }

    // 相机弧线飞行 → 淡入详情页
    let flying = false
    function flyTo(node: GraphNode): void {
      if (flying) return
      flying = true
      selectedIdRef.current = node.id // M32:记住点选的星,回星空时高亮
      interactedRef.current = true
      const start = camera.position.clone()
      const target = node.pos.clone()
      const dir = start.clone().sub(controls.target).normalize()
      const camEnd = target.clone().add(dir.multiplyScalar(graph.R * 0.6))
      const lookStart = controls.target.clone()
      const t0 = performance.now()
      const dur = 700
      function step(now: number): void {
        const k = Math.min(1, (now - t0) / dur)
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2 // easeInOutQuad
        camera.position.lerpVectors(start, camEnd, e)
        controls.target.lerpVectors(lookStart, target, e)
        controls.update()
        if (k < 1) {
          raf = requestAnimationFrame(step)
        } else {
          navigate(`/words/${node.id}`, wordDetailNavOptions('sky')) // M32:带来源标记,详情页「返回」回星空
        }
      }
      raf = requestAnimationFrame(step)
    }

    // 拖拽 / 点击区分:按下后位移 >6px 视为旋转,不触发选星
    let pressed = false
    let moved = false
    let downX = 0
    let downY = 0

    function onPointerDown(event: PointerEvent): void {
      interactedRef.current = true // M32:用户动了视角,离开时才写快照
      pressed = true
      moved = false
      downX = event.clientX
      downY = event.clientY
    }

    function onPointerMove(event: PointerEvent): void {
      if (pressed) {
        if (Math.hypot(event.clientX - downX, event.clientY - downY) > 6) moved = true
        return
      }
      if (flying) return
      // 悬停焦点:命中则放大并压暗其余,移开还原
      const node = pickAt(event.clientX, event.clientY)
      mat.uniforms.uFocus.value = node ? graph.nodes.indexOf(node) : -1
    }

    function onPointerUp(): void {
      pressed = false
    }

    function onPointerLeave(): void {
      pressed = false
      mat.uniforms.uFocus.value = -1
    }

    /** M32:滚轮/双指缩放也视作"动过视角" */
    function onWheel(): void {
      interactedRef.current = true
    }

    function onPick(event: PointerEvent): void {
      if (flying) return
      if (moved) {
        moved = false // 这是一次旋转,不是点击
        return
      }
      const node = pickAt(event.clientX, event.clientY)
      if (node) flyTo(node)
    }

    const cv = renderer.domElement
    cv.addEventListener('pointerdown', onPointerDown)
    cv.addEventListener('pointermove', onPointerMove)
    cv.addEventListener('pointerup', onPointerUp)
    cv.addEventListener('pointerleave', onPointerLeave)
    cv.addEventListener('wheel', onWheel, { passive: true })
    cv.addEventListener('click', onPick)

    // 低帧降级:连续 >40 帧慢于 33ms 则把 pixelRatio 降到 1
    let slowCount = 0
    let lastT = performance.now()
    const t0 = lastT
    function frame(t: number): void {
      const dt = t - lastT
      lastT = t
      if (dt > 33) slowCount += 1
      else slowCount = Math.max(0, slowCount - 1)
      if (slowCount > 40 && renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(1)
        slowCount = 0
      }
      // 入场点亮 + 星闪(纯 uniform 更新,不增绘制调用)
      const reveal = Math.min(1, (t - t0) / REVEAL_MS)
      mat.uniforms.uReveal.value = reveal
      starMat.uniforms.uReveal.value = reveal
      const elapsed = (t - t0) / 1000
      mat.uniforms.uTime.value = elapsed // M41:主星与背景星是两个材质,uTime 分别更新
      starMat.uniforms.uTime.value = elapsed
      // M37:跟随 renderer 的实际 pixelRatio(含低帧降级回 1 的情况),星星尺寸始终按 CSS px 兑现
      const dpr = renderer.getPixelRatio()
      mat.uniforms.uDpr.value = dpr
      starMat.uniforms.uDpr.value = dpr
      if (lineMat) lineMat.opacity = 0.36 * reveal // M33:微提
      controls.update()
      renderer.render(scene, camera)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth || 1
      const h = el.clientHeight || 1
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    })
    ro.observe(el)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      cv.removeEventListener('pointerdown', onPointerDown)
      cv.removeEventListener('pointermove', onPointerMove)
      cv.removeEventListener('pointerup', onPointerUp)
      cv.removeEventListener('pointerleave', onPointerLeave)
      cv.removeEventListener('wheel', onWheel)
      cv.removeEventListener('click', onPick)
      // M32:离开星空前记下相机位姿与选中星(仅用户真动过视角时写;回星空时读回)
      if (interactedRef.current) {
        try {
          sessionStorage.setItem(
            SKY_VIEW_KEY,
            serializeSkyView({
              cameraPos: [camera.position.x, camera.position.y, camera.position.z],
              controlsTarget: [controls.target.x, controls.target.y, controls.target.z],
              selectedId: selectedIdRef.current,
            }),
          )
        } catch {
          /* 存储不可用 → 放弃保存,下次进星空用默认视角 */
        }
      }
      controls.dispose()
      geo.dispose()
      mat.dispose()
      starGeo.dispose()
      starMat.dispose()
      if (lineSeg) {
        lineSeg.geometry.dispose()
        ;(lineSeg.material as THREE.Material).dispose()
      }
      renderer.dispose()
      if (renderer.domElement.parentNode === el) {
        el.removeChild(renderer.domElement)
      }
    }
  }, [graph, navigate])

  return (
    <div className="sky-page">
      <div className="sky-topbar">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/words')}>
          {t('sky.back')}
        </Button>
        <Typography.Text type="secondary" className="sky-count">
          {graph.total} {t('sky.wordsUnit')}
        </Typography.Text>
      </div>
      <div className="sky-canvas" ref={containerRef} role="img" aria-label={t('sky.aria')}>
        {graph.nodes.length === 0 && notes !== undefined && (
          <div className="sky-empty">{t('sky.empty')}</div>
        )}
      </div>
      <div className="sky-legend">
        <span>
          <i className="sky-dot sky-dot-new" />
          {t('sky.legend.new')}
        </span>
        <span>
          <i className="sky-dot sky-dot-learning" />
          {t('sky.legend.learning')}
        </span>
        <span>
          <i className="sky-dot sky-dot-mastered" />
          {t('sky.legend.mastered')}
        </span>
        <span className="sky-legend-hint">{t('sky.legend.hint')}</span>
      </div>
      {notes === undefined && (
        <div className="sky-loading">
          <Spin />
        </div>
      )}
    </div>
  )
}
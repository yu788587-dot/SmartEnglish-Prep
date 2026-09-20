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
import './sky.css'

/**
 * 单词关系星空图(M16 · 功能六)。
 *
 * 节点 = 单词本词条,边 = M13 的 wordLinks 关系。Three.js 走路由级 lazy chunk,
 * 不进主包。视觉映射:大小→熟练度,亮度→复习次数,颜色→掌握状态(陌生/学习中/已掌握)。
 *
 * 布局:Fibonacci 球面(sunflower)给初值 → 力导向松弛 N 轮(弹簧+排斥)稳定后静态渲染。
 * 交互:OrbitControls 阻尼旋转;Raycaster 拾取 → 相机弧线飞行 → 淡入 M14 详情页。
 * 性能:节点上限 800、DPR 上限 2、连续低帧自动降 pixelRatio。
 *
 * 配色严格取自纸感世界 CSS 变量(paper-sunken / ink / walnut / walnut-deep / hairline-strong),
 * 深浅色由 :root[data-theme] 反转同名变量,组件无需改动。
 */

const NODE_CAP = 800
const RELAX_ITERS = 60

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

export default function SkyPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const notes = useLiveQuery(() => db.notes.toArray(), [])
  const links = useLiveQuery(() => db.wordLinks.toArray(), [])
  const containerRef = useRef<HTMLDivElement>(null)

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

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(readVar('--paper-sunken', '#f1ebe0'))

    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000)
    camera.position.set(0, 0, graph.R * 3.2)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)) // DPR 上限 2
    renderer.setSize(width, height)
    el.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true // 惯性
    controls.dampingFactor = 0.08
    controls.rotateSpeed = 0.6
    controls.minDistance = graph.R * 1.2
    controls.maxDistance = graph.R * 8

    // 颜色按掌握状态(取世界变量,深浅色自动反转)
    const colNew = new THREE.Color(readVar('--walnut', '#8a5a3b')) // 陌生:胡桃(需注意)
    const colLearning = new THREE.Color(readVar('--ink', '#2b2622')) // 学习中:墨
    const colMastered = new THREE.Color(readVar('--walnut-deep', '#6e4429')) // 已掌握:深胡桃

    const n = graph.nodes.length
    const positions = new Float32Array(n * 3)
    const sizes = new Float32Array(n)
    const colors = new Float32Array(n * 3)
    const brightness = new Float32Array(n)
    graph.nodes.forEach((node, i) => {
      node.pos.toArray(positions, i * 3)
      sizes[i] = 18 + (node.mastery / 5) * 34 // 大小映射熟练度 0..5 → 18..52
      const st = masteryState(node.mastery)
      const c = st === 'mastered' ? colMastered : st === 'learning' ? colLearning : colNew
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
      const rc = Math.min(node.reviews, 10) / 10 // 亮度映射复习次数
      brightness[i] = 0.55 + rc * 0.45
    })

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
    geo.setAttribute('aBright', new THREE.BufferAttribute(brightness, 1))

    // 自定义 Shader:点为带光晕的软圆盘,大小随距离衰减
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute float aSize;
        attribute vec3 aColor;
        attribute float aBright;
        varying vec3 vColor;
        varying float vBright;
        void main() {
          vColor = aColor;
          vBright = aBright;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (300.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vBright;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = smoothstep(0.5, 0.0, d);
          float glow = smoothstep(0.5, 0.18, d) * 0.6;
          float a = clamp(core + glow, 0.0, 1.0);
          gl_FragColor = vec4(vColor * vBright, a);
        }
      `,
    })

    const points = new THREE.Points(geo, mat)
    scene.add(points)

    // 关系边:细线,颜色取 hairline-strong
    let lineSeg: THREE.LineSegments | null = null
    if (graph.edges.length) {
      const lp = new Float32Array(graph.edges.length * 6)
      graph.edges.forEach(([a, b], i) => {
        graph.nodes[a].pos.toArray(lp, i * 6)
        graph.nodes[b].pos.toArray(lp, i * 6 + 3)
      })
      const lg = new THREE.BufferGeometry()
      lg.setAttribute('position', new THREE.BufferAttribute(lp, 3))
      const lm = new THREE.LineBasicMaterial({
        color: new THREE.Color(readVar('--hairline-strong', '#dcd3c4')),
        transparent: true,
        opacity: 0.5,
      })
      lineSeg = new THREE.LineSegments(lg, lm)
      scene.add(lineSeg)
    }

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    raycaster.params.Points.threshold = 0.25

    // 相机弧线飞行 → 淡入详情页
    let flying = false
    function flyTo(node: GraphNode): void {
      if (flying) return
      flying = true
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
          navigate(`/words/${node.id}`)
        }
      }
      raf = requestAnimationFrame(step)
    }

    function onPick(event: PointerEvent): void {
      if (flying) return
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObject(points)
      if (hits.length > 0 && typeof hits[0].index === 'number') {
        const node = graph.nodes[hits[0].index]
        if (node) flyTo(node)
      }
    }
    renderer.domElement.addEventListener('click', onPick)

    // 低帧降级:连续 >40 帧慢于 33ms 则把 pixelRatio 降到 1
    let slowCount = 0
    let lastT = performance.now()
    function frame(t: number): void {
      const dt = t - lastT
      lastT = t
      if (dt > 33) slowCount += 1
      else slowCount = Math.max(0, slowCount - 1)
      if (slowCount > 40 && renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(1)
        slowCount = 0
      }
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
      renderer.domElement.removeEventListener('click', onPick)
      controls.dispose()
      geo.dispose()
      mat.dispose()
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

/**
 * M38:识别结果版面后处理管线测试。
 *
 * 夹具模拟真实样张 `bench-samples/单词-六级词汇书.jpg` 的 tesseract 输出形态:
 * 双栏密排、词头行(大字 + 上标 + IPA)与正文行(词性 + 中文释义)交替、
 * 引擎按「视觉行」交错吐出两栏的行(左 1,右 1,左 2,…)。
 * 断言:重排后阅读序 = 左栏自上而下 → 右栏;10 个目标词头全部被提取。
 */
import { describe, it, expect } from 'vitest'
import { applyLayoutPostprocess, type OcrLine, type OcrPageResult } from './ocr'

const LEFT_X0 = 40
const RIGHT_X0 = 560

function line(text: string, col: 'L' | 'R', y: number, big = false): OcrLine {
  const x0 = col === 'L' ? LEFT_X0 : RIGHT_X0
  const x1 = x0 + 460
  const y1 = y + (big ? 30 : 14)
  return { text, confidence: big ? 88 : 80, bbox: { x0, y0: y, x1, y1 }, source: 'enhanced' }
}

/** 左栏 6 词条、右栏 5 词条(与真实样张一致),按视觉行交错排列。 */
function wordbookFixture(): OcrPageResult {
  const entries: Array<{ col: 'L' | 'R'; head: string; body: string[] }> = [
    { col: 'L', head: 'motion¹ /ˈməʊʃn/', body: ['n. ①运动,移动 ②动作', '记 mot(移动)+-ion(n.)'] },
    { col: 'R', head: 'automatic² /ˌɔːtəˈmætɪk/', body: ['a. ①自动的 ②无意识的', '派 automatically ad. 自动地'] },
    { col: 'L', head: 'motive³ /ˈməʊtɪv/', body: ['n. 动机,目的', '记 mot(移动)+-ive(n.)'] },
    { col: 'R', head: 'mobile⁸ /ˈməʊbaɪl/', body: ['a. ①非固定的,可移动的', 'n. 移动电话'] },
    { col: 'L', head: 'motivate²¹ /ˈməʊtɪveɪt/', body: ['vt. ①激励,激发', '题 And certainly not all managers'] },
    { col: 'R', head: 'mobilize/-ise /ˈməʊbəlaɪz/', body: ['vt. 调动,调用', '记 mobil(e)(可移动的)+-ize'] },
    { col: 'L', head: 'promote²⁸ /prəˈməʊt/', body: ['vt. ①促进 宣传 ③提升', '记 pro-(向前)+mot(移动)+-e'] },
    { col: 'R', head: 'mob /mɒb/', body: ['n. ①(成群的)暴徒', '例 They were immediately surrounded'] },
    { col: 'L', head: 'remote⁹ /rɪˈməʊt/', body: ['a. ①(时间)久远的', '记 re-(=back)+mot(移动)+-e'] },
    { col: 'L', head: 'automate⁵ /ˈɔːtəmeɪt/', body: ['vt. 使自动化', '记 auto-(=self 自)+mat(动)+-e'] },
  ]
  const lines: OcrLine[] = []
  let y = 100
  for (const e of entries) {
    lines.push(line(e.head, e.col, y, true))
    y += 34
    for (const b of e.body) {
      lines.push(line(b, e.col, y))
      y += 18
    }
    y += 8
  }
  return {
    text: lines.map((l) => l.text).join('\n'),
    confidence: 82,
    segments: lines.map(({ text, confidence }) => ({ text, confidence })),
    lines,
    words: [],
  }
}

describe('applyLayoutPostprocess · 双栏词汇书', () => {
  it('命中装订缝,重排为「左栏自上而下 → 右栏」', () => {
    const out = applyLayoutPostprocess(wordbookFixture())
    expect(out.columnsDetected).toBe(true)
    const firstLeft = out.lines.findIndex((l) => l.text.includes('motion'))
    const lastLeft = out.lines.findIndex((l) => l.text.includes('automate'))
    const firstRight = out.lines.findIndex((l) => l.text.includes('automatic'))
    expect(firstLeft).toBe(0)
    expect(lastLeft).toBeLessThan(firstRight)
    // 右栏内部按 y 升序
    const rightOrder = out.lines
      .filter((l) => l.bbox.x0 >= RIGHT_X0)
      .map((l) => l.bbox.y0)
    expect(rightOrder).toEqual([...rightOrder].sort((a, b) => a - b))
  })

  it('text / segments 与重排后的 lines 同步', () => {
    const out = applyLayoutPostprocess(wordbookFixture())
    expect(out.text).toBe(out.lines.map((l) => l.text).join('\n'))
    expect(out.segments.map((s) => s.text)).toEqual(out.lines.map((l) => l.text))
  })

  it('10 个目标词头全部提取(含词表缺失的 automate/mobilize 与右栏词头)', () => {
    const out = applyLayoutPostprocess(wordbookFixture())
    const found = new Set((out.headwords ?? []).map((h) => h.normalized))
    const targets = [
      'motion', 'motive', 'motivate', 'promote', 'remote',
      'automate', 'automatic', 'mobile', 'mobilize', 'mob',
    ]
    const missing = targets.filter((w) => !found.has(w))
    expect(missing).toEqual([])
  })

  it('词头 lineIndex 指向重排后 lines 里的对应行', () => {
    const out = applyLayoutPostprocess(wordbookFixture())
    for (const h of out.headwords ?? []) {
      expect(out.lines[h.lineIndex]?.text.startsWith(h.word)).toBe(true)
    }
  })
})

describe('applyLayoutPostprocess · 单栏零回归', () => {
  it('单栏页不重排、不标双栏', () => {
    const single: OcrPageResult = {
      text: '',
      confidence: 90,
      segments: [],
      lines: [100, 140, 180, 220, 260, 300, 340].map((y) =>
        line(`apple ${y} 苹果`, 'L', y),
      ),
      words: [],
    }
    const out = applyLayoutPostprocess(single)
    expect(out.columnsDetected).toBe(false)
    expect(out.lines.map((l) => l.text)).toEqual(single.lines.map((l) => l.text))
  })

  it('行数 <6 直接透传(headwords 为空数组)', () => {
    const tiny: OcrPageResult = {
      text: 'a\nb\nc',
      confidence: 90,
      segments: [],
      lines: [100, 140, 180].map((y) => line(`word${y}`, 'L', y, true)),
      words: [],
    }
    const out = applyLayoutPostprocess(tiny)
    expect(out.headwords).toEqual([])
    expect(out.columnsDetected).toBe(false)
  })
})

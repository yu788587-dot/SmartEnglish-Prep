import { describe, it, expect } from 'vitest'
import {
  parseSkyView,
  serializeSkyView,
  wordDetailFrom,
  wordDetailNavOptions,
  type SkyView,
} from './sky-nav'

describe('wordDetailFrom', () => {
  it('来自星空返回 sky,其余一律回落单词本', () => {
    expect(wordDetailFrom({ from: 'sky' })).toBe('sky')
    expect(wordDetailFrom({ from: 'words' })).toBe('words')
    expect(wordDetailFrom(undefined)).toBe('words')
    expect(wordDetailFrom(null)).toBe('words')
    expect(wordDetailFrom({})).toBe('words')
    expect(wordDetailFrom({ from: 'Sky' })).toBe('words')
    expect(wordDetailFrom('sky')).toBe('words')
  })
})

describe('wordDetailNavOptions', () => {
  it('来源为星空时带 state,来源为单词本时不带', () => {
    expect(wordDetailNavOptions('sky')).toEqual({ state: { from: 'sky' } })
    expect(wordDetailNavOptions('words')).toEqual({})
  })

  it('来源 state 经 wordDetailFrom 往返仍是 sky(衍生词/关系词透传链路)', () => {
    const opts = wordDetailNavOptions('sky')
    expect(wordDetailFrom(opts.state)).toBe('sky')
  })
})

describe('serializeSkyView / parseSkyView', () => {
  const view: SkyView = {
    cameraPos: [1.5, -2, 12.25],
    controlsTarget: [0, 0.5, 0],
    selectedId: 'note-42',
  }

  it('序列化后可原样解析回来', () => {
    expect(parseSkyView(serializeSkyView(view))).toEqual(view)
  })

  it('未选中任何星时 selectedId 解析为 null', () => {
    expect(parseSkyView(serializeSkyView({ ...view, selectedId: null }))?.selectedId).toBeNull()
  })

  it('空值 / 空串 → null(降级默认视角)', () => {
    expect(parseSkyView(null)).toBeNull()
    expect(parseSkyView(undefined)).toBeNull()
    expect(parseSkyView('')).toBeNull()
  })

  it('JSON 损坏 → null 而非抛错', () => {
    expect(parseSkyView('{oops')).toBeNull()
    expect(parseSkyView('123')).toBeNull()
    expect(parseSkyView('null')).toBeNull()
  })

  it('向量缺失、长度不对或含非有限数 → null', () => {
    expect(parseSkyView(JSON.stringify({ cameraPos: [1, 2, 3] }))).toBeNull()
    expect(parseSkyView(JSON.stringify({ cameraPos: [1, 2], controlsTarget: [1, 2, 3] }))).toBeNull()
    expect(
      parseSkyView(JSON.stringify({ cameraPos: [1, 2, null], controlsTarget: [1, 2, 3] })),
    ).toBeNull()
    // NaN 经 JSON 会变成 null,但直接构造非法值同样要拦住
    expect(
      parseSkyView(
        JSON.stringify({
          cameraPos: [Number.POSITIVE_INFINITY, 2, 3].map((n) => (Number.isFinite(n) ? n : null)),
          controlsTarget: [1, 2, 3],
        }),
      ),
    ).toBeNull()
  })

  it('selectedId 非字符串或空串 → 归一为 null', () => {
    expect(
      parseSkyView(JSON.stringify({ cameraPos: [1, 2, 3], controlsTarget: [1, 2, 3], selectedId: 7 }))
        ?.selectedId,
    ).toBeNull()
    expect(
      parseSkyView(
        JSON.stringify({ cameraPos: [1, 2, 3], controlsTarget: [1, 2, 3], selectedId: '' }),
      )?.selectedId,
    ).toBeNull()
  })
})

import { describe, it, expect } from 'vitest'
import {
  buildDictUrl,
  buildWikiUrl,
  buildWikiPageUrl,
  stripSnippetHtml,
  parseDictResponse,
  parseWikiResponse,
  buildDictImportWrite,
  buildWebImportWrite,
} from './web-search'

describe('buildDictUrl', () => {
  it('拼接编码后的词', () => {
    expect(buildDictUrl('https://api.dictionaryapi.dev', 'give up')).toBe(
      'https://api.dictionaryapi.dev/api/v2/entries/en/give%20up',
    )
  })

  it('去尾斜杠并小写化', () => {
    expect(buildDictUrl('https://api.example.com/', 'EXPAND')).toBe(
      'https://api.example.com/api/v2/entries/en/expand',
    )
  })
})

describe('buildWikiUrl', () => {
  it('zh 版本含 origin=* 与编码查询', () => {
    const url = buildWikiUrl('zh', '雅思 备考')
    expect(url).toContain('https://zh.wikipedia.org/w/api.php')
    expect(url).toContain('origin=*')
    expect(url).toContain('srsearch=' + encodeURIComponent('雅思 备考'))
  })
})

describe('buildWikiPageUrl', () => {
  it('标题空格转下划线并编码', () => {
    expect(buildWikiPageUrl('en', 'International English Language Testing System')).toBe(
      'https://en.wikipedia.org/wiki/International_English_Language_Testing_System',
    )
  })
})

describe('stripSnippetHtml', () => {
  it('剥离高亮 span 标签', () => {
    expect(
      stripSnippetHtml('The <span class="searchmatch">IELTS</span> is a standardized test.'),
    ).toBe('The IELTS is a standardized test.')
  })

  it('无标签原样返回(去首尾空白)', () => {
    expect(stripSnippetHtml('  plain text  ')).toBe('plain text')
  })
})

describe('parseDictResponse', () => {
  it('解析词条:音标回退 phonetics[0].text,取前 4 个 senses', () => {
    const json = [
      {
        word: 'expand',
        phonetics: [{ text: '' }, { text: '/ɪkˈspænd/' }],
        meanings: Array.from({ length: 6 }, (_, i) => ({
          partOfSpeech: `pos${i}`,
          definitions: [{ definition: `def ${i}` }],
        })),
      },
    ]
    const entry = parseDictResponse(json)
    expect(entry).not.toBeNull()
    expect(entry!.word).toBe('expand')
    expect(entry!.phonetic).toBe('/ɪkˈspænd/')
    expect(entry!.senses.length).toBe(4)
    expect(entry!.senses[0]).toEqual({ pos: 'pos0', definition: 'def 0' })
  })

  it('顶层 phonetic 优先', () => {
    const entry = parseDictResponse([
      { word: 'go', phonetic: '/ɡoʊ/', phonetics: [{ text: '/other/' }], meanings: [] },
    ])
    expect(entry!.phonetic).toBe('/ɡoʊ/')
  })

  it('空数组/非数组/无 word 返回 null', () => {
    expect(parseDictResponse([])).toBeNull()
    expect(parseDictResponse(null)).toBeNull()
    expect(parseDictResponse([{ foo: 1 }])).toBeNull()
  })
})

describe('parseWikiResponse', () => {
  it('解析 query.search 并清理 snippet HTML', () => {
    const json = {
      query: {
        search: [
          { title: 'IELTS', snippet: '<span class="searchmatch">IELTS</span> test' },
          { title: 'TOEFL', snippet: 'Test of English' },
        ],
      },
    }
    const results = parseWikiResponse(json)
    expect(results).toEqual([
      { title: 'IELTS', snippet: 'IELTS test' },
      { title: 'TOEFL', snippet: 'Test of English' },
    ])
  })

  it('结构异常返回空数组;空 title 被过滤', () => {
    expect(parseWikiResponse({})).toEqual([])
    expect(parseWikiResponse({ query: { search: [{ title: '', snippet: 'x' }, 3] } })).toEqual([])
  })
})

describe('buildDictImportWrite', () => {
  it('构造 notes 写入,音标去斜杠,释义带词性', () => {
    const now = '2026-09-21T00:00:00Z'
    const { write, noteId } = buildDictImportWrite(
      {
        word: 'expand',
        phonetic: '/ɪkˈspænd/',
        senses: [
          { pos: 'verb', definition: 'become larger' },
          { pos: '', definition: 'spread out' },
        ],
      },
      now,
    )
    expect(write.table).toBe('notes')
    expect(write.id).toBe(noteId)
    const note = write.after as Record<string, unknown>
    expect(note.word).toBe('expand')
    expect(note.phonetic).toBe('ɪkˈspænd')
    expect(note.meaning).toBe('verb. become larger; spread out')
    expect(note.source).toBe('manual')
    expect(note.tags).toEqual(['search'])
    expect(note.userId).toBe('local')
  })
})

describe('buildWebImportWrite', () => {
  it('构造 context 生词写入', () => {
    const now = '2026-09-21T00:00:00Z'
    const { write } = buildWebImportWrite('expand', 'a'.repeat(500), now)
    expect(write.table).toBe('notes')
    const note = write.after as Record<string, unknown>
    expect(note.word).toBe('expand')
    expect((note.context as string).length).toBe(300)
  })
})

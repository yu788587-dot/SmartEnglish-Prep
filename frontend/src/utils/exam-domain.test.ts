import { describe, expect, it } from 'vitest'
import {
  EXAM_DOMAINS,
  LEGACY_DEFAULT_DOMAIN,
  LEGACY_DEFAULT_EXAM_TYPE,
  defaultExamTypeOfDomain,
  domainExamTypes,
  domainOfExamType,
  domainPath,
  domainSwitchTarget,
  examTypeInDomain,
  isDomainNavKey,
  isExamDomain,
  legacyPathToDomainPath,
} from './exam-domain'

describe('M30 考试域模型', () => {
  it('三个域,ielts 收纳 t1+t2(t2 在前)', () => {
    expect(EXAM_DOMAINS).toEqual(['ielts', 'cet6', 'cet4'])
    expect(domainExamTypes('ielts')).toEqual(['ielts_t2', 'ielts_t1'])
    expect(domainExamTypes('cet6')).toEqual(['cet6'])
    expect(domainExamTypes('cet4')).toEqual(['cet4'])
  })

  it('examType → 域;缺失与未知值回落默认域(迁移未跑也可见)', () => {
    expect(domainOfExamType('ielts_t2')).toBe('ielts')
    expect(domainOfExamType('ielts_t1')).toBe('ielts')
    expect(domainOfExamType('cet6')).toBe('cet6')
    expect(domainOfExamType('cet4')).toBe('cet4')
    expect(domainOfExamType(undefined)).toBe(LEGACY_DEFAULT_DOMAIN)
    expect(domainOfExamType(null)).toBe(LEGACY_DEFAULT_DOMAIN)
  })

  it('域归属判定与代表 examType', () => {
    expect(examTypeInDomain('cet6', 'ielts')).toBe(false)
    expect(examTypeInDomain('cet6', 'cet6')).toBe(true)
    expect(examTypeInDomain(undefined, 'ielts')).toBe(true)
    expect(defaultExamTypeOfDomain('ielts')).toBe(LEGACY_DEFAULT_EXAM_TYPE)
    expect(defaultExamTypeOfDomain('cet6')).toBe('cet6')
    expect(defaultExamTypeOfDomain('cet4')).toBe('cet4')
  })

  it('isExamDomain / isDomainNavKey', () => {
    expect(isExamDomain('ielts')).toBe(true)
    expect(isExamDomain('reading')).toBe(false)
    expect(isExamDomain(undefined)).toBe(false)
    expect(isDomainNavKey('reading')).toBe(true)
    expect(isDomainNavKey('words')).toBe(false)
  })
})

describe('M30 路由映射', () => {
  it('域内路径拼接', () => {
    expect(domainPath('cet6')).toBe('/cet6')
    expect(domainPath('cet6', 'reading')).toBe('/cet6/reading')
    expect(domainPath('cet6', 'answers/import')).toBe('/cet6/answers/import')
  })

  it('旧路径(书签)→ 当前域对应页;`/` 与 /dashboard 回域首页', () => {
    expect(legacyPathToDomainPath('/', 'cet4')).toBe('/cet4')
    expect(legacyPathToDomainPath('/dashboard', 'cet4')).toBe('/cet4')
    expect(legacyPathToDomainPath('/reading', 'cet4')).toBe('/cet4/reading')
    expect(legacyPathToDomainPath('/reading/seed-p3', 'cet4')).toBe('/cet4/reading/seed-p3')
    expect(legacyPathToDomainPath('/answers/import', 'cet4')).toBe('/cet4/answers/import')
    expect(legacyPathToDomainPath('/writing/report/e1', 'ielts')).toBe('/ielts/writing/report/e1')
  })

  it('切换域:域内页跳新域同模块(丢详情 id);共享页仅记忆不跳转', () => {
    expect(domainSwitchTarget('/cet6/reading/p1', 'ielts')).toBe('/ielts/reading')
    expect(domainSwitchTarget('/cet6/reading', 'ielts')).toBe('/ielts/reading')
    expect(domainSwitchTarget('/cet6', 'ielts')).toBe('/ielts')
    expect(domainSwitchTarget('/cet6/answers/import', 'cet4')).toBe('/cet4/answers')
    expect(domainSwitchTarget('/words', 'cet6')).toBeNull()
    expect(domainSwitchTarget('/words/seed-1', 'cet6')).toBeNull()
    expect(domainSwitchTarget('/', 'cet6')).toBeNull()
    expect(domainSwitchTarget('/settings', 'cet6')).toBeNull()
  })
})
import readingSeeds from '@/seeds/reading-seeds.json'
import writingSeeds from '@/seeds/writing-topics.json'
import translationSeeds from '@/seeds/translation-topics.json'
import { db, LOCAL_USER_ID, newId } from './index'
import type {
  ExamPaper,
  ExamType,
  ListeningCue,
  ListeningMaterial,
  PaperBlock,
  Passage,
  Question,
  Topic,
  TranslationTopic,
} from './types'

/**
 * 内置题库幂等播种:按固定 seed id 判断,已有则跳过(不覆盖用户可能的修改)。
 * 全部放进一个事务;失败即整体回滚,与导入导出的健壮性约定一致。
 * M30:阅读/翻译来自 JSON(带 examType 标注);听力与试卷为代码生成的每域示例。
 */
export async function ensureSeeded(): Promise<void> {
  const now = new Date().toISOString()
  await db.transaction(
    'rw',
    [db.passages, db.questions, db.topics, db.translationTopics, db.listeningMaterials, db.examPapers],
    async () => {
      for (const p of readingSeeds.passages) {
        if (await db.passages.get(p.id)) continue
        const passage: Passage = {
          id: p.id,
          title: p.title,
          module: 'reading',
          level: p.level,
          examType: p.examType as ExamType,
          contentMd: p.contentMd,
          source: p.source,
          createdAt: now,
        }
        await db.passages.put(passage)
      }
      for (const q of readingSeeds.questions) {
        if (await db.questions.get(q.id)) continue
        const question: Question = {
          id: q.id,
          passageId: q.passageId,
          type: q.type as Question['type'],
          stem: q.stem,
          options: q.options,
          answer: q.answer,
          explanation: q.explanation,
          order: q.order,
        }
        await db.questions.put(question)
      }
      for (const t of writingSeeds.topics) {
        if (await db.topics.get(t.id)) continue
        const topic: Topic = {
          id: t.id,
          examType: t.examType as Topic['examType'],
          prompt: t.prompt,
          category: t.category,
        }
        await db.topics.put(topic)
      }
      for (const tt of translationSeeds.topics) {
        if (await db.translationTopics.get(tt.id)) continue
        const topic: TranslationTopic = {
          id: tt.id,
          title: tt.title,
          sourceText: tt.sourceText,
          refTranslation: tt.refTranslation,
          examType: tt.examType as ExamType,
        }
        await db.translationTopics.put(topic)
      }
      // M30:听力示例(静音占位音频 + 英文例句字幕;每域 1 条)
      for (const seed of LISTENING_SEEDS) {
        if (await db.listeningMaterials.get(seed.id)) continue
        const material: ListeningMaterial = {
          id: seed.id,
          userId: LOCAL_USER_ID,
          title: seed.title,
          audioName: `${seed.id}.wav`,
          audioBlob: silentWavBlob(SEED_AUDIO_SECONDS),
          durationS: SEED_AUDIO_SECONDS,
          cues: seed.cues,
          examType: seed.examType,
          createdAt: now,
        }
        await db.listeningMaterials.put(material)
      }
      // M30:试卷示例(无扫描图,文本块整卷;每域 1 份)
      for (const seed of PAPER_SEEDS) {
        if (await db.examPapers.get(seed.id)) continue
        const paper: ExamPaper = {
          id: seed.id,
          userId: LOCAL_USER_ID,
          title: seed.title,
          examType: seed.examType,
          source: 'seed',
          createdAt: now,
          pages: [{ index: 0, blocks: seed.blocks }],
          sections: [],
        }
        await db.examPapers.put(paper)
      }
    },
  )
}

/** 空生词库等场景无需种子;此函数只服务题库。 */
export function makeAttemptId(): string {
  return newId()
}

/* ————— M30 示例数据(代码生成,固定 id 幂等) ————— */

const SEED_AUDIO_SECONDS = 6

interface ListeningSeed {
  id: string
  examType: ExamType
  title: string
  cues: ListeningCue[]
}

interface PaperSeed {
  id: string
  examType: ExamType
  title: string
  blocks: PaperBlock[]
}

const LISTENING_SEEDS: ListeningSeed[] = [
  {
    id: 'seed-listen-ielts-1',
    examType: 'ielts_t2',
    title: '[示例] 雅思听力 · 睡眠经济学(静音占位)',
    cues: [
      { start: 0, end: 2, text: 'Good morning. Today we discuss the economics of sleep.' },
      { start: 2, end: 4, text: 'Even mild sleep restriction harms memory and reaction time.' },
      { start: 4, end: 6, text: 'Treating rest as an investment, not a luxury, makes good sense.' },
    ],
  },
  {
    id: 'seed-listen-cet6-1',
    examType: 'cet6',
    title: '[示例] 六级听力 · 城市热岛(静音占位)',
    cues: [
      { start: 0, end: 2, text: 'On a hot afternoon, a city centre can be degrees warmer than the suburbs.' },
      { start: 2, end: 4, text: 'This urban heat island effect is largely a material problem.' },
      { start: 4, end: 6, text: 'Street trees and reflective roofs can cool a neighbourhood at low cost.' },
    ],
  },
  {
    id: 'seed-listen-cet4-1',
    examType: 'cet4',
    title: '[示例] 四级听力 · 方便面简史(静音占位)',
    cues: [
      { start: 0, end: 2, text: 'In 1958, Momofuku Ando invented instant noodles in a garden shed.' },
      { start: 2, end: 4, text: 'Flash-frying drives out moisture, so the noodles stay fresh for months.' },
      { start: 4, end: 6, text: 'Today more than a hundred billion servings are eaten each year.' },
    ],
  },
]

const PAPER_SEEDS: PaperSeed[] = [
  {
    id: 'seed-paper-ielts-1',
    examType: 'ielts_t2',
    title: '[示例] 雅思阅读卷 · The Value of Boredom',
    blocks: [
      { kind: 'heading', text: 'Reading Practice — Passage 1' },
      { kind: 'instructions', text: 'You should spend about 20 minutes on this passage.' },
      {
        kind: 'passage',
        text: 'Boredom has an unexpectedly good reputation among psychologists. When the mind is left without external stimulation, it begins to wander — and wandering is where planning, reflection and creative association happen. Studies find that people who complete a dull task first perform better on later creativity tests, as if the idle minutes had quietly filed away unfinished thoughts. The lesson is not to seek boredom, but to stop treating every empty moment as a problem to be solved.',
      },
    ],
  },
  {
    id: 'seed-paper-cet6-1',
    examType: 'cet6',
    title: '[示例] 六级阅读卷 · Digital Minimalism',
    blocks: [
      { kind: 'heading', text: '六级阅读示例 · Section A' },
      { kind: 'instructions', text: 'Read the passage and answer the questions that follow.' },
      {
        kind: 'passage',
        text: 'Digital minimalism is not a rejection of technology but a philosophy of use. Its followers ask a simple question before adopting any new tool: does this serve something I deeply value? The practice began as an experiment among software engineers who noticed that their own products were competing for their attention. By removing low-value apps and scheduling time offline, they reported not only more focus but also a quieter sense of control over the day.',
      },
    ],
  },
  {
    id: 'seed-paper-cet4-1',
    examType: 'cet4',
    title: '[示例] 四级阅读卷 · Night Markets',
    blocks: [
      { kind: 'heading', text: '四级阅读示例 · 快速阅读' },
      { kind: 'instructions', text: 'Skim the passage and choose the best answer for each question.' },
      {
        kind: 'passage',
        text: 'Night markets are returning to many Chinese cities, and not only for tourists. Vendors sell snacks, crafts and second-hand books until midnight, while street performers draw crowds of young people. City planners once saw night markets as messy, but many now treat them as affordable public space: a place to meet, to eat, and simply to walk without spending much money. The busiest stalls, it turns out, are often the cheapest ones.',
      },
    ],
  },
]

/** 生成静音 WAV(8kHz 单声道 16-bit PCM;体积小,仅作示例音频占位)。 */
function silentWavBlob(seconds: number): Blob {
  const sampleRate = 8000
  const dataSize = Math.round(sampleRate * seconds) * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byteRate
  view.setUint16(32, 2, true) // blockAlign
  view.setUint16(34, 16, true) // bitsPerSample
  writeAscii(36, 'data')
  view.setUint32(40, dataSize, true)
  return new Blob([buffer], { type: 'audio/wav' }) // 缓冲区为 0 → 静音
}
# M40 扫描识别重构计划：多模态整页理解

> 状态：**待审核 · 未执行**（本文件只落计划；App 代码未改）
> 日期：2026-11-28
> 关联：`docs/ocr-bench.md`、`CHANGELOG.md` v1.4.0（M38 词头通道）、`frontend/scripts/scan-eval.ts`（已新增的评测脚本）

---

## 1. 决策结论

**主选：云端多模态整页理解（A 路线）**。一页一张压缩图 → 模型直接返回结构化词条；本地 Tesseract 降为「未配 AI / 拒绝外发 / 离线」时的兜底。

**信心级别：🟡 需补充验证**。架构、数据模型、隐私边界已定；唯一未验证的是所选多模态模型在这套书页上的实际召回率，需先用 6 页做 spike。

**一句话理由**：实测现有管线词头召回 9%（PSM6）/ 29%（PSM3），且中文释义大面积乱码。继续在 OCR 后处理上加码，是在错误的地基上盖楼；这本书的价值（词根、记/考/用/派、搭配）也只有整页理解能保留。

---

## 2. 背景：为什么推翻原 B 档的 M1

6 页真实照片、人工标注 55 个词头，按 App 现有链路复刻（3072×4536 → 1220×1801 → 去阴影/去噪/纠偏/裁边 → Tesseract）：

| 指标 | PSM6（App 默认） | PSM3（对照） |
|---|---|---|
| 词头召回 | 5/55 = **9%** | 16/55 = 29% |
| 词头精确率 | 45% | 76% |
| 双栏命中 | 0/6 页 | 2/6 页 |
| 整页置信度 | 54–69 | 63–80 |

关键事实：

1. **分辨率被砍 60%**：3072×4536 被 `normalizeScale` 压到 1220×1801，小字糊掉；改到 2031×2998 后英文略好，中文仍乱。
2. **中文不可用**：`n. ①(on,about)评论,意见` → `n. D(on,abOUIFIE, BI DHF`；`委员会` → `GD[用作单数]`。
3. **词头检测在 OCR 已吐对时也会漏**：`WORD LIST 19` 页文本里有 `comment`，词头却是 0 个。
4. **噪声源多**：手机水印 `OPPO` 被当词头；邻页露出的 `invalid`、`unequal` 混入；二维码、彩色徽标干扰。

结论：原 B 档「OCR 只召回词头，再由 AI 结构化」的前提不成立——OCR 连词头都召不回，且文本结构化会建立在乱码上。**必须先换识别源**。

---

## 3. 目标与非目标

### 目标
- 一张书页 → 结构化词条：`word / phonetic / senses(pos+释义) / collocations / phrases / derivatives / roots / examples`。
- 词头召回 ≥ 90%，字段完整率（词性+释义）≥ 90%，串词污染 = 0，水印/邻页误入 ≤ 1%。
- 全流程人工可控：默认不外发，每批确认一次，卡片可改可删，导入可撤销。
- 未配 AI / 拒绝外发 / 断网时，功能不崩：退回本地 OCR，明确标注「低准确率，仅词头参考」。

### 非目标（本轮不做）
- 不换本地 OCR 引擎（PP-OCR 另立 spike，不在本轮）。
- 不自建云端 OCR 服务、不把图片传到本项目后端。
- 不做多用户、不做跨设备同步、不改阅读/听力/写作链路。
- 不做整本书自动翻页/连续拍摄的无人值守批处理。

---

## 4. 隐私与数据边界（硬约束）

### 4.1 发送什么
| 发送 | 不发送 |
|---|---|
| 当前页压缩图（长边 ≤ 2200，JPEG q=0.85，Canvas 重编码后无 EXIF/GPS） | 原始照片文件、拍摄地点、设备信息 |
| 模型名、页面序号、考试域（CET-4/6/IELTS） | 单词本、笔记、历史扫描页、其他批次 |
| 一段固定的解析指令 | 用户身份、账号、任何密钥（密钥只在 Authorization 头） |

> 重编码是硬要求：直接把 `File` 发出去会带 EXIF（含 GPS）。实现上用 Canvas `drawImage → toBlob('image/jpeg')`，元数据自然剥离。

### 4.2 确认交互（用户已确认的口径）
- **每批扫描前弹一次确认，不是每页弹。**
- **默认不发**；不点「开始识别」就零请求。
- 弹窗明示：host、模型名、页数、用途、发送内容、不留存承诺、服务商留存边界。
- 不提供「永久不再询问」；批次结束后新增页/重试需重新确认。

弹窗文案（最终稿）：

```
将向 {host} 的模型 {model} 发送 {n} 页书页图片

用途：识别词条（单词 / 音标 / 词性 / 释义 / 搭配 / 词根 / 例句）
· 只发送当前批次的书页，不发送单词本、笔记或其他数据
· 图片在本机压缩并移除 EXIF（含拍摄地点）
· 应用不保存发送副本，不写入备份；只保留校验后的结构化字段
· 服务商是否留存请求，取决于其隐私政策

[取消]   [开始识别（发送 {n} 页）]
```

### 4.3 应用侧不留存
- 发送用的压缩图**只在内存生成**，不额外落库；本地已有的校对图（`scanBatches.imageBlob`）是用户自己的扫描件，保持现状。
- **不进备份**：`BACKUP_TABLE_KEYS` 已排除 `scanBatches` / `aiCache`；新增的 model 元信息也不进备份。
- **不记日志内容**：只本地记录 `model / 页数 / 耗时 / 成功失败`，不记请求体、响应体、图片。
- 模型原始响应不落库；只保留 Zod 校验后的字段 + `entryMeta`（模型名、时间、confidence）。

### 4.4 服务商侧留存（必须如实告知）
「不存云端」只能承诺**本项目不存**。请求直达服务商，服务商是否留存取决于其条款。因此：
- 弹窗与设置页写明这一点，不写「绝不留存」；
- 推荐使用「不用于训练 / 可关闭留存」的服务商；
- 对隐私敏感的用户，提供「离线模式」（本地 OCR，准确率低）作为明确替代。

### 4.5 取消与失败
- 取消：当前请求完成后停止，不再发下一页；已成功页结果保留。
- 失败：单页失败不阻塞批次；标红可重试；同批次内重试不再重复确认，批次结束重新确认。
- 连续 3 页失败：暂停批次并提示（疑似 Key/额度/模型不支持图片）。

### 4.6 服务端代理模式
现有 `gateway` 在 `aiMode='server'` 时走后端代理。**扫描视觉链路默认直连服务商**（复用 `api/vision.ts` 的直连模式），避免后端日志留存图片；若用户使用 server 模式，弹窗 host 显示后端地址，并在设置页提示「请确认后端未记录请求体」。本轮不改后端。

---

## 5. 架构与数据流

```
拍照/相册
  → 轻预处理（仅旋转/裁边/压缩去 EXIF；不做去阴影/二值化，避免失真）
  → 质量门禁（亮度/对比度/模糊度；不合格提示重拍，不强制）
  → 逐页待识别
  → 【每批一次确认弹窗：host / model / 页数】
  → 并发 2 调多模态（JSON mode，单页一请求）
  → Zod 校验 + 去重 + 与已有词条比对
  → 词条卡片（自动进入；high/medium 默认勾选，low 不勾；已存在不勾）
  → 用户编辑/删/补
  → 单事务导入（runImport + 30 分钟撤销）
  → 单词本 Note（结构化字段）+ 详情页按字段渲染
```

失败分支：
```
未配 AI / 用户取消 / 模型不支持图片
  → 本地 Tesseract 旧链路（PSM3 优先）
  → 顶部红条：离线识别准确率低（实测词头召回 9%–29%），建议仅作词头参考
  → 允许只导词头，标「待补全」
```

---

## 6. 数据模型

### 6.1 Note 扩展（全部可选，旧数据零迁移）

```ts
export interface WordSense {
  pos: string          // n. / vt. / a. / ad.
  meaningZh: string
  meaningEn?: string
}
export interface WordExample {
  en: string
  zh?: string
}

export interface Note {
  // …既有字段保持不变…
  senses?: WordSense[]          // 多义项，canonical
  collocations?: string[]       // 搭配，最多 6
  phrases?: string[]            // 短语，最多 6
  derivatives?: string[]        // 派生，最多 8
  roots?: string[]              // 词根/词缀说明，最多 4
  examples?: WordExample[]      // 例句，最多 2
  entryMeta?: {
    source: 'scan-vision' | 'ai' | 'manual'
    model?: string
    confidence?: 'high' | 'medium' | 'low'
    enrichedAt?: string
    pageTitle?: string
  }
}
```

兼容策略：
- `pos / meaning / example / exampleZh` 继续写首条义项/例句，保证列表、听写、导出等旧消费方不改也能用。
- 详情页优先读 `senses / collocations / …`，为空时回落旧字段。
- 同名词合并沿用 `saveWord` 语义：**只补空，不覆盖用户已填内容**。

### 6.2 Dexie
不升版本。新增字段均非索引字段，IndexedDB 无需迁移。

### 6.3 备份
- `SCHEMA_VERSION: 5 → 6`；`SUPPORTED_SCHEMA_VERSIONS = [1,2,3,4,5,6]`。
- `noteSchema` 追加上述字段，全部 `.nullish()`；v1–v5 归档照常导入。
- `scanBatches` / `aiCache` / 原始响应 / 发送图**不进备份**（现状已如此）。
- 降级提示：旧版 App 读不了 v6，发布说明写明。

---

## 7. 接口契约

### 7.1 请求
OpenAI 兼容 `/chat/completions`，`content` 为 parts 数组（参考现有 `api/vision.ts` 的直连写法）：

```jsonc
{
  "model": "<vision model>",
  "temperature": 0,
  "response_format": { "type": "json_object" },
  "messages": [
    { "role": "system", "content": "<解析指令>" },
    { "role": "user", "content": [
      { "type": "text", "text": "Exam domain: CET-6. Page index: 1. Parse this page." },
      { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,..." } }
    ]}
  ]
}
```

不支持 `response_format` 时去掉该字段重试一次；仍 400 则判定模型不支持视觉/JSON，直接降级。

### 7.2 解析指令（system prompt 草案）

```
You are a vocabulary-book page parser for a Chinese English-exam study app.
You receive ONE photographed page of a printed vocabulary book (CET-4/6 or IELTS).

Extract ONLY dictionary entries whose headword is typeset as a headword:
a large / bold / colored term at the start of a block, optionally followed by
a superscript number and an IPA transcription.

Do NOT extract:
- running text, example sentences, exercises, or 记/考/题/用/派/辨 notes as headwords;
- the facing page visible at the edge, QR codes, watermarks, publisher text, page numbers.

Return a SINGLE JSON object and nothing else.

Rules:
1. word: lowercase headword; strip superscript numerals; keep variant spellings as "mobilize/-ise".
2. phonetic: IPA WITHOUT slashes; omit if unreadable.
3. senses: 1-5 items, each {"pos","meaningZh","meaningEn?"}; pos like "n.", "vt.", "a.".
4. collocations / phrases / derivatives / roots / examples: copy from the page when present;
   omit when absent; NEVER invent content that is not visible.
5. confidence: "high" if headword and meaning are clearly legible, "medium" if partial,
   "low" if guessed.
6. evidence: a short verbatim snippet from the page supporting the entry (<=120 chars).
7. entries: at most 40, in reading order (left column top->bottom, then right column).

If the page is unreadable, return {"entries":[]}.
```

### 7.3 响应 Schema（Zod）

```ts
const senseSchema = z.object({
  pos: z.string().max(20),
  meaningZh: z.string().max(200),
  meaningEn: z.string().max(200).optional(),
})
const exampleSchema = z.object({
  en: z.string().max(300),
  zh: z.string().max(300).optional(),
})
const entrySchema = z.object({
  word: z.string().min(1).max(60),
  phonetic: z.string().max(120).optional(),
  senses: z.array(senseSchema).min(1).max(5),
  collocations: z.array(z.string().max(120)).max(6).optional(),
  phrases: z.array(z.string().max(160)).max(6).optional(),
  derivatives: z.array(z.string().max(120)).max(8).optional(),
  roots: z.array(z.string().max(160)).max(4).optional(),
  examples: z.array(exampleSchema).max(2).optional(),
  confidence: z.enum(['high', 'medium', 'low']),
  evidence: z.string().max(200).optional(),
})
const pageSchema = z.object({ entries: z.array(entrySchema).max(40) })
```

校验后清洗：去控制字符、trim、`word` 归一（只留字母/连字符/斜杠）、按 `normalizeWord` 去重、同词多义项合并（senses ≤5）。

### 7.4 降级矩阵

| 情况 | 行为 |
|---|---|
| 未配 AI | 本地 OCR 兜底，红条提示低准确率；可只导词头 |
| 用户取消确认 | 零请求；停留待识别状态 |
| 模型不支持图片（400/415） | 不重试；提示换多模态模型；降级本地 |
| 429 / 5xx | 退避重试 1 次；仍失败标红，可手动重试 |
| JSON 解析失败 | 去掉 `response_format` 重试 1 次；仍失败降级 |
| Zod 校验失败 | 重试 1 次；仍失败该页标记失败，不静默丢弃 |
| `entries: []` | 标记「未识别到词条」，允许重试/手动加词，不自动降级 |
| 缓存命中 | 不发请求，不弹确认；弹窗显示「0 页需外发」 |

### 7.5 缓存
- 键：`sha256(model | promptVersion | imageHash)`；`imageHash` 用压缩后字节的 SHA-256。
- 表：复用 `aiCache`，`kind='scan-vision'`；**不进备份**。
- 命中直接返回校验后的条目，节省费用与隐私暴露面。

### 7.6 并发、限流与成本
- 并发 2；连续 3 页失败暂停。
- 单批上限 30 页，超出提示分批。
- 成本口径（估算，按实际模型计价）：每页图片约 1–2k tokens，输出约 1–2k tokens；30 页约 60–120k tokens。不做价格承诺，设置页展示「本批预计页数/模型」。

---

## 8. UI 流程

### 8.1 状态机
`captured → preprocessed → ready → consent → recognizing → review → imported`

- **ready**：逐页缩略图，按钮「开始识别」。
- **consent**：弹窗（见 4.2），确认后才进 recognizing。
- **recognizing**：逐页进度；可取消；失败页标红。
- **review**：按页分组的词条卡片；顶部「本页 N 条，已选 M 条」批量条。
- **imported**：成功提示 + 30 分钟撤销入口。

### 8.2 卡片与预筛（用户已确认：自动进卡片 + 分数预筛）
- 自动进入卡片，不强制逐条确认。
- 默认勾选：`confidence = high | medium`。
- 默认不勾：`low`、`已存在同名词`、`归一后长度 < 3`、`疑似非词头`（命中水印/页码正则）。
- 每条卡片显示：词头、音标、词性+释义、搭配/短语/词根/例句（有则显示）、confidence 徽标。
- 可编辑：词头、音标、词性、释义、搭配；可删除、可手动加词。
- 已存在词条：显示「已在单词本」，默认不勾；勾选时只补空字段。

### 8.3 失败与离线
- 顶部红条：`多模态识别不可用（原因）→ 已切换离线识别，准确率低，建议仅作词头参考`。
- 离线结果只走「词头 + 空释义」导入，标 `待补全`；详情页提供「用 AI 补全」按钮（复用 `enrichWord`）。
- 不静默把失败当成功。

### 8.4 i18n
新增键覆盖：确认弹窗、隐私说明、预筛理由、失败原因、待补全、离线警告；中英各一套。

---

## 9. 文件清单

### 新增
| 文件 | 职责 |
|---|---|
| `src/schemas/scan-vision.ts` | Zod schema、归一化、去重、合并 |
| `src/api/scan-vision.ts` | 直连多模态请求、重试、缓存、错误分类 |
| `src/utils/scan-image.ts` | 压缩去 EXIF、质量门禁、imageHash |
| `src/modules/scan/ScanConsentModal.tsx` | 批次外发确认弹窗 |
| `src/modules/scan/EntryCardList.tsx` | 词条卡片、预筛、编辑 |
| `src/utils/scan-vision-merge.ts` | 与已有词条/跨页合并 |
| 对应测试 | schema、缓存、预筛、合并、降级 |

### 修改
| 文件 | 改动 |
|---|---|
| `src/modules/scan/ScanPage.tsx` | 状态机、确认弹窗、卡片、导入 |
| `src/db/types.ts` | Note 新字段、scanBatches 可选 meta |
| `src/utils/words.ts` | `saveWord` 合并数组字段（只补空） |
| `src/utils/scan-import.ts` | 写入结构化字段 |
| `src/schemas/backup.ts` | v6 schema |
| `src/modules/words/WordDetailPage.tsx` | 结构化字段渲染，替换 raw JSON |
| `src/modules/words/WordFormModal.tsx` | 可选：编辑搭配/词根（P2） |
| `src/i18n/locales/*.json` | 新文案 |
| `scripts/scan-eval.ts` | 扩展视觉链路评测（可选） |

---

## 10. 里程碑与验收(编号对照:计划内 M39.1–M39.5 = 执行记录 M40.1–M40.5)

| 里程碑 | 内容 | 验收 | 估时 |
|---|---|---|---|
| **M40.1 Spike** | 6 页样张跑通「压缩图 → JSON」；不上 UI，脚本直调 | 词头召回 ≥ 80%（6 页）、字段完整率 ≥ 80%、无邻页/水印 | 1d |
| **M40.2 数据层** | Note 字段、saveWord、详情页渲染、备份 v6 | 旧库零迁移；v5/v6 导入通过；详情页字段可见可编辑 | 1.5d |
| **M40.3 识别通道** | schema、scan-vision API、缓存、重试、降级 | mock + 真模型各跑通；失败矩阵全绿 | 1.5d |
| **M40.4 扫描页** | 确认弹窗、卡片、预筛、导入撤销 | 未确认零请求；预筛可改；导入可撤销 | 2d |
| **M40.5 评测收口** | 30 页真值、指标、调优、文档 | 召回 ≥90%、完整率 ≥90%、串词 0、≤15s/页 | 1.5d |

合计约 **7.5 人日**（单人）。

### 发布门槛
- 30 页真实样张：词头召回 ≥90%、精确率 ≥95%、字段完整率 ≥90%、串词污染 0。
- 隐私测试：确认前抓包为零请求；取消后无请求；缓存命中无请求。
- 回归：`typecheck / test / build` 全绿；旧扫描链路（离线）仍可用。
- 备份：v5 归档可导入，v6 导出/回导一致。

---

## 11. 评测方案

- 样本：`D:\AIcode\program\3\单词扫描样本实例`（64 张，仓库外，不进 git）。
- 真值：先标 30 张（已完成 6 张）；格式 `truth/<name>.json`：`{ "headwords": [...] }`，可选 `fields`。
- 指标：
  - 词头召回 / 精确率（`normalizeWord` 归一后比对）；
  - 字段完整率（有 pos+释义 / 有搭配 / 有词根）；
  - 串词污染（A 词条释义包含 B 词头原文或整句英文）；
  - 邻页/水印误入数；
  - 单页耗时、失败率、缓存命中率。
- 基线（已测 6 页）：PSM6 9% / 45%，PSM3 29% / 76%。
- 复跑：`cd frontend && npx vite-node scripts/scan-eval.ts -- --names=...`（视觉链路后续在同一脚本加 `--engine=vision`）。

---

## 12. 风险与对策

| 风险 | 触发 | 对策 |
|---|---|---|
| 模型读错/漏词 | 密排、反光、弯曲 | spike 先验证；证据字段 + confidence；卡片人工可改；不达标不发布 |
| 模型幻觉（编释义） | 页面不可读 | 指令要求「不可见就不填」；字段为空优先；用户可编辑；不合并不覆盖 |
| 服务商留存 | 请求外发 | 弹窗如实说明；推荐不留存服务商；离线模式可选 |
| 成本超预期 | 大批量 | 缓存、单批 30 页上限、连续失败暂停、只处理未识别页 |
| 模型/Key 不支持视觉 | 400/415 | 明确提示换模型；不反复重试；降级本地 |
| 邻页/水印混入 | 拍书角度 | 指令排除；卡片默认不勾规则；允许手动裁剪再发 |
| 备份不兼容 | v6 | 新字段 nullish；旧版读不了属预期；发布说明 |
| 依赖未声明 | 评测脚本用 `sharp` | 将 `sharp` 加入 devDependencies，或改用 Canvas 的浏览器评测页 |

---

## 13. 回滚

- 开关：`scan.vision.enabled`（settings，默认开；关闭即回旧链路）。
- 旧链路代码保留，不删 `ocr.ts / scan-import.ts` 的本地通道。
- 数据层可回滚：新字段全部可选，删除字段不影响旧数据；备份 v6 只增不减。
- 若 spike 不达标：不进入 M40.2，直接转 PP-OCR spike（另立计划）。

---

## 14. 待确认

1. **使用哪个多模态模型/服务商？** 需支持图片输入 + JSON mode；`grading.prefs.visionModel` 可直接复用（判分/扫描共用）。
2. **单批页数上限**：建议 30；是否调整？
3. **是否接受「服务商侧留存不可控」的如实告知**？若不接受，改走离线 PP-OCR。
4. **离线兜底是否保留**？建议保留（只导词头、标待补全），否则断网/未配 Key 时功能完全不可用。
5. **`sharp` 依赖**：评测脚本要用，建议加 devDependency；或接受仅在本机开发用。

---

## 15. 附录：与既有代码的衔接点

- 直连请求范式：`src/api/vision.ts`（content parts + Zod + 重试 + 失败不抛错）。
- 确认弹窗范式：`PaperGradingPanel.tsx` 的 `visionTargetInfo` + Modal.confirm。
- 导入与撤销：`utils/import-job.ts`（单事务 + before 快照 + 30 分钟撤销）。
- 词条合并：`utils/words.ts saveWord`（只补空，不覆盖）。
- 结构化校验范式：`schemas/lens.ts wordLensSchema`（可扩展，不必另起一套）。
- 缓存：`db.aiCache`（`keyHash/kind/payload/createdAt/hits`，不进备份）。
- 备份：`schemas/backup.ts`，`SCHEMA_VERSION` 5 → 6。

---

**下一步**：~~你确认第 14 节的 5 项后，我先做 M39.1 spike（6 页、脚本直调、不改 UI），用真实召回率决定是否进入 M40.2。~~
→ **2026-11-28 已执行**：第 14 节 5 项按推荐默认落定（批次 30 页；如实告知服务商留存；保留离线兜底；sharp 入 devDependencies；模型复用 `grading.prefs.visionModel`）。M40.2–M40.4 代码已落地（见 `docs/执行计划.md` 第七轮）；M40.1 spike 脚本与 6 页真值就绪，**待用户提供多模态 Key 后真跑**（`cd frontend && npx vite-node scripts/scan-vision-spike.ts`，凭据经环境变量 `SEP_VISION_BASE_URL / SEP_VISION_API_KEY / SEP_VISION_MODEL` 传入、不进仓库）。

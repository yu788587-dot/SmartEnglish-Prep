# SmartEnglish-Prep · 备考领航

<div align="left">

**AI-powered IELTS / CET-4/6 prep platform · AI 驱动的雅思与四六级备考平台**

Local-first · Works in browser & on Android (APK) · Bring your own LLM key · MIT

[![CI](https://github.com/yu788587-dot/SmartEnglish-Prep/actions/workflows/ci.yml/badge.svg)](https://github.com/yu788587-dot/SmartEnglish-Prep/actions/workflows/ci.yml)
[![Release](https://github.com/yu788587-dot/SmartEnglish-Prep/actions/workflows/android-release.yml/badge.svg)](https://github.com/yu788587-dot/SmartEnglish-Prep/releases)

</div>

---

> **当前版本 / Current release:[v1.3.0](https://github.com/yu788587-dot/SmartEnglish-Prep/releases)**
> 三界面分域(雅思 / CET-4 / CET-6)· 试卷答案库与手写自动判分 · 本地 Whisper 字幕识别 · 扫描 OCR 噪点/阴影强化(合成基准平均 CER 11.6% → 5.1%)。完整更新见 [CHANGELOG.md](CHANGELOG.md)。

## ✨ Features / 功能

| Module / 模块 | Description / 说明 |
| --- | --- |
| Reading 阅读 | 题型练习(单选/判断/匹配/填空)+ **阅读透视镜**:选中单词/长句即得 AI 释义、语法拆解、翻译,一键存生词本 |
| Writing 写作 | AI 批改:雅思 TR/CC/LR/GRA 四维评分,CET 档位制;逐句问题高亮、润色对照、词汇升级,支持重批 |
| Data 数据管理 | 学习台账(正确率/写作均分/生词/时长 + 7 日条带)、错题本(重刷/销账);JSON 备份(带校验、事务写入)+ xlsx 报表导入导出;**最近导入 30 分钟内可整批撤销** |
| Translation 翻译 | CET 风格中译英段落:AI 逐句偏差批注(误译/漏译/增译/语法/用词/语体)、润色全文、参考译文对照 |
| Listening 听力 | 精听工整页:倍速 ×0.5–2、A/B 循环与句级循环、SRT/纯文本字幕、钉起点;**沉浸横屏模式**:滚动字幕轨道、逐词卡拉 OK 高亮、点句跳转,字号/字体/行距可调 |
| **ASR 字幕识别** | 无字幕音频一键自动识别:**本地 Whisper 离线识别**(模型缓存后断网可用)+ 云端可选通道(默认关、外发前逐次确认);生成带时间戳字幕,复用逐词高亮与点句跳转;识别文本一键入单词本 |
| Vocabulary 单词记录 | 生词本:一键存词 / 手动录入 / AI 补全;**详情页四页签**(释义/例句/衍生词/词组)、**A–Z 索引条**、衍生词关系(后缀规则 + AI 补全);SRS 熟悉度 0–5 档自动排复习 |
| **Word Sky 词汇星空** | Three.js 关系星空图:大小=熟练度、亮度=复习次数、颜色=掌握状态;拖拽旋转、点击星点平滑飞入详情页 |
| Dictation 单词听写 | 系统语音朗读单词,键盘拼写判分(忽略大小写与连字符);可选范围、题量、英音/美音、语速、朗读次数与提示强度;错词累计并联动 SRS 降档 |
| **Scan 扫描 OCR** | 拍照 → 去阴影/降噪/纠偏/裁边 → 本地 OCR(tesseract.js,语言包下载后断网可用)→ 低置信校对 → 一键导入单词本/试卷/听力字幕,全程图片不出设备(噪点/阴影专项后合成基准平均 CER **5.1%**,见 [docs/ocr-bench.md](docs/ocr-bench.md)) |
| **Papers 试卷判分** | 整卷手势视窗 + 切分视图;**答案库**(答案卷扫描/相册导入、题号区间自动展开、绑定/设默认);**手写笔迹层**(钢笔/荧光笔/橡皮/撤销,压感,双视图共见)+ 阅读篇目裁剪 + **自动判分**(云端多模态识别,默认关、每批明示外发;人工改判留痕;错题回刷) |
| **Domains 三界面分域** | 雅思 / CET-4 / CET-6 三个独立界面域:侧边栏、各列表与 Dashboard 统计按域隔离,切域记忆上次选择;历史数据一键迁移,可回退 |
| AI Tutor 助教 | 场景感知 + 内置/自定义角色;**上下文预算**(滑动窗口 + 本地摘要压缩,长对话更省 token)、**本地词库直答**、**Function calling 工具**(查词/统计/存词,写操作先出 diff 预览);Ollama / LM Studio 本地推理预设 |
| **Search 在线搜索** | 站内检索始终可用;词典/网页源默认关闭、外发查询词界面明示,关闭外部源零请求;结果只存标题与摘要,一键导入可撤销 |
| **深色主题 夜间书房** | 跟随系统/浅色/深色三态;全站纸墨色相反转,所有页面深浅双态无裸色 |

## 📸 Screenshots / 截图

| | |
| --- | --- |
| ![Reading library](docs/screenshots/reading-library.png) | ![Reading session](docs/screenshots/reading-session.png) |
| ![AI lens](docs/screenshots/ai-lens.png) | ![Writing report](docs/screenshots/writing-report.png) |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Translation](docs/screenshots/translation.png) |
| ![Listening](docs/screenshots/listening.png) | ![AI tutor](docs/screenshots/tutor.png) |

第三轮新增 / Added in v1.3.0:

| | |
| --- | --- |
| ![ASR subtitle recognition](docs/screenshots/asr-result-5min.png) | ![Handwriting grading](docs/screenshots/m29-grade-panel.png) |
| ![Answer library](docs/screenshots/m28-answer-list.png) | ![Word Sky · night](docs/screenshots/sky-after-night.png) |

## 📱 Android APK

从 [Releases](https://github.com/yu788587-dot/SmartEnglish-Prep/releases) 下载最新 APK 安装(允许"未知来源应用"后打开)。数据全部保存在设备本地;音频等大文件仅存本机,建议定期用「数据」页导出 JSON 备份。

自建 APK:

```bash
cd frontend && npm ci && npm run build && npx cap sync android
cd android && ./gradlew assembleDebug
# android/app/build/outputs/apk/debug/app-debug.apk
```

## 🌐 网页版 / Web（GitHub Pages）

每次推送到 `main`，[Deploy Pages](https://github.com/yu788587-dot/SmartEnglish-Prep/actions/workflows/pages.yml) 会自动构建并发布前端：

**https://yu788587-dot.github.io/SmartEnglish-Prep/**

- 手机 / 电脑浏览器直接打开即可用；手机浏览器里还能「添加到主屏幕」当 App 用。
- 首次启用需在仓库 **Settings → Pages** 把 Source 设为 **GitHub Actions**（只需一次）。
- 前端用 HashRouter 且 `base: './'`，静态托管无需 rewrite 规则。
- 注意：免费套餐下 GitHub Pages 只对公开仓库生效；私有仓库请改用下面的迁移方式或自建托管。

## 🏗 Architecture / 架构

**Local-first 本地优先**:练习数据存浏览器 IndexedDB(手机端为 WebView 存储),AI 调用直连 OpenAI 兼容接口(DeepSeek / SiliconFlow / Qwen / Kimi / Ollama…),无需服务器即可完整使用。

FastAPI 后端为**可选增强服务**:AI 代理(服务器持有 key)、题库管理、服务端导入导出(pandas)。前端设置页可切换「本地直连 / 服务器代理」,服务器不可达时自动回落本地。

```
frontend/   React 18 + TypeScript + Vite + Ant Design 5 + Dexie + Zustand (+ Capacitor android/)
backend/    FastAPI + SQLAlchemy + pandas (optional / 可选)
```

## 🚀 Quick Start / 快速开始

```bash
# Frontend 前端
cd frontend
npm install
npm run dev

# Backend 后端(可选 / optional)
cd backend
python -m venv .venv
.venv\Scripts\activate        # Windows
pip install -r requirements.txt
uvicorn app.main:app --reload
```

在应用内 **设置页** 填入你的 API Key(base_url + key + model,支持任意 OpenAI 兼容服务;DeepSeek / SiliconFlow / **Ollama / LM Studio 本地推理** 一键预设)。

### 🔁 跨设备迁移 / Moving between devices

数据存在各自设备的浏览器存储里(手机为 WebView 存储),不会自动上云。要在手机和电脑之间同步:

1. 在 A 设备「数据」页 → **下载 JSON 备份**
2. 把文件传到 B 设备(微信 / 邮件 / 网盘均可)
3. B 设备「数据」页 → 选择该 JSON → 冲突策略选 **跳过已有** → 开始导入

「跳过已有」按记录 ID 保留本设备的版本,同时把另一台设备新增的词条补进来;
选「覆盖导入」则是用备份整体替换同 ID 的记录。已删除的词条带墓碑标记,导入后不会被复活。

## 📖 Project / 项目

- 更新日志:[CHANGELOG.md](CHANGELOG.md)
- 里程碑计划与架构决策:[docs/执行计划.md](docs/执行计划.md)
- 产品事实:[PRODUCT.md](PRODUCT.md) · 设计系统:[DESIGN.md](DESIGN.md)

## ⚖️ License / 许可

[MIT](LICENSE)。仓库内置题库均为自创/公开许可材料;请勿向本仓库提交受版权保护的真题原文。

---

> 界面语言:简体中文 / English 可在应用内切换。

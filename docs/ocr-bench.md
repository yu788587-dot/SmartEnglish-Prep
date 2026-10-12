# M27 扫描 OCR 准确率基准（开发期，合成 12 场景）

> 载体：`frontend/scripts/ocr-bench.html` + `src/dev/ocr-bench.ts`（vite dev 运行，不进生产构建）。
> 数据：`docs/ocr-bench-legacy.json`（改前基线）、`docs/ocr-bench-final.json`（验收）。
> 场景：干净词表/句子、±2.5–3° 旋转、水平/对角阴影、低对比、模糊、椒盐噪点、小字号、数字连字符、中英混排。
> 指标：CER/WER（对已知真值）、平均置信度、预处理/OCR/总耗时（自动化 Chromium，WASM）。

## 总览（平均）

| 指标 | 改前 legacy | 改后（产品默认） | 变化 |
|---|---|---|---|
| CER | 26.9% | **11.6%** | **−57%** ✅（验收线 −30%） |
| WER | 58.1% | **32.4%** | −44% |
| 平均置信度 | 68.3 | **82.0** | +13.7 |
| 平均总耗时 | 1316ms | **1015ms** | **−23%** ✅（验收线 ≤+25%） |

## 逐场景 CER

| 场景 | legacy | 改后 | 说明 |
|---|---|---|---|
| clean-words | 9.1% | 6.2% | |
| clean-sentences | 15.3% | **2.6%** | |
| rot+2.5 | 17.9% | **7.1%** | deskew 门限修复后 +2.5° 能被正确摆平 |
| rot-3 | 14.3% | 11.4% | |
| shadow-h | 11.6% | **2.4%** | |
| shadow-diag+rot | 28.9% | 19.2% | 仍有提升空间 |
| lowcontrast | 65.3% | **13.3%** | 根因=旧管线误判倾斜旋转毁版式 |
| blur | 19.5% | 19.8% | 持平（锐化对模糊图有害，已默认关闭锐化） |
| noise | 53.9% | 43.2% | **仍最弱**（见下） |
| smalltext | 54.6% | **3.7%** | 短边归一 + PSM/DPI 参数 |
| dense-num-hyphen | 19.3% | **3.9%** | |
| mixed-cn-en | 13.2% | **7.0%** | |

## 关键结论（实测驱动）

1. **最大杠杆是 deskew 误判**：旧管线在低对比/阴影图上把纹理误判为倾角并整页旋转，直接毁掉版式（lowcontrast 65.3%、smalltext 54.6%）。修复=掩膜改用「对比度拉伸+Sauvola」、步长 0.25°、门限（方差增益 ≥1.15× + 行峰墨迹占比 ≥35% + |角度| ≥0.5°）。
2. **参数**：PSM SINGLE_BLOCK(6) 必要——PSM AUTO(3) 在本管线上大面积返回空结果；`user_defined_dpi=300` 与 `preserve_interword_spaces=1` 在基准上无可测差异，按卡片口径保留。
3. **语言**：基准上 `eng+chi_sim` 综合优于 `eng`（11.6% vs 17.5%），且中英混排场景差距大（7.0% vs 42.6%）；`eng` 的 OCR 耗时约低 35%。产品默认取混排，采集区提供「英语」选项。
4. **锐化有害**：0.45/0.25 两档都会把模糊/JPEG 图的振铃放大（blur 场景 19.8%→54–61%），已从默认管线移除（`sharpen3` 保留为可选工具）。
5. **多路投票默认关**：自适应多路（二值化/2× 放大 + 行级投票）在高噪图净负面（noise CER 43.2%→71.4%、耗时 1.5s→20.4s），整体亦无增益；保留 `multiRoute` 显式开关，待后续调优（候选：投票前先做噪点门控、限制轮数）。
6. **遗留短板**：noise（43.2%）、shadow-diag+rot（19.2%）、blur（19.8%）——均已记录为后续优化方向。

## M31 噪点与阴影专项（2026-10-12，第四轮 W1）

> 数据：`docs/ocr-bench-m31.json`（改后）、`docs/ocr-bench-final.json`（M27 验收）、`docs/ocr-bench-legacy.json`（M27 前）。

### 总览（平均）

| 指标 | legacy（改前） | M27 | **M31** | M31 vs M27 |
|---|---|---|---|---|
| CER | 26.9% | 11.6% | **5.1%** | **−56%** |
| WER | 58.1% | 32.4% | **6.9%** | −79% |
| 平均置信度 | 68.3 | 82.0 | **94.2** | +12.2 |
| 平均总耗时 | 1316ms | 1015ms | **680ms** | **−33%** |

### 逐场景 CER

| 场景 | legacy | M27 | **M31** | 说明 |
|---|---|---|---|---|
| clean-words | 9.1% | 6.2% | 6.2% | 持平（竖直词表基线） |
| clean-sentences | 15.3% | 2.6% | **0.2%** | 去墨背景消除字周光晕 |
| rot+2.5 | 17.9% | 7.1% | 6.2% | deskew 休眠，tesseract 自处理 |
| rot-3 | 14.3% | 11.4% | 9.1% | |
| shadow-h | 11.6% | 2.4% | **0.0%** | 满分 |
| shadow-diag+rot | 28.9% | 19.2% | **7.5%** | 主要短板修复 |
| lowcontrast | 65.3% | 13.3% | **6.2%** | |
| blur | 19.5% | 19.8% | 16.9% | 顺带改善（未专项） |
| noise | 53.9% | 43.2% | **6.2%** | 最大短板修复（−86%） |
| smalltext | 54.6% | 3.7% | 3.5% | |
| dense-num-hyphen | 19.3% | 3.9% | **0.0%** | 满分 |
| mixed-cn-en | 13.2% | 7.0% | **0.0%** | 满分 |

### 关键结论（实测驱动）

1. **noise 根因 = 去噪门控从未触发**：旧口径（仅「与 3×3 中值差异 > 72 的像素占比」）把笔画边缘/字尖也算作噪点——干净页 0.24%–0.45% vs 椒盐页 0.59%，2% 阈值永不可达。改为「孤立脉冲点」判据（中值差异 > 72 **且** 8 邻域 ≥6 个远离中心）后清洁分离，阈值重标为 **0.2%**（实测：干净场景「平坦后」0.10%–0.16%；noise 0.53%、smalltext 0.21% 触发且无害）。
2. **阴影专项 = 背景估计改造 + 分位拉伸退化保护**：背景估计改为「降采样 4× → 最大值滤波（膨胀去墨）→ 盒式模糊 → 双线性上采样」，消除字周光晕；改造后暴露出新问题——去墨背景把纸面压得过于干净时，比值几乎全部落在 1.000 尖峰，墨迹 <2% 的页面 2% 分位也落进尖峰 → `lo≈hi` → 整图被压黑（实测 clean-words 92.5%、shadow-diag+rot 225%）。修复：分位拉伸加**退化保护**（`hi−loP < 0.05` 时按「纸面下 0.5 为有效动态范围」），纸面仍映射为白。
3. **纠偏（deskew）自 M27 起实为休眠**（本轮归因发现）：12 场景 `estimateSkew` 门限后全为 0；`?deskew=0` 与默认 CER 完全一致（rot+2.5 = 7.14%、shadow-diag+rot = 19.16%）。「行剖面方差」指标在真实掩膜上不可靠（8/12 场景不计门限的最优角冲到搜索边界 ±8°、行峰占比 0），须单独立项换指标（能量/投影）或先修掩膜；本轮旋转类场景的改善来自背景估计而非纠偏。
4. 耗时**下降 33%**：干净的图 → tesseract 更快；门控中值只在高噪图付出成本。

### 诊断工具（dev-only，本轮新增）

- 归因开关：`?shadow=0|1  ?deskew=0|1  ?crop=0|1  ?denoise=0|1`
- 诊断列（JSON）：`noiseLevel / skewDeg / skewRaw / skewGain / skewPeak / skewInk / skewPeak0 / skewVar0 / skewVarBest / skewRawE`
- `?ascii=<列数>`：附 `ascii` / `asciiIn`（处理后/原图的 ASCII 缩略图，供无截图环境远程查图）
- `?dump=1`：附 `gridGray / gridBg / gridFlat`（三段 16×24 粗网格）与 `ratioPct`（比值分位，含 `noiseFlat`）

## 复跑方式

```bash
cd frontend && npm run dev
# 浏览器打开:
#   http://localhost:5173/scripts/ocr-bench.html            # 产品默认（单路）
#   http://localhost:5173/scripts/ocr-bench.html?mode=enhanced   # 多路对照
#   http://localhost:5173/scripts/ocr-bench.html?matrix=1        # 参数矩阵
#   ?scenario=<名>；?shadow=0|1 ?deskew=0|1 ?crop=0|1 ?denoise=0|1（单场景/归因）
#   ?ascii=96（ASCII 缩略图）；?dump=1（三段粗网格 + ratioPct/noiseFlat）
# 结果挂 window.__ocrBench（{ running, done, total, mode, results }）。
```
import { useEffect, useState } from 'react'
import { Slider, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { PaperBlock, PaperPage } from '@/db/types'
import './papers.css'

/** 页面图片 Blob → objectURL 映射(依赖变化时重建,卸载时回收)。 */
function usePageImageUrls(pages: readonly PaperPage[]): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({})
  useEffect(() => {
    const next: Record<string, string> = {}
    for (const page of pages) {
      if (page.imageBlob) next[String(page.index)] = URL.createObjectURL(page.imageBlob)
    }
    setMap(next)
    return () => {
      for (const url of Object.values(next)) URL.revokeObjectURL(url)
    }
  }, [pages])
  return map
}

export interface PaperWholeViewProps {
  pages: readonly PaperPage[]
  /** 底部说明(如「切到切分视图作答」);不传则不渲染 */
  hint?: string
  /** 是否显示缩放条(默认显示,0.5–2×) */
  zoomable?: boolean
}

/**
 * 整卷查看(M28 从 PaperWorkPage 抽出为公共组件):分页渲染扫描原图(可缩放)
 * 或文本块。试卷页与答案页共用,保证「与试卷显示模块一样」。
 */
export default function PaperWholeView({ pages, hint, zoomable = true }: PaperWholeViewProps) {
  const { t } = useTranslation()
  const [scale, setScale] = useState(1)
  const imageUrls = usePageImageUrls(pages)

  return (
    <div className="papers-whole">
      {zoomable && (
        <div className="papers-zoom">
          <span className="papers-zoom-label">{t('papers.work.zoom')}</span>
          <Slider
            min={0.5}
            max={2}
            step={0.1}
            value={scale}
            onChange={setScale}
            style={{ width: 140 }}
            tooltip={{ formatter: (v) => `${Math.round((v ?? 1) * 100)}%` }}
          />
          <span className="papers-zoom-value">{Math.round(scale * 100)}%</span>
        </div>
      )}
      {pages.map((page) => {
        const imageUrl = imageUrls[String(page.index)]
        return (
          <section key={page.index} className="papers-page-card">
            {imageUrl ? (
              <div className="papers-zoom-wrap">
                <div
                  className="papers-zoom-inner"
                  style={{ transform: `scale(${scale})`, width: `${100 / scale}%` }}
                >
                  <img src={imageUrl} alt={`page ${page.index + 1}`} />
                </div>
              </div>
            ) : (
              <div
                className="papers-zoom-inner"
                style={{ transform: `scale(${scale})`, width: `${100 / scale}%` }}
              >
                {page.blocks.map((b, bi) => (
                  <BlockView key={bi} block={b} />
                ))}
              </div>
            )}
          </section>
        )
      })}
      {hint && (
        <Typography.Text type="secondary" className="papers-whole-hint">
          {hint}
        </Typography.Text>
      )}
    </div>
  )
}

/** 卷面块渲染:标题/说明/篇章/题干/图片占位。切分视图亦复用。 */
export function BlockView({ block }: { block: PaperBlock }) {
  switch (block.kind) {
    case 'heading':
      return <h3 className="papers-block-heading">{block.text}</h3>
    case 'instructions':
      return <p className="papers-block-instructions">{block.text}</p>
    case 'passage':
      return <p className="papers-block-passage">{block.text}</p>
    case 'question':
      return <p className="papers-block-question">{block.text}</p>
    case 'image':
      return <p className="papers-block-image">[图]</p>
    default:
      return <p>{block.text}</p>
  }
}
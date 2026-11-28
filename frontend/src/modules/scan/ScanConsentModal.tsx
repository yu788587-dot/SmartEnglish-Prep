import { Modal, Typography } from 'antd'
import { useTranslation } from 'react-i18next'

/**
 * M39:批次外发确认弹窗(计划 §4.2,用户已确认口径)。
 *
 * - 每批扫描前弹一次,不是每页弹;批次结束重新确认。
 * - 默认不发;不点「开始识别」就零请求。
 * - 明示 host / 模型 / 页数 / 用途 / 发送内容 / 不留存承诺 / 服务商留存边界。
 * - 不提供「永久不再询问」;新增页 / 重试需重新确认。
 */
export interface ScanConsentTarget {
  host: string
  model: string
}

interface ScanConsentModalProps {
  open: boolean
  target: ScanConsentTarget | null
  /** 需真实外发的页数(缓存命中页不计入) */
  sendCount: number
  /** 缓存命中页数(不外发) */
  cachedCount: number
  onCancel: () => void
  onConfirm: () => void
}

export default function ScanConsentModal({
  open,
  target,
  sendCount,
  cachedCount,
  onCancel,
  onConfirm,
}: ScanConsentModalProps) {
  const { t } = useTranslation()
  const n = sendCount
  return (
    <Modal
      open={open}
      title={t('scan.vision.consentTitle')}
      okText={t('scan.vision.consentOk', { n })}
      cancelText={t('scan.vision.consentCancel')}
      okButtonProps={{ disabled: n === 0 }}
      onOk={onConfirm}
      onCancel={onCancel}
      width={480}
    >
      {target && (
        <Typography.Paragraph strong style={{ marginTop: 8 }}>
          {t('scan.vision.consentTarget', { host: target.host, model: target.model, n })}
        </Typography.Paragraph>
      )}
      <Typography.Paragraph>{t('scan.vision.consentUse')}</Typography.Paragraph>
      <ul className="scan-consent-list">
        <li>{t('scan.vision.consentOnlyPages')}</li>
        <li>{t('scan.vision.consentExif')}</li>
        <li>{t('scan.vision.consentNoStore')}</li>
        <li>{t('scan.vision.consentProvider')}</li>
      </ul>
      {cachedCount > 0 && (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
          {t('scan.vision.cachedNote', { n: cachedCount })}
        </Typography.Paragraph>
      )}
    </Modal>
  )
}

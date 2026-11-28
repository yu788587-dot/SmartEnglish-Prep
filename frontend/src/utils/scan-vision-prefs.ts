/**
 * M39:扫描多模态识别偏好 —— 存 Dexie settings 表(key = "scan.vision")。
 *
 * 口径(计划 §13 回滚开关):默认开;关闭即回本地 OCR 旧链路。
 * 开着也**不会自动外发** —— 每批识别前仍需在界面确认(host/模型/页数)。
 * 模型名复用「判分」的 grading.prefs.visionModel(判分/扫描共用一个多模态模型)。
 */

import { db } from '@/db'

export interface ScanVisionPrefs {
  /** 多模态整页理解总开关(默认开;关闭回本地 Tesseract 链路) */
  enabled: boolean
}

export const SCAN_VISION_PREFS_KEY = 'scan.vision'

export const DEFAULT_SCAN_VISION_PREFS: ScanVisionPrefs = {
  enabled: true,
}

/** 宽容取整:非法输入回退默认。 */
export function clampScanVisionPrefs(input: Partial<ScanVisionPrefs> | null | undefined): ScanVisionPrefs {
  return { enabled: input?.enabled !== false }
}

export function parseScanVisionPrefs(rawValue: string | null | undefined): ScanVisionPrefs {
  if (!rawValue) return { ...DEFAULT_SCAN_VISION_PREFS }
  try {
    return clampScanVisionPrefs(JSON.parse(rawValue) as Partial<ScanVisionPrefs>)
  } catch {
    return { ...DEFAULT_SCAN_VISION_PREFS }
  }
}

export async function loadScanVisionPrefs(): Promise<ScanVisionPrefs> {
  const row = await db.settings.get(SCAN_VISION_PREFS_KEY)
  return parseScanVisionPrefs(row?.value)
}

export async function saveScanVisionPrefs(prefs: ScanVisionPrefs): Promise<void> {
  await db.settings.put({ key: SCAN_VISION_PREFS_KEY, value: JSON.stringify(clampScanVisionPrefs(prefs)) })
}

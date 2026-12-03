import type { EntryRow } from '@/data/types'

export const MODULE = 'recheck'
export const ENTITY = '复查记录'
export const NAME = '病情复查'
export const OPERATION_TERM = '接单复查'
export const FIELDS = ["原发生编号", "复查对象编号", "样点位置", "巡检员", "接单编号", "复查意见", "请求编号", "登记编号", "负责人", "生效版本", "备注说明"]
export const REQUIRED_FIELDS = ["原发生编号"]
export const STATUS_ORDER = ['待接单', '已接单', '已完成', '已作废']
export const ACTION_RULES: Record<string, string> = {}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

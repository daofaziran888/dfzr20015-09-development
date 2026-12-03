import type { EntryRow } from '@/data/types'

export const MODULE = 'pest_case_log'
export const ENTITY = '办理流水'
export const NAME = '病案流水'
export const OPERATION_TERM = '记录办理'
export const FIELDS = ["案件编号", "事件类型", "依据编号", "结案依据", "复查意见", "操作人", "操作时间", "登记编号", "负责人", "生效版本", "备注说明"]
export const REQUIRED_FIELDS = ["案件编号", "事件类型"]
export const STATUS_ORDER = ['已记录']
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

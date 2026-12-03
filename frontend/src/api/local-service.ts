import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  PEST_MODULE,
  RECHECK_MODULE,
  TREATMENT_MODULE,
  acceptRecheck,
  applyWorkflowAction,
  availableCaseActions,
  caseDigest,
  completeRecheck,
  findPest,
  isCaseAction,
  normalizeStore,
  recordReceipt,
  reportSupplement,
  requestRecheck,
} from '@/domain/pest-case'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string, options: ActionOptions = {}): ActionResult {
  const meta = moduleMeta(key)
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }

  if (isCaseAction(key, action)) {
    const outcome = applyWorkflowAction(
      normalizeStore(allRows()),
      key,
      rows[index],
      action,
      options,
    )
    if (!outcome.ok || !outcome.store) {
      return { ok: false, message: outcome.message }
    }
    persistStore(outcome.store, [key, PEST_MODULE, TREATMENT_MODULE, RECHECK_MODULE, 'pest_case_log'])
    return { ok: true, message: outcome.message }
  }

  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export type ActionOptions = {
  operator?: string
  requestId?: string
  opinion?: string
  receiptNo?: string
  inspector?: string
  now?: string
}

/** 把办理结果涉及的多个模块一次性落盘，并用缓存对象做整体替换。 */
function persistStore(store: Record<string, EntryRow[]>, keys: string[]): void {
  const cache = allRows()
  for (const key of keys) {
    const rows = store[key]
    if (!rows) continue
    cache[key] = rows
    saveRows(key, rows)
  }
}

/** 当前记录可执行的办理动作，供工作台由状态收敛按钮。 */
export function caseActionsFor(key: string, row: EntryRow): string[] {
  return availableCaseActions(key, row)
}

/** 记录上的状态摘要：保持待复查，还是已结案且另有补报待办。 */
export function caseSummaryFor(key: string, row: EntryRow): string {
  if (key === PEST_MODULE) {
    return caseDigest(normalizeStore(allRows()), String(row['登记编号'] ?? '')).summary
  }
  return String(row['处置状态'] ?? row.status ?? '')
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

/** 手机端读到的病情办理摘要：保持待复查 / 已结案且另有补报待办。 */
export function getCaseDigest(occurrenceNo: string) {
  return caseDigest(normalizeStore(allRows()), occurrenceNo)
}

/** 手机巡检入口：在既有发生记录下补报相邻样点。 */
export function reportPestSupplement(
  occurrenceNo: string,
  observation: {
    samplePoint: string
    severity?: string
    pestType?: string
    damagePart?: string
    date?: string
    note?: string
    operator?: string
    requestId?: string
    now?: string
  },
): ActionResult & { registrationNo?: string } {
  const outcome = reportSupplement(normalizeStore(allRows()), occurrenceNo, observation)
  if (!outcome.ok || !outcome.store) return { ok: false, message: outcome.message }
  persistStore(outcome.store, [PEST_MODULE, 'pest_case_log'])
  return { ok: true, message: outcome.message, registrationNo: outcome.registrationNo }
}

/** 手机巡检入口点「开始复查」。 */
export function startRecheck(
  occurrenceNo: string,
  options: {
    samplePoint?: string
    inspector?: string
    operator?: string
    requestId?: string
    targetNo?: string
    now?: string
  } = {},
): ActionResult & { registrationNo?: string } {
  const outcome = requestRecheck(normalizeStore(allRows()), occurrenceNo, options)
  if (!outcome.ok || !outcome.store) return { ok: false, message: outcome.message }
  persistStore(outcome.store, [PEST_MODULE, RECHECK_MODULE, 'pest_case_log'])
  return { ok: true, message: outcome.message, registrationNo: outcome.registrationNo }
}

/** 巡检员接单。重放同一接单请求只产生一笔有效复查。 */
export function acceptRecheckOrder(
  recheckNo: string,
  options: { inspector?: string; requestId?: string; now?: string } = {},
): ActionResult & { registrationNo?: string } {
  const outcome = acceptRecheck(normalizeStore(allRows()), recheckNo, options)
  if (!outcome.ok || !outcome.store) {
    return { ok: false, message: outcome.message }
  }
  persistStore(outcome.store, [PEST_MODULE, RECHECK_MODULE, 'pest_case_log'])
  return { ok: true, message: outcome.message, registrationNo: outcome.registrationNo }
}

export function submitRecheckOpinion(
  recheckNo: string,
  options: { opinion?: string; operator?: string; now?: string } = {},
): ActionResult {
  const outcome = completeRecheck(normalizeStore(allRows()), recheckNo, options)
  if (!outcome.ok || !outcome.store) return { ok: false, message: outcome.message }
  persistStore(outcome.store, [PEST_MODULE, RECHECK_MODULE, 'pest_case_log'])
  return { ok: true, message: outcome.message }
}

/** 下一笔可见的补报待办：关掉再进病虫害记录后用登记编号定位。 */
export function nextSupplement(occurrenceNo: string): EntryRow | null {
  const store = normalizeStore(allRows())
  const parent = findPest(store, occurrenceNo)
  if (!parent) return null
  const listed = String(parent['补报待办'] ?? '')
    .split(/[、,，]/)
    .filter(Boolean)
  const child = (store[PEST_MODULE] ?? []).find(
    (row) =>
      listed.includes(String(row['登记编号'] ?? '')) &&
      ['补报复查', '待复查'].includes(String(row['处置状态'] ?? '')),
  )
  return child ?? null
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

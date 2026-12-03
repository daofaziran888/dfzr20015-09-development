import type { EntryRow } from '@/data/types'

/**
 * 病虫害「病情处置办理」领域逻辑。
 *
 * 一条病虫害发生记录（登记编号 PEST-xxxx）对应一笔病案。结案必须引用
 * 原发生登记编号 + 已执行植保措施 + 回访结果；补报的相邻样点单独成一条
 * 发生记录，可独立续办；复查接单按请求编号幂等，同一发生记录只允许一笔
 * 有效复查。所有关键动作写入 pest_case_log，结案旧依据和后来的复查意见
 * 都可追溯。
 *
 * 本文件只做纯数据计算，不读写浏览器存储，便于桌面工作台与手机入口复用。
 */

export type Store = Record<string, EntryRow[]>

export type CaseOutcome = {
  ok: boolean
  message: string
  store?: Store
  registrationNo?: string
  basisNo?: string
  conflict?: boolean
}

export type CaseDigest = {
  occurrenceNo: string
  caseStatus: string
  receipt: string
  basisNo: string
  basis: string
  pendingSupplements: string[]
  activeRecheck: string | null
  latestRecheckOpinion: string
  summary: string
}

export const PEST_MODULE = 'pest'
export const TREATMENT_MODULE = 'treatment'
export const RECHECK_MODULE = 'recheck'
export const CASE_LOG_MODULE = 'pest_case_log'

export const CASE_STATUS = {
  pending: '待复查',
  closed: '已结案',
  supplement: '补报复查',
  archived: '已归档',
  rechecked: '已复查',
} as const

export const VALID_SEVERITIES = ['轻度', '中度', '重度']
export const VALID_FOLLOW_UP = ['合格', '不合格']

/** 病虫害记录上的办理动作（由 local-service 拦截，不走普通状态流转）。 */
export const PEST_CASE_ACTIONS = ['发起结案', '登记结案回执', '归档', '重开病案', '续办补报复查']
/** 植保措施上的办理动作。 */
export const TREATMENT_CASE_ACTIONS = ['登记执行', '回访合格', '回访不合格']
/** 复查记录上的办理动作。 */
export const RECHECK_CASE_ACTIONS = ['接单复查', '提交复查意见', '作废复查']

export function isCaseAction(moduleKey: string, action: string): boolean {
  if (moduleKey === PEST_MODULE) return PEST_CASE_ACTIONS.includes(action)
  if (moduleKey === TREATMENT_MODULE) return TREATMENT_CASE_ACTIONS.includes(action)
  if (moduleKey === RECHECK_MODULE) return RECHECK_CASE_ACTIONS.includes(action)
  return false
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function defaultNow(now?: string): string {
  return now ?? new Date().toISOString()
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function nextSeq(rows: EntryRow[], field: string, prefix: string, width = 4): string {
  let max = 0
  const pattern = new RegExp(`^${prefix}-(\\d+)$`)
  for (const row of rows) {
    const matched = String(row[field] ?? '').match(pattern)
    if (matched) max = Math.max(max, Number(matched[1]))
  }
  return `${prefix}-${String(max + 1).padStart(width, '0')}`
}

function text(row: EntryRow, field: string): string {
  return String(row[field] ?? '').trim()
}

export function normalizePestRow(row: EntryRow): EntryRow {
  const treatmentNo = text(row, '已执行措施')
  return {
    ...row,
    '处置状态': text(row, '处置状态') || CASE_STATUS.pending,
    '已执行措施': treatmentNo,
    '回访结果': text(row, '回访结果') || '未回访',
    '回访登记编号': text(row, '回访登记编号'),
    '结案依据': text(row, '结案依据'),
    '结案依据编号': text(row, '结案依据编号'),
    '结案回执': text(row, '结案回执') || '未发起',
    '结案回执编号': text(row, '结案回执编号'),
    '结案请求编号': text(row, '结案请求编号'),
    '补报待办': text(row, '补报待办') || '0',
    '原发生编号': text(row, '原发生编号'),
    '样点位置': text(row, '样点位置'),
    '复查编号': text(row, '复查编号'),
    '复查意见': text(row, '复查意见'),
    '请求编号': text(row, '请求编号'),
  }
}

export function normalizeTreatmentRow(row: EntryRow): EntryRow {
  return {
    ...row,
    '关联发生编号': text(row, '关联发生编号'),
    '执行状态': text(row, '执行状态') || '待执行',
    '回访结果': text(row, '回访结果') || '未回访',
    '回访登记编号': text(row, '回访登记编号'),
  }
}

export function normalizeRecheckRow(row: EntryRow): EntryRow {
  return {
    ...row,
    '原发生编号': text(row, '原发生编号'),
    '复查对象编号': text(row, '复查对象编号'),
    '样点位置': text(row, '样点位置'),
    '巡检员': text(row, '巡检员'),
    '接单编号': text(row, '接单编号'),
    '接单请求编号': text(row, '接单请求编号'),
    '复查意见': text(row, '复查意见'),
    '请求编号': text(row, '请求编号'),
  }
}

export function normalizeStore(source: Store): Store {
  const store = clone(source)
  store[PEST_MODULE] = (store[PEST_MODULE] ?? []).map(normalizePestRow)
  store[TREATMENT_MODULE] = (store[TREATMENT_MODULE] ?? []).map(normalizeTreatmentRow)
  store[RECHECK_MODULE] = (store[RECHECK_MODULE] ?? []).map(normalizeRecheckRow)
  store[CASE_LOG_MODULE] = store[CASE_LOG_MODULE] ?? []
  return store
}

function pestRows(store: Store): EntryRow[] {
  return store[PEST_MODULE] ?? []
}

function treatmentRows(store: Store): EntryRow[] {
  return store[TREATMENT_MODULE] ?? []
}

function recheckRows(store: Store): EntryRow[] {
  return store[RECHECK_MODULE] ?? []
}

export function findPest(store: Store, registrationNo: string): EntryRow | undefined {
  return pestRows(store).find((row) => text(row, '登记编号') === registrationNo)
}

export function findTreatment(store: Store, registrationNo: string): EntryRow | undefined {
  return treatmentRows(store).find((row) => text(row, '登记编号') === registrationNo)
}

export function findRecheck(store: Store, registrationNo: string): EntryRow | undefined {
  return recheckRows(store).find((row) => text(row, '登记编号') === registrationNo)
}

/** 某发生记录下仍在办理中的补报（补报复查 / 待复查）。 */
export function pendingSupplements(store: Store, occurrenceNo: string): EntryRow[] {
  return pestRows(store).filter((row) => {
    if (text(row, '原发生编号') !== occurrenceNo) return false
    const state = text(row, '处置状态')
    return state === CASE_STATUS.supplement || state === CASE_STATUS.pending
  })
}

function relatedRechecks(store: Store, occurrenceNo: string): EntryRow[] {
  return recheckRows(store).filter((row) => {
    const related =
      text(row, '原发生编号') === occurrenceNo ||
      text(row, '复查对象编号') === occurrenceNo ||
      text(row, '复查对象编号').startsWith(`${occurrenceNo}-`)
    return related && row.status !== '已作废'
  })
}

/** 某发生记录（含补报）上正在进行、尚未完成的复查。 */
export function activeRechecks(store: Store, occurrenceNo: string): EntryRow[] {
  return relatedRechecks(store, occurrenceNo).filter(
    (row) => row.status === '待接单' || row.status === '已接单',
  )
}

function linkedTreatments(store: Store, pest: EntryRow): EntryRow[] {
  const occurrenceNo = text(pest, '登记编号')
  const listed = text(pest, '已执行措施')
    .split(/[、,，;；/\s]+/)
    .filter(Boolean)
  return treatmentRows(store).filter((row) => {
    const no = text(row, '登记编号')
    return listed.includes(no) || text(row, '关联发生编号') === occurrenceNo
  })
}

function appendLog(
  store: Store,
  input: {
    caseNo: string
    event: string
    basisNo?: string
    basis?: string
    opinion?: string
    operator?: string
    note?: string
    now?: string
  },
): void {
  const rows = store[CASE_LOG_MODULE] ?? []
  rows.push({
    id: nextId(rows),
    status: '已记录',
    pending: false,
    abnormal: false,
    '案件编号': input.caseNo,
    '事件类型': input.event,
    '依据编号': input.basisNo ?? '',
    '结案依据': input.basis ?? '',
    '复查意见': input.opinion ?? '',
    '操作人': input.operator ?? '',
    '操作时间': defaultNow(input.now),
    '备注说明': input.note ?? '',
    '登记编号': nextSeq(rows, '登记编号', 'LOG'),
    '负责人': input.operator ?? '',
    '生效版本': 'v1.0',
  })
  store[CASE_LOG_MODULE] = rows
}

function fail(message: string, conflict = false): CaseOutcome {
  return { ok: false, message, conflict }
}

function ok(message: string, store: Store, extra: Partial<CaseOutcome> = {}): CaseOutcome {
  return { ok: true, message, store, ...extra }
}

export function caseDigest(store: Store, occurrenceNo: string): CaseDigest {
  const normalized = normalizeStore(store)
  const pest = findPest(normalized, occurrenceNo)
  if (!pest) {
    return {
      occurrenceNo,
      caseStatus: '未登记',
      receipt: '未发起',
      basisNo: '',
      basis: '',
      pendingSupplements: [],
      activeRecheck: null,
      latestRecheckOpinion: '',
      summary: '未找到该发生记录',
    }
  }
  const state = text(pest, '处置状态')
  const supplements = pendingSupplements(normalized, occurrenceNo).map((row) => text(row, '登记编号'))
  const active = activeRechecks(normalized, occurrenceNo)
  const activeRecheck = active.length ? text(active[0], '登记编号') : null
  const logs = (normalized[CASE_LOG_MODULE] ?? []).filter(
    (row) => text(row, '案件编号') === occurrenceNo && text(row, '事件类型') === '复查完成',
  )
  const latest = logs.sort((a, b) => text(a, '操作时间').localeCompare(text(b, '操作时间'))).pop()
  const latestRecheckOpinion = latest ? text(latest, '复查意见') : ''

  const summary =
    state === CASE_STATUS.pending
      ? '保持待复查'
      : state === CASE_STATUS.closed && (supplements.length > 0 || activeRecheck)
        ? '已结案且另有补报待办'
        : state === CASE_STATUS.closed
          ? '已结案，无待办'
          : state === CASE_STATUS.archived
            ? '已归档'
            : state === CASE_STATUS.supplement
              ? '补报待办，保持复查'
              : state === CASE_STATUS.rechecked
                ? '补报已复查'
                : `当前${state}`

  return {
    occurrenceNo,
    caseStatus: state,
    receipt: text(pest, '结案回执'),
    basisNo: text(pest, '结案依据编号'),
    basis: text(pest, '结案依据'),
    pendingSupplements: supplements,
    activeRecheck,
    latestRecheckOpinion,
    summary,
  }
}

function buildBasis(
  pest: EntryRow,
  executed: EntryRow[],
  passed: EntryRow[],
  basisNo: string,
): string {
  const occurrenceNo = text(pest, '登记编号')
  const treatmentPart = executed
    .map((row) => `${text(row, '登记编号')}（已执行）`)
    .join('、')
  const followUpPart = passed
    .map((row) => `${text(row, '登记编号')}/${text(row, '回访登记编号') || '无回访编号'}（回访合格）`)
    .join('、')
  return `原发生登记编号=${occurrenceNo}；已执行措施=${treatmentPart}；回访=${followUpPart}；结案编号=${basisNo}`
}

export type ClosureOptions = {
  operator?: string
  requestId?: string
  now?: string
}

/**
 * 用结案依据办理病虫害记录的状态流转。
 * 已有回访不合格或没有回访结果的执行记录，记录保持待复查，不能结案。
 */
export function initiateClosure(
  source: Store,
  occurrenceNo: string,
  options: ClosureOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const pest = findPest(store, occurrenceNo)
  if (!pest) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  const state = text(pest, '处置状态')

  if (state === CASE_STATUS.archived) {
    return fail(`${occurrenceNo} 已归档，不能直接结案；请先重开病案`)
  }
  if (state === CASE_STATUS.closed) {
    const existingBasisNo = text(pest, '结案依据编号')
    const receipt = text(pest, '结案回执')
    const repeatedByRequest =
      options.requestId !== undefined && text(pest, '结案请求编号') === options.requestId
    return ok(
      repeatedByRequest
        ? `结案请求已受理（依据 ${existingBasisNo}），回执${receipt === '已回执' ? '已到' : '待回，未重复结案'}`
        : `${occurrenceNo} 已结案，沿用依据 ${existingBasisNo}，未重复发起结案`,
      store,
      { basisNo: existingBasisNo, registrationNo: occurrenceNo },
    )
  }

  const linked = linkedTreatments(store, pest)
  const executed = linked.filter((row) => text(row, '执行状态') === '已执行')
  if (!executed.length) {
    return fail(
      `${occurrenceNo} 没有已执行的植保措施，记录保持待复查，不能用结案依据办理`,
    )
  }
  const missingFollowUp = executed.filter((row) => text(row, '回访结果') === '未回访' || !text(row, '回访结果'))
  if (missingFollowUp.length) {
    const names = missingFollowUp.map((row) => text(row, '登记编号')).join('、')
    return fail(
      `措施 ${names} 尚无回访结果，${occurrenceNo} 保持待复查，不能结案或归档`,
    )
  }
  const failed = executed.filter((row) => text(row, '回访结果') === '不合格')
  if (failed.length) {
    const names = failed.map((row) => text(row, '登记编号')).join('、')
    return fail(`措施 ${names} 回访不合格，不能按疗效正常结案，记录保持待复查`)
  }
  const passed = executed.filter((row) => text(row, '回访结果') === '合格')
  if (!passed.length) {
    return fail(`${occurrenceNo} 未取得合格回访结果，记录保持待复查`)
  }

  const basisNo = nextSeq(pestRows(store), '结案依据编号', 'CLOSE')
  const basis = buildBasis(pest, executed, passed, basisNo)
  const requestId = options.requestId || nextSeq(pestRows(store), '结案请求编号', 'CLOSEREQ')

  pest['处置状态'] = CASE_STATUS.closed
  pest['结案依据'] = basis
  pest['结案依据编号'] = basisNo
  pest['结案回执'] = '待回执'
  pest['结案请求编号'] = requestId
  pest['已执行措施'] = executed.map((row) => text(row, '登记编号')).join('、')
  pest['回访结果'] = '合格'
  pest['回访登记编号'] = passed.map((row) => text(row, '回访登记编号')).filter(Boolean).join('、')
  pest.pending = true

  appendLog(store, {
    caseNo: occurrenceNo,
    event: '发起结案',
    basisNo,
    basis,
    operator: options.operator,
    note: `依据已执行措施 ${pest['已执行措施']}，回执待回`,
    now: options.now,
  })

  return ok(
    `${occurrenceNo} 已按结案依据 ${basisNo} 办理结案，回执待回；依据关联 ${pest['已执行措施']}`,
    store,
    { basisNo, registrationNo: occurrenceNo },
  )
}

export type ReceiptOptions = {
  receiptNo?: string
  operator?: string
  now?: string
}

export function recordReceipt(
  source: Store,
  occurrenceNo: string,
  options: ReceiptOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const pest = findPest(store, occurrenceNo)
  if (!pest) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  if (text(pest, '处置状态') !== CASE_STATUS.closed) {
    return fail(`${occurrenceNo} 当前为「${text(pest, '处置状态')}」，没有待登记回执的结案`)
  }
  if (text(pest, '结案回执') === '已回执') {
    return ok(`${occurrenceNo} 的结案回执已登记（${text(pest, '结案回执编号')}），未重复登记`, store, {
      basisNo: text(pest, '结案依据编号'),
    })
  }
  const receiptNo =
    options.receiptNo || nextSeq(pestRows(store), '结案回执编号', 'RCPT')
  pest['结案回执'] = '已回执'
  pest['结案回执编号'] = receiptNo
  pest.pending = false
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '登记结案回执',
    basisNo: text(pest, '结案依据编号'),
    basis: text(pest, '结案依据'),
    operator: options.operator,
    note: `回执 ${receiptNo} 已到`,
    now: options.now,
  })
  return ok(`${occurrenceNo} 结案回执 ${receiptNo} 已登记`, store, {
    basisNo: text(pest, '结案依据编号'),
  })
}

export type ArchiveOptions = { operator?: string; now?: string }

export function archiveCase(
  source: Store,
  occurrenceNo: string,
  options: ArchiveOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const pest = findPest(store, occurrenceNo)
  if (!pest) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  const state = text(pest, '处置状态')
  if (state === CASE_STATUS.archived) {
    return ok(`${occurrenceNo} 已归档，未重复归档`, store)
  }
  if (state !== CASE_STATUS.closed) {
    return fail(`${occurrenceNo} 当前为「${state}」，须先结案才能归档`)
  }
  if (text(pest, '结案回执') !== '已回执') {
    return fail(`${occurrenceNo} 的结案回执未到，不能归档`)
  }
  if (!text(pest, '结案依据')) {
    return fail(`${occurrenceNo} 缺少结案依据，不能归档`)
  }
  const supplements = pendingSupplements(store, occurrenceNo)
  if (supplements.length) {
    return fail(
      `${occurrenceNo} 另有补报待办 ${supplements.map((row) => text(row, '登记编号')).join('、')}，不能跳级归档`,
    )
  }
  const active = activeRechecks(store, occurrenceNo)
  if (active.length) {
    return fail(
      `${occurrenceNo} 的复查 ${active.map((row) => text(row, '登记编号')).join('、')} 尚未完成，不能归档`,
    )
  }
  pest['处置状态'] = CASE_STATUS.archived
  pest.pending = false
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '归档',
    basisNo: text(pest, '结案依据编号'),
    basis: text(pest, '结案依据'),
    operator: options.operator,
    note: '结案与复查均已办结',
    now: options.now,
  })
  return ok(`${occurrenceNo} 已归档`, store, { basisNo: text(pest, '结案依据编号') })
}

export type ReopenOptions = {
  mode?: 'case' | 'supplement'
  operator?: string
  now?: string
}

/** 重开病案：办理当前记录的结案，或定位一笔可独立续办的补报复查。 */
export function reopenCase(
  source: Store,
  occurrenceNo: string,
  options: ReopenOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const pest = findPest(store, occurrenceNo)
  if (!pest) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  const state = text(pest, '处置状态')

  if (options.mode === 'supplement') {
    const supplements = pendingSupplements(store, occurrenceNo)
    if (!supplements.length) {
      return fail(`${occurrenceNo} 没有可续办的补报复查`)
    }
    const target = supplements[0]
    const targetNo = text(target, '登记编号')
    appendLog(store, {
      caseNo: occurrenceNo,
      event: '续办补报复查',
      basisNo: text(pest, '结案依据编号'),
      basis: text(pest, '结案依据'),
      operator: options.operator,
      note: `定位独立补报 ${targetNo}`,
      now: options.now,
    })
    return ok(`已定位补报 ${targetNo}，可按独立记录续办复查`, store, {
      registrationNo: targetNo,
    })
  }

  if (state !== CASE_STATUS.closed && state !== CASE_STATUS.archived) {
    return fail(`${occurrenceNo} 当前为「${state}」，无需重开`)
  }
  pest['处置状态'] = CASE_STATUS.pending
  pest.pending = true
  const supplements = pendingSupplements(store, occurrenceNo)
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '重开病案',
    basisNo: text(pest, '结案依据编号'),
    basis: text(pest, '结案依据'),
    operator: options.operator,
    note: supplements.length
      ? `补报 ${supplements.map((row) => text(row, '登记编号')).join('、')} 保持独立待办`
      : '保留原结案依据，重新办理',
    now: options.now,
  })
  return ok(
    supplements.length
      ? `${occurrenceNo} 已重开至待复查；补报 ${supplements.map((row) => text(row, '登记编号')).join('、')} 仍为独立补报待办`
      : `${occurrenceNo} 已重开至待复查，原结案依据保留可核对`,
    store,
    { registrationNo: occurrenceNo },
  )
}

export type SupplementObservation = {
  samplePoint?: string
  severity?: string
  pestType?: string
  damagePart?: string
  date?: string
  note?: string
  operator?: string
  requestId?: string
  now?: string
}

/** 巡检入口在既有发生记录下补报相邻样点，形成一笔独立办理的补报记录。 */
export function reportSupplement(
  source: Store,
  occurrenceNo: string,
  observation: SupplementObservation,
): CaseOutcome {
  const store = normalizeStore(source)
  const parent = findPest(store, occurrenceNo)
  if (!parent) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  if (text(parent, '处置状态') === CASE_STATUS.archived) {
    return fail(`${occurrenceNo} 已归档，请先重开病案再补报`)
  }
  const samplePoint = (observation.samplePoint ?? '').trim()
  if (!samplePoint) return fail('补报需要填写样点位置')
  const severity = observation.severity ?? text(parent, '发生程度')
  if (!VALID_SEVERITIES.includes(severity)) {
    return fail('补报发生程度需为：轻度、中度、重度')
  }
  const requestId = observation.requestId
  if (requestId) {
    const existing = pestRows(store).find((row) => text(row, '请求编号') === requestId)
    if (existing) {
      return ok(`补报请求已受理，沿用 ${text(existing, '登记编号')}`, store, {
        registrationNo: text(existing, '登记编号'),
      })
    }
  }

  const children = pestRows(store).filter((row) => text(row, '原发生编号') === occurrenceNo)
  const suffix = children.length + 1
  let candidate = `${occurrenceNo}-C${suffix}`
  let bump = suffix
  while (pestRows(store).some((row) => text(row, '登记编号') === candidate)) {
    bump += 1
    candidate = `${occurrenceNo}-C${bump}`
  }
  const rows = pestRows(store)
  const note = observation.note?.trim()
  const entry: EntryRow = {
    id: nextId(rows),
    status: '待确认',
    pending: true,
    abnormal: severity === '重度',
    '发现日期': observation.date?.trim() || defaultNow(observation.now).slice(0, 10),
    '病虫种类': observation.pestType?.trim() || text(parent, '病虫种类'),
    '发生程度': severity,
    '危害部位': observation.damagePart?.trim() || text(parent, '危害部位'),
    '原发生编号': occurrenceNo,
    '样点位置': samplePoint,
    '登记编号': candidate,
    '处置状态': CASE_STATUS.supplement,
    '已执行措施': '',
    '回访结果': '未回访',
    '回访登记编号': '',
    '结案依据': '',
    '结案依据编号': '',
    '结案回执': '未发起',
    '结案回执编号': '',
    '结案请求编号': '',
    '补报待办': '0',
    '复查编号': '',
    '复查意见': '',
    '请求编号': requestId ?? '',
    '负责人': observation.operator?.trim() || text(parent, '负责人'),
    '生效版本': 'v1.0',
    '备注说明': note
      ? `${note}（补报相邻样点 ${samplePoint}，原发生 ${occurrenceNo}）`
      : `补报相邻样点 ${samplePoint}，原发生 ${occurrenceNo}`,
  }
  rows.push(entry)
  store[PEST_MODULE] = rows

  const pending = text(parent, '补报待办')
  const listed = pending === '0' || !pending ? [] : pending.split(/[、,，]/).filter(Boolean)
  if (!listed.includes(candidate)) listed.push(candidate)
  parent['补报待办'] = listed.join('、')

  appendLog(store, {
    caseNo: occurrenceNo,
    event: '补报相邻样点',
    basisNo: text(parent, '结案依据编号'),
    basis: text(parent, '结案依据'),
    operator: observation.operator,
    note: `补报 ${candidate}，样点 ${samplePoint}，发生程度 ${severity}`,
    now: observation.now,
  })
  return ok(
    `已在 ${occurrenceNo} 下补报 ${candidate}（${samplePoint}，${severity}），形成独立补报待办`,
    store,
    { registrationNo: candidate },
  )
}

export function resumeSupplement(
  source: Store,
  occurrenceNo: string,
  options: ReopenOptions = {},
): CaseOutcome {
  return reopenCase(source, occurrenceNo, { ...options, mode: 'supplement' })
}

export type RecheckRequestOptions = {
  samplePoint?: string
  inspector?: string
  operator?: string
  requestId?: string
  targetNo?: string
  now?: string
}

/** 手机发起开始复查：同一发生记录已有未完成复查时复用，不重复派发。 */
export function requestRecheck(
  source: Store,
  occurrenceNo: string,
  options: RecheckRequestOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const pest = findPest(store, occurrenceNo)
  if (!pest) return fail(`没有找到登记编号为 ${occurrenceNo} 的病虫害记录`)
  if (text(pest, '处置状态') === CASE_STATUS.archived) {
    return fail(`${occurrenceNo} 已归档，不能发起复查`)
  }
  const requestId = options.requestId || `REQ-${occurrenceNo}-${nextSeq(recheckRows(store), '登记编号', 'RCK').slice(-4)}`
  const replay = recheckRows(store).find((row) => text(row, '请求编号') === requestId)
  if (replay) {
    return ok(`复查请求已受理，沿用 ${text(replay, '登记编号')}`, store, {
      registrationNo: text(replay, '登记编号'),
    })
  }
  const samplePoint = (options.samplePoint ?? '').trim()
  const existingActive = activeRechecks(store, occurrenceNo)[0]
  if (existingActive) {
    return ok(
      `该发生记录已有复查 ${text(existingActive, '登记编号')}（${existingActive.status}），未重复发起`,
      store,
      { registrationNo: text(existingActive, '登记编号') },
    )
  }

  let targetNo = options.targetNo?.trim() || occurrenceNo
  if (!options.targetNo && samplePoint) {
    const matchedSupplement = pendingSupplements(store, occurrenceNo).find(
      (row) => text(row, '样点位置') === samplePoint,
    )
    if (matchedSupplement) targetNo = text(matchedSupplement, '登记编号')
  }
  const target = findPest(store, targetNo) ?? pest
  const rows = recheckRows(store)
  const registrationNo = nextSeq(rows, '登记编号', 'RCK')
  const entry: EntryRow = {
    id: nextId(rows),
    status: '待接单',
    pending: true,
    abnormal: false,
    '原发生编号': occurrenceNo,
    '复查对象编号': text(target, '登记编号'),
    '样点位置': samplePoint || text(target, '样点位置'),
    '巡检员': options.inspector?.trim() || '',
    '接单编号': '',
    '接单请求编号': '',
    '复查意见': '',
    '请求编号': requestId,
    '处置状态': '待接单',
    '登记编号': registrationNo,
    '负责人': options.operator?.trim() || text(pest, '负责人'),
    '生效版本': 'v1.0',
    '备注说明': options.operator ? `由 ${options.operator} 在手机发起` : '手机发起复查',
  }
  rows.push(entry)
  store[RECHECK_MODULE] = rows
  target['复查编号'] = registrationNo
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '发起复查',
    basisNo: text(pest, '结案依据编号'),
    basis: text(pest, '结案依据'),
    operator: options.operator,
    note: `复查 ${registrationNo}，对象 ${text(target, '登记编号')}，样点 ${entry['样点位置']}`,
    now: options.now,
  })
  return ok(
    `已发起复查 ${registrationNo}（对象 ${text(target, '登记编号')}），等待巡检员接单`,
    store,
    { registrationNo },
  )
}

export type AcceptRecheckOptions = {
  inspector?: string
  requestId?: string
  now?: string
}

/**
 * 复查接单。按请求编号幂等；同一发生记录出现第二个接单人时直接拒绝，
 * 保证重放或并发接单后只有一笔有效复查。
 */
export function acceptRecheck(
  source: Store,
  recheckNo: string,
  options: AcceptRecheckOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const recheck = findRecheck(store, recheckNo)
  if (!recheck) return fail(`没有找到编号为 ${recheckNo} 的复查`)
  const occurrenceNo = text(recheck, '原发生编号')
  const inspector = options.inspector?.trim()
  if (!inspector) return fail('接单需要填写巡检员')

  if (text(recheck, '接单请求编号') === options.requestId && options.requestId) {
    return ok(
      `接单请求已受理，沿用接单编号 ${text(recheck, '接单编号')}（巡检员 ${text(recheck, '巡检员')}）`,
      store,
      { registrationNo: text(recheck, '接单编号') },
    )
  }
  if (recheck.status !== '待接单') {
    return fail(
      `复查 ${recheckNo} 已由 ${text(recheck, '巡检员') || '其他巡检员'} 接单（${text(recheck, '接单编号')}），不能重复接单`,
      true,
    )
  }
  const otherAccepted = relatedRechecks(store, occurrenceNo).find((row) => {
    if (text(row, '登记编号') === recheckNo) return false
    return row.status === '已接单' || row.status === '已完成'
  })
  if (otherAccepted) {
    return fail(
      `该发生记录已有有效复查 ${text(otherAccepted, '登记编号')}（巡检员 ${text(otherAccepted, '巡检员')}），不能重复接单`,
      true,
    )
  }

  const acceptNo = nextSeq(recheckRows(store), '接单编号', 'ACC')
  recheck.status = '已接单'
  recheck.pending = false
  recheck['巡检员'] = inspector
  recheck['接单编号'] = acceptNo
  recheck['接单请求编号'] = options.requestId || `ACC-REQ-${acceptNo}`
  recheck['处置状态'] = '已接单'
  const target = findPest(store, text(recheck, '复查对象编号')) ?? findPest(store, occurrenceNo)
  if (target) target['复查编号'] = recheckNo
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '复查接单',
    basisNo: target ? text(target, '结案依据编号') : '',
    basis: target ? text(target, '结案依据') : '',
    operator: inspector,
    note: `复查 ${recheckNo} 由巡检员 ${inspector} 接单，接单编号 ${acceptNo}`,
    now: options.now,
  })
  return ok(`${recheckNo} 已由巡检员 ${inspector} 接单（${acceptNo}）`, store, {
    registrationNo: acceptNo,
  })
}

export type CompleteRecheckOptions = {
  opinion?: string
  operator?: string
  requestId?: string
  now?: string
}

/** 提交复查意见：保留结案旧依据，并把后来的意见写入办理流水。 */
export function completeRecheck(
  source: Store,
  recheckNo: string,
  options: CompleteRecheckOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const recheck = findRecheck(store, recheckNo)
  if (!recheck) return fail(`没有找到编号为 ${recheckNo} 的复查`)
  const occurrenceNo = text(recheck, '原发生编号')
  const opinion = (options.opinion ?? '').trim()
  if (recheck.status === '已完成') {
    return ok(`复查 ${recheckNo} 已完成，意见「${text(recheck, '复查意见')}」已保留`, store, {
      registrationNo: recheckNo,
    })
  }
  if (recheck.status !== '已接单') {
    return fail(`复查 ${recheckNo} 当前为「${recheck.status}」，须先接单才能提交意见`, true)
  }
  if (!opinion) return fail('提交复查意见需要填写内容')
  recheck.status = '已完成'
  recheck.pending = false
  recheck['复查意见'] = opinion
  recheck['处置状态'] = '已完成'
  const target = findPest(store, text(recheck, '复查对象编号')) ?? findPest(store, occurrenceNo)
  if (target) {
    target['复查编号'] = recheckNo
    target['复查意见'] = opinion
    if (text(target, '处置状态') === CASE_STATUS.supplement) {
      target['处置状态'] = CASE_STATUS.rechecked
    }
    if (text(target, '处置状态') === CASE_STATUS.pending && text(target, '原发生编号')) {
      target['处置状态'] = CASE_STATUS.rechecked
    }
  }
  const parent = findPest(store, occurrenceNo)
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '复查完成',
    basisNo: parent ? text(parent, '结案依据编号') : '',
    basis: parent ? text(parent, '结案依据') : '',
    opinion,
    operator: options.operator || text(recheck, '巡检员'),
    note: `复查 ${recheckNo}，对象 ${text(recheck, '复查对象编号') || occurrenceNo}`,
    now: options.now,
  })
  return ok(`复查 ${recheckNo} 已完成，复查意见已留存`, store, { registrationNo: recheckNo })
}

export type ExecutionOptions = { operator?: string; now?: string }

/** 植保措施登记执行：只有执行后才进入回访环节。 */
export function registerExecution(
  source: Store,
  treatmentNo: string,
  options: ExecutionOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const treatment = findTreatment(store, treatmentNo)
  if (!treatment) return fail(`没有找到登记编号为 ${treatmentNo} 的植保措施`)
  if (text(treatment, '执行状态') === '已执行') {
    return ok(`${treatmentNo} 已登记执行，未重复登记`, store, { registrationNo: treatmentNo })
  }
  treatment['执行状态'] = '已执行'
  treatment.pending = true
  const occurrenceNo = text(treatment, '关联发生编号')
  const pest = occurrenceNo ? findPest(store, occurrenceNo) : undefined
  if (pest) {
    const listed = text(pest, '已执行措施')
      .split(/[、,，]/)
      .filter(Boolean)
    if (!listed.includes(treatmentNo)) listed.push(treatmentNo)
    pest['已执行措施'] = listed.join('、')
    pest['处置状态'] = CASE_STATUS.pending
    pest['回访结果'] = '未回访'
    appendLog(store, {
      caseNo: occurrenceNo,
      event: '措施执行',
      basisNo: '',
      basis: '',
      operator: options.operator,
      note: `措施 ${treatmentNo} 已执行，保持待复查`,
      now: options.now,
    })
  }
  return ok(`${treatmentNo} 已登记执行，等待回访；发生记录保持待复查`, store, {
    registrationNo: treatmentNo,
  })
}

export type FollowUpOptions = { operator?: string; now?: string; feedbackNo?: string }

/** 登记回访结果。未回访或回访不合格的执行记录都不会被当作疗效正常。 */
export function recordFollowUp(
  source: Store,
  treatmentNo: string,
  result: string,
  options: FollowUpOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const treatment = findTreatment(store, treatmentNo)
  if (!treatment) return fail(`没有找到登记编号为 ${treatmentNo} 的植保措施`)
  if (!VALID_FOLLOW_UP.includes(result)) return fail('回访结果需为：合格、不合格')
  if (text(treatment, '执行状态') !== '已执行') {
    return fail(`${treatmentNo} 尚未执行，不能登记回访结果`)
  }
  if (text(treatment, '回访结果') === result && text(treatment, '回访登记编号')) {
    return ok(`${treatmentNo} 已登记回访${result}，未重复登记`, store, {
      registrationNo: treatmentNo,
    })
  }
  const feedbackNo =
    options.feedbackNo || nextSeq(treatmentRows(store), '回访登记编号', 'FDBK')
  treatment['回访结果'] = result
  treatment['回访登记编号'] = feedbackNo
  treatment.pending = false

  const occurrenceNo = text(treatment, '关联发生编号')
  const pest = occurrenceNo ? findPest(store, occurrenceNo) : undefined
  if (pest) {
    pest['回访结果'] = result
    pest['回访登记编号'] = feedbackNo
    pest['处置状态'] = CASE_STATUS.pending
    if (text(pest, '已执行措施')) {
      // 已有结案依据的旧记录在重开后才更新现状态，旧依据仍保留。
    }
    appendLog(store, {
      caseNo: occurrenceNo,
      event: `回访${result}`,
      basisNo: text(pest, '结案依据编号'),
      basis: text(pest, '结案依据'),
      operator: options.operator,
      note: `措施 ${treatmentNo} 回访${result}（${feedbackNo}），记录保持待复查`,
      now: options.now,
    })
  }
  return ok(
    `${treatmentNo} 回访${result}已登记（${feedbackNo}）；发生记录${result === '合格' ? '仍需办理结案' : '保持待复查'}`,
    store,
    { registrationNo: treatmentNo },
  )
}

export function invalidateRecheck(
  source: Store,
  recheckNo: string,
  options: ExecutionOptions = {},
): CaseOutcome {
  const store = normalizeStore(source)
  const recheck = findRecheck(store, recheckNo)
  if (!recheck) return fail(`没有找到编号为 ${recheckNo} 的复查`)
  if (recheck.status === '已作废') return ok(`${recheckNo} 已作废，未重复操作`, store)
  const occurrenceNo = text(recheck, '原发生编号')
  recheck.status = '已作废'
  recheck.pending = false
  recheck['处置状态'] = '已作废'
  appendLog(store, {
    caseNo: occurrenceNo,
    event: '复查作废',
    basisNo: '',
    basis: '',
    operator: options.operator,
    note: `复查 ${recheckNo} 作废`,
    now: options.now,
  })
  return ok(`${recheckNo} 已作废`, store, { registrationNo: recheckNo })
}

export type WorkflowOptions = {
  operator?: string
  requestId?: string
  opinion?: string
  receiptNo?: string
  inspector?: string
  now?: string
}

/**
 * 工作台统一入口：把病虫害/植保措施/复查记录上的办理动作分发到领域函数。
 * 返回的 store 由 local-service 统一落盘。
 */
export function applyWorkflowAction(
  store: Store,
  moduleKey: string,
  row: EntryRow,
  action: string,
  options: WorkflowOptions = {},
): CaseOutcome {
  if (moduleKey === PEST_MODULE) {
    const occurrenceNo = text(row, '登记编号')
    if (action === '发起结案') return initiateClosure(store, occurrenceNo, options)
    if (action === '登记结案回执') return recordReceipt(store, occurrenceNo, options)
    if (action === '归档') return archiveCase(store, occurrenceNo, options)
    if (action === '重开病案') return reopenCase(store, occurrenceNo, options)
    if (action === '续办补报复查') return resumeSupplement(store, occurrenceNo, options)
  }
  if (moduleKey === TREATMENT_MODULE) {
    const treatmentNo = text(row, '登记编号')
    if (action === '登记执行') return registerExecution(store, treatmentNo, options)
    if (action === '回访合格') return recordFollowUp(store, treatmentNo, '合格', options)
    if (action === '回访不合格') return recordFollowUp(store, treatmentNo, '不合格', options)
  }
  if (moduleKey === RECHECK_MODULE) {
    const recheckNo = text(row, '登记编号')
    if (action === '接单复查') {
      return acceptRecheck(store, recheckNo, {
        inspector: options.inspector || text(row, '巡检员') || text(row, '负责人') || '巡检员',
        requestId: options.requestId || text(row, '接单请求编号') || undefined,
        now: options.now,
      })
    }
    if (action === '提交复查意见') {
      return completeRecheck(store, recheckNo, {
        opinion: options.opinion,
        operator: options.operator,
        requestId: options.requestId,
        now: options.now,
      })
    }
    if (action === '作废复查') return invalidateRecheck(store, recheckNo, options)
  }
  return fail(`没有登记「${action}」这个办理动作`)
}

/** 当前行可执行的办理动作，供工作台按状态收敛按钮。 */
export function availableCaseActions(moduleKey: string, row: EntryRow): string[] {
  if (moduleKey === PEST_MODULE) {
    const state = text(row, '处置状态') || CASE_STATUS.pending
    const actions: string[] = []
    if (state === CASE_STATUS.pending || state === CASE_STATUS.supplement || state === CASE_STATUS.rechecked) {
      actions.push('发起结案')
    }
    if (state === CASE_STATUS.closed) {
      if (text(row, '结案回执') !== '已回执') actions.push('登记结案回执')
      actions.push('归档', '重开病案')
    }
    if (state === CASE_STATUS.archived) actions.push('重开病案')
    if (text(row, '补报待办') && text(row, '补报待办') !== '0') actions.push('续办补报复查')
    return actions
  }
  if (moduleKey === TREATMENT_MODULE) {
    if (text(row, '执行状态') === '待执行') return ['登记执行']
    if (text(row, '回访结果') === '未回访') return ['回访合格', '回访不合格']
    return []
  }
  if (moduleKey === RECHECK_MODULE) {
    if (row.status === '待接单') return ['接单复查', '作废复查']
    if (row.status === '已接单') return ['提交复查意见', '作废复查']
    return []
  }
  return []
}

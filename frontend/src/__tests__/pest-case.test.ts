/**
 * 病虫害病情处置办理：结案依据、补报、复查接单冲突、归档与重开。
 *
 * 场景按用户描述串起来：
 * 1. 一条措施已执行且回访合格的记录可以点结案，依据关联原发生登记编号与已执行措施；
 * 2. 结案回执未到时，同一手机的巡检入口在同一发生记录上补报相邻样点重度观察；
 * 3. 同时手机发出开始复查请求，并与结案/复查接单发生冲突；
 * 4. 重放接单后只能有一笔有效复查；
 * 5. 关闭应用再进病虫害记录，能找到补报的下一笔办理，处置人可核对「保持待复查」
 *    还是「已结案且另有补报待办」。
 */
import { describe, it, expect } from 'vitest'
import { verifyClosureBasis } from '@/services/business-rules'
import {
  CASE_LOG_MODULE,
  PEST_MODULE,
  RECHECK_MODULE,
  TREATMENT_MODULE,
  acceptRecheck,
  archiveCase,
  caseDigest,
  completeRecheck,
  initiateClosure,
  normalizeStore,
  pendingSupplements,
  recordFollowUp,
  recordReceipt,
  registerExecution,
  reopenCase,
  reportSupplement,
  requestRecheck,
  resumeSupplement,
} from '@/domain/pest-case'
import type { EntryRow } from '@/data/types'
import type { Store } from '@/domain/pest-case'

function row(values: Record<string, string | number | boolean>): EntryRow {
  return { id: 0, status: '已确认', pending: false, abnormal: false, ...values } as EntryRow
}

function freshStore(): Store {
  return normalizeStore({
    [PEST_MODULE]: [
      row({
        id: 1,
        status: '已确认',
        '发现日期': '2026-07-20',
        '病虫种类': '稻纵卷叶螟',
        '发生程度': '中度',
        '危害部位': '叶片',
        '登记编号': 'PEST-0001',
        '负责人': '张三',
      }),
    ],
    [TREATMENT_MODULE]: [
      row({
        id: 1,
        '药剂名称': '阿维菌素',
        '施药用量': '30毫升/亩',
        '施用日期': '2026-07-21',
        '安全间隔': '21天',
        '登记编号': 'TREA-0001',
        '关联发生编号': 'PEST-0001',
        '执行状态': '已执行',
        '回访结果': '合格',
        '回访登记编号': 'FDBK-0001',
      }),
    ],
    [RECHECK_MODULE]: [],
  })
}

function pest(store: Store, no: string): EntryRow {
  const found = (store[PEST_MODULE] ?? []).find((item) => item['登记编号'] === no)
  if (!found) throw new Error(`missing ${no}`)
  return found
}

function recheck(store: Store, no: string): EntryRow {
  const found = (store[RECHECK_MODULE] ?? []).find((item) => item['登记编号'] === no)
  if (!found) throw new Error(`missing ${no}`)
  return found
}

describe('verifyClosureBasis - 结案依据', () => {
  it('依据必须带原发生登记编号和已执行措施', () => {
    const missingBoth = verifyClosureBasis({ occurrenceNo: '', executed: [] })
    expect(missingBoth.ok).toBe(false)
    expect(missingBoth.reasons).toContain('缺少原发生登记编号')
    expect(missingBoth.reasons).toContain('缺少已执行措施')
  })

  it('回访合格的执行措施可以生成依据文本', () => {
    const result = verifyClosureBasis({
      occurrenceNo: 'PEST-0001',
      executed: [{ treatmentNo: 'TREA-0001', date: '2026-07-21', followUp: '合格' }],
    })
    expect(result.ok).toBe(true)
    expect(result.basisText).toContain('原发生登记编号=PEST-0001')
    expect(result.basisText).toContain('已执行措施=TREA-0001')
  })

  it('未回访保持待复查，不能当作疗效正常', () => {
    const result = verifyClosureBasis({
      occurrenceNo: 'PEST-0001',
      executed: [{ treatmentNo: 'TREA-0001', date: '2026-07-21', followUp: '未回访' }],
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.join('')).toContain('保持待复查')
  })

  it('回访不合格同样不能结案', () => {
    const result = verifyClosureBasis({
      occurrenceNo: 'PEST-0001',
      executed: [{ treatmentNo: 'TREA-0001', date: '2026-07-21', followUp: '不合格' }],
    })
    expect(result.ok).toBe(false)
    expect(result.reasons.join('')).toContain('不能按疗效正常结案')
  })
})

describe('initiateClosure - 结案状态流转', () => {
  it('措施已执行且回访合格时可按依据结案，依据关联登记编号与措施', () => {
    const result = initiateClosure(freshStore(), 'PEST-0001', { now: '2026-12-03T01:00:00Z' })
    expect(result.ok).toBe(true)
    const store = result.store!
    const closed = pest(store, 'PEST-0001')
    expect(closed['处置状态']).toBe('已结案')
    expect(closed['结案依据']).toContain('原发生登记编号=PEST-0001')
    expect(closed['结案依据']).toContain('已执行措施=TREA-0001')
    expect(closed['结案回执']).toBe('待回执')
    expect(String(closed['结案依据编号'])).toMatch(/^CLOSE-/)
    expect(result.basisNo).toBe(closed['结案依据编号'])
  })

  it('无回访结果的执行记录保持待复查，不能跳级归档', () => {
    const store = freshStore()
    ;(store[TREATMENT_MODULE]?.[0] as EntryRow)['回访结果'] = '未回访'
    ;(store[TREATMENT_MODULE]?.[0] as EntryRow)['回访登记编号'] = ''
    const closure = initiateClosure(store, 'PEST-0001')
    expect(closure.ok).toBe(false)
    expect(closure.message).toContain('待复查')
    expect(pest(store, 'PEST-0001')['处置状态']).toBe('待复查')

    const archive = archiveCase(store, 'PEST-0001')
    expect(archive.ok).toBe(false)
    expect(archive.message).toContain('须先结案')
  })

  it('未执行或无已执行措施时不能结案', () => {
    const store = freshStore()
    ;(store[TREATMENT_MODULE]?.[0] as EntryRow)['执行状态'] = '待执行'
    const result = initiateClosure(store, 'PEST-0001')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('保持待复查')
  })

  it('重复发起结案沿用原依据，不重复生成', () => {
    const first = initiateClosure(freshStore(), 'PEST-0001')
    const second = initiateClosure(first.store!, 'PEST-0001')
    expect(second.ok).toBe(true)
    expect(second.basisNo).toBe(first.basisNo)
    expect(second.message).toContain('未重复')
  })

  it('回执到达后才能归档', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const early = archiveCase(closed.store!, 'PEST-0001')
    expect(early.ok).toBe(false)
    expect(early.message).toContain('回执未到')

    const receipt = recordReceipt(closed.store!, 'PEST-0001', { now: '2026-12-03T01:10:00Z' })
    const archived = archiveCase(receipt.store!, 'PEST-0001')
    expect(archived.ok).toBe(true)
    expect(pest(archived.store!, 'PEST-0001')['处置状态']).toBe('已归档')
  })
})

describe('补报 + 复查 + 结案冲突', () => {
  it('结案回执未到时补报相邻重度样点，形成独立补报待办', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001', { now: '2026-12-03T01:00:00Z' })
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
      operator: '王五',
      requestId: 'REQ-SUP-1',
      now: '2026-12-03T01:03:00Z',
    })
    expect(report.ok).toBe(true)
    expect(report.registrationNo).toBe('PEST-0001-C1')
    const store = report.store!
    const child = pest(store, 'PEST-0001-C1')
    expect(child['发生程度']).toBe('重度')
    expect(child['样点位置']).toBe('北侧相邻样点')
    expect(child['原发生编号']).toBe('PEST-0001')
    expect(child['处置状态']).toBe('补报复查')
    expect(pest(store, 'PEST-0001')['结案回执']).toBe('待回执')
    expect(pest(store, 'PEST-0001')['补报待办']).toContain('PEST-0001-C1')
    expect(pendingSupplements(store, 'PEST-0001')).toHaveLength(1)
  })

  it('补报请求重放只生成一笔补报', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const first = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
      requestId: 'REQ-SUP-1',
    })
    const replay = reportSupplement(first.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
      requestId: 'REQ-SUP-1',
    })
    expect(replay.registrationNo).toBe(first.registrationNo)
    expect(replay.message).toContain('沿用')
  })

  it('补报未处理时已结案记录不能跳级归档', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    const receipt = recordReceipt(report.store!, 'PEST-0001')
    const archive = archiveCase(receipt.store!, 'PEST-0001')
    expect(archive.ok).toBe(false)
    expect(archive.message).toContain('补报待办')
    expect(pest(archive.store ?? receipt.store!, 'PEST-0001')['处置状态']).toBe('已结案')
  })

  it('手机发起复查时若已有有效复查则复用，不派发第二笔', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const first = requestRecheck(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      inspector: '李四',
      requestId: 'REQ-CHK-1',
    })
    const second = requestRecheck(first.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      inspector: '王五',
      requestId: 'REQ-CHK-2',
    })
    expect(second.ok).toBe(true)
    expect(second.registrationNo).toBe(first.registrationNo)
    expect(second.message).toContain('未重复发起')
  })

  it('同一发生记录第二个巡检员接单被拒绝，重放后只有一笔有效复查', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const requested = requestRecheck(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      requestId: 'REQ-CHK-1',
    })
    const recheckNo = requested.registrationNo!

    const first = acceptRecheck(requested.store!, recheckNo, {
      inspector: '李四',
      requestId: 'ACC-REQ-1',
    })
    expect(first.ok).toBe(true)
    expect(recheck(first.store!, recheckNo).status).toBe('已接单')

    const replaySame = acceptRecheck(first.store!, recheckNo, {
      inspector: '李四',
      requestId: 'ACC-REQ-1',
    })
    expect(replaySame.ok).toBe(true)
    expect(replaySame.registrationNo).toBe(first.registrationNo)

    const otherInspector = acceptRecheck(first.store!, recheckNo, {
      inspector: '王五',
      requestId: 'ACC-REQ-2',
    })
    expect(otherInspector.ok).toBe(false)
    expect(otherInspector.conflict).toBe(true)
    expect(otherInspector.message).toContain('不能重复接单')
  })

  it('结案与复查接单冲突时不覆盖已接单的复查', () => {
    const closed = initiateClosure(freshStore(), 'PEST-0001')
    const requested = requestRecheck(closed.store!, 'PEST-0001', { inspector: '李四' })
    const accepted = acceptRecheck(requested.store!, requested.registrationNo!, {
      inspector: '李四',
      requestId: 'ACC-REQ-1',
    })
    expect(accepted.ok).toBe(true)

    // 结案动作再次到来：沿用已结案，不改变复查接单结果
    const closureAgain = initiateClosure(accepted.store!, 'PEST-0001')
    expect(closureAgain.ok).toBe(true)
    expect(pest(closureAgain.store!, 'PEST-0001')['结案依据编号']).toBe(closed.basisNo)
    expect(recheck(closureAgain.store!, requested.registrationNo!).status).toBe('已接单')
  })
})

describe('重开与可核对', () => {
  const store = function () {
    return freshStore()
  }

  it('已结案且另有补报待办时处置人可核对当前摘要', () => {
    const closed = initiateClosure(store(), 'PEST-0001')
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    const digest = caseDigest(report.store!, 'PEST-0001')
    expect(digest.caseStatus).toBe('已结案')
    expect(digest.summary).toBe('已结案且另有补报待办')
    expect(digest.pendingSupplements).toEqual(['PEST-0001-C1'])
  })

  it('保持待复查的记录摘要可核对', () => {
    const digest = caseDigest(store(), 'PEST-0001')
    expect(digest.caseStatus).toBe('待复查')
    expect(digest.summary).toBe('保持待复查')
  })

  it('重开只把当前记录回到待复查，补报仍是独立待办', () => {
    const closed = initiateClosure(store(), 'PEST-0001')
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    const reopened = reopenCase(report.store!, 'PEST-0001')
    expect(reopened.ok).toBe(true)
    const reopenedStore = reopened.store!
    expect(pest(reopenedStore, 'PEST-0001')['处置状态']).toBe('待复查')
    // 旧依据保留
    expect(pest(reopenedStore, 'PEST-0001')['结案依据']).toContain('原发生登记编号=PEST-0001')
    const digest = caseDigest(reopenedStore, 'PEST-0001')
    expect(digest.pendingSupplements).toEqual(['PEST-0001-C1'])
    expect(digest.caseStatus).toBe('待复查')
  })

  it('可单独定位一笔补报继续办理', () => {
    const closed = initiateClosure(store(), 'PEST-0001')
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    const resumed = resumeSupplement(report.store!, 'PEST-0001')
    expect(resumed.ok).toBe(true)
    expect(resumed.registrationNo).toBe('PEST-0001-C1')
    expect(resumed.message).toContain('独立记录续办')
  })

  it('结案旧依据与后来的复查意见都留在流水里可核对', () => {
    const closed = initiateClosure(store(), 'PEST-0001', { now: '2026-12-03T01:00:00Z' })
    const report = reportSupplement(closed.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
      now: '2026-12-03T01:03:00Z',
    })
    const requested = requestRecheck(report.store!, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      now: '2026-12-03T01:05:00Z',
    })
    const accepted = acceptRecheck(requested.store!, requested.registrationNo!, {
      inspector: '李四',
      requestId: 'ACC-REQ-1',
      now: '2026-12-03T01:06:00Z',
    })
    const completed = completeRecheck(accepted.store!, requested.registrationNo!, {
      opinion: '补报样点已压低虫口，建议继续观察',
      now: '2026-12-03T01:09:00Z',
    })
    const log = completed.store![CASE_LOG_MODULE] ?? []
    const closureEvent = log.find((item) => item['事件类型'] === '发起结案')
    const opinionEvent = log.find((item) => item['事件类型'] === '复查完成')
    expect(closureEvent?.['结案依据']).toContain('原发生登记编号=PEST-0001')
    expect(opinionEvent?.['复查意见']).toContain('建议继续观察')
    expect(pest(completed.store!, 'PEST-0001')['结案依据']).toBe(closureEvent?.['结案依据'])
    expect(caseDigest(completed.store!, 'PEST-0001').latestRecheckOpinion).toContain('建议继续观察')
  })
})

describe('植保措施回访', () => {
  it('登记执行后保持待复查，回访合格后才允许结案', () => {
    const store = normalizeStore({
      [PEST_MODULE]: [
        row({
          '登记编号': 'PEST-0002',
          '病虫种类': '稻飞虱',
          '发生程度': '重度',
          '发现日期': '2026-08-05',
        }),
      ],
      [TREATMENT_MODULE]: [
        row({
          '登记编号': 'TREA-0002',
          '关联发生编号': 'PEST-0002',
          '执行状态': '待执行',
          '回访结果': '未回访',
        }),
      ],
    })
    const executed = registerExecution(store, 'TREA-0002')
    expect(executed.ok).toBe(true)
    expect(pest(executed.store!, 'PEST-0002')['处置状态']).toBe('待复查')
    expect(initiateClosure(executed.store!, 'PEST-0002').ok).toBe(false)

    const failFollowUp = recordFollowUp(executed.store!, 'TREA-0002', '不合格')
    expect(failFollowUp.ok).toBe(true)
    expect(initiateClosure(failFollowUp.store!, 'PEST-0002').message).toContain('不能按疗效正常结案')

    const passFollowUp = recordFollowUp(executed.store!, 'TREA-0002', '合格')
    expect(passFollowUp.store![PEST_MODULE]?.[0]['处置状态']).toBe('待复查')
    expect(initiateClosure(passFollowUp.store!, 'PEST-0002').ok).toBe(true)
  })
})

/**
 * 手机巡检入口的病情办理（public/desk/case.js）与桌面领域逻辑共用同一份
 * localStorage 数据。这里用内存 localStorage 复现用户场景：
 * 结案回执未到 → 补报重度样点 → 手机点开始复查 → 关闭应用重进 → 重放接单。
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest'

type AnyRow = Record<string, any>

let api: {
  loadStore: () => Record<string, AnyRow[]>
  saveStore: (store: Record<string, AnyRow[]>) => void
  caseDigest: (store: Record<string, AnyRow[]>, no: string) => { summary: string; caseStatus: string; pendingSupplements: string[] }
  reportSupplement: (store: Record<string, AnyRow[]>, no: string, obs: Record<string, string>) => { ok: boolean; message: string; registrationNo?: string }
  requestRecheck: (store: Record<string, AnyRow[]>, no: string, options?: Record<string, string>) => { ok: boolean; message: string; registrationNo?: string }
  acceptRecheck: (store: Record<string, AnyRow[]>, no: string, options?: Record<string, string>) => { ok: boolean; conflict?: boolean; message: string; registrationNo?: string }
  nextSupplement: (store: Record<string, AnyRow[]>, no: string) => AnyRow | null
}

beforeAll(async () => {
  const casePath = resolve(__dirname, '../../public/desk/case.js')
  api = (await import(pathToFileURL(casePath).href)) as unknown as typeof api
})

const rows = {
  pest: [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      '发现日期': '2026-07-20',
      '病虫种类': '稻纵卷叶螟',
      '发生程度': '中度',
      '危害部位': '叶片',
      '登记编号': 'PEST-0001',
      '处置状态': '已结案',
      '结案依据': '原发生登记编号=PEST-0001；已执行措施=TREA-0001；回访=FDBK-0001（回访合格）',
      '结案依据编号': 'CLOSE-0001',
      '结案回执': '待回执',
      '补报待办': '0',
    },
  ],
  treatment: [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      '登记编号': 'TREA-0001',
      '关联发生编号': 'PEST-0001',
      '执行状态': '已执行',
      '回访结果': '合格',
      '回访登记编号': 'FDBK-0001',
    },
  ],
  recheck: [],
  pest_case_log: [],
}

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  api.saveStore(JSON.parse(JSON.stringify(rows)))
})

describe('手机端补报与摘要', () => {
  it('结案回执未到时补报重度相邻样点，摘要显示已结案且另有补报待办', () => {
    const store = api.loadStore()
    const result = api.reportSupplement(store, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    expect(result.ok).toBe(true)
    expect(result.registrationNo).toBe('PEST-0001-C1')
    api.saveStore(store)

    const reopened = api.loadStore()
    const digest = api.caseDigest(reopened, 'PEST-0001')
    expect(digest.caseStatus).toBe('已结案')
    expect(digest.summary).toBe('已结案且另有补报待办')
    expect(digest.pendingSupplements).toEqual(['PEST-0001-C1'])
  })

  it('未回访的记录摘要保持待复查', () => {
    const store = JSON.parse(JSON.stringify(rows))
    store.pest[0]['处置状态'] = '待复查'
    store.pest[0]['结案依据'] = ''
    store.pest[0]['结案回执'] = '未发起'
    store.treatment[0]['回访结果'] = '未回访'
    api.saveStore(store)
    expect(api.caseDigest(api.loadStore(), 'PEST-0001').summary).toBe('保持待复查')
  })
})

describe('手机关闭重进与复查接单', () => {
  it('关闭再进后能定位补报的下一笔办理', () => {
    const store = api.loadStore()
    api.reportSupplement(store, 'PEST-0001', { samplePoint: '北侧相邻样点', severity: '重度' })
    api.saveStore(store)
    const next = api.nextSupplement(api.loadStore(), 'PEST-0001')
    expect(next?.['登记编号']).toBe('PEST-0001-C1')
    expect(next?.['样点位置']).toBe('北侧相邻样点')
  })

  it('手机点开始复查后重放接单只产生一笔有效复查', () => {
    const store = api.loadStore()
    api.reportSupplement(store, 'PEST-0001', { samplePoint: '北侧相邻样点', severity: '重度' })
    const started = api.requestRecheck(store, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      inspector: '李四',
      requestId: 'REQ-CHK-1',
    })
    expect(started.ok).toBe(true)
    expect(started.registrationNo).toBe('RCK-0001')
    api.saveStore(store)

    const reopened = api.loadStore()
    const first = api.acceptRecheck(reopened, 'RCK-0001', {
      inspector: '李四',
      requestId: 'REQ-ACC-1',
    })
    expect(first.ok).toBe(true)
    api.saveStore(reopened)

    const replayStore = api.loadStore()
    const replay = api.acceptRecheck(replayStore, 'RCK-0001', {
      inspector: '李四',
      requestId: 'REQ-ACC-1',
    })
    expect(replay.ok).toBe(true)
    expect(replay.registrationNo).toBe(first.registrationNo)

    const otherStore = api.loadStore()
    const other = api.acceptRecheck(otherStore, 'RCK-0001', {
      inspector: '王五',
      requestId: 'REQ-ACC-2',
    })
    expect(other.ok).toBe(false)
    expect(other.conflict).toBe(true)

    const saved = api.loadStore()
    const active = saved.recheck.filter((row) => row.status === '已接单' || row.status === '已完成')
    expect(active).toHaveLength(1)
    expect(active[0]['接单编号']).toBe(first.registrationNo)
  })

  it('同一发生记录再次点开始复查不派发第二笔', () => {
    const store = api.loadStore()
    const first = api.requestRecheck(store, 'PEST-0001', { inspector: '李四' })
    const second = api.requestRecheck(store, 'PEST-0001', { inspector: '王五' })
    expect(second.registrationNo).toBe(first.registrationNo)
    expect(second.message).toContain('未重复发起')
  })

  it('结案与复查接单冲突时已有接单结果不被覆盖', () => {
    const store = api.loadStore()
    const started = api.requestRecheck(store, 'PEST-0001', { inspector: '李四' })
    const accepted = api.acceptRecheck(store, started.registrationNo!, {
      inspector: '李四',
      requestId: 'REQ-ACC-1',
    })
    expect(accepted.ok).toBe(true)
    // 补报和复查可在结案后继续办理，已接单复查保持唯一有效
    const report = api.reportSupplement(store, 'PEST-0001', {
      samplePoint: '北侧相邻样点',
      severity: '重度',
    })
    expect(report.ok).toBe(true)
    const digest = api.caseDigest(store, 'PEST-0001')
    expect(digest.caseStatus).toBe('已结案')
    expect(digest.summary).toBe('已结案且另有补报待办')
    const active = store.recheck.filter((row) => row.status === '已接单')
    expect(active).toHaveLength(1)
  })
})

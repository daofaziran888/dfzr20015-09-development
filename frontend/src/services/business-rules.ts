/**
 * 跨模块业务规则
 * 
 * 核心工作流：地块 → 播种 → 巡检 → 病虫害/施肥/灌溉 → 生长监测 → 收割测产 → 报告
 */

// 病虫害发生程度分级
export type PestSeverity = '轻度' | '中度' | '重度'

// 发生程度 → 推荐处理
const SEVERITY_TREATMENT_MAP: Record<PestSeverity, string[]> = {
  '轻度': ['物理防治', '生物防治'],
  '中度': ['低毒化学药剂', '生物农药'],
  '重度': ['高效化学药剂', '应急处理', '隔离处理'],
}

/**
 * 根据病虫害发生程度推荐植保措施
 * 病虫害模块 (pest) -> 植保措施模块 (treatment)
 */
export function recommendTreatment(severity: PestSeverity): string[] {
  return SEVERITY_TREATMENT_MAP[severity] ?? []
}

/**
 * 威胁等级评估：结合病虫种类和发生程度
 */
export function threatLevel(pestType: string, severity: PestSeverity): '低' | '中' | '高' | '紧急' {
  const highRiskTypes = ['稻飞虱', '螟虫', '稻瘟病', '锈病', '白粉病', '根腐病']
  const isHighRisk = highRiskTypes.some((t) => pestType.includes(t))
  if (severity === '重度') return isHighRisk ? '紧急' : '高'
  if (severity === '中度') return isHighRisk ? '高' : '中'
  return '低'
}

/**
 * 收割测产：实际亩产与理论亩产比较
 * 收割测产模块 (harvest) 核心业务规则
 */
export interface HarvestYieldResult {
  actualYield: number
  theoreticalYield: number
  ratio: number
  status: '欠产' | '持平' | '超产'
  deltaPercent: number
  recommendation: string
}

export function evaluateYield(actualYield: number, theoreticalYield: number): HarvestYieldResult {
  const ratio = theoreticalYield > 0 ? actualYield / theoreticalYield : 0
  const deltaPercent = Math.round((ratio - 1) * 100)
  let status: '欠产' | '持平' | '超产'
  let recommendation: string

  if (ratio < 0.85) {
    status = '欠产'
    recommendation = '建议复盘本季种植方案，检查病虫害、施肥、灌溉环节异常记录'
  } else if (ratio > 1.1) {
    status = '超产'
    recommendation = '建议总结经验，提炼高产要素并记录到地块档案'
  } else {
    status = '持平'
    recommendation = '本季产量达标，保持现有种植管理方案'
  }

  return { actualYield, theoreticalYield, ratio, status, deltaPercent, recommendation }
}

/**
 * 土壤检测预警
 */
export interface SoilAlert {
  level: string
  phWarning: string | null
  organicWarning: string | null
  recommendations: string[]
}

export function evaluateSoil(ph: number, organic: number): SoilAlert {
  const recommendations: string[] = []
  let phWarning: string | null = null
  let organicWarning: string | null = null
  let level: string = '正常'

  if (ph < 5.5) {
    phWarning = `pH值 ${ph} 偏酸，建议施用石灰调节`
    level = '预警'
    recommendations.push('施用石灰或钙镁磷肥调节土壤酸度')
  } else if (ph > 8.0) {
    phWarning = `pH值 ${ph} 偏碱，建议增施有机肥或硫磺粉`
    level = '预警'
    recommendations.push('增施有机肥或硫磺粉降低土壤碱度')
  } else if (ph < 6.0 || ph > 7.5) {
    phWarning = `pH值 ${ph} 略微偏离最佳范围`
    level = level === '预警' ? '预警' : '关注'
  }

  if (organic < 1.0) {
    organicWarning = `有机质 ${organic}% 偏低，建议增施有机肥`
    level = '预警'
    recommendations.push('增施农家肥或绿肥提高土壤有机质')
  } else if (organic < 2.0) {
    organicWarning = `有机质 ${organic}% 略低`
    level = level === '预警' ? '预警' : '关注'
  }

  return { level, phWarning, organicWarning, recommendations }
}

/**
 * 生长监测阶段评估
 */
export type GrowthStage = '苗期' | '分蘖期' | '拔节期' | '抽穗期' | '灌浆期' | '成熟期'

export const GROWTH_STAGES: GrowthStage[] = ['苗期', '分蘖期', '拔节期', '抽穗期', '灌浆期', '成熟期']

export function growthStageIndex(stage: string): number {
  return GROWTH_STAGES.indexOf(stage as GrowthStage)
}

/**
 * 根据株高和生长阶段评估长势
 */
export function evaluateGrowthVigor(
  plantHeight: number,
  leafCount: number,
  stage: GrowthStage,
): { score: '优' | '良' | '一般' | '差'; message: string } {
  const heightExpectations: Record<GrowthStage, [number, number]> = {
    '苗期': [0, 15],
    '分蘖期': [15, 35],
    '拔节期': [35, 80],
    '抽穗期': [80, 110],
    '灌浆期': [90, 120],
    '成熟期': [90, 125],
  }

  const [min, max] = heightExpectations[stage] ?? [0, 999]
  const heightRatio = max > 0 ? plantHeight / max : 1
  const leafExpectation = growthStageIndex(stage) >= 2 ? 8 : 4

  if (heightRatio >= 0.9 && leafCount >= leafExpectation + 2) {
    return { score: '优', message: '长势良好，各项指标超过预期' }
  } else if (heightRatio >= 0.75 && leafCount >= leafExpectation) {
    return { score: '良', message: '长势正常，持续观察即可' }
  } else if (heightRatio >= 0.5) {
    return { score: '一般', message: '建议关注水肥管理，适时追肥' }
  }
  return { score: '差', message: '长势异常，建议立即排查灌溉和施肥情况' }
}

/**
 * 安全间隔检查（施药后距离收割的天数）
 */
export function checkSafetyInterval(treatmentDate: string, harvestDate: string, days: number): boolean {
  const tDate = new Date(treatmentDate)
  const hDate = new Date(harvestDate)
  const diff = (hDate.getTime() - tDate.getTime()) / (1000 * 60 * 60 * 24)
  return diff >= days
}

/**
 * 病情结案依据：必须能追溯到原发生登记编号与已执行措施。
 * 传入的每条执行记录都需要有合格回访，否则返回不通过的原因。
 */
export function verifyClosureBasis(input: {
  occurrenceNo: string
  executed: { treatmentNo: string; date?: string; followUp?: string }[]
}): { ok: boolean; reasons: string[]; basisText: string } {
  const reasons: string[] = []
  const occurrenceNo = (input.occurrenceNo ?? '').trim()
  if (!occurrenceNo) reasons.push('缺少原发生登记编号')

  const valid = input.executed.filter((item) => (item.treatmentNo ?? '').trim())
  if (!valid.length) reasons.push('缺少已执行措施')

  for (const item of valid) {
    if (!item.date?.trim()) reasons.push(`措施 ${item.treatmentNo} 缺少施用日期`)
    if (item.followUp === '未回访' || item.followUp === undefined || item.followUp === '') {
      reasons.push(`措施 ${item.treatmentNo} 尚无回访结果，保持待复查`)
    } else if (item.followUp === '不合格') {
      reasons.push(`措施 ${item.treatmentNo} 回访不合格，不能按疗效正常结案`)
    } else if (item.followUp !== '合格') {
      reasons.push(`措施 ${item.treatmentNo} 回访结果「${item.followUp}」无效，保持待复查`)
    }
  }

  const basisText = reasons.length
    ? ''
    : `原发生登记编号=${occurrenceNo}；已执行措施=${valid.map((item) => item.treatmentNo).join('、')}（回访合格）`
  return { ok: reasons.length === 0, reasons, basisText }
}
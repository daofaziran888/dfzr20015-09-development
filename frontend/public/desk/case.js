// 手机巡检入口的病情办理核心：与 src/domain/pest-case.ts 共用同一份
// localStorage 数据（field-patrol:entries），保证手机补报/发起复查与
// 工作台结案/接单看到的是同一笔记录。
// 这里保持无依赖，便于离线加载与单元测试。

export const STORAGE_KEY = "field-patrol:entries";
export const PEST = "pest";
export const TREATMENT = "treatment";
export const RECHECK = "recheck";
export const CASE_LOG = "pest_case_log";

export const PENDING = "待复查";
export const CLOSED = "已结案";
export const SUPPLEMENT = "补报复查";
export const ARCHIVED = "已归档";
export const RECHECKED = "已复查";

const clone = (value) => JSON.parse(JSON.stringify(value));
const text = (row, field) => String((row && row[field]) ?? "").trim();

function nextId(rows) {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1;
}

function nextSeq(rows, field, prefix, width = 4) {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const row of rows) {
    const matched = text(row, field).match(pattern);
    if (matched) max = Math.max(max, Number(matched[1]));
  }
  return `${prefix}-${String(max + 1).padStart(width, "0")}`;
}

function readRaw() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeRaw(store) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

function normalize(store) {
  const next = clone(store);
  next[PEST] = (next[PEST] || []).map((row) => ({
    ...row,
    "处置状态": text(row, "处置状态") || PENDING,
    "已执行措施": text(row, "已执行措施"),
    "回访结果": text(row, "回访结果") || "未回访",
    "结案依据": text(row, "结案依据"),
    "结案依据编号": text(row, "结案依据编号"),
    "结案回执": text(row, "结案回执") || "未发起",
    "补报待办": text(row, "补报待办") || "0",
    "原发生编号": text(row, "原发生编号"),
    "样点位置": text(row, "样点位置"),
    "复查编号": text(row, "复查编号"),
  }));
  next[TREATMENT] = (next[TREATMENT] || []).map((row) => ({
    ...row,
    "关联发生编号": text(row, "关联发生编号"),
    "执行状态": text(row, "执行状态") || "待执行",
    "回访结果": text(row, "回访结果") || "未回访",
  }));
  next[RECHECK] = next[RECHECK] || [];
  next[CASE_LOG] = next[CASE_LOG] || [];
  return next;
}

export function loadStore() {
  return normalize(readRaw());
}

export function saveStore(store) {
  writeRaw(store);
}

export function findPest(store, occurrenceNo) {
  return (store[PEST] || []).find((row) => text(row, "登记编号") === occurrenceNo);
}

export function pendingSupplements(store, occurrenceNo) {
  return (store[PEST] || []).filter((row) => {
    if (text(row, "原发生编号") !== occurrenceNo) return false;
    const state = text(row, "处置状态");
    return state === SUPPLEMENT || state === PENDING;
  });
}

export function relatedRechecks(store, occurrenceNo) {
  return (store[RECHECK] || []).filter((row) => {
    if (row.status === "已作废") return false;
    const target = text(row, "复查对象编号");
    return (
      text(row, "原发生编号") === occurrenceNo ||
      target === occurrenceNo ||
      target.startsWith(`${occurrenceNo}-`)
    );
  });
}

export function activeRechecks(store, occurrenceNo) {
  return relatedRechecks(store, occurrenceNo).filter(
    (row) => row.status === "待接单" || row.status === "已接单",
  );
}

function appendLog(store, input) {
  const rows = store[CASE_LOG] || [];
  rows.push({
    id: nextId(rows),
    status: "已记录",
    pending: false,
    abnormal: false,
    "案件编号": input.caseNo,
    "事件类型": input.event,
    "依据编号": input.basisNo || "",
    "结案依据": input.basis || "",
    "复查意见": input.opinion || "",
    "操作人": input.operator || "",
    "操作时间": input.now || new Date().toISOString(),
    "备注说明": input.note || "",
    "登记编号": nextSeq(rows, "登记编号", "LOG"),
    "负责人": input.operator || "",
    "生效版本": "v1.0",
  });
  store[CASE_LOG] = rows;
}

/** 手机端摘要：保持待复查 / 已结案且另有补报待办。 */
export function caseDigest(store, occurrenceNo) {
  const pest = findPest(store, occurrenceNo);
  if (!pest) {
    return { occurrenceNo, caseStatus: "未登记", summary: "未找到该发生记录", pendingSupplements: [], basisNo: "" };
  }
  const state = text(pest, "处置状态");
  const supplements = pendingSupplements(store, occurrenceNo).map((row) => text(row, "登记编号"));
  const active = activeRechecks(store, occurrenceNo);
  const summary =
    state === PENDING
      ? "保持待复查"
      : state === CLOSED && (supplements.length || active.length)
        ? "已结案且另有补报待办"
        : state === CLOSED
          ? "已结案，无待办"
          : state === ARCHIVED
            ? "已归档"
            : state === SUPPLEMENT
              ? "补报待办，保持复查"
              : state === RECHECKED
                ? "补报已复查"
                : `当前${state}`;
  return {
    occurrenceNo,
    caseStatus: state,
    summary,
    pendingSupplements: supplements,
    activeRecheck: active.length ? text(active[0], "登记编号") : null,
    basisNo: text(pest, "结案依据编号"),
    basis: text(pest, "结案依据"),
    receipt: text(pest, "结案回执"),
  };
}

/** 巡检入口在同一发生记录下补报相邻样点。 */
export function reportSupplement(store, occurrenceNo, observation) {
  const parent = findPest(store, occurrenceNo);
  if (!parent) return { ok: false, message: `没有找到登记编号为 ${occurrenceNo} 的病虫害记录` };
  if (text(parent, "处置状态") === ARCHIVED)
    return { ok: false, message: `${occurrenceNo} 已归档，请先重开病案再补报` };
  const samplePoint = String(observation.samplePoint || "").trim();
  if (!samplePoint) return { ok: false, message: "补报需要填写样点位置" };
  const severity = observation.severity || text(parent, "发生程度");
  if (!["轻度", "中度", "重度"].includes(severity))
    return { ok: false, message: "补报发生程度需为：轻度、中度、重度" };
  if (observation.requestId) {
    const existing = (store[PEST] || []).find((row) => text(row, "请求编号") === observation.requestId);
    if (existing) {
      return { ok: true, registrationNo: text(existing, "登记编号"), message: `补报请求已受理，沿用 ${text(existing, "登记编号")}` };
    }
  }
  const rows = store[PEST] || [];
  const children = rows.filter((row) => text(row, "原发生编号") === occurrenceNo);
  let candidate = `${occurrenceNo}-C${children.length + 1}`;
  let bump = children.length + 1;
  while (rows.some((row) => text(row, "登记编号") === candidate)) {
    bump += 1;
    candidate = `${occurrenceNo}-C${bump}`;
  }
  const now = observation.now || new Date().toISOString();
  const entry = {
    id: nextId(rows),
    status: "待确认",
    pending: true,
    abnormal: severity === "重度",
    "发现日期": observation.date || now.slice(0, 10),
    "病虫种类": observation.pestType || text(parent, "病虫种类"),
    "发生程度": severity,
    "危害部位": observation.damagePart || text(parent, "危害部位"),
    "原发生编号": occurrenceNo,
    "样点位置": samplePoint,
    "登记编号": candidate,
    "处置状态": SUPPLEMENT,
    "已执行措施": "",
    "回访结果": "未回访",
    "结案依据": "",
    "结案依据编号": "",
    "结案回执": "未发起",
    "补报待办": "0",
    "复查编号": "",
    "复查意见": "",
    "请求编号": observation.requestId || "",
    "负责人": observation.operator || text(parent, "负责人"),
    "生效版本": "v1.0",
    "备注说明": `补报相邻样点 ${samplePoint}，原发生 ${occurrenceNo}`,
  };
  rows.push(entry);
  store[PEST] = rows;
  const listed = text(parent, "补报待办");
  const pending = listed === "0" ? [] : listed.split(/[、,，]/).filter(Boolean);
  if (!pending.includes(candidate)) pending.push(candidate);
  parent["补报待办"] = pending.join("、");
  appendLog(store, {
    caseNo: occurrenceNo,
    event: "补报相邻样点",
    basisNo: text(parent, "结案依据编号"),
    basis: text(parent, "结案依据"),
    operator: observation.operator,
    note: `补报 ${candidate}，样点 ${samplePoint}，发生程度 ${severity}`,
    now,
  });
  return {
    ok: true,
    registrationNo: candidate,
    message: `已在 ${occurrenceNo} 下补报 ${candidate}（${samplePoint}，${severity}），形成独立补报待办`,
  };
}

/** 手机点「开始复查」：同一发生记录已有未完成复查时复用。 */
export function requestRecheck(store, occurrenceNo, options = {}) {
  const pest = findPest(store, occurrenceNo);
  if (!pest) return { ok: false, message: `没有找到登记编号为 ${occurrenceNo} 的病虫害记录` };
  if (text(pest, "处置状态") === ARCHIVED) return { ok: false, message: `${occurrenceNo} 已归档，不能发起复查` };
  const rows = store[RECHECK] || [];
  const requestId = options.requestId || `REQ-${occurrenceNo}-${nextSeq(rows, "登记编号", "RCK").slice(-4)}`;
  const replay = rows.find((row) => text(row, "请求编号") === requestId);
  if (replay) return { ok: true, registrationNo: text(replay, "登记编号"), message: `复查请求已受理，沿用 ${text(replay, "登记编号")}` };
  const existing = activeRechecks(store, occurrenceNo)[0];
  if (existing) {
    return {
      ok: true,
      registrationNo: text(existing, "登记编号"),
      message: `该发生记录已有复查 ${text(existing, "登记编号")}（${existing.status}），未重复发起`,
    };
  }
  let targetNo = options.targetNo || occurrenceNo;
  const samplePoint = String(options.samplePoint || "").trim();
  if (!options.targetNo && samplePoint) {
    const matched = pendingSupplements(store, occurrenceNo).find((row) => text(row, "样点位置") === samplePoint);
    if (matched) targetNo = text(matched, "登记编号");
  }
  const target = findPest(store, targetNo) || pest;
  const registrationNo = nextSeq(rows, "登记编号", "RCK");
  const now = options.now || new Date().toISOString();
  const entry = {
    id: nextId(rows),
    status: "待接单",
    pending: true,
    abnormal: false,
    "原发生编号": occurrenceNo,
    "复查对象编号": text(target, "登记编号"),
    "样点位置": samplePoint || text(target, "样点位置"),
    "巡检员": options.inspector || "",
    "接单编号": "",
    "接单请求编号": "",
    "复查意见": "",
    "请求编号": requestId,
    "处置状态": "待接单",
    "登记编号": registrationNo,
    "负责人": options.operator || text(pest, "负责人"),
    "生效版本": "v1.0",
    "备注说明": options.operator ? `由 ${options.operator} 在手机发起` : "手机发起复查",
  };
  rows.push(entry);
  store[RECHECK] = rows;
  target["复查编号"] = registrationNo;
  appendLog(store, {
    caseNo: occurrenceNo,
    event: "发起复查",
    basisNo: text(pest, "结案依据编号"),
    basis: text(pest, "结案依据"),
    operator: options.operator,
    note: `复查 ${registrationNo}，对象 ${text(target, "登记编号")}，样点 ${entry["样点位置"]}`,
    now,
  });
  return { ok: true, registrationNo, message: `已发起复查 ${registrationNo}（对象 ${text(target, "登记编号")}），等待巡检员接单` };
}

/** 巡检员接单：按请求编号幂等，同一发生记录只允许一笔有效复查。 */
export function acceptRecheck(store, recheckNo, options = {}) {
  const rows = store[RECHECK] || [];
  const recheck = rows.find((row) => text(row, "登记编号") === recheckNo);
  if (!recheck) return { ok: false, message: `没有找到编号为 ${recheckNo} 的复查` };
  const occurrenceNo = text(recheck, "原发生编号");
  const inspector = String(options.inspector || "").trim();
  if (!inspector) return { ok: false, message: "接单需要填写巡检员" };
  if (options.requestId && text(recheck, "接单请求编号") === options.requestId) {
    return {
      ok: true,
      registrationNo: text(recheck, "接单编号"),
      message: `接单请求已受理，沿用接单编号 ${text(recheck, "接单编号")}（巡检员 ${text(recheck, "巡检员")}）`,
    };
  }
  if (recheck.status !== "待接单") {
    return {
      ok: false,
      conflict: true,
      message: `复查 ${recheckNo} 已由 ${text(recheck, "巡检员") || "其他巡检员"} 接单（${text(recheck, "接单编号")}），不能重复接单`,
    };
  }
  const other = relatedRechecks(store, occurrenceNo).find(
    (row) => text(row, "登记编号") !== recheckNo && (row.status === "已接单" || row.status === "已完成"),
  );
  if (other) {
    return {
      ok: false,
      conflict: true,
      message: `该发生记录已有有效复查 ${text(other, "登记编号")}（巡检员 ${text(other, "巡检员")}），不能重复接单`,
    };
  }
  const acceptNo = nextSeq(rows, "接单编号", "ACC");
  recheck.status = "已接单";
  recheck.pending = false;
  recheck["巡检员"] = inspector;
  recheck["接单编号"] = acceptNo;
  recheck["接单请求编号"] = options.requestId || `ACC-REQ-${acceptNo}`;
  appendLog(store, {
    caseNo: occurrenceNo,
    event: "复查接单",
    operator: inspector,
    note: `复查 ${recheckNo} 由巡检员 ${inspector} 接单，接单编号 ${acceptNo}`,
    now: options.now,
  });
  return { ok: true, registrationNo: acceptNo, message: `${recheckNo} 已由巡检员 ${inspector} 接单（${acceptNo}）` };
}

/** 下一笔可见补报：关闭应用再进病虫害记录后定位用。 */
export function nextSupplement(store, occurrenceNo) {
  const parent = findPest(store, occurrenceNo);
  if (!parent) return null;
  const listed = text(parent, "补报待办");
  const pending = listed === "0" ? [] : listed.split(/[、,，]/).filter(Boolean);
  return (
    (store[PEST] || []).find(
      (row) =>
        pending.includes(text(row, "登记编号")) &&
        [SUPPLEMENT, PENDING].includes(text(row, "处置状态")),
    ) || null
  );
}

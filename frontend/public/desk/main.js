import { $, list, action, notify } from "./client.js";
import {
  activeRechecks,
  acceptRecheck,
  caseDigest,
  loadStore,
  nextSupplement,
  pendingSupplements,
  reportSupplement,
  requestRecheck,
  saveStore,
} from "./case.js";

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("field-notebook-v1", 1);
  request.onupgradeneeded = () =>
    request.result
      .createObjectStore("observations", { keyPath: "id" })
      .createIndex("occurrenceNo", "occurrenceNo");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function records() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("observations")
      .objectStore("observations")
      .getAll();
    request.onsuccess = () =>
      resolve(
        request.result.sort((a, b) => b.created.localeCompare(a.created)),
      );
    request.onerror = () => reject(request.error);
  });
}
async function store(row) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction("observations", "readwrite");
    tx.objectStore("observations").put(row);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("本机存储不可用"));
  });
}
const draftKey = "field-notebook-draft";
let draft = { id: crypto.randomUUID(), point: null };
try {
  Object.assign(draft, JSON.parse(localStorage.getItem(draftKey) || "{}"));
} catch {
  notify("未能恢复上次草稿", true);
}
$("site").value = draft.site || "";
$("note").value = draft.note || "";
$("occurrence").value = draft.occurrenceNo || "";
$("sample").value = draft.sample || "";
$("severity").value = draft.severity || "";
$("inspector").value = draft.inspector || "";
$("accept-request").value = draft.acceptRequest || "";
function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${Math.round(point.accuracy)} 米）`
    : "尚未定位";
}
$("location").textContent = coordinates(draft.point);
function saveDraft() {
  draft.site = $("site").value;
  draft.note = $("note").value;
  draft.occurrenceNo = $("occurrence").value;
  draft.sample = $("sample").value;
  draft.severity = $("severity").value;
  draft.inspector = $("inspector").value;
  draft.acceptRequest = $("accept-request").value;
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}
$("form").addEventListener("input", saveDraft);
$("case-form").addEventListener("input", saveDraft);
window.addEventListener("pagehide", saveDraft);
action($("locate"), "click", async () => {
  if (!navigator.geolocation)
    throw new Error("此设备无法定位，可以手工填写点位");
  const activeDraft = draft;
  const pos = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000,
      enableHighAccuracy: true,
    }),
  );
  if (activeDraft !== draft) return;
  draft.point = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
  };
  $("location").textContent = coordinates(draft.point);
  saveDraft();
  notify("定位已加入草稿");
});

const occurrenceNo = () => $("occurrence").value.trim();
const samplePoint = () => $("sample").value.trim();
const inspector = () => $("inspector").value.trim();
const localCaseId = (id) => `case-${String(id).slice(0, 8)}`;

function renderDigest(store) {
  const no = occurrenceNo();
  if (!no) {
    $("digest").replaceChildren();
    return;
  }
  const digest = caseDigest(store, no);
  const box = document.createElement("article");
  const title = document.createElement("strong");
  const lines = document.createElement("p");
  title.textContent = `${no} · ${digest.summary}`;
  const parts = [
    `处置状态：${digest.caseStatus}`,
    digest.basisNo ? `结案依据：${digest.basisNo}` : "",
    digest.receipt ? `结案回执：${digest.receipt}` : "",
    digest.pendingSupplements.length
      ? `补报待办：${digest.pendingSupplements.join("、")}`
      : "",
    digest.activeRecheck ? `进行中复查：${digest.activeRecheck}` : "",
  ].filter(Boolean);
  lines.textContent = parts.join("｜");
  box.append(title, lines);
  $("digest").replaceChildren(box);
}

function renderRechecks(store) {
  const no = occurrenceNo();
  if (!no) {
    $("rechecks").replaceChildren();
    return;
  }
  const rows = activeRechecks(store, no);
  const nodes = rows.map((row) => {
    const article = document.createElement("article");
    const title = document.createElement("strong");
    const meta = document.createElement("small");
    title.textContent = `复查 ${row["登记编号"]}（${row.status}）`;
    meta.textContent = `对象 ${row["复查对象编号"] || no} · 样点 ${row["样点位置"] || "—"}${
      row["接单编号"] ? ` · 接单 ${row["接单编号"]}（${row["巡检员"]}）` : ""
    }`;
    article.append(title, meta);
    if (row.status === "待接单") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = "接单复查";
      button.dataset.recheck = row["登记编号"];
      article.append(button);
    }
    return article;
  });
  $("rechecks").replaceChildren(...nodes);
}

function refreshCase() {
  const store = loadStore();
  renderDigest(store);
  renderRechecks(store);
  return store;
}

/** 补报后把现场观察也落一笔本机日志，便于手机离线核对。 */
async function logObservation(payload) {
  await store({
    id: crypto.randomUUID(),
    point: draft.point,
    created: new Date().toISOString(),
    ...payload,
  });
}

action($("summarize"), "click", async () => {
  const store = refreshCase();
  if (!occurrenceNo()) throw new Error("请先填写原发生登记编号");
  const digest = caseDigest(store, occurrenceNo());
  notify(`${digest.occurrenceNo}：${digest.summary}`);
});

action($("report"), "click", async () => {
  if (!occurrenceNo()) throw new Error("请先填写原发生登记编号");
  if (!samplePoint()) throw new Error("请填写补报样点位置");
  const store = loadStore();
  const result = reportSupplement(store, occurrenceNo(), {
    samplePoint: samplePoint(),
    severity: $("severity").value || undefined,
    operator: inspector() || "手机巡检员",
  });
  if (!result.ok) throw new Error(result.message);
  saveStore(store);
  await logObservation({
    site: samplePoint(),
    note: $("note").value || `补报相邻样点，发生 ${occurrenceNo()}`,
    occurrenceNo: occurrenceNo(),
    severity: $("severity").value || "沿用原记录",
    caseId: localCaseId(result.registrationNo),
    kind: "supplement",
  });
  const digest = caseDigest(store, occurrenceNo());
  await refresh();
  refreshCase();
  notify(
    `${result.message}；当前摘要：${digest.summary}${
      digest.pendingSupplements.length ? `（${digest.pendingSupplements.join("、")}）` : ""
    }`,
  );
});

action($("start-recheck"), "click", async () => {
  if (!occurrenceNo()) throw new Error("请先填写原发生登记编号");
  const store = loadStore();
  const digest = caseDigest(store, occurrenceNo());
  if (digest.receipt === "待回执") {
    notify(`${occurrenceNo()} 结案回执未到，复查请求仍会受理但回执需后续核对`);
  }
  const result = requestRecheck(store, occurrenceNo(), {
    samplePoint: samplePoint() || undefined,
    inspector: inspector(),
    operator: inspector() || "手机巡检员",
  });
  if (!result.ok) throw new Error(result.message);
  saveStore(store);
  const matched = nextSupplement(store, occurrenceNo());
  if (matched) {
    $("sample").value = matched["样点位置"] || "";
    $("severity").value = matched["发生程度"] || "";
    saveDraft();
  }
  await logObservation({
    site: samplePoint() || "原发生记录",
    note: $("note").value || `手机发起复查 ${result.registrationNo}`,
    occurrenceNo: occurrenceNo(),
    caseId: localCaseId(result.registrationNo),
    requestNo: result.registrationNo,
    kind: "recheck-request",
  });
  await refresh();
  refreshCase();
  notify(
    `${result.message}${matched ? `；补报待办 ${matched["登记编号"]}` : ""}`,
  );
});

$("rechecks").addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const recheckNo = target.dataset.recheck;
  if (!recheckNo) return;
  try {
    const store = loadStore();
    const result = acceptRecheck(store, recheckNo, {
      inspector: inspector() || draft.operator || "巡检员",
      requestId: $("accept-request").value.trim() || `ACC-${recheckNo}`,
    });
    if (!result.ok) throw new Error(result.message);
    saveStore(store);
    await logObservation({
      site: samplePoint() || "原发生记录",
      note: `接单复查 ${recheckNo}（${result.registrationNo}）`,
      occurrenceNo: occurrenceNo(),
      caseId: localCaseId(recheckNo),
      kind: "recheck-accept",
    });
    await refresh();
    refreshCase();
    notify(result.message);
  } catch (error) {
    notify(error.message, true);
  }
});

action($("next-supplement"), "click", async () => {
  if (!occurrenceNo()) throw new Error("请先填写原发生登记编号");
  const store = loadStore();
  const next = nextSupplement(store, occurrenceNo());
  if (!next) {
    notify(`没有找到补报的下一笔办理，当前为「${caseDigest(store, occurrenceNo()).summary}」`);
    return;
  }
  $("sample").value = next["样点位置"] || "";
  $("severity").value = next["发生程度"] || "";
  $("note").value = `补报 ${next["登记编号"]} 续办复查`;
  saveDraft();
  refreshCase();
  notify(`下一笔补报：${next["登记编号"]}（${next["样点位置"]}，${next["发生程度"]}）`);
});

async function refresh() {
  list(
    await records(),
    (el, row) => {
      const title = document.createElement("strong"),
        text = document.createElement("p"),
        meta = document.createElement("small");
      title.textContent = row.site;
      text.textContent = row.note;
      const occurrence = row.occurrenceNo
        ? ` · 发生 ${row.occurrenceNo}`
        : "";
      const caseInfo = row.caseId ? ` · ${row.caseId}` : "";
      meta.textContent = `${new Date(row.created).toLocaleString()} · ${coordinates(row.point)}${occurrence}${caseInfo}`;
      el.append(title, text, meta);
      if (row.requestNo) {
        const line = document.createElement("small");
        line.textContent = `复查请求 ${row.requestNo}`;
        el.append(line);
      }
    },
    "本机尚无观察记录。",
  );
}

action($("form"), "submit", async () => {
  saveDraft();
  if (!draft.site.trim() || !draft.note.trim())
    throw new Error("请填写点位和笔记");
  await store({ ...draft, created: new Date().toISOString() });
  draft = { id: crypto.randomUUID(), point: null };
  $("form").reset();
  $("location").textContent = coordinates(null);
  saveDraft();
  await refresh();
  notify("已保存在这台设备");
});
action($("export"), "click", async () => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(await records(), null, 2)], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "field-notebook.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
refresh().catch((e) => notify(e.message, true));
refreshCase();
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));

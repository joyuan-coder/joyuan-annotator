import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { LEXICON_CATEGORIES, BUILTIN_LEXICON } from "./prompt_lexicon.mjs";

const BOX_COLORS = [
  { hex: "#ef4444", fill: "rgba(239, 68, 68, 0.16)", activeFill: "rgba(239, 68, 68, 0.25)" },
  { hex: "#f97316", fill: "rgba(249, 115, 22, 0.16)", activeFill: "rgba(249, 115, 22, 0.25)" },
  { hex: "#3b82f6", fill: "rgba(59, 130, 246, 0.16)", activeFill: "rgba(59, 130, 246, 0.25)" },
  { hex: "#10b981", fill: "rgba(16, 185, 129, 0.16)", activeFill: "rgba(16, 185, 129, 0.25)" },
  { hex: "#a855f7", fill: "rgba(168, 85, 247, 0.16)", activeFill: "rgba(168, 85, 247, 0.25)" },
  { hex: "#ec4899", fill: "rgba(236, 72, 153, 0.16)", activeFill: "rgba(236, 72, 153, 0.25)" },
];

const QUICK_TAGS = ["换材质", "删杂物", "调灯光", "改造型", "去文字", "保原片肌理"];

const state = {
  imagePath: "",
  baseImagePath: "",
  projectDir: "",
  imageName: "",
  origWidth: 0,
  origHeight: 0,
  imgEl: null,
  baseImgEl: null,
  comparingBase: false,

  tool: "box", // "box" | "pan"
  spaceHeld: false,
  scale: 1,
  offsetX: 0,
  offsetY: 0,

  boxes: [], // [{ uid, x1, y1, x2, y2, tag, instruction }] normalized 0..1
  selectedUid: null,
  nextUid: 1,

  dragMode: null, // null | "create" | "move" | "resize" | "pan"
  resizeCorner: null, // "tl" | "tr" | "bl" | "br"
  dragStartClient: { x: 0, y: 0 },
  dragStartImg: { x: 0, y: 0 },
  dragStartOffset: { x: 0, y: 0 },
  dragOrigBox: null,
  draftBox: null,

  browsingOpen: false,
  parentDir: "",
  recentImages: [],
  browseFolders: [],
  browseImages: [],
  lexiconOpen: false,
  lexCategory: "all",
  lexQuery: "",
  lexFormat: "both", // "both" | "zh" | "en"
  lexTarget: "auto", // "auto" | "box" | "global"
  customLexicon: [],
  refImages: [],
  thinkingTouched: false,
  autoHighNotified: false,
  updateInfo: null,
  updating: false,
  busy: false,
  canMessage: false,
  canUpdateContext: false,
};

// DOM references
const $ = (id) => document.getElementById(id);
const canvasWrap = $("canvasWrap");
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const emptyState = $("emptyState");
const statusBadge = $("statusBadge");
const fileTitle = $("fileTitle");
const dimBadge = $("dimBadge");
const zoomLabel = $("zoomLabel");
const boxList = $("boxList");
const boxCountEl = $("boxCount");
const btnBoxTool = $("btnBoxTool");
const btnPanTool = $("btnPanTool");
const btnCompare = $("btnCompare");
const btnUndo = $("btnUndo");
const btnClear = $("btnClear");
const btnSend = $("btnSend");
const btnCopy = $("btnCopy");
const drawer = $("browserDrawer");
const dirInput = $("dirInput");
const directPathInput = $("directPathInput");
const fileGrid = $("fileGrid");
const emptyRecentList = $("emptyRecentList");
const btnDirUp = $("btnDirUp");
const globalNoteInput = $("globalNote");
const sizeTierSelect = $("sizeTier");
const stylePresetSelect = $("stylePreset");
const thinkingSelect = $("thinkingLevel");
const btnAddRef = $("btnAddRef");
const refChipRow = $("refChipRow");
const restoreCheck = $("restoreComposite");
const toastEl = $("toast");
const btnLexicon = $("btnLexicon");
const lexiconPanel = $("lexiconPanel");
const lexSearchInput = $("lexSearch");
const lexFormatBtn = $("lexFormatBtn");
const lexTargetBtn = $("lexTargetBtn");
const lexTabs = $("lexTabs");
const lexGrid = $("lexGrid");
const btnUpdateBadge = $("btnUpdateBadge");
const updatePopover = $("updatePopover");
const updatePopTitle = $("updatePopTitle");
const updatePopVer = $("updatePopVer");
const updatePopNotes = $("updatePopNotes");
const btnApplyUpdate = $("btnApplyUpdate");
const btnCopyUpdateCmd = $("btnCopyUpdateCmd");
const btnCloseUpdate = $("btnCloseUpdate");

let toastTimer = null;
function showToast(msg, tone = "info", duration = 3200) {
  toastEl.textContent = msg;
  toastEl.dataset.tone = tone;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), duration);
}

function setBusy(flag, label = "") {
  state.busy = flag;
  btnSend.disabled = flag || !state.imagePath;
  btnCopy.disabled = flag || !state.imagePath;
  if (label) {
    statusBadge.textContent = label;
    statusBadge.style.display = "inline-flex";
  } else {
    statusBadge.style.display = "none";
  }
}

function updateSendButtonLabel() {
  const tier = (sizeTierSelect?.value || "1K").toUpperCase();
  const isHighTier = tier === "4K" || tier === "8K";
  btnSend.classList.toggle("high-tier", isHighTier);
  if (state.canMessage) {
    btnSend.textContent = isHighTier ? `发送到对话（确认 ${tier}）` : "发送到对话开始改图";
    btnSend.title = isHighTier
      ? `高分辨率档位（${tier}）消耗较高，请确认已选好红框与修改要求`
      : "自动导出红框编号图和精确坐标，并直接发送到当前对话触发改图";
  } else {
    btnSend.textContent = isHighTier ? `导出并复制（确认 ${tier}）` : "导出标号图并复制指令";
    btnSend.title = "当前为独立全局视图，将导出标号图并复制指令到剪贴板";
  }
}

function updateCapabilitiesUI() {
  const caps = app.getHostCapabilities?.() || {};
  state.canMessage = Boolean(caps.message);
  state.canUpdateContext = Boolean(caps.updateModelContext);
  updateSendButtonLabel();
}

function maybeAutoRecommendThinking() {
  if (!thinkingSelect || state.thinkingTouched) return;
  const needHigh =
    state.boxes.length >= 2 ||
    state.refImages.length > 0 ||
    state.boxes.some((b) => b.tag === "保原片肌理" || b.tag === "去文字");
  if (needHigh && thinkingSelect.value !== "high") {
    thinkingSelect.value = "high";
    if (!state.autoHighNotified) {
      state.autoHighNotified = true;
      showToast("多框/高精度修改，已自动推荐深度思考（high）", "info", 2200);
    }
  }
}

function renderRefChips() {
  if (!refChipRow) return;
  refChipRow.innerHTML = "";
  refChipRow.classList.toggle("has-items", state.refImages.length > 0);
  if (btnAddRef) {
    btnAddRef.textContent = state.refImages.length ? `+ 参考图 (${state.refImages.length}/3)` : "+ 参考图";
  }
  state.refImages.forEach((item, idx) => {
    const chip = document.createElement("span");
    chip.className = "ref-chip";
    chip.title = item.path;
    const nameSpan = document.createElement("span");
    nameSpan.className = "ref-chip-name";
    nameSpan.textContent = `图${idx + 3}: ${item.name}`;
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "ref-chip-del";
    delBtn.textContent = "×";
    delBtn.title = "移除此参考图";
    delBtn.addEventListener("click", () => {
      state.refImages = state.refImages.filter((_, i) => i !== idx);
      renderRefChips();
    });
    chip.appendChild(nameSpan);
    chip.appendChild(delBtn);
    refChipRow.appendChild(chip);
  });
}

async function addReferenceImageViaDialog() {
  if (state.busy) return;
  if (state.refImages.length >= 3) {
    showToast("最多支持挂载 3 张材质/风格参考图", "warn", 2400);
    return;
  }
  setBusy(true, "正在选择材质/风格参考图...");
  try {
    const res = await app.callServerTool({
      name: "app_pick_file",
      arguments: { initialDir: state.projectDir || "" },
    });
    const data = res.structuredContent || {};
    if (!data.ok) {
      showToast(data.error || "无法打开选图窗口", "error", 4000);
      return;
    }
    if (data.cancelled || !data.path) return;
    const picked = data.path;
    if (state.imagePath && picked.toLowerCase() === state.imagePath.toLowerCase()) {
      showToast("不能把待改原图本身挂为额外参考图", "warn", 2600);
      return;
    }
    if (state.refImages.some((r) => r.path.toLowerCase() === picked.toLowerCase())) {
      showToast("该参考图已挂载", "info", 1800);
      return;
    }
    const baseName = picked.split(/[\\/]/).pop() || picked;
    state.refImages.push({ path: picked, name: baseName });
    renderRefChips();
    maybeAutoRecommendThinking();
    showToast(`已挂载参考图：${baseName}`, "success", 2000);
  } catch (err) {
    showToast(`选图失败: ${err?.message || err}`, "error", 4000);
  } finally {
    setBusy(false);
  }
}

function getBoxColor(index) {
  return BOX_COLORS[index % BOX_COLORS.length];
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function resizeCanvas() {
  const rect = canvasWrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(100, Math.floor(rect.width));
  const h = Math.max(100, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  draw();
}

function fitToView() {
  if (!state.imgEl) return;
  const rect = canvasWrap.getBoundingClientRect();
  const pad = 20;
  const availW = Math.max(60, rect.width - pad * 2);
  const availH = Math.max(60, rect.height - pad * 2);
  const scale = Math.min(availW / state.imgEl.naturalWidth, availH / state.imgEl.naturalHeight);
  state.scale = Math.max(0.15, Math.min(4, scale));
  state.offsetX = (rect.width - state.imgEl.naturalWidth * state.scale) / 2;
  state.offsetY = (rect.height - state.imgEl.naturalHeight * state.scale) / 2;
  updateZoomLabel();
  draw();
}

function setZoomAt(newScale, clientX, clientY) {
  if (!state.imgEl) return;
  const rect = canvasWrap.getBoundingClientRect();
  const cx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
  const cy = clientY !== undefined ? clientY - rect.top : rect.height / 2;
  const clamped = Math.max(0.15, Math.min(6, newScale));
  const imgX = (cx - state.offsetX) / state.scale;
  const imgY = (cy - state.offsetY) / state.scale;
  state.scale = clamped;
  state.offsetX = cx - imgX * state.scale;
  state.offsetY = cy - imgY * state.scale;
  updateZoomLabel();
  draw();
}

function updateZoomLabel() {
  zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
}

function clientToNorm(clientX, clientY) {
  const rect = canvasWrap.getBoundingClientRect();
  const x = (clientX - rect.left - state.offsetX) / (state.imgEl.naturalWidth * state.scale);
  const y = (clientY - rect.top - state.offsetY) / (state.imgEl.naturalHeight * state.scale);
  return { x, y };
}

function normToCanvas(nx, ny) {
  return {
    x: state.offsetX + nx * state.imgEl.naturalWidth * state.scale,
    y: state.offsetY + ny * state.imgEl.naturalHeight * state.scale,
  };
}

function hitTestBox(clientX, clientY) {
  if (!state.imgEl) return null;
  const rect = canvasWrap.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const handleR = 10;

  // Check corners of selected box first
  if (state.selectedUid != null) {
    const sel = state.boxes.find((b) => b.uid === state.selectedUid);
    if (sel) {
      const p1 = normToCanvas(sel.x1, sel.y1);
      const p2 = normToCanvas(sel.x2, sel.y2);
      const corners = [
        ["tl", p1.x, p1.y],
        ["tr", p2.x, p1.y],
        ["bl", p1.x, p2.y],
        ["br", p2.x, p2.y],
      ];
      for (const [name, cx, cy] of corners) {
        if (Math.hypot(px - cx, py - cy) <= handleR) {
          return { box: sel, mode: "resize", corner: name };
        }
      }
    }
  }

  // Check box bodies from top-most to bottom-most
  for (let i = state.boxes.length - 1; i >= 0; i--) {
    const b = state.boxes[i];
    const p1 = normToCanvas(b.x1, b.y1);
    const p2 = normToCanvas(b.x2, b.y2);
    if (px >= p1.x && px <= p2.x && py >= p1.y && py <= p2.y) {
      return { box: b, mode: "move", corner: null };
    }
  }
  return null;
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.width / dpr;
  const ch = canvas.height / dpr;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cw, ch);

  const activeImg = state.comparingBase && state.baseImgEl ? state.baseImgEl : state.imgEl;
  if (!activeImg) {
    ctx.restore();
    return;
  }

  const drawW = activeImg.naturalWidth * state.scale;
  const drawH = activeImg.naturalHeight * state.scale;

  // Subtle drop shadow behind image
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.28)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = "#111";
  ctx.fillRect(state.offsetX, state.offsetY, drawW, drawH);
  ctx.restore();

  ctx.drawImage(activeImg, state.offsetX, state.offsetY, drawW, drawH);

  // If comparing base image, show a pill banner and hide boxes
  if (state.comparingBase && state.baseImgEl) {
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
    const label = "原始高清底图对比中（松开恢复标注）";
    ctx.font = "600 12px system-ui, sans-serif";
    const tw = ctx.measureText(label).width;
    const bx = (cw - tw - 24) / 2;
    ctx.beginPath();
    ctx.roundRect(bx, 12, tw + 24, 28, 14);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, cw / 2, 26);
    ctx.restore();
    ctx.restore();
    return;
  }

  // Draw all boxes
  state.boxes.forEach((b, idx) => {
    const col = getBoxColor(idx);
    const isSel = b.uid === state.selectedUid;
    const p1 = normToCanvas(b.x1, b.y1);
    const p2 = normToCanvas(b.x2, b.y2);
    const bw = p2.x - p1.x;
    const bh = p2.y - p1.y;

    ctx.save();
    ctx.fillStyle = isSel ? col.activeFill : col.fill;
    ctx.fillRect(p1.x, p1.y, bw, bh);

    ctx.strokeStyle = col.hex;
    ctx.lineWidth = isSel ? 2.5 : 2;
    ctx.strokeRect(p1.x, p1.y, bw, bh);

    // Number badge at top-left
    const r = 12;
    const bx = Math.min(state.offsetX + drawW - r - 2, Math.max(state.offsetX + r + 2, p1.x + r));
    const by = Math.min(state.offsetY + drawH - r - 2, Math.max(state.offsetY + r + 2, p1.y + r));
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, Math.PI * 2);
    ctx.fillStyle = col.hex;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(idx + 1), bx, by + 0.5);

    // Resize handles for selected box
    if (isSel) {
      const handles = [
        [p1.x, p1.y],
        [p2.x, p1.y],
        [p1.x, p2.y],
        [p2.x, p2.y],
      ];
      for (const [hx, hy] of handles) {
        ctx.beginPath();
        ctx.arc(hx, hy, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = col.hex;
        ctx.stroke();
      }
    }
    ctx.restore();
  });

  // Draw draft box while dragging
  if (state.draftBox) {
    const col = getBoxColor(state.boxes.length);
    const p1 = normToCanvas(Math.min(state.draftBox.x1, state.draftBox.x2), Math.min(state.draftBox.y1, state.draftBox.y2));
    const p2 = normToCanvas(Math.max(state.draftBox.x1, state.draftBox.x2), Math.max(state.draftBox.y1, state.draftBox.y2));
    ctx.save();
    ctx.fillStyle = col.activeFill;
    ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = col.hex;
    ctx.lineWidth = 2;
    ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
    ctx.restore();
  }

  ctx.restore();
}

function renderBoxList(focusUid = null) {
  boxCountEl.textContent = `${state.boxes.length}`;
  btnUndo.disabled = state.boxes.length === 0;
  btnClear.disabled = state.boxes.length === 0;

  if (state.boxes.length === 0) {
    boxList.innerHTML = `
      <div class="empty-boxes">
        <div class="empty-boxes-title">在图片画布上按住左键拖拽框选</div>
        <div class="empty-boxes-sub">画出半透明编号框（1、2、3…）后在此写修改要求，支持滚轮缩放与空格平移</div>
      </div>
    `;
    return;
  }

  boxList.innerHTML = "";
  state.boxes.forEach((b, idx) => {
    const col = getBoxColor(idx);
    const isSel = b.uid === state.selectedUid;
    const pw = Math.round((b.x2 - b.x1) * state.origWidth);
    const ph = Math.round((b.y2 - b.y1) * state.origHeight);

    const card = document.createElement("div");
    card.className = `box-card${isSel ? " selected" : ""}`;
    card.dataset.uid = String(b.uid);
    card.style.setProperty("--box-color", col.hex);

    const header = document.createElement("div");
    header.className = "box-card-header";
    header.innerHTML = `
      <span class="box-num" style="background:${col.hex}">${idx + 1}</span>
      <span class="box-title">区域 ${idx + 1}</span>
      <span class="box-meta">${pw}×${ph} px</span>
      <button type="button" class="icon-btn danger" title="删除此框" data-del="${b.uid}">×</button>
    `;
    header.addEventListener("click", (e) => {
      if (e.target.closest("[data-del]")) return;
      state.selectedUid = b.uid;
      renderBoxList();
      draw();
    });
    header.querySelector("[data-del]").addEventListener("click", () => {
      deleteBox(b.uid);
    });

    const tagsRow = document.createElement("div");
    tagsRow.className = "tag-row";
    QUICK_TAGS.forEach((tagName) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `tag-pill${b.tag === tagName ? " active" : ""}`;
      btn.textContent = tagName;
      btn.addEventListener("click", () => {
        b.tag = b.tag === tagName ? "" : tagName;
        state.selectedUid = b.uid;
        renderBoxList();
        maybeAutoRecommendThinking();
        draw();
      });
      tagsRow.appendChild(btn);
    });

    const lexQuickBtn = document.createElement("button");
    lexQuickBtn.type = "button";
    lexQuickBtn.className = "tag-pill lex-shortcut";
    lexQuickBtn.textContent = "+ 从词库选";
    lexQuickBtn.title = "打开建筑/室内实拍词库，点选词条直接填入该区域";
    lexQuickBtn.addEventListener("click", () => {
      state.selectedUid = b.uid;
      state.lexTarget = "auto";
      renderBoxList();
      draw();
      setLexiconOpen(true, true);
    });
    tagsRow.appendChild(lexQuickBtn);

    const ta = document.createElement("textarea");
    ta.className = "box-input";
    ta.rows = 2;
    ta.placeholder = `输入区域 ${idx + 1} 的修改要求（如：换成天然亚光洞石 / 删掉黑车 / 灯带改为3000K暖光）`;
    ta.value = b.instruction || "";
    ta.addEventListener("focus", () => {
      if (state.selectedUid !== b.uid) {
        state.selectedUid = b.uid;
        document.querySelectorAll(".box-card").forEach((el) => {
          el.classList.toggle("selected", el.dataset.uid === String(b.uid));
        });
        draw();
      }
    });
    ta.addEventListener("input", () => {
      b.instruction = ta.value;
    });

    card.appendChild(header);
    card.appendChild(tagsRow);
    card.appendChild(ta);
    boxList.appendChild(card);

    if (focusUid === b.uid) {
      requestAnimationFrame(() => {
        card.scrollIntoView({ block: "nearest", behavior: "smooth" });
        ta.focus();
      });
    }
  });
}

function deleteBox(uid) {
  state.boxes = state.boxes.filter((b) => b.uid !== uid);
  if (state.selectedUid === uid) {
    state.selectedUid = state.boxes.length ? state.boxes[state.boxes.length - 1].uid : null;
  }
  renderBoxList();
  renderLexiconHeader();
  draw();
}

function getAllLexiconItems() {
  return [...(Array.isArray(state.customLexicon) ? state.customLexicon : []), ...BUILTIN_LEXICON];
}

function renderLexiconHeader() {
  if (!lexFormatBtn || !lexTargetBtn) return;
  const fmtLabels = { both: "中英", zh: "中文", en: "英文" };
  lexFormatBtn.textContent = fmtLabels[state.lexFormat] || "中英";
  const hasBox = state.boxes.some((b) => b.uid === state.selectedUid) || state.boxes.length > 0;
  if (state.lexTarget === "global" || (state.lexTarget === "auto" && !hasBox)) {
    lexTargetBtn.textContent = "→整图";
  } else {
    lexTargetBtn.textContent = "→当前框";
  }
}

function formatLexiconSnippet(item) {
  if (state.lexFormat === "zh") return item.label || item.en;
  if (state.lexFormat === "en") return item.en || item.label;
  if (item.label && item.en && item.label !== item.en) {
    return `${item.label}（${item.en}）`;
  }
  return item.label || item.en;
}

function insertLexiconItem(item) {
  const snippet = formatLexiconSnippet(item);
  let targetBox = state.boxes.find((b) => b.uid === state.selectedUid) || null;
  if (!targetBox && state.lexTarget !== "global" && state.boxes.length > 0) {
    targetBox = state.boxes[state.boxes.length - 1];
    state.selectedUid = targetBox.uid;
  }

  if (targetBox && state.lexTarget !== "global") {
    const prev = (targetBox.instruction || "").trim();
    targetBox.instruction = prev ? `${prev}；${snippet}` : snippet;
    if (!targetBox.tag && item.tag) {
      targetBox.tag = item.tag;
    }
    const idx = state.boxes.indexOf(targetBox) + 1;
    renderBoxList();
    draw();
    showToast(`已填入区域 ${idx}：${item.label}`, "success", 1800);
  } else {
    const prev = (globalNoteInput.value || "").trim();
    globalNoteInput.value = prev ? `${prev}；${snippet}` : snippet;
    showToast(`已填入整图说明：${item.label}`, "success", 1800);
  }
}

function renderLexicon() {
  if (!lexTabs || !lexGrid) return;
  renderLexiconHeader();
  const items = getAllLexiconItems();
  const hasCustom = items.some((x) => x.category === "custom");

  lexTabs.innerHTML = "";
  LEXICON_CATEGORIES.forEach((cat) => {
    if (cat.id === "custom" && !hasCustom) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `lexicon-tab${state.lexCategory === cat.id ? " active" : ""}`;
    btn.textContent = cat.label;
    btn.addEventListener("click", () => {
      state.lexCategory = cat.id;
      renderLexicon();
    });
    lexTabs.appendChild(btn);
  });

  const q = (state.lexQuery || "").trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (state.lexCategory !== "all" && item.category !== state.lexCategory) return false;
    if (!q) return true;
    return (
      (item.label || "").toLowerCase().includes(q) ||
      (item.en || "").toLowerCase().includes(q) ||
      (item.tag || "").toLowerCase().includes(q)
    );
  });

  lexGrid.innerHTML = "";
  if (filtered.length === 0) {
    lexGrid.innerHTML = `<div class="lex-empty">未找到匹配的词条，换个关键词试试</div>`;
    return;
  }

  filtered.forEach((item) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "lex-chip";
    chip.textContent = item.label || item.en;
    chip.title = `${item.label}\n${item.en}\n点击填入${state.lexTarget === "global" ? "整图说明" : "当前选中框/整图"}`;
    chip.addEventListener("click", () => insertLexiconItem(item));
    lexGrid.appendChild(chip);
  });
}

function setTool(tool) {
  state.tool = tool;
  btnBoxTool.classList.toggle("active", tool === "box");
  btnPanTool.classList.toggle("active", tool === "pan");
  canvasWrap.style.cursor = tool === "pan" ? "grab" : "crosshair";
}

function loadImageElement(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = dataUrl;
  });
}

async function openImageByPath(imagePath, baseImagePath = "") {
  if (!imagePath) return;
  setBusy(true, "正在加载图片...");
  try {
    const res = await app.callServerTool({
      name: "app_load_image",
      arguments: { imagePath, maxEdge: 1600 },
    });
    const data = res.structuredContent || {};
    if (!data.ok || !data.dataUrl) {
      showToast(data.error || "图片加载失败", "error", 4500);
      return;
    }
    const imgEl = await loadImageElement(data.dataUrl);
    state.imagePath = data.path;
    state.imageName = data.name;
    state.origWidth = data.origWidth;
    state.origHeight = data.origHeight;
    state.imgEl = imgEl;
    state.boxes = [];
    state.selectedUid = null;
    state.refImages = [];
    state.thinkingTouched = false;
    state.autoHighNotified = false;
    if (thinkingSelect) thinkingSelect.value = "auto";
    renderRefChips();
    state.comparingBase = false;
    state.baseImgEl = null;
    state.baseImagePath = baseImagePath || "";
    if (!state.projectDir && data.dir) {
      state.projectDir = data.dir;
      dirInput.value = data.dir;
    }

    fileTitle.textContent = data.name;
    fileTitle.title = data.path;
    dimBadge.textContent = `${data.origWidth}×${data.origHeight}`;
    dimBadge.style.display = "inline-flex";
    emptyState.style.display = "none";
    directPathInput.value = data.path;

    // Optional preload base HD image for hold-to-compare
    if (baseImagePath && baseImagePath.toLowerCase() !== data.path.toLowerCase()) {
      btnCompare.style.display = "inline-flex";
      app
        .callServerTool({
          name: "app_load_image",
          arguments: { imagePath: baseImagePath, maxEdge: 1600 },
        })
        .then((bRes) => {
          const bData = bRes.structuredContent || {};
          if (bData.ok && bData.dataUrl) {
            return loadImageElement(bData.dataUrl).then((el) => {
              state.baseImgEl = el;
            });
          }
        })
        .catch(() => {});
    } else {
      btnCompare.style.display = "none";
    }

    resizeCanvas();
    fitToView();
    renderBoxList();
    showToast(`已载入 ${data.name}（${data.origWidth}×${data.origHeight}）`, "success", 2200);
  } catch (err) {
    showToast(`加载失败: ${err.message || err}`, "error", 4500);
  } finally {
    setBusy(false);
  }
}

async function loadRecentImages() {
  try {
    const res = await app.callServerTool({
      name: "app_recent_images",
      arguments: { limit: 16 },
    });
    const data = res.structuredContent || {};
    state.recentImages = data.ok && Array.isArray(data.images) ? data.images : [];
  } catch {
    state.recentImages = [];
  }
  renderEmptyRecentList();
}

function renderEmptyRecentList() {
  if (!emptyRecentList) return;
  if (!state.recentImages.length) {
    emptyRecentList.innerHTML = "";
    return;
  }
  emptyRecentList.innerHTML = `<div class="drawer-section-title" style="text-align:left">最近刚生成的图（点击直接载入）</div>`;
  state.recentImages.slice(0, 6).forEach((item) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "file-item";
    const tier = item.sizeTier ? `[${item.sizeTier}] ` : "";
    row.innerHTML = `
      <span class="file-item-name" title="${item.path}">${tier}${item.name}</span>
      <span class="file-item-meta">${item.mtime}</span>
    `;
    row.addEventListener("click", () => {
      openImageByPath(item.path, "");
    });
    emptyRecentList.appendChild(row);
  });
}

async function pickFileViaDialog() {
  if (state.busy) return;
  setBusy(true, "正在打开系统选图窗口...");
  try {
    const res = await app.callServerTool({
      name: "app_pick_file",
      arguments: { initialDir: state.projectDir || "" },
    });
    const data = res.structuredContent || {};
    if (!data.ok) {
      showToast(data.error || "无法打开选图窗口", "error", 4500);
      return;
    }
    if (!data.cancelled && data.path) {
      toggleDrawer(false);
      await openImageByPath(data.path, "");
    } else {
      showToast("已取消选图", "info", 1600);
    }
  } catch (err) {
    showToast(`选图窗口调用失败: ${err?.message || err}`, "error", 5000);
  } finally {
    setBusy(false);
  }
}

function renderFileGrid() {
  fileGrid.innerHTML = "";

  if (state.recentImages.length) {
    const sec = document.createElement("div");
    sec.className = "drawer-section-title";
    sec.textContent = "最近刚生成的图（点击直接载入）";
    fileGrid.appendChild(sec);

    state.recentImages.slice(0, 10).forEach((item) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `file-item${item.path === state.imagePath ? " active" : ""}`;
      const tier = item.sizeTier ? `[${item.sizeTier}] ` : "";
      row.innerHTML = `
        <span class="file-item-name" title="${item.path}">${tier}${item.hint || item.name}</span>
        <span class="file-item-meta">${item.mtime}</span>
      `;
      row.addEventListener("click", () => {
        toggleDrawer(false);
        openImageByPath(item.path, "");
      });
      fileGrid.appendChild(row);
    });
  }

  const dirSec = document.createElement("div");
  dirSec.className = "drawer-section-title";
  dirSec.style.marginTop = "6px";
  dirSec.textContent = `当前目录：${state.projectDir || "(未选择)"}`;
  fileGrid.appendChild(dirSec);

  if (state.parentDir) {
    const upRow = document.createElement("button");
    upRow.type = "button";
    upRow.className = "file-item folder";
    upRow.innerHTML = `<span class="file-item-name">📁 .. （返回上一级）</span><span class="file-item-meta">目录</span>`;
    upRow.addEventListener("click", () => browseDirectory(state.parentDir));
    fileGrid.appendChild(upRow);
  }

  state.browseFolders.forEach((f) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "file-item folder";
    row.innerHTML = `<span class="file-item-name" title="${f.path}">📁 ${f.name}</span><span class="file-item-meta">进入 →</span>`;
    row.addEventListener("click", () => browseDirectory(f.path));
    fileGrid.appendChild(row);
  });

  state.browseImages.forEach((item) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `file-item${item.path === state.imagePath ? " active" : ""}`;
    const sizeMb = (item.sizeBytes / 1048576).toFixed(2);
    row.innerHTML = `
      <span class="file-item-name" title="${item.path}">🖼 ${item.name}</span>
      <span class="file-item-meta">${sizeMb} MB · ${item.mtime}</span>
    `;
    row.addEventListener("click", () => {
      toggleDrawer(false);
      openImageByPath(item.path, "");
    });
    fileGrid.appendChild(row);
  });

  if (!state.browseFolders.length && !state.browseImages.length) {
    const hint = document.createElement("div");
    hint.className = "drawer-hint";
    hint.textContent = "该目录下暂无子文件夹或图片文件";
    fileGrid.appendChild(hint);
  }
}

async function browseDirectory(dirPath) {
  fileGrid.innerHTML = `<div class="drawer-hint">正在读取目录...</div>`;
  try {
    const res = await app.callServerTool({
      name: "app_browse_images",
      arguments: { dirPath: dirPath || "" },
    });
    const data = res.structuredContent || {};
    if (!data.ok) {
      fileGrid.innerHTML = `<div class="drawer-hint error">${data.error || "目录读取失败"}</div>`;
      return;
    }
    state.projectDir = data.dir || "";
    state.parentDir = data.parentDir || "";
    dirInput.value = state.projectDir;
    btnDirUp.disabled = !state.parentDir;
    state.browseFolders = data.folders || [];
    state.browseImages = data.images || [];
    renderFileGrid();
  } catch (err) {
    fileGrid.innerHTML = `<div class="drawer-hint error">读取异常: ${err.message || err}</div>`;
  }
}

function toggleDrawer(force) {
  state.browsingOpen = typeof force === "boolean" ? force : !state.browsingOpen;
  drawer.classList.toggle("open", state.browsingOpen);
  if (state.browsingOpen) {
    loadRecentImages().then(() => browseDirectory(state.projectDir || dirInput.value.trim()));
  }
}

async function exportAndDispatch(copyOnly = false) {
  if (!state.imagePath) {
    showToast("请先选择或打开一张图片", "error");
    return;
  }
  const globalNote = globalNoteInput.value.trim();
  if (state.boxes.length === 0 && !globalNote) {
    showToast("请先在图片上框选至少一个区域，或在下方填写整图修改说明", "error", 3600);
    return;
  }

  setBusy(true, "正在生成红框标号图与坐标...");
  try {
    const res = await app.callServerTool({
      name: "app_export_annotations",
      arguments: {
        imagePath: state.imagePath,
        baseImagePath: state.baseImagePath || undefined,
        refImagePaths: state.refImages.map((r) => r.path),
        globalNote,
        sizeTier: sizeTierSelect.value,
        thinkingLevel: thinkingSelect ? thinkingSelect.value : "auto",
        stylePreset: stylePresetSelect.value,
        restoreComposite: restoreCheck.checked,
        boxes: state.boxes.map((b) => ({
          x1: b.x1,
          y1: b.y1,
          x2: b.x2,
          y2: b.y2,
          tag: b.tag || "",
          instruction: b.instruction || "",
        })),
      },
    });
    const data = res.structuredContent || {};
    if (!data.ok) {
      showToast(data.error || "导出标注失败", "error", 4500);
      return;
    }

    if (!copyOnly && state.canMessage) {
      setBusy(true, "正在发送给当前对话...");
      const msgRes = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: data.message }],
      });
      if (msgRes?.isError) {
        await copyTextFallback(data.message);
        showToast("已保存标号图；自动发送被拦截，指令已复制到剪贴板，请直接粘贴发送。", "warn", 5000);
      } else {
        showToast(`已发送 ${data.boxCount} 处框选修改到对话，AI 即将开始出图！`, "success", 4200);
      }
    } else {
      const copied = await copyTextFallback(data.message);
      if (state.canUpdateContext) {
        try {
          await app.updateModelContext({ content: [{ type: "text", text: data.message }] });
        } catch {
          // ignore
        }
      }
      showToast(
        copied
          ? `已保存标号图并复制改图指令（${data.boxCount} 个区域），可直接粘贴到对话！`
          : `已保存标号图：${data.annotatedImagePath}`,
        "success",
        4500
      );
    }
  } catch (err) {
    showToast(`提交失败: ${err.message || err}`, "error", 5000);
  } finally {
    setBusy(false);
  }
}

async function copyTextFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

// Canvas mouse interactions
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener("pointerdown", (e) => {
  if (!state.imgEl) return;
  canvas.setPointerCapture(e.pointerId);

  const isPan = state.tool === "pan" || state.spaceHeld || e.button === 1 || e.button === 2;
  if (isPan) {
    state.dragMode = "pan";
    state.dragStartClient = { x: e.clientX, y: e.clientY };
    state.dragStartOffset = { x: state.offsetX, y: state.offsetY };
    canvasWrap.style.cursor = "grabbing";
    return;
  }

  if (e.button !== 0) return;

  const hit = hitTestBox(e.clientX, e.clientY);
  if (hit) {
    state.selectedUid = hit.box.uid;
    state.dragMode = hit.mode;
    state.resizeCorner = hit.corner;
    state.dragStartImg = clientToNorm(e.clientX, e.clientY);
    state.dragOrigBox = { ...hit.box };
    renderBoxList();
    draw();
    return;
  }

  // Start drawing a new semi-transparent box
  const pt = clientToNorm(e.clientX, e.clientY);
  const nx = clamp01(pt.x);
  const ny = clamp01(pt.y);
  state.dragMode = "create";
  state.draftBox = { x1: nx, y1: ny, x2: nx, y2: ny };
  draw();
});

canvas.addEventListener("pointermove", (e) => {
  if (!state.imgEl) return;

  if (!state.dragMode) {
    if (state.tool === "pan" || state.spaceHeld) {
      canvasWrap.style.cursor = "grab";
    } else {
      const hit = hitTestBox(e.clientX, e.clientY);
      if (hit?.mode === "resize") {
        canvasWrap.style.cursor = hit.corner === "tl" || hit.corner === "br" ? "nwse-resize" : "nesw-resize";
      } else if (hit?.mode === "move") {
        canvasWrap.style.cursor = "move";
      } else {
        canvasWrap.style.cursor = "crosshair";
      }
    }
    return;
  }

  if (state.dragMode === "pan") {
    state.offsetX = state.dragStartOffset.x + (e.clientX - state.dragStartClient.x);
    state.offsetY = state.dragStartOffset.y + (e.clientY - state.dragStartClient.y);
    draw();
    return;
  }

  const pt = clientToNorm(e.clientX, e.clientY);
  if (state.dragMode === "create" && state.draftBox) {
    state.draftBox.x2 = clamp01(pt.x);
    state.draftBox.y2 = clamp01(pt.y);
    draw();
    return;
  }

  if (state.dragMode === "move" && state.dragOrigBox) {
    const b = state.boxes.find((x) => x.uid === state.selectedUid);
    if (!b) return;
    const dx = pt.x - state.dragStartImg.x;
    const dy = pt.y - state.dragStartImg.y;
    const w = state.dragOrigBox.x2 - state.dragOrigBox.x1;
    const h = state.dragOrigBox.y2 - state.dragOrigBox.y1;
    let nx1 = Math.max(0, Math.min(1 - w, state.dragOrigBox.x1 + dx));
    let ny1 = Math.max(0, Math.min(1 - h, state.dragOrigBox.y1 + dy));
    b.x1 = nx1;
    b.y1 = ny1;
    b.x2 = nx1 + w;
    b.y2 = ny1 + h;
    draw();
    return;
  }

  if (state.dragMode === "resize" && state.dragOrigBox) {
    const b = state.boxes.find((x) => x.uid === state.selectedUid);
    if (!b) return;
    const nx = clamp01(pt.x);
    const ny = clamp01(pt.y);
    let { x1, y1, x2, y2 } = state.dragOrigBox;
    if (state.resizeCorner.includes("l")) x1 = nx;
    if (state.resizeCorner.includes("r")) x2 = nx;
    if (state.resizeCorner.includes("t")) y1 = ny;
    if (state.resizeCorner.includes("b")) y2 = ny;
    b.x1 = Math.min(x1, x2);
    b.x2 = Math.max(x1, x2);
    b.y1 = Math.min(y1, y2);
    b.y2 = Math.max(y1, y2);
    draw();
  }
});

canvas.addEventListener("pointerup", (e) => {
  if (state.dragMode === "create" && state.draftBox) {
    const x1 = Math.min(state.draftBox.x1, state.draftBox.x2);
    const y1 = Math.min(state.draftBox.y1, state.draftBox.y2);
    const x2 = Math.max(state.draftBox.x1, state.draftBox.x2);
    const y2 = Math.max(state.draftBox.y1, state.draftBox.y2);
    state.draftBox = null;
    if (x2 - x1 > 0.01 && y2 - y1 > 0.01) {
      const uid = state.nextUid++;
      state.boxes.push({ uid, x1, y1, x2, y2, tag: "", instruction: "" });
      state.selectedUid = uid;
      renderBoxList(uid);
      renderLexiconHeader();
      maybeAutoRecommendThinking();
    }
  } else if (state.dragMode === "move" || state.dragMode === "resize") {
    renderBoxList();
  }
  state.dragMode = null;
  state.resizeCorner = null;
  state.dragOrigBox = null;
  if (canvas.hasPointerCapture(e.pointerId)) {
    canvas.releasePointerCapture(e.pointerId);
  }
  canvasWrap.style.cursor = state.tool === "pan" || state.spaceHeld ? "grab" : "crosshair";
  draw();
});

canvasWrap.addEventListener(
  "wheel",
  (e) => {
    if (!state.imgEl) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoomAt(state.scale * factor, e.clientX, e.clientY);
  },
  { passive: false }
);

window.addEventListener("keydown", (e) => {
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (e.code === "Space" && !inInput) {
    e.preventDefault();
    state.spaceHeld = true;
    canvasWrap.style.cursor = "grab";
  } else if ((e.key === "Delete" || e.key === "Backspace") && !inInput && state.selectedUid != null) {
    e.preventDefault();
    deleteBox(state.selectedUid);
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    state.spaceHeld = false;
    canvasWrap.style.cursor = state.tool === "pan" ? "grab" : "crosshair";
  }
});

// Toolbar button wiring
btnBoxTool.addEventListener("click", () => setTool("box"));
btnPanTool.addEventListener("click", () => setTool("pan"));
$("btnZoomOut").addEventListener("click", () => setZoomAt(state.scale / 1.25));
$("btnZoomIn").addEventListener("click", () => setZoomAt(state.scale * 1.25));
$("btnFit").addEventListener("click", () => fitToView());
btnUndo.addEventListener("click", () => {
  if (!state.boxes.length) return;
  const removed = state.boxes.pop();
  if (state.selectedUid === removed.uid) {
    state.selectedUid = state.boxes.length ? state.boxes[state.boxes.length - 1].uid : null;
  }
  renderBoxList();
  draw();
});
btnClear.addEventListener("click", () => {
  state.boxes = [];
  state.selectedUid = null;
  renderBoxList();
  draw();
});

btnCompare.addEventListener("pointerdown", () => {
  state.comparingBase = true;
  draw();
});
const stopCompare = () => {
  if (state.comparingBase) {
    state.comparingBase = false;
    draw();
  }
};
btnCompare.addEventListener("pointerup", stopCompare);
btnCompare.addEventListener("pointerleave", stopCompare);

$("btnPickFile").addEventListener("click", () => pickFileViaDialog());
$("btnEmptyPick").addEventListener("click", () => pickFileViaDialog());
$("btnDrawerPick").addEventListener("click", () => pickFileViaDialog());
$("btnEmptyBrowse").addEventListener("click", () => toggleDrawer(true));
$("btnBrowse").addEventListener("click", () => toggleDrawer());
$("btnCloseDrawer").addEventListener("click", () => toggleDrawer(false));
btnDirUp.addEventListener("click", () => {
  if (state.parentDir) browseDirectory(state.parentDir);
});
$("btnScanDir").addEventListener("click", () => browseDirectory(dirInput.value.trim()));
dirInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") browseDirectory(dirInput.value.trim());
});
$("btnOpenDirect").addEventListener("click", () => {
  const p = directPathInput.value.trim();
  if (p) {
    toggleDrawer(false);
    openImageByPath(p, "");
  }
});
directPathInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const p = directPathInput.value.trim();
    if (p) {
      toggleDrawer(false);
      openImageByPath(p, "");
    }
  }
});

btnSend.addEventListener("click", () => exportAndDispatch(false));
btnCopy.addEventListener("click", () => exportAndDispatch(true));
if (sizeTierSelect) {
  sizeTierSelect.addEventListener("change", () => updateSendButtonLabel());
}
if (thinkingSelect) {
  thinkingSelect.addEventListener("change", () => {
    state.thinkingTouched = true;
  });
}
if (btnAddRef) {
  btnAddRef.addEventListener("click", () => addReferenceImageViaDialog());
}

const ONLINE_UPGRADE_CMD = "irm https://raw.githubusercontent.com/joyuan-coder/joyuan-annotator/main/scripts/install.ps1 | iex";

function renderUpdateUI() {
  const info = state.updateInfo;
  if (!btnUpdateBadge || !info || !info.hasUpdate) {
    if (btnUpdateBadge) btnUpdateBadge.style.display = "none";
    return;
  }
  btnUpdateBadge.textContent = `↑ 新版 v${info.latestVersion}`;
  btnUpdateBadge.style.display = "inline-flex";
  if (updatePopTitle) updatePopTitle.textContent = `发现新版本 v${info.latestVersion}`;
  if (updatePopVer) updatePopVer.textContent = `当前 v${info.currentVersion} → 最新 v${info.latestVersion}（升级不覆盖本地配置）`;
  if (updatePopNotes) {
    updatePopNotes.textContent = info.releaseNotes || `前往发布页查看更新详情：${info.releaseUrl || ""}`;
  }
  if (btnApplyUpdate) {
    btnApplyUpdate.style.display = info.downloadUrl ? "inline-flex" : "none";
  }
}

async function checkForUpdates(force = false) {
  try {
    const res = await app.callServerTool({
      name: "app_check_update",
      arguments: { force },
    });
    const data = res?.structuredContent;
    if (data?.ok && data?.hasUpdate) {
      state.updateInfo = data;
      renderUpdateUI();
    }
  } catch {
    // silent fail
  }
}

async function applyOneClickUpdate() {
  const info = state.updateInfo;
  if (!info?.downloadUrl || state.updating) return;
  state.updating = true;
  if (btnApplyUpdate) {
    btnApplyUpdate.disabled = true;
    btnApplyUpdate.textContent = "正在下载并更新...";
  }
  try {
    const res = await app.callServerTool({
      name: "app_apply_update",
      arguments: {
        downloadUrl: info.downloadUrl,
        latestVersion: info.latestVersion || "",
      },
    });
    const data = res?.structuredContent || {};
    if (!data.ok) {
      showToast(data.error || "一键更新失败，请复制升级命令手动更新", "error", 4500);
      if (btnApplyUpdate) {
        btnApplyUpdate.disabled = false;
        btnApplyUpdate.textContent = "立即一键更新";
      }
      return;
    }
    if (btnApplyUpdate) {
      btnApplyUpdate.textContent = "已更新，请重启 Antigravity";
    }
    if (btnUpdateBadge) btnUpdateBadge.style.display = "none";
    showToast(`已成功升级到 v${data.updatedTo || info.latestVersion}（保留本地配置），重启 Antigravity 后生效`, "success", 5000);
  } catch (err) {
    showToast(`更新异常：${err?.message || err}`, "error", 4500);
    if (btnApplyUpdate) {
      btnApplyUpdate.disabled = false;
      btnApplyUpdate.textContent = "立即一键更新";
    }
  } finally {
    state.updating = false;
  }
}

if (btnUpdateBadge) {
  btnUpdateBadge.addEventListener("click", () => {
    if (updatePopover) updatePopover.classList.toggle("open");
  });
}
if (btnCloseUpdate) {
  btnCloseUpdate.addEventListener("click", () => {
    if (updatePopover) updatePopover.classList.remove("open");
  });
}
if (btnApplyUpdate) {
  btnApplyUpdate.addEventListener("click", () => applyOneClickUpdate());
}
if (btnCopyUpdateCmd) {
  btnCopyUpdateCmd.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ONLINE_UPGRADE_CMD);
      showToast("已复制在线升级命令到剪贴板", "success", 2500);
    } catch {
      showToast(`请手动复制：${ONLINE_UPGRADE_CMD}`, "info", 4500);
    }
  });
}

function setLexiconOpen(open, focusSearch = false) {
  state.lexiconOpen = Boolean(open);
  if (lexiconPanel) lexiconPanel.classList.toggle("open", state.lexiconOpen);
  if (btnLexicon) {
    btnLexicon.classList.toggle("active", state.lexiconOpen);
    btnLexicon.textContent = state.lexiconOpen ? "✨ 收起词库 ▴" : "✨ 词库助手 ▾";
  }
  if (state.lexiconOpen) {
    renderLexicon();
    if (focusSearch && lexSearchInput) {
      requestAnimationFrame(() => lexSearchInput.focus());
    }
  }
}

if (btnLexicon) {
  btnLexicon.addEventListener("click", () => {
    setLexiconOpen(!state.lexiconOpen, !state.lexiconOpen);
  });
}
if (lexSearchInput) {
  lexSearchInput.addEventListener("input", () => {
    state.lexQuery = lexSearchInput.value;
    renderLexicon();
  });
}
if (lexFormatBtn) {
  lexFormatBtn.addEventListener("click", () => {
    const order = ["both", "zh", "en"];
    state.lexFormat = order[(order.indexOf(state.lexFormat) + 1) % order.length];
    renderLexiconHeader();
  });
}
if (lexTargetBtn) {
  lexTargetBtn.addEventListener("click", () => {
    state.lexTarget = state.lexTarget === "global" ? "auto" : "global";
    renderLexiconHeader();
  });
}

new ResizeObserver(() => resizeCanvas()).observe(canvasWrap);

// Initialize MCP App SDK (register handlers BEFORE connect!)
const app = new App({ name: "JOYUAN 改图画板", version: "1.3.0" }, {});

function handleToolPayload(structured) {
  if (!structured || typeof structured !== "object") return;
  if (Array.isArray(structured.customLexicon)) {
    state.customLexicon = structured.customLexicon;
    if (state.lexiconOpen) renderLexicon();
  }
  if (structured.projectDir) {
    state.projectDir = structured.projectDir;
    dirInput.value = structured.projectDir;
  }
  if (Array.isArray(structured.recentImages) && structured.recentImages.length) {
    state.recentImages = structured.recentImages;
    renderEmptyRecentList();
  }
  if (structured.imagePath) {
    openImageByPath(structured.imagePath, structured.baseImagePath || "");
  } else if (!state.recentImages.length) {
    loadRecentImages();
  }
}

app.ontoolinput = ({ arguments: args }) => {
  if (args?.imagePath) {
    fileTitle.textContent = "正在载入图片...";
  }
};

app.ontoolresult = (result) => {
  handleToolPayload(result?.structuredContent);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  try {
    await app.connect();
    const hctx = app.getHostContext();
    if (hctx?.theme) applyDocumentTheme(hctx.theme);
    if (hctx?.styles?.variables) applyHostStyleVariables(hctx.styles.variables);
    updateCapabilitiesUI();
    // Preload recent generated images and optional custom lexicon on first open
    app
      .callServerTool({ name: "app_get_lexicon", arguments: {} })
      .then((res) => {
        const list = res?.structuredContent?.customLexicon;
        if (Array.isArray(list) && list.length) {
          state.customLexicon = list;
          if (state.lexiconOpen) renderLexicon();
        }
      })
      .catch(() => {});
    checkForUpdates(false);
    if (!state.imagePath) {
      loadRecentImages();
    }
  } catch (err) {
    console.error("MCP App connect failed:", err);
  }
  resizeCanvas();
  renderBoxList();
  renderLexicon();
}

boot();

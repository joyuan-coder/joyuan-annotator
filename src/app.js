import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { LEXICON_CATEGORIES, BUILTIN_LEXICON } from "./prompt_lexicon.mjs";
import {
  extractImageData,
  sampleHexAt,
  magicWandSelect,
  maskToColoredCanvas,
  maskToBinaryDataUrl,
  computeRegionBbox,
  hitTestRegion,
} from "./mask_engine.mjs";

const BOX_COLORS = [
  { hex: "#ef4444", rgb: [239, 68, 68], fill: "rgba(239, 68, 68, 0.16)", activeFill: "rgba(239, 68, 68, 0.25)" },
  { hex: "#f97316", rgb: [249, 115, 22], fill: "rgba(249, 115, 22, 0.16)", activeFill: "rgba(249, 115, 22, 0.25)" },
  { hex: "#3b82f6", rgb: [59, 130, 246], fill: "rgba(59, 130, 246, 0.16)", activeFill: "rgba(59, 130, 246, 0.25)" },
  { hex: "#10b981", rgb: [16, 185, 129], fill: "rgba(16, 185, 129, 0.16)", activeFill: "rgba(16, 185, 129, 0.25)" },
  { hex: "#a855f7", rgb: [168, 85, 247], fill: "rgba(168, 85, 247, 0.16)", activeFill: "rgba(168, 85, 247, 0.25)" },
  { hex: "#ec4899", rgb: [236, 72, 153], fill: "rgba(236, 72, 153, 0.16)", activeFill: "rgba(236, 72, 153, 0.25)" },
];

const QUICK_TAGS = ["换材质", "删杂物", "调灯光", "改造型", "去文字", "保原片肌理"];
const SHAPE_LABELS = { rect: "框选", polygon: "多边形", brush: "画笔", wand: "魔棒", pin: "引线点选", light_strip: "矢量光带" };
const SPLIT_LAYER_PRESETS = ["背景/天空", "建筑墙顶", "地面", "软装家具", "绿植配景", "招牌文字"];
const ASPECT_RATIO_TABLE = [
  ["16:9", 16 / 9],
  ["3:2", 3 / 2],
  ["4:3", 4 / 3],
  ["5:4", 5 / 4],
  ["1:1", 1],
  ["4:5", 4 / 5],
  ["3:4", 3 / 4],
  ["2:3", 2 / 3],
  ["9:16", 9 / 16],
  ["21:9", 21 / 9],
  ["4:1", 4],
  ["1:4", 0.25],
];
const ASPECT_RATIO_MAP = Object.fromEntries(ASPECT_RATIO_TABLE);

function inferAspectRatio(w, h) {
  if (!w || !h) return "16:9";
  const ratio = w / h;
  let best = "16:9";
  let bestDiff = Infinity;
  for (const [name, target] of ASPECT_RATIO_TABLE) {
    const diff = Math.abs(Math.log(ratio / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = name;
    }
  }
  return best;
}

const state = {
  imagePath: "",
  baseImagePath: "",
  projectDir: "",
  imageName: "",
  origWidth: 0,
  origHeight: 0,
  origAspectRatio: "",
  aspectRatio: "auto",
  imgEl: null,
  imgDataCache: null,
  baseImgEl: null,
  comparingBase: false,
  splitCompare: false,
  splitRatio: 0.5,
  alignGrid: false,

  idMapPath: "",
  idMapImgEl: null,
  idMapDataCache: null,
  idMapOpacity: 0.48,
  wandSource: "image", // "image" | "idmap"
  wandDirectAllowed: false,

  engineMode: "banana3", // "comfy_route_c" | "banana3" | "standard"
  engineUserOverride: false,
  engineStatus: null,
  comfyEditType: "auto", // "auto" | "object" | "material" | "lighting"
  comfyAiStrength: "",
  comfyFast: true,
  comfyRelight: false,

  taskMode: "edit", // "edit" | "cutout" | "split" | "segment"
  splitLayers: ["建筑墙顶", "地面", "软装家具", "绿植配景"],

  tool: "box", // "box" | "protect" | "pin" | "polygon" | "brush" | "light" | "wand" | "arrow" | "pan" | "eyedropper"
  prevToolBeforeEyedropper: "box",
  eyedropperTargetUid: null,
  spaceHeld: false,
  scale: 1,
  offsetX: 0,
  offsetY: 0,

  boxes: [], // [{ uid, role?, shape, x1, y1, x2, y2, points?, strokes?, line?, lightMeta?, maskDataUrl?, wandMeta?, _mask?, _maskWidth?, _maskHeight?, _overlayCanvas?, arrow?, hexColor?, tag, instruction }]
  selectedUid: null,
  nextUid: 1,

  dragMode: null, // null | "split" | "create" | "move" | "resize" | "pan" | "brush" | "arrow" | "light-create" | "light-endpoint" | "light-move"
  resizeCorner: null, // "tl" | "tr" | "bl" | "br" | "start" | "end"
  dragStartClient: { x: 0, y: 0 },
  dragStartImg: { x: 0, y: 0 },
  dragStartOffset: { x: 0, y: 0 },
  dragOrigBox: null,
  draftBox: null,
  draftLightStrip: null, // { x1, y1, x2, y2 }
  draftPolygon: [], // [[nx, ny], ...]
  cursorNorm: null,
  brushRadiusPx: 26,
  lightIntensity: 100,
  lightWidthPx: 18,
  lightGizmo: {
    enabled: false,
    azimuth: -45,
    elevation: 38,
    tempK: 3000,
    intensity: 90,
    style: "morning_left",
  },
  diskHistorySnapshots: [],
  draftSnapshots: [],
  draftStroke: null,
  wandTolerance: 24,
  wandContiguous: true,
  draftArrow: null, // { boxUid, fromX, fromY, toX, toY }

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
  refImages: [], // [{ path, name, role: "material" | "font" }]
  guardSwitches: ["lock_geometry"],
  recipeHint: "",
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
const btnProtectTool = $("btnProtectTool");
const btnPinTool = $("btnPinTool");
const btnPolyTool = $("btnPolyTool");
const btnBrushTool = $("btnBrushTool");
const btnLightTool = $("btnLightTool");
const btnWandTool = $("btnWandTool");
const btnArrowTool = $("btnArrowTool");
const btnPanTool = $("btnPanTool");

const subToolbar = $("subToolbar");
const subProtect = $("subProtect");
const subPoly = $("subPoly");
const subPin = $("subPin");
const pinKindSelect = $("pinKindSelect");
const subBrush = $("subBrush");
const subLight = $("subLight");
const lightTempSelect = $("lightTempSelect");
const lightDirSelect = $("lightDirSelect");
const lightIntensityRange = $("lightIntensityRange");
const lightIntensityVal = $("lightIntensityVal");
const lightWidthRange = $("lightWidthRange");
const btnLightSyncAll = $("btnLightSyncAll");
const btnSubLightGizmo = $("btnSubLightGizmo");
const btnLightGizmo = $("btnLightGizmo");
const lightGizmoPanel = $("lightGizmoPanel");
const lightGizmoEnable = $("lightGizmoEnable");
const lightGizmoReadout = $("lightGizmoReadout");
const btnLightGizmoReset = $("btnLightGizmoReset");
const lightGizmoSvg = $("lightGizmoSvg");
const gizmoAzRange = $("gizmoAzRange");
const gizmoElRange = $("gizmoElRange");
const gizmoIntRange = $("gizmoIntRange");
const gizmoTempRow = $("gizmoTempRow");
const gizmoPresetRow = $("gizmoPresetRow");
const lightGizmoPreview = $("lightGizmoPreview");
const btnMatQuick = $("btnMatQuick");
const matQuickPanel = $("matQuickPanel");
const matToneSelect = $("matToneSelect");
const matFinishSelect = $("matFinishSelect");
const matChipGrid = $("matChipGrid");
const subWand = $("subWand");
const subArrow = $("subArrow");
const subEyedropper = $("subEyedropper");
const brushSizeRange = $("brushSizeRange");
const brushSizeVal = $("brushSizeVal");
const wandTolRange = $("wandTolRange");
const wandTolVal = $("wandTolVal");
const wandGlobalCheck = $("wandGlobalCheck");
const btnLoadIdMap = $("btnLoadIdMap");
const idMapControls = $("idMapControls");
const btnWandSource = $("btnWandSource");
const idMapAlphaRange = $("idMapAlphaRange");
const btnClearIdMap = $("btnClearIdMap");

const modeBar = $("modeBar");
const modeExtraPanel = $("modeExtraPanel");
const guardSwitchBar = $("guardSwitchBar");
const restoreCompositeRow = $("restoreCompositeRow");

const wandGuideCard = $("wandGuideCard");
const btnGuideImportIdMap = $("btnGuideImportIdMap");
const btnGuideGenIdMap = $("btnGuideGenIdMap");
const btnGuideDirectWand = $("btnGuideDirectWand");

const btnEngineBadge = $("btnEngineBadge");
const engineMiniHint = $("engineMiniHint");
const enginePopover = $("enginePopover");
const btnCloseEngine = $("btnCloseEngine");
const engineMetaSummary = $("engineMetaSummary");
const engineDetectHint = $("engineDetectHint");
const btnModeComfyC = $("btnModeComfyC");
const btnModeBanana3 = $("btnModeBanana3");
const btnModeStandard = $("btnModeStandard");
const comfyOptRow = $("comfyOptRow");
const comfyEditTypeSelect = $("comfyEditType");
const comfyAiStrengthSelect = $("comfyAiStrength");
const comfyFastCheck = $("comfyFastCheck");
const comfyRelightCheck = $("comfyRelightCheck");
const engineApiWarn = $("engineApiWarn");
const btnEngineAuto = $("btnEngineAuto");
const thinkingWrap = $("thinkingWrap");
const versionBadge = $("versionBadge");
const btnCheckUpdateNow = $("btnCheckUpdateNow");

const btnCompare = $("btnCompare");
const btnSplitCompare = $("btnSplitCompare");
const btnAlignGrid = $("btnAlignGrid");
const btnHistorySnap = $("btnHistorySnap");
const historyPopover = $("historyPopover");
const btnCloseHistory = $("btnCloseHistory");
const btnSaveDraftSnap = $("btnSaveDraftSnap");
const historyList = $("historyList");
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
const aspectRatioSelect = $("aspectRatio");
const aspectExpandBadge = $("aspectExpandBadge");
const stylePresetSelect = $("stylePreset");
const thinkingSelect = $("thinkingLevel");
const btnAddRef = $("btnAddRef");
const refChipRow = $("refChipRow");
const restoreCheck = $("restoreComposite");
const restoreCompositeLabel = $("restoreCompositeLabel");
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

function getAspectState() {
  const allowChange = state.taskMode === "edit" || state.taskMode === "cutout";
  const selected = allowChange ? (aspectRatioSelect?.value || state.aspectRatio || "auto") : "auto";
  const origRatio = state.origWidth && state.origHeight ? state.origWidth / state.origHeight : null;
  const origLabel = state.origAspectRatio || (origRatio ? inferAspectRatio(state.origWidth, state.origHeight) : "");
  const targetVal = selected !== "auto" ? ASPECT_RATIO_MAP[selected] : null;
  const isChanged = Boolean(
    targetVal &&
      origRatio &&
      (selected !== origLabel || Math.abs(Math.log(origRatio / targetVal)) > 0.04)
  );
  return { allowChange, selected, origLabel, origRatio, targetVal, isChanged };
}

function getOutpaintBoxInImageSpace() {
  if (!state.imgEl) return null;
  const aspectSt = getAspectState();
  if (!aspectSt.isChanged || !aspectSt.targetVal) return null;
  const iw = state.imgEl.naturalWidth;
  const ih = state.imgEl.naturalHeight;
  if (!iw || !ih) return null;
  const origR = iw / ih;
  const targetR = aspectSt.targetVal;
  let outW = iw;
  let outH = ih;
  let padX = 0;
  let padY = 0;
  if (targetR > origR) {
    outW = ih * targetR;
    padX = (outW - iw) / 2;
  } else {
    outH = iw / targetR;
    padY = (outH - ih) / 2;
  }
  return { x: -padX, y: -padY, w: outW, h: outH, padX, padY, targetLabel: aspectSt.selected };
}

function updateAspectUI() {
  const aspectSt = getAspectState();
  if (aspectRatioSelect) {
    const autoOpt = aspectRatioSelect.querySelector('option[value="auto"]');
    if (autoOpt) {
      autoOpt.textContent = aspectSt.origLabel ? `原图比例 (${aspectSt.origLabel})` : "原图比例（自动）";
    }
    aspectRatioSelect.disabled = !aspectSt.allowChange;
    if (!aspectSt.allowChange) {
      aspectRatioSelect.title = "拆图层 / 材质通道模式需严格保持原图 1:1 比例";
    } else {
      aspectRatioSelect.title = "默认识别并保持原图比例；切换其他比例时，画布自动显示虚线扩图框，缺失画面由 AI 自然延伸补全";
    }
  }
  if (aspectExpandBadge) {
    if (aspectSt.isChanged && aspectSt.origLabel) {
      aspectExpandBadge.textContent = `↔ AI 扩图 ${aspectSt.origLabel} → ${aspectSt.selected}`;
      aspectExpandBadge.classList.add("show");
    } else {
      aspectExpandBadge.textContent = "";
      aspectExpandBadge.classList.remove("show");
    }
  }
  if (restoreCheck && restoreCompositeRow) {
    const conflict = state.taskMode === "edit" && aspectSt.isChanged;
    restoreCheck.disabled = conflict;
    if (conflict) restoreCheck.checked = false;
    restoreCompositeRow.classList.toggle("disabled", conflict);
    if (restoreCompositeLabel) {
      restoreCompositeLabel.textContent = conflict
        ? `画幅已调整（${aspectSt.origLabel} → ${aspectSt.selected}），AI 自动扩图，已关闭原片回贴`
        : "改完后选区外自动回贴原片像素（保原片清晰度）";
    }
  }
  updateSendButtonLabel();
}

function updateSendButtonLabel() {
  const tier = (sizeTierSelect?.value || "1K").toUpperCase();
  const isHighTier = tier === "4K" || tier === "8K";
  btnSend.classList.toggle("high-tier", isHighTier);
  const aspectSt = getAspectState();
  const isComfy = state.engineMode === "comfy_route_c";
  let modeActionText =
    {
      edit: isComfy ? "路线 C 免费局改" : "开始改图",
      cutout: "透明抠图",
      split: "一键拆图层",
      segment: "生成通道图",
    }[state.taskMode] || "开始改图";

  if (state.taskMode === "edit" && aspectSt.isChanged) {
    modeActionText = state.boxes.length === 0 ? `扩图至 ${aspectSt.selected}` : `改图并扩至 ${aspectSt.selected}`;
  }

  if (state.canMessage) {
    btnSend.textContent = !isComfy && isHighTier
      ? `发送到对话 · ${modeActionText}（确认 ${tier}）`
      : `发送到对话 · ${modeActionText}`;
    btnSend.title = isComfy
      ? "导出精确黑白蒙版与局改参数，发回当前对话优先走路线 C 免费出图（离线自动回退路线 A）"
      : isHighTier
      ? `高分辨率档位（${tier}）消耗较高，请确认参数与标注区域`
      : "自动导出引导图、黑白蒙版与精确坐标，直接发回当前对话触发出图";
  } else {
    btnSend.textContent = !isComfy && isHighTier
      ? `导出并复制 · ${modeActionText}（${tier}）`
      : `导出并复制 · ${modeActionText}`;
    btnSend.title = "当前为独立全局视图，将导出标注图与蒙版并复制指令到剪贴板";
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
    state.taskMode !== "edit" ||
    getAspectState().isChanged ||
    state.boxes.length >= 2 ||
    state.refImages.length > 0 ||
    state.boxes.some(
      (b) =>
        (b.shape && b.shape !== "rect") ||
        Boolean(b.arrow) ||
        Boolean(b.hexColor) ||
        b.tag === "保原片肌理" ||
        b.tag === "去文字"
    );
  if (needHigh && thinkingSelect.value !== "high") {
    thinkingSelect.value = "high";
    if (!state.autoHighNotified) {
      state.autoHighNotified = true;
      showToast("复杂蒙版 / 多区 / 透明通道任务，已自动推荐深度思考（high）", "info", 2200);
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
    chip.title = `${item.path}\n点击左侧小标签可切换「材质参考」/「字体样式参考」`;

    const roleBtn = document.createElement("button");
    roleBtn.type = "button";
    const isFont = item.role === "font";
    roleBtn.className = `ref-role-pill${isFont ? " font" : ""}`;
    roleBtn.textContent = isFont ? "字体" : "材质";
    roleBtn.title = "点击切换参考图用途：材质软装参考 ↔ 字体样式参考";
    roleBtn.addEventListener("click", () => {
      item.role = item.role === "font" ? "material" : "font";
      renderRefChips();
      showToast(`已将参考图切换为：${item.role === "font" ? "自定义字体参考" : "材质/软装参考"}`, "info", 1800);
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "ref-chip-name";
    nameSpan.textContent = `${item.name}`;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "ref-chip-del";
    delBtn.textContent = "×";
    delBtn.title = "移除此参考图";
    delBtn.addEventListener("click", () => {
      state.refImages = state.refImages.filter((_, i) => i !== idx);
      renderRefChips();
    });

    chip.appendChild(roleBtn);
    chip.appendChild(nameSpan);
    chip.appendChild(delBtn);
    refChipRow.appendChild(chip);
  });
}

async function addReferenceImageViaDialog() {
  if (state.busy) return;
  if (state.refImages.length >= 3) {
    showToast("最多支持挂载 3 张材质/字体参考图", "warn", 2400);
    return;
  }
  setBusy(true, "正在选择参考图...");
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
      showToast("不能把待改原图本身挂为参考图", "warn", 2600);
      return;
    }
    if (state.refImages.some((r) => r.path.toLowerCase() === picked.toLowerCase())) {
      showToast("该参考图已挂载", "info", 1800);
      return;
    }
    const baseName = picked.split(/[\\/]/).pop() || picked;
    state.refImages.push({ path: picked, name: baseName, role: "material" });
    renderRefChips();
    maybeAutoRecommendThinking();
    showToast(`已挂载参考图：${baseName}（点“材质”标签可切“字体”）`, "success", 2400);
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

function getNormalizedBrushRadius() {
  const minPreview = Math.max(200, Math.min(state.imgEl?.naturalWidth || 1000, state.imgEl?.naturalHeight || 1000));
  return Math.max(0.004, Math.min(0.12, state.brushRadiusPx / minPreview));
}

function getCurrentLightMeta() {
  const [kelvin, colorHex, label] = (lightTempSelect?.value || "3000K|#ffe1a8|3000K 暖白").split("|");
  const direction = lightDirSelect?.value || "双侧漫射";
  const intensity = Number(lightIntensityRange?.value || state.lightIntensity || 100);
  const widthPx = Number(lightWidthRange?.value || state.lightWidthPx || 18);
  return {
    kelvin: kelvin || "3000K",
    colorHex: (colorHex || "#FFE1A8").toUpperCase(),
    label: label || "3000K 暖白",
    direction,
    intensity,
    widthPx,
  };
}

function buildLightStripSpec(meta) {
  const m = meta || getCurrentLightMeta();
  const intensityWord = m.intensity <= 70 ? "柔和氛围光" : m.intensity >= 130 ? "明亮重点洗墙光" : "适中均匀洗墙光";
  if (m.kelvin === "OFF") {
    return {
      tag: "熄灭灯带",
      hexColor: m.colorHex || "#64748B",
      instruction:
        "精准关闭并熄灭矢量光带起止锚点路径处的灯带/灯具，恢复自然无发光的暗槽阴影深度与真实墙顶材质肌理，成图彻底移除矢量锚点与指引线",
    };
  }
  if (m.kelvin === "KEEP") {
    return {
      tag: `仅亮已有灯 · ${m.intensity}%`,
      hexColor: m.colorHex || "#FCD34D",
      instruction: `仅点亮起止锚点处原图已有的灯槽/灯具（${m.direction}，亮度 ${m.intensity}% ${intensityWord}，物理平方反比衰减），严禁新增任何额外灯具，成图彻底移除指引线`,
    };
  }
  return {
    tag: `光带 ${m.kelvin} · ${m.intensity}%`,
    hexColor: m.colorHex || "#FFE1A8",
    instruction: `沿矢量起止锚点隐蔽灯槽新增 ${m.label} 暗藏线性 LED 洗墙光带（${m.direction}，亮度 ${m.intensity}% ${intensityWord}，见光不见灯：严禁生成外露灯条实体，仅呈现柔和出光边缘与相邻材质自然衰减光晕，成图彻底移除锚点与指引线）`,
  };
}

function snapLineEndpoint(x1, y1, x2, y2, shiftKey) {
  if (!shiftKey || !state.imgEl) return { x: clamp01(x2), y: clamp01(y2) };
  const w = state.imgEl.naturalWidth || 1;
  const h = state.imgEl.naturalHeight || 1;
  const dxPx = (x2 - x1) * w;
  const dyPx = (y2 - y1) * h;
  const len = Math.hypot(dxPx, dyPx);
  if (len < 1) return { x: clamp01(x2), y: clamp01(y2) };
  const angle = Math.atan2(dyPx, dxPx);
  const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: clamp01(x1 + (Math.cos(snapped) * len) / w),
    y: clamp01(y1 + (Math.sin(snapped) * len) / h),
  };
}

function syncAllLightStrips() {
  const strips = state.boxes.filter((b) => b.role !== "protect" && b.shape === "light_strip");
  if (!strips.length) {
    showToast("画布上还没有矢量光带，请先用「光带」工具拖拽绘制", "info", 2200);
    return;
  }
  const meta = getCurrentLightMeta();
  const spec = buildLightStripSpec(meta);
  strips.forEach((b) => {
    b.lightMeta = { ...meta };
    b.tag = spec.tag;
    b.hexColor = spec.hexColor;
    b.instruction = spec.instruction;
    Object.assign(b, computeRegionBbox(b));
  });
  renderBoxList();
  draw();
  showToast(`已一键同步 ${strips.length} 条矢量光带（${meta.label} · ${meta.direction} · ${meta.intensity}%）`, "success", 2400);
}

function updateSplitAndAlignUI() {
  if (btnSplitCompare) {
    btnSplitCompare.classList.toggle("split-active", Boolean(state.splitCompare && state.baseImgEl));
    btnSplitCompare.textContent = state.splitCompare && state.baseImgEl ? "⚖️ 退出拉帘" : "⚖️ 拉帘";
  }
  if (btnAlignGrid) {
    btnAlignGrid.classList.toggle("align-active", Boolean(state.alignGrid));
  }
}

async function toggleSplitCompare() {
  if (!state.imgEl) {
    showToast("请先打开一张主图，再开启左右拉帘对比", "info", 2000);
    return;
  }
  if (state.splitCompare) {
    state.splitCompare = false;
    updateSplitAndAlignUI();
    draw();
    return;
  }
  if (!state.baseImgEl) {
    setBusy(true, "请选择一张用于左右拉帘对比的底图（如 SU 白模或上一版效果图）...");
    try {
      const picked = await app.callServerTool({
        name: "app_pick_file",
        arguments: { initialDir: state.projectDir || "" },
      });
      const p = picked?.structuredContent?.path;
      if (!p || picked?.structuredContent?.cancelled) return;
      const bRes = await app.callServerTool({
        name: "app_load_image",
        arguments: { imagePath: p, maxEdge: 1600 },
      });
      const bData = bRes?.structuredContent || {};
      if (!bData.ok || !bData.dataUrl) {
        showToast(bData.error || "对比图加载失败", "error", 3200);
        return;
      }
      state.baseImgEl = await loadImageElement(bData.dataUrl);
      state.baseImagePath = bData.path || p;
      btnCompare.style.display = "inline-flex";
    } catch (err) {
      showToast(`选图失败: ${err?.message || err}`, "error", 3200);
      return;
    } finally {
      setBusy(false);
    }
  }
  state.comparingBase = false;
  state.splitCompare = true;
  updateSplitAndAlignUI();
  draw();
  showToast("已开启原位左右拉帘对比，拖动中间白色手柄即可核验前后变化（配合「📐 对齐线」可硬检 0px 结构对齐）", "success", 3200);
}

const LIGHT_GIZMO_PRESETS = {
  morning_left: { label: "左前45°晨光", azimuth: -45, elevation: 35, tempK: 4000, intensity: 95 },
  top_noon: { label: "顶斜射午光", azimuth: 15, elevation: 68, tempK: 5600, intensity: 100 },
  golden_low: { label: "低角夕阳", azimuth: 62, elevation: 14, tempK: 2700, intensity: 110 },
  soft_north: { label: "北向柔漫射", azimuth: -15, elevation: 42, tempK: 4000, intensity: 70 },
  rim_back: { label: "侧逆轮廓光", azimuth: 135, elevation: 28, tempK: 3000, intensity: 105 },
};

function buildLightGizmoPrompts(lg) {
  const az = Math.round(lg.azimuth || 0);
  const el = Math.round(lg.elevation || 0);
  const tk = Math.round(lg.tempK || 3000);
  const inten = Math.round(lg.intensity || 90);
  const dirZh = Math.abs(az) > 110 ? "背侧逆光轮廓" : az > 25 ? "右侧主光" : az < -25 ? "左侧主光" : "正面主光";
  const dirEn = Math.abs(az) > 110 ? "back-side rim lighting" : az > 25 ? "from the right" : az < -25 ? "from the left" : "frontal";
  const shadowEn =
    Math.abs(az) > 110
      ? "creating subtle forward rim highlights and soft foreground shadows"
      : az > 25
      ? "casting soft natural shadows toward the left"
      : az < -25
      ? "casting soft natural shadows toward the right"
      : "casting balanced rearward contact shadows";
  const elZh = el >= 45 ? "高位俯照" : el <= 16 ? "低位掠射长影" : "中位自然斜照";
  const elEn = el >= 45 ? "high overhead angle" : el <= 16 ? "low raking grazing angle" : "medium diagonal architectural angle";
  return {
    promptZh: `${dirZh}（方位角 ${az}° · ${elZh} ${el}°），主光色温 ${tk}K，光强 ${inten}%`,
    promptEn: `Primary architectural key light entering ${dirEn} (azimuth ${az} deg) at a ${elEn} (elevation ${el} deg), ${tk}K color temperature, ${inten}% intensity, ${shadowEn} with physically believable inverse-square light falloff.`,
  };
}

function getTempColorHex(tempK) {
  if (tempK <= 2800) return "#f59e0b";
  if (tempK <= 3400) return "#fbbf24";
  if (tempK <= 4600) return "#fef3c7";
  return "#93c5fd";
}

function renderLightGizmo() {
  const lg = state.lightGizmo;
  if (lightGizmoEnable) lightGizmoEnable.checked = Boolean(lg.enabled);
  if (gizmoAzRange) gizmoAzRange.value = String(lg.azimuth);
  if (gizmoElRange) gizmoElRange.value = String(lg.elevation);
  if (gizmoIntRange) gizmoIntRange.value = String(lg.intensity);
  if (lightGizmoReadout) {
    lightGizmoReadout.textContent = `方位 ${lg.azimuth}° · 仰角 ${lg.elevation}° · ${lg.intensity}%`;
  }
  if (btnLightGizmo) {
    const open = Boolean(lightGizmoPanel?.classList.contains("open"));
    btnLightGizmo.classList.toggle("gizmo-on", Boolean(lg.enabled));
    btnLightGizmo.textContent = lg.enabled
      ? (open ? "☀️ 光源● ▴" : "☀️ 光源● ▾")
      : (open ? "☀️ 光源 ▴" : "☀️ 光源 ▾");
  }
  if (gizmoTempRow) {
    gizmoTempRow.querySelectorAll("[data-temp]").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.temp) === Number(lg.tempK));
    });
  }
  if (gizmoPresetRow) {
    gizmoPresetRow.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.classList.toggle("active", lg.enabled && btn.dataset.preset === lg.style);
    });
  }
  if (lightGizmoPreview) {
    if (lg.enabled) {
      const p = buildLightGizmoPrompts(lg);
      lightGizmoPreview.textContent = `已启用：${p.promptZh}`;
    } else {
      lightGizmoPreview.textContent = "未启用：拖动球面光点或点预设，即可精确指定主光入射方向与阴影落向。";
    }
  }
  if (lightGizmoSvg) {
    const cx = 70;
    const cy = 60;
    const r = 42;
    const yaw = (lg.azimuth * Math.PI) / 180;
    const pitch = (lg.elevation * Math.PI) / 180;
    const px = Math.cos(pitch) * Math.sin(yaw) * (r - 4);
    const py = -Math.sin(pitch) * (r - 4);
    const pz = Math.cos(pitch) * Math.cos(yaw) * (r - 4);
    const hx = cx + px;
    const hy = cy + py;
    const perpX = -py * 0.28;
    const perpY = px * 0.28;
    const col = lg.enabled ? getTempColorHex(lg.tempK) : "#94a3b8";
    const coneOpacity = lg.enabled ? (pz >= 0 ? 0.34 : 0.16) : 0.12;
    lightGizmoSvg.innerHTML = `
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="rgba(148,163,184,0.08)" stroke="rgba(148,163,184,0.45)" stroke-width="1.2"/>
      <ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${(r * 0.34).toFixed(1)}" fill="none" stroke="rgba(148,163,184,0.32)" stroke-width="1" stroke-dasharray="3 3"/>
      <ellipse cx="${cx}" cy="${cy}" rx="${(r * 0.42).toFixed(1)}" ry="${r}" fill="none" stroke="rgba(148,163,184,0.28)" stroke-width="1"/>
      <rect x="${cx - 9}" y="${cy - 7}" width="18" height="14" rx="2" fill="rgba(148,163,184,0.22)" stroke="rgba(148,163,184,0.65)" stroke-width="1"/>
      <polygon points="${hx.toFixed(1)},${hy.toFixed(1)} ${(cx + perpX).toFixed(1)},${(cy + perpY).toFixed(1)} ${(cx - perpX).toFixed(1)},${(cy - perpY).toFixed(1)}" fill="${col}" fill-opacity="${coneOpacity}"/>
      <line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${cx}" y2="${cy}" stroke="${col}" stroke-width="1.4" stroke-dasharray="${pz >= 0 ? "none" : "3 3"}"/>
      <circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="7.5" fill="${col}" stroke="#ffffff" stroke-width="2"/>
    `;
  }
}

function enableLightGizmoAndLinkRouteC() {
  state.lightGizmo.enabled = true;
  if (state.engineMode === "comfy_route_c") {
    state.comfyRelight = true;
    if (comfyRelightCheck) comfyRelightCheck.checked = true;
    if ((comfyEditTypeSelect?.value || state.comfyEditType) === "auto") {
      state.comfyEditType = "lighting";
      if (comfyEditTypeSelect) comfyEditTypeSelect.value = "lighting";
    }
  }
  renderLightGizmo();
  updateSendButtonLabel();
}

function buildCompactSnapshotPayload() {
  return {
    boxes: state.boxes.map((b) => ({
      role: b.role === "protect" ? "protect" : "edit",
      shape: b.shape || "rect",
      x1: b.x1,
      y1: b.y1,
      x2: b.x2,
      y2: b.y2,
      points: b.shape === "polygon" && Array.isArray(b.points) ? b.points.map((p) => [...p]) : undefined,
      strokes: b.shape === "brush" && Array.isArray(b.strokes) ? JSON.parse(JSON.stringify(b.strokes)) : undefined,
      line: b.shape === "light_strip" && b.line ? { ...b.line } : undefined,
      lightMeta: b.shape === "light_strip" && b.lightMeta ? { ...b.lightMeta } : undefined,
      pinLeader: b.shape === "pin" && b.pinLeader ? { ...b.pinLeader } : undefined,
      arrow: b.arrow ? { ...b.arrow } : null,
      hexColor: b.hexColor || "",
      refImagePath: b.refImagePath || "",
      tag: b.tag || "",
      instruction: b.instruction || "",
    })),
    globalNote: globalNoteInput?.value?.trim() || "",
    guardSwitches: [...state.guardSwitches],
    lightGizmo: { ...state.lightGizmo },
    aspectRatio: state.aspectRatio,
    sizeTier: sizeTierSelect?.value || "1K",
  };
}

function updateHistoryBadge() {
  if (!btnHistorySnap) return;
  const total = state.draftSnapshots.length + state.diskHistorySnapshots.length;
  btnHistorySnap.textContent = total > 0 ? `🕘 快照(${total})` : "🕘 快照";
}

function saveCurrentDraftSnapshot(customLabel = "") {
  const hasContent = state.boxes.length > 0 || state.lightGizmo.enabled || Boolean(globalNoteInput?.value?.trim());
  if (!hasContent) {
    if (!customLabel) showToast("当前画布暂无标注或主光源参数可保存", "info", 2000);
    return;
  }
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const editCount = state.boxes.filter((b) => b.role !== "protect").length;
  const protectCount = state.boxes.filter((b) => b.role === "protect").length;
  const firstTxt = state.boxes.find((b) => b.role !== "protect")?.tag || state.boxes.find((b) => b.role !== "protect")?.instruction || "";
  state.draftSnapshots.unshift({
    id: `draft_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
    label: customLabel || `草稿快照 ${hh}:${mm}:${ss}`,
    createdAt: `${hh}:${mm}:${ss}`,
    editCount,
    protectCount,
    summary: firstTxt.slice(0, 30) || (state.lightGizmo.enabled ? `3D主光源 ${state.lightGizmo.azimuth}°/${state.lightGizmo.elevation}°` : globalNoteInput?.value?.trim()?.slice(0, 30) || "标注草稿"),
    snapshot: buildCompactSnapshotPayload(),
  });
  if (state.draftSnapshots.length > 10) state.draftSnapshots.length = 10;
  updateHistoryBadge();
  if (historyPopover?.classList.contains("open")) renderHistoryPopover();
  if (!customLabel) showToast("已保存当前标注草稿快照，随时可一键切回", "success", 2000);
}

function applySnapshotToCanvas(snap, label = "历史快照") {
  if (!snap || typeof snap !== "object") return;
  const rawBoxes = Array.isArray(snap.boxes) ? snap.boxes : [];
  state.boxes = rawBoxes.map((b) => {
    const uid = state.nextUid++;
    const restored = {
      uid,
      role: b.role === "protect" ? "protect" : "edit",
      shape: b.shape || "rect",
      x1: clamp01(Number(b.x1 ?? 0.1)),
      y1: clamp01(Number(b.y1 ?? 0.1)),
      x2: clamp01(Number(b.x2 ?? 0.3)),
      y2: clamp01(Number(b.y2 ?? 0.3)),
      points: Array.isArray(b.points) ? b.points.map((p) => [clamp01(p[0]), clamp01(p[1])]) : undefined,
      strokes: Array.isArray(b.strokes) ? JSON.parse(JSON.stringify(b.strokes)) : undefined,
      line: b.line ? { x1: clamp01(b.line.x1), y1: clamp01(b.line.y1), x2: clamp01(b.line.x2), y2: clamp01(b.line.y2) } : undefined,
      lightMeta: b.lightMeta ? { ...b.lightMeta } : undefined,
      pinLeader: b.pinLeader ? { ...b.pinLeader } : undefined,
      arrow: b.arrow ? { ...b.arrow } : null,
      hexColor: b.hexColor || "",
      refImagePath: b.refImagePath || "",
      tag: b.tag || "",
      instruction: b.instruction || "",
    };
    if (restored.shape === "light_strip" && restored.line) {
      Object.assign(restored, computeRegionBbox(restored));
    }
    return restored;
  });
  state.selectedUid = state.boxes.length ? state.boxes[state.boxes.length - 1].uid : null;
  if (globalNoteInput && typeof snap.globalNote === "string") {
    globalNoteInput.value = snap.globalNote;
  }
  if (Array.isArray(snap.guardSwitches) && snap.guardSwitches.length) {
    state.guardSwitches = [...snap.guardSwitches];
    renderGuardSwitchBar();
  }
  if (snap.lightGizmo && typeof snap.lightGizmo === "object") {
    state.lightGizmo = {
      enabled: Boolean(snap.lightGizmo.enabled),
      azimuth: Number(snap.lightGizmo.azimuth ?? -45),
      elevation: Number(snap.lightGizmo.elevation ?? 38),
      tempK: Number(snap.lightGizmo.tempK ?? 3000),
      intensity: Number(snap.lightGizmo.intensity ?? 90),
      style: String(snap.lightGizmo.style || "custom"),
    };
    renderLightGizmo();
  } else {
    state.lightGizmo.enabled = false;
    renderLightGizmo();
  }
  renderBoxList();
  renderLexiconHeader();
  updateSendButtonLabel();
  draw();
  if (historyPopover) historyPopover.classList.remove("open");
  showToast(`已恢复「${label}」（${state.boxes.length} 处标注${state.lightGizmo.enabled ? " + 3D主光源" : ""}）`, "success", 2600);
}

function renderHistoryPopover() {
  if (!historyList) return;
  historyList.innerHTML = "";
  const hasAny = state.draftSnapshots.length > 0 || state.diskHistorySnapshots.length > 0;
  if (!hasAny) {
    historyList.innerHTML = `<div class="drawer-hint">暂无历史标注快照。点击上方按钮保存当前草稿，或导出一次标注后自动留存。</div>`;
    return;
  }
  const addSection = (title, items, isDisk) => {
    if (!items.length) return;
    const sec = document.createElement("div");
    sec.style.cssText = "font-size:10.5px;font-weight:700;opacity:0.72;padding:2px 2px 0";
    sec.textContent = title;
    historyList.appendChild(sec);
    items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item";
      const badgeText = isDisk
        ? (item.sameImage ? "本图历史" : "同目录迁移")
        : "会话草稿";
      const countTxt = `${item.editCount || 0}改${item.protectCount ? `/${item.protectCount}保` : ""}${item.snapshot?.lightGizmo?.enabled ? " · ☀️" : ""}`;
      btn.innerHTML = `
        <div class="history-item-top">
          <span>${isDisk ? (item.createdAt || item.fileName).replace("T", " ").slice(0, 16) : item.label}</span>
          <span class="pill" style="font-size:10px;padding:1px 6px">${badgeText} · ${countTxt}</span>
        </div>
        <div class="history-item-sub">${item.summary || "点击一键恢复标注"}</div>
      `;
      btn.addEventListener("click", () => {
        applySnapshotToCanvas(item.snapshot, isDisk ? item.fileName : item.label);
      });
      historyList.appendChild(btn);
    });
  };
  addSection("本次会话草稿快照", state.draftSnapshots, false);
  addSection("同目录历史导出记录（_annotations）", state.diskHistorySnapshots, true);
}

function renderModeUI() {
  if (modeBar) {
    modeBar.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === state.taskMode);
    });
  }
  if (restoreCompositeRow) {
    restoreCompositeRow.style.display = state.taskMode === "edit" ? "flex" : "none";
  }
  if (guardSwitchBar) {
    guardSwitchBar.style.display = state.taskMode === "edit" ? "flex" : "none";
  }

  if (comfyOptRow) {
    comfyOptRow.classList.toggle("open", state.engineMode === "comfy_route_c" && state.taskMode === "edit");
  }
  if (modeExtraPanel) {
    modeExtraPanel.innerHTML = "";
    if (state.taskMode === "edit") {
      modeExtraPanel.classList.remove("open");
    } else if (state.taskMode === "cutout") {
      modeExtraPanel.classList.add("open");
      modeExtraPanel.innerHTML = `
        <div><strong>透明 PNG 抠素材</strong>：用框选 / 画笔 / 魔棒选中单件软装或 LOGO，导出原生 Alpha 透明通道 PNG，可直接拖入 PPT 提案。</div>
      `;
    } else if (state.taskMode === "split") {
      modeExtraPanel.classList.add("open");
      const title = document.createElement("div");
      title.innerHTML = `<strong>一键拆对齐透明图层</strong>：可不画框直接整图拆分，或先标注要重点拆出的物件；选出后自动补全被遮挡背景。`;
      const chips = document.createElement("div");
      chips.className = "split-layer-chips";
      SPLIT_LAYER_PRESETS.forEach((layerName) => {
        const chip = document.createElement("button");
        chip.type = "button";
        const active = state.splitLayers.includes(layerName);
        chip.className = `split-chip${active ? " active" : ""}`;
        chip.textContent = active ? `✓ ${layerName}` : layerName;
        chip.addEventListener("click", () => {
          if (state.splitLayers.includes(layerName)) {
            state.splitLayers = state.splitLayers.filter((x) => x !== layerName);
          } else {
            state.splitLayers = [...state.splitLayers, layerName];
          }
          renderModeUI();
        });
        chips.appendChild(chip);
      });
      modeExtraPanel.appendChild(title);
      modeExtraPanel.appendChild(chips);
    } else if (state.taskMode === "segment") {
      modeExtraPanel.classList.add("open");
      const desc = document.createElement("div");
      desc.innerHTML = `<strong>AI 生成 Color-ID 材质通道图</strong>：无需画框，直接点击下方提交即可生成整图纯色块通道图，用于后续魔棒“一键统一换大面材质”。`;
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.gap = "6px";
      const btnImp = document.createElement("button");
      btnImp.id = "btnSegImportIdMap";
      btnImp.type = "button";
      btnImp.className = "mini-btn";
      btnImp.textContent = state.idMapImgEl ? "✓ 已载入通道图（点此更换）" : "📂 已有 SU/Enscape 通道图？点此导入叠加";
      btnImp.addEventListener("click", () => loadIdMapViaDialog());
      row.appendChild(btnImp);
      modeExtraPanel.appendChild(desc);
      modeExtraPanel.appendChild(row);
    }
  }

  updateAspectUI();
  updateSendButtonLabel();
}

function applyEngineModeUI() {
  const isComfy = state.engineMode === "comfy_route_c";
  const isB3 = state.engineMode === "banana3";
  const pluginVer = state.engineStatus?.pluginVersion || "2.0.0";
  const modelLabel = state.engineStatus?.engineModelLabel || "gemini-nano-banana-3";
  const customName = state.engineStatus?.promptEngineName || "";
  const comfyLabel = state.engineStatus?.comfyEngineLabel || "ComfyUI Local/LAN GPU";
  const comfyOnline = Boolean(state.engineStatus?.comfyOnline);

  if (versionBadge) {
    versionBadge.textContent = `v${pluginVer}`;
    versionBadge.title = `当前插件版本：v${pluginVer}`;
  }
  if (btnEngineBadge) {
    btnEngineBadge.textContent = isComfy
      ? (comfyOnline ? "⚡ 路线 C 免费局改 ● ▾" : "⚡ 路线 C 免费局改 ▾")
      : isB3
      ? "🍌 Nano Banana 3 ▾"
      : "⚙ 通用/内置引擎 ▾";
    btnEngineBadge.classList.toggle("comfy", isComfy);
    btnEngineBadge.classList.toggle("standard", !isB3 && !isComfy);
  }
  if (engineMiniHint) {
    const label = isComfy
      ? (comfyOnline ? `GPU 在线 · 0费用 0px` : comfyLabel)
      : isB3
      ? (customName ? `${modelLabel} · ${customName}` : modelLabel)
      : "兼容内置生图 / Codex";
    engineMiniHint.textContent = label;
    engineMiniHint.title = label;
  }
  if (engineMetaSummary) {
    const engDesc = isComfy
      ? `${comfyLabel}（${comfyOnline ? "GPU 在线" : "待探活/离线自动回退"}）`
      : isB3
      ? `Nano Banana 3（${modelLabel}${customName ? " / " + customName : ""}）`
      : "通用 / 内置生图引擎（兼容 Codex 等 Agent）";
    engineMetaSummary.textContent = `插件 v${pluginVer} ｜ 生图引擎：${engDesc}`;
  }
  if (thinkingWrap) {
    thinkingWrap.style.display = isB3 ? "inline-flex" : "none";
  }
  if (comfyOptRow) {
    comfyOptRow.classList.toggle("open", isComfy && state.taskMode === "edit");
  }
  if (restoreCompositeLabel) {
    restoreCompositeLabel.textContent = isComfy
      ? "路线 C 自动按精准蒙版硬锁选区外 0px（4K 自动裁切回贴）"
      : "改完后选区外自动回贴原片像素（保原片清晰度）";
  }
  if (isComfy && restoreCheck) {
    restoreCheck.checked = true;
  }
  const opt8k = sizeTierSelect?.querySelector('option[value="8K"]');
  if (opt8k) {
    opt8k.disabled = !isB3;
    opt8k.hidden = !isB3;
    if (!isB3 && sizeTierSelect.value === "8K") {
      sizeTierSelect.value = "2K";
    }
  }
  if (modeBar) {
    modeBar.querySelectorAll(".mode-btn").forEach((btn) => {
      const m = btn.dataset.mode;
      const locked = !isB3 && m !== "edit";
      btn.classList.toggle("locked", locked);
      if (locked) {
        btn.title = "此模式专为 Nano Banana 3 深度优化，点击可查看/切换至 Banana 3 模式";
      }
    });
  }
  if (!isB3 && state.taskMode !== "edit") {
    state.taskMode = "edit";
  }
  if (btnModeComfyC) btnModeComfyC.classList.toggle("active", isComfy);
  if (btnModeBanana3) btnModeBanana3.classList.toggle("active", isB3);
  if (btnModeStandard) btnModeStandard.classList.toggle("active", !isB3 && !isComfy);
  if (engineDetectHint && state.engineStatus?.reason) {
    engineDetectHint.textContent = state.engineStatus.reason;
  }
  if (engineApiWarn && state.engineStatus) {
    const missingApi = !state.engineStatus.hasGeminiApiKey && !state.engineStatus.hasCustomPromptEngine;
    engineApiWarn.classList.toggle("open", isB3 && missingApi);
  }
  renderModeUI();
  updateSendButtonLabel();
}

function applyDetectedEngineStatus(status) {
  if (!status || typeof status !== "object") return;
  state.engineStatus = status;
  if (
    !state.engineUserOverride &&
    (status.recommendedMode === "comfy_route_c" ||
      status.recommendedMode === "banana3" ||
      status.recommendedMode === "standard")
  ) {
    state.engineMode = status.recommendedMode;
  }
  applyEngineModeUI();
}

function setTaskMode(mode) {
  if (!["edit", "cutout", "split", "segment"].includes(mode)) return;
  if (state.engineMode !== "banana3" && mode !== "edit") {
    if (enginePopover) enginePopover.classList.add("open");
    showToast("透明抠图 / 一键拆层 / AI通道图 专为 Nano Banana 3 优化，请在右上角确认切换引擎模式", "warn", 3400);
    return;
  }
  state.taskMode = mode;
  renderModeUI();
  maybeAutoRecommendThinking();
}

function updateSubToolbar() {
  if (!subToolbar) return;
  const groups = {
    protect: subProtect,
    pin: subPin,
    polygon: subPoly,
    brush: subBrush,
    light: subLight,
    wand: subWand,
    arrow: subArrow,
    eyedropper: subEyedropper,
  };
  Object.values(groups).forEach((el) => el?.classList.remove("active"));

  const needWandGuide = state.tool === "wand" && Boolean(state.imgEl) && !state.idMapImgEl && !state.wandDirectAllowed;
  if (wandGuideCard) {
    wandGuideCard.classList.toggle("open", needWandGuide);
  }

  const showWandControls = state.tool === "wand" && (Boolean(state.idMapImgEl) || state.wandDirectAllowed);
  const activeGroup = needWandGuide
    ? null
    : groups[state.tool] && (state.tool !== "wand" || showWandControls)
    ? groups[state.tool]
    : null;
  subToolbar.classList.toggle("open", Boolean(activeGroup && state.imgEl));
  if (activeGroup) activeGroup.classList.add("active");

  if (idMapControls) {
    idMapControls.classList.toggle("active", Boolean(state.idMapImgEl));
  }
  if (btnWandSource) {
    const usingId = state.wandSource === "idmap" && Boolean(state.idMapImgEl);
    btnWandSource.textContent = usingId ? "源:通道" : "源:原图";
    btnWandSource.classList.toggle("active", usingId);
  }
}

function setTool(tool) {
  if (state.tool === "polygon" && tool !== "polygon" && state.draftPolygon.length) {
    state.draftPolygon = [];
    state.cursorNorm = null;
  }
  state.tool = tool;
  btnBoxTool.classList.toggle("active", tool === "box");
  btnProtectTool?.classList.toggle("protect-active", tool === "protect");
  btnPinTool?.classList.toggle("active", tool === "pin");
  btnPolyTool?.classList.toggle("active", tool === "polygon");
  btnBrushTool?.classList.toggle("active", tool === "brush");
  btnLightTool?.classList.toggle("light-active", tool === "light");
  if (tool === "light" && lightWidthRange) {
    state.lightWidthPx = Number(lightWidthRange.value) || 18;
  }
  btnWandTool?.classList.toggle("active", tool === "wand");
  btnArrowTool?.classList.toggle("active", tool === "arrow");
  btnPanTool.classList.toggle("active", tool === "pan");

  if (tool === "pan") {
    canvasWrap.style.cursor = "grab";
  } else if (tool === "wand" || tool === "eyedropper") {
    canvasWrap.style.cursor = "cell";
  } else {
    canvasWrap.style.cursor = "crosshair";
  }
  updateSubToolbar();
  draw();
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
  const outBox = getOutpaintBoxInImageSpace();
  const fitW = outBox ? outBox.w : state.imgEl.naturalWidth;
  const fitH = outBox ? outBox.h : state.imgEl.naturalHeight;
  const scale = Math.min(availW / fitW, availH / fitH);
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

  if (state.selectedUid != null) {
    const sel = state.boxes.find((b) => b.uid === state.selectedUid);
    if (sel && sel.shape === "light_strip" && sel.line) {
      const sPt = normToCanvas(sel.line.x1, sel.line.y1);
      const ePt = normToCanvas(sel.line.x2, sel.line.y2);
      if (Math.hypot(px - sPt.x, py - sPt.y) <= handleR + 2) {
        return { box: sel, mode: "light-endpoint", corner: "start" };
      }
      if (Math.hypot(px - ePt.x, py - ePt.y) <= handleR + 2) {
        return { box: sel, mode: "light-endpoint", corner: "end" };
      }
    }
    if (sel && (sel.shape || "rect") === "rect") {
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

  const normPt = clientToNorm(clientX, clientY);
  for (let i = state.boxes.length - 1; i >= 0; i--) {
    const b = state.boxes[i];
    if (hitTestRegion(b, normPt.x, normPt.y)) {
      const sh = b.shape || "rect";
      if (sh === "light_strip") {
        return { box: b, mode: "light-move", corner: null };
      }
      return { box: b, mode: sh === "rect" ? "move" : "select", corner: null };
    }
  }
  return null;
}

function drawCanvasArrow(fx, fy, tx, ty, colorHex, idxLabel) {
  const dx = tx - fx;
  const dy = ty - fy;
  const len = Math.hypot(dx, dy);
  if (len < 6) return;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(12, Math.min(22, len * 0.28));
  const headW = headLen * 0.55;
  const bx = tx - ux * headLen;
  const by = ty - uy * headLen;
  const px = -uy * headW;
  const py = ux * headW;

  ctx.save();
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(tx - ux * headLen * 0.6, ty - uy * headLen * 0.6);
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(bx + px, by + py);
  ctx.lineTo(bx - px, by - py);
  ctx.closePath();
  ctx.fillStyle = colorHex;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(fx, fy, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = colorHex;
  ctx.fill();
  ctx.stroke();

  if (idxLabel) {
    const mx = (fx + tx) / 2;
    const my = (fy + ty) / 2 - 10;
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.lineWidth = 3;
    ctx.strokeText(idxLabel, mx, my);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(idxLabel, mx, my);
  }
  ctx.restore();
}

function drawBrushPreviewStrokes(strokes, colorHex, fillAlpha = 0.28) {
  if (!strokes?.length || !state.imgEl) return;
  const minImgDim = Math.min(state.imgEl.naturalWidth, state.imgEl.naturalHeight);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const st of strokes) {
    const pts = st.points || [];
    if (!pts.length) continue;
    const radCanvas = Math.max(2, (st.radius || 0.025) * minImgDim * state.scale);
    ctx.strokeStyle = colorHex;
    ctx.fillStyle = colorHex;
    ctx.globalAlpha = fillAlpha;
    if (pts.length === 1) {
      const cp = normToCanvas(pts[0][0], pts[0][1]);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, radCanvas, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      pts.forEach((pt, idx) => {
        const cp = normToCanvas(pt[0], pt[1]);
        if (idx === 0) ctx.moveTo(cp.x, cp.y);
        else ctx.lineTo(cp.x, cp.y);
      });
      ctx.lineWidth = radCanvas * 2;
      ctx.stroke();
    }
  }
  ctx.restore();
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
  const outBox = !state.comparingBase ? getOutpaintBoxInImageSpace() : null;

  if (outBox) {
    const ox = state.offsetX + outBox.x * state.scale;
    const oy = state.offsetY + outBox.y * state.scale;
    const ow = outBox.w * state.scale;
    const oh = outBox.h * state.scale;
    ctx.save();
    ctx.fillStyle = "rgba(59, 130, 246, 0.11)";
    ctx.fillRect(ox, oy, ow, oh);
    ctx.fillStyle = "rgba(59, 130, 246, 0.72)";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const padXScreen = outBox.padX * state.scale;
    const padYScreen = outBox.padY * state.scale;
    if (padXScreen >= 38) {
      ctx.fillText("AI 延伸", ox + padXScreen / 2, state.offsetY + drawH / 2);
      ctx.fillText("AI 延伸", state.offsetX + drawW + padXScreen / 2, state.offsetY + drawH / 2);
    } else if (padYScreen >= 28) {
      ctx.fillText("AI 延伸", state.offsetX + drawW / 2, oy + padYScreen / 2);
      ctx.fillText("AI 延伸", state.offsetX + drawW / 2, state.offsetY + drawH + padYScreen / 2);
    }
    ctx.restore();
  }

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.28)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = "#111";
  ctx.fillRect(state.offsetX, state.offsetY, drawW, drawH);
  ctx.restore();

  ctx.drawImage(activeImg, state.offsetX, state.offsetY, drawW, drawH);

  // 原位左右拉帘 A/B 对比（左：底图 BEFORE / 右：当前图 AFTER）
  const splitActive = Boolean(state.splitCompare && state.baseImgEl && !state.comparingBase);
  const splitX = state.offsetX + drawW * state.splitRatio;
  if (splitActive) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(state.offsetX, state.offsetY, Math.max(0, splitX - state.offsetX), drawH);
    ctx.clip();
    ctx.drawImage(state.baseImgEl, state.offsetX, state.offsetY, drawW, drawH);
    ctx.restore();
  }

  // Overlay Material ID / Segmentation map if loaded
  if (!state.comparingBase && !splitActive && state.idMapImgEl && state.idMapOpacity > 0) {
    ctx.save();
    ctx.globalAlpha = state.idMapOpacity;
    ctx.drawImage(state.idMapImgEl, state.offsetX, state.offsetY, drawW, drawH);
    ctx.restore();
  }

  // 红色垂直校准线 + 青色水平基准线（0px 结构对齐检测）
  if (state.alignGrid) {
    ctx.save();
    const vCount = 8;
    ctx.lineWidth = 1.25;
    for (let i = 1; i <= vCount; i++) {
      const gx = state.offsetX + (drawW * i) / (vCount + 1);
      ctx.strokeStyle = "rgba(239, 68, 68, 0.82)";
      ctx.beginPath();
      ctx.moveTo(gx, state.offsetY);
      ctx.lineTo(gx, state.offsetY + drawH);
      ctx.stroke();
      ctx.fillStyle = "rgba(220, 38, 38, 0.88)";
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(`V${i}`, gx, state.offsetY + 4);
    }
    [1 / 3, 2 / 3].forEach((ratio) => {
      const gy = state.offsetY + drawH * ratio;
      ctx.strokeStyle = "rgba(34, 211, 238, 0.68)";
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(state.offsetX, gy);
      ctx.lineTo(state.offsetX + drawW, gy);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    ctx.restore();
  }

  if (outBox) {
    const ox = state.offsetX + outBox.x * state.scale;
    const oy = state.offsetY + outBox.y * state.scale;
    const ow = outBox.w * state.scale;
    const oh = outBox.h * state.scale;
    ctx.save();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 2;
    ctx.strokeRect(ox, oy, ow, oh);
    ctx.setLineDash([]);

    const pillText = `目标画幅 ${outBox.targetLabel} · 虚线区由 AI 自然延伸补全`;
    ctx.font = "600 11px system-ui, sans-serif";
    const tw = ctx.measureText(pillText).width + 20;
    const px = ox + (ow - tw) / 2;
    const py = Math.max(8, oy - 26);
    ctx.fillStyle = "rgba(37, 99, 235, 0.92)";
    ctx.beginPath();
    ctx.roundRect(px, py, tw, 22, 11);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(pillText, px + tw / 2, py + 11.5);
    ctx.restore();
  }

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

  // Render committed regions (independent numbering for edit vs blue protect regions)
  let editSeq = 0;
  let protSeq = 0;
  state.boxes.forEach((b) => {
    const isProtect = b.role === "protect";
    const isSel = b.uid === state.selectedUid;
    const shape = b.shape || "rect";
    const p1 = normToCanvas(b.x1, b.y1);
    const p2 = normToCanvas(b.x2, b.y2);
    let badgeAnchor = { x: p1.x, y: p1.y };

    if (isProtect) {
      protSeq += 1;
      const bw = p2.x - p1.x;
      const bh = p2.y - p1.y;
      ctx.save();
      ctx.fillStyle = isSel ? "rgba(37, 99, 235, 0.25)" : "rgba(37, 99, 235, 0.14)";
      ctx.fillRect(p1.x, p1.y, bw, bh);
      ctx.setLineDash([7, 4]);
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = isSel ? 2.8 : 2.2;
      ctx.strokeRect(p1.x, p1.y, bw, bh);
      ctx.setLineDash([]);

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
          ctx.strokeStyle = "#2563eb";
          ctx.stroke();
        }
      }

      const r = 12;
      const bx = Math.min(state.offsetX + drawW - r - 2, Math.max(state.offsetX + r + 2, p1.x + r));
      const by = Math.min(state.offsetY + drawH - r - 2, Math.max(state.offsetY + r + 2, p1.y + r));
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fillStyle = "#2563eb";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 10.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`P${protSeq}`, bx, by + 0.5);

      const lx = Math.min(state.offsetX + drawW - 44, bx + r + 4);
      const ly = by - 9;
      ctx.fillStyle = "rgba(30, 58, 138, 0.9)";
      ctx.beginPath();
      ctx.roundRect(lx, ly, 40, 18, 5);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 9.5px system-ui, sans-serif";
      ctx.fillText("LOCK", lx + 20, ly + 9.5);
      ctx.restore();
      return;
    }

    editSeq += 1;
    const idx = editSeq - 1;
    const col = getBoxColor(idx);

    ctx.save();
    if (shape === "light_strip" && b.line) {
      const sPt = normToCanvas(b.line.x1, b.line.y1);
      const ePt = normToCanvas(b.line.x2, b.line.y2);
      badgeAnchor = sPt;
      const lHex = b.lightMeta?.colorHex || b.hexColor || "#FFE1A8";
      const isOff = b.lightMeta?.kelvin === "OFF";
      const wPx = Number(b.lightMeta?.widthPx || 18);
      const glowW = Math.max(10, (wPx * drawW) / 680);

      // Soft outer glow
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(sPt.x, sPt.y);
      ctx.lineTo(ePt.x, ePt.y);
      ctx.strokeStyle = isOff ? "rgba(100, 116, 139, 0.45)" : lHex;
      ctx.globalAlpha = isOff ? 0.55 : Math.min(0.65, 0.25 + ((b.lightMeta?.intensity || 100) / 180) * 0.35);
      ctx.lineWidth = glowW;
      ctx.stroke();

      // Core vector line
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(sPt.x, sPt.y);
      ctx.lineTo(ePt.x, ePt.y);
      if (isOff) ctx.setLineDash([6, 4]);
      ctx.strokeStyle = isOff ? "#94a3b8" : lHex;
      ctx.lineWidth = isSel ? 4.2 : 3.2;
      ctx.stroke();
      ctx.setLineDash([]);

      // Normal diffusion tick arrows at midpoint
      const mdx = ePt.x - sPt.x;
      const mdy = ePt.y - sPt.y;
      const mlen = Math.hypot(mdx, mdy);
      if (mlen > 24 && !isOff) {
        const mx = (sPt.x + ePt.x) / 2;
        const my = (sPt.y + ePt.y) / 2;
        const nxv = -mdy / mlen;
        const nyv = mdx / mlen;
        const dirText = b.lightMeta?.direction || "双侧漫射";
        const dirs =
          dirText.includes("左") || dirText.includes("顶")
            ? [1]
            : dirText.includes("右") || dirText.includes("下")
            ? [-1]
            : [1, -1];
        ctx.strokeStyle = "#fde68a";
        ctx.lineWidth = 1.8;
        dirs.forEach((sgn) => {
          ctx.beginPath();
          ctx.moveTo(mx + nxv * sgn * 6, my + nyv * sgn * 6);
          ctx.lineTo(mx + nxv * sgn * 18, my + nyv * sgn * 18);
          ctx.stroke();
        });
      }

      // Draggable anchor endpoints
      [sPt, ePt].forEach((pt) => {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isSel ? 6.5 : 4.5, 0, Math.PI * 2);
        ctx.fillStyle = isOff ? "#64748b" : "#fbbf24";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      });
    } else if (shape === "pin") {
      const tx = state.offsetX + ((b.x1 + b.x2) / 2) * drawW;
      const ty = state.offsetY + ((b.y1 + b.y2) / 2) * drawH;
      const lx = b.pinLeader ? state.offsetX + b.pinLeader.fromX * drawW : tx + 34;
      const ly = b.pinLeader ? state.offsetY + b.pinLeader.fromY * drawH : ty - 34;
      badgeAnchor = { x: lx, y: ly };
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(tx, ty);
      ctx.strokeStyle = col.hex;
      ctx.lineWidth = isSel ? 2.6 : 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(tx, ty, isSel ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = col.hex;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    } else if (shape === "polygon" && b.points?.length >= 3) {
      const cPts = b.points.map((pt) => normToCanvas(pt[0], pt[1]));
      badgeAnchor = cPts[0];
      ctx.beginPath();
      cPts.forEach((cp, i) => (i === 0 ? ctx.moveTo(cp.x, cp.y) : ctx.lineTo(cp.x, cp.y)));
      ctx.closePath();
      ctx.fillStyle = isSel ? col.activeFill : col.fill;
      ctx.fill();
      ctx.strokeStyle = col.hex;
      ctx.lineWidth = isSel ? 2.6 : 2;
      ctx.stroke();

      if (isSel) {
        cPts.forEach((cp) => {
          ctx.beginPath();
          ctx.arc(cp.x, cp.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = "#fff";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = col.hex;
          ctx.stroke();
        });
      }
    } else if (shape === "brush") {
      drawBrushPreviewStrokes(b.strokes || [], col.hex, isSel ? 0.42 : 0.3);
      if (isSel) {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = col.hex;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
        ctx.setLineDash([]);
      }
    } else if (shape === "wand" && b._overlayCanvas) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = isSel ? 0.95 : 0.8;
      ctx.drawImage(b._overlayCanvas, state.offsetX, state.offsetY, drawW, drawH);
      ctx.restore();
      if (isSel) {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = col.hex;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
        ctx.setLineDash([]);
      }
    } else {
      const bw = p2.x - p1.x;
      const bh = p2.y - p1.y;
      ctx.fillStyle = isSel ? col.activeFill : col.fill;
      ctx.fillRect(p1.x, p1.y, bw, bh);
      ctx.strokeStyle = col.hex;
      ctx.lineWidth = isSel ? 2.5 : 2;
      ctx.strokeRect(p1.x, p1.y, bw, bh);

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
    }

    // Number badge
    const r = 12;
    const bx = Math.min(state.offsetX + drawW - r - 2, Math.max(state.offsetX + r + 2, badgeAnchor.x + r));
    const by = Math.min(state.offsetY + drawH - r - 2, Math.max(state.offsetY + r + 2, badgeAnchor.y + r));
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

    if (b.arrow) {
      const af = normToCanvas(b.arrow.fromX, b.arrow.fromY);
      const at = normToCanvas(b.arrow.toX, b.arrow.toY);
      drawCanvasArrow(af.x, af.y, at.x, at.y, col.hex, `${idx + 1}→`);
    }
    ctx.restore();
  });

  // Draft previews
  const nextCol = getBoxColor(editSeq);
  if (state.draftBox) {
    const p1 = normToCanvas(Math.min(state.draftBox.x1, state.draftBox.x2), Math.min(state.draftBox.y1, state.draftBox.y2));
    const p2 = normToCanvas(Math.max(state.draftBox.x1, state.draftBox.x2), Math.max(state.draftBox.y1, state.draftBox.y2));
    const isProtDraft = state.tool === "protect";
    ctx.save();
    ctx.fillStyle = isProtDraft ? "rgba(37, 99, 235, 0.22)" : nextCol.activeFill;
    ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = isProtDraft ? "#2563eb" : nextCol.hex;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
    ctx.restore();
  }

  if (state.draftLightStrip) {
    const sPt = normToCanvas(state.draftLightStrip.x1, state.draftLightStrip.y1);
    const ePt = normToCanvas(state.draftLightStrip.x2, state.draftLightStrip.y2);
    const meta = getCurrentLightMeta();
    ctx.save();
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(sPt.x, sPt.y);
    ctx.lineTo(ePt.x, ePt.y);
    ctx.strokeStyle = meta.colorHex || "#FFE1A8";
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = Math.max(10, (meta.widthPx * drawW) / 680);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);
    [sPt, ePt].forEach((pt) => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = "#fbbf24";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    });
    const deg = Math.round(((Math.atan2(ePt.y - sPt.y, ePt.x - sPt.x) * 180) / Math.PI + 360) % 180);
    const mx = (sPt.x + ePt.x) / 2;
    const my = (sPt.y + ePt.y) / 2 - 16;
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.beginPath();
    ctx.roundRect(mx - 42, my - 10, 84, 20, 10);
    ctx.fill();
    ctx.fillStyle = "#fde68a";
    ctx.font = "600 10.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${meta.kelvin} · ${deg}°`, mx, my);
    ctx.restore();
  }

  if (state.draftPolygon.length > 0) {
    const cPts = state.draftPolygon.map((pt) => normToCanvas(pt[0], pt[1]));
    ctx.save();
    ctx.beginPath();
    cPts.forEach((cp, i) => (i === 0 ? ctx.moveTo(cp.x, cp.y) : ctx.lineTo(cp.x, cp.y)));
    if (state.cursorNorm) {
      const curC = normToCanvas(state.cursorNorm.x, state.cursorNorm.y);
      ctx.lineTo(curC.x, curC.y);
    }
    ctx.strokeStyle = nextCol.hex;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    cPts.forEach((cp, idx) => {
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, idx === 0 && cPts.length >= 3 ? 7 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = idx === 0 && cPts.length >= 3 ? nextCol.hex : "#ffffff";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = idx === 0 && cPts.length >= 3 ? "#ffffff" : nextCol.hex;
      ctx.stroke();
    });
    ctx.restore();
  }

  if (state.draftStroke) {
    drawBrushPreviewStrokes([state.draftStroke], nextCol.hex, 0.45);
  }

  if (state.draftArrow) {
    const af = normToCanvas(state.draftArrow.fromX, state.draftArrow.fromY);
    const at = normToCanvas(state.draftArrow.toX, state.draftArrow.toY);
    const bIdx = state.boxes.findIndex((b) => b.uid === state.draftArrow.boxUid);
    const col = getBoxColor(bIdx >= 0 ? bIdx : 0);
    drawCanvasArrow(af.x, af.y, at.x, at.y, col.hex, bIdx >= 0 ? `${bIdx + 1}→` : "");
  }

  // Topmost split-compare divider, handle & pills
  if (splitActive) {
    ctx.save();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.moveTo(splitX, state.offsetY);
    ctx.lineTo(splitX, state.offsetY + drawH);
    ctx.stroke();

    const handleY = state.offsetY + drawH / 2;
    ctx.beginPath();
    ctx.arc(splitX, handleY, 15, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("◀▶", splitX, handleY + 0.5);

    const drawSplitTag = (text, tx, ty) => {
      ctx.font = "600 11px system-ui, sans-serif";
      const tw = ctx.measureText(text).width + 16;
      ctx.fillStyle = "rgba(15, 23, 42, 0.8)";
      ctx.beginPath();
      ctx.roundRect(tx, ty, tw, 22, 11);
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, tx + 8, ty + 11.5);
    };
    drawSplitTag("底图 BEFORE", state.offsetX + 10, state.offsetY + 10);
    const afterLabel = "当前 AFTER";
    ctx.font = "600 11px system-ui, sans-serif";
    const aw = ctx.measureText(afterLabel).width + 16;
    drawSplitTag(afterLabel, state.offsetX + drawW - aw - 10, state.offsetY + 10);
    ctx.restore();
  }

  ctx.restore();
}

function finalizePolygon() {
  if (state.draftPolygon.length < 3) {
    showToast("多边形至少需要 3 个顶点", "warn", 1800);
    return;
  }
  const points = state.draftPolygon.map((pt) => [clamp01(pt[0]), clamp01(pt[1])]);
  state.draftPolygon = [];
  state.cursorNorm = null;
  const bbox = computeRegionBbox({ shape: "polygon", points });
  if (bbox.x2 - bbox.x1 < 0.005 || bbox.y2 - bbox.y1 < 0.005) return;
  const uid = state.nextUid++;
  state.boxes.push({
    uid,
    shape: "polygon",
    ...bbox,
    points,
    hexColor: "",
    arrow: null,
    tag: "",
    instruction: "",
  });
  state.selectedUid = uid;
  renderBoxList(uid);
  renderLexiconHeader();
  maybeAutoRecommendThinking();
  draw();
}

function renderBoxList(focusUid = null) {
  const editTotal = state.boxes.filter((b) => b.role !== "protect").length;
  const protTotal = state.boxes.filter((b) => b.role === "protect").length;
  boxCountEl.textContent = protTotal > 0 ? `${editTotal}改/${protTotal}保` : `${state.boxes.length}`;
  btnUndo.disabled = state.boxes.length === 0;
  btnClear.disabled = state.boxes.length === 0;

  if (state.boxes.length === 0) {
    const aspectSt = getAspectState();
    const emptyHint =
      state.taskMode === "segment"
        ? "当前为「生成通道图」模式，无需画框，点击下方蓝色按钮即可直接生成！"
        : state.taskMode === "split"
        ? "可不画框直接整图拆层，或在画布上方选择框选/多边形标出重点物件。"
        : state.taskMode === "edit" && aspectSt.isChanged
        ? `已设置扩图目标画幅 ${aspectSt.selected}，可直接点击下方按钮纯扩图，或先标注局部区域一起修改！`
        : "点击画布正上方工具栏（框选 / 保护区 / 矢量光带 / 多边形 / 画笔 / 魔棒）开始标注";
    boxList.innerHTML = `
      <div class="empty-boxes">
        <div class="empty-boxes-title">${state.taskMode === "segment" ? "直接生成全图材质通道图" : aspectSt.isChanged && state.taskMode === "edit" ? `AI 智能扩图（${aspectSt.origLabel} → ${aspectSt.selected}）` : "在左侧图片上标注修改或保护区域"}</div>
        <div class="empty-boxes-sub">${emptyHint}</div>
      </div>
    `;
    return;
  }

  boxList.innerHTML = "";
  let editSeq = 0;
  let protSeq = 0;
  state.boxes.forEach((b) => {
    const isProtect = b.role === "protect";
    const isSel = b.uid === state.selectedUid;
    const shape = b.shape || "rect";
    const pw = Math.round((b.x2 - b.x1) * state.origWidth);
    const ph = Math.round((b.y2 - b.y1) * state.origHeight);

    if (isProtect) {
      protSeq += 1;
      const card = document.createElement("div");
      card.className = `box-card protect-card${isSel ? " selected" : ""}`;
      card.dataset.uid = String(b.uid);
      card.style.setProperty("--box-color", "#2563eb");

      const header = document.createElement("div");
      header.className = "box-card-header";
      header.innerHTML = `
        <span class="box-num" style="background:#2563eb">P${protSeq}</span>
        <span class="box-title">保护区 P${protSeq}</span>
        <span class="box-shape-badge protect-badge">🛡️ 硬保护</span>
        <span class="box-meta">${pw}×${ph} px</span>
        <button type="button" class="icon-btn danger" title="删除此保护区" data-del="${b.uid}">×</button>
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

      const ta = document.createElement("textarea");
      ta.className = "box-input";
      ta.rows = 1;
      ta.placeholder = "保护备注（如：锁定前台 LOGO 与导视文字，严禁改动）";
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
      card.appendChild(ta);
      boxList.appendChild(card);
      if (focusUid === b.uid) {
        requestAnimationFrame(() => {
          card.scrollIntoView({ block: "nearest", behavior: "smooth" });
          ta.focus();
        });
      }
      return;
    }

    editSeq += 1;
    const idx = editSeq - 1;
    const col = getBoxColor(idx);
    const metaText =
      shape === "wand" && b.wandMeta?.colorHex
        ? `${b.wandMeta.colorHex} · ${pw}×${ph}`
        : shape === "light_strip" && b.lightMeta
        ? `${b.lightMeta.kelvin} · ${b.lightMeta.intensity || 100}%`
        : `${pw}×${ph} px`;

    const card = document.createElement("div");
    card.className = `box-card${isSel ? " selected" : ""}`;
    card.dataset.uid = String(b.uid);
    card.style.setProperty("--box-color", col.hex);

    const header = document.createElement("div");
    header.className = "box-card-header";
    header.innerHTML = `
      <span class="box-num" style="background:${col.hex}">${idx + 1}</span>
      <span class="box-title">区域 ${idx + 1}</span>
      <span class="box-shape-badge">${SHAPE_LABELS[shape] || "框选"}</span>
      <span class="box-meta">${metaText}</span>
      <button type="button" class="icon-btn danger" title="删除此区域" data-del="${b.uid}">×</button>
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

    // Color HEX + Eyedropper + Arrow badges row
    const toolsRow = document.createElement("div");
    toolsRow.className = "box-tools-row";

    const hexWrap = document.createElement("div");
    hexWrap.className = "hex-picker-wrap";
    hexWrap.title = "指定精确 HEX 色号（如克莱因蓝 #002FA7 换沙发/墙漆）";

    const swatch = document.createElement("input");
    swatch.type = "color";
    swatch.className = "hex-swatch";
    swatch.value = /^#[0-9A-Fa-f]{6}$/.test(b.hexColor || "") ? b.hexColor : "#002FA7";

    const hexInput = document.createElement("input");
    hexInput.type = "text";
    hexInput.className = "hex-text";
    hexInput.placeholder = "#色号可选";
    hexInput.maxLength = 7;
    hexInput.value = b.hexColor || "";

    const eyeBtn = document.createElement("button");
    eyeBtn.type = "button";
    eyeBtn.className = "mini-btn";
    eyeBtn.textContent = "吸色";
    eyeBtn.title = "点击后在图片上吸取真实像素 HEX 颜色";
    eyeBtn.addEventListener("click", () => {
      if (!state.imgEl) return;
      state.prevToolBeforeEyedropper = state.tool === "eyedropper" ? state.prevToolBeforeEyedropper : state.tool;
      state.eyedropperTargetUid = b.uid;
      state.selectedUid = b.uid;
      setTool("eyedropper");
      showToast("请在图片上点击吸取颜色", "info", 2000);
    });

    swatch.addEventListener("input", () => {
      b.hexColor = swatch.value.toUpperCase();
      hexInput.value = b.hexColor;
      maybeAutoRecommendThinking();
    });
    hexInput.addEventListener("change", () => {
      let v = hexInput.value.trim().toUpperCase();
      if (v && !v.startsWith("#")) v = "#" + v;
      if (/^#[0-9A-F]{6}$/.test(v)) {
        b.hexColor = v;
        swatch.value = v;
        hexInput.value = v;
        maybeAutoRecommendThinking();
      } else if (!v) {
        b.hexColor = "";
      } else {
        showToast("HEX 色号格式如 #002FA7", "warn", 1800);
        hexInput.value = b.hexColor || "";
      }
    });

    hexWrap.appendChild(swatch);
    hexWrap.appendChild(hexInput);
    hexWrap.appendChild(eyeBtn);
    if (b.hexColor) {
      const clrHex = document.createElement("button");
      clrHex.type = "button";
      clrHex.className = "mini-btn";
      clrHex.style.border = "none";
      clrHex.textContent = "×";
      clrHex.title = "清除色号";
      clrHex.addEventListener("click", () => {
        b.hexColor = "";
        renderBoxList();
      });
      hexWrap.appendChild(clrHex);
    }
    toolsRow.appendChild(hexWrap);

    const refBtn = document.createElement("button");
    refBtn.type = "button";
    refBtn.className = "mini-btn";
    const refBase = b.refImagePath ? b.refImagePath.replace(/^.*[\\/]/, "") : "";
    refBtn.textContent = refBase ? `📎 ${refBase.slice(0, 10)}${refBase.length > 10 ? "…" : ""}` : "📎 挂专属图";
    refBtn.title = refBase
      ? `已为编号 ${idx + 1} 绑定专属参考图：${b.refImagePath}（点击更换）`
      : `为编号 ${idx + 1} 单独上传材质贴图或软装单品图`;
    refBtn.addEventListener("click", async () => {
      try {
        const picked = await app.callServerTool({
          name: "app_pick_file",
          arguments: { initialDir: state.projectDir || "" },
        });
        const p = picked?.structuredContent?.path;
        if (p) {
          b.refImagePath = p;
          renderBoxList(b.uid);
          showToast(`已为编号 ${idx + 1} 绑定专属参考图`, "success", 2000);
        }
      } catch (err) {
        showToast(`选图失败: ${err.message || err}`, "error", 2500);
      }
    });
    toolsRow.appendChild(refBtn);
    if (b.refImagePath) {
      const clrRef = document.createElement("button");
      clrRef.type = "button";
      clrRef.className = "mini-btn";
      clrRef.textContent = "×";
      clrRef.title = "移除此编号的专属参考图";
      clrRef.addEventListener("click", () => {
        b.refImagePath = "";
        renderBoxList(b.uid);
      });
      toolsRow.appendChild(clrRef);
    }

    if (b.arrow) {
      const arrowBadge = document.createElement("span");
      arrowBadge.className = "arrow-badge";
      arrowBadge.innerHTML = `↗ 已绑定移动箭头 <button type="button" class="ref-chip-del" title="清除移动箭头">×</button>`;
      arrowBadge.querySelector("button").addEventListener("click", () => {
        b.arrow = null;
        renderBoxList();
        draw();
      });
      toolsRow.appendChild(arrowBadge);
    }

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
    ta.placeholder = `输入区域 ${idx + 1} 的修改要求（如：换成天然亚光洞石 / 删掉黑车 / 移到箭头位置）`;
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
    card.appendChild(toolsRow);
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
    chip.title = `${item.label}\n${item.en}\n点击填入${state.lexTarget === "global" ? "整图说明" : "当前选中区域/整图"}`;
    chip.addEventListener("click", () => insertLexiconItem(item));
    lexGrid.appendChild(chip);
  });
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
    state.origAspectRatio = inferAspectRatio(data.origWidth, data.origHeight);
    state.aspectRatio = "auto";
    if (aspectRatioSelect) aspectRatioSelect.value = "auto";
    state.imgEl = imgEl;
    state.imgDataCache = extractImageData(imgEl);
    state.boxes = [];
    state.draftPolygon = [];
    state.draftStroke = null;
    state.draftLightStrip = null;
    state.draftArrow = null;
    state.selectedUid = null;
    state.refImages = [];
    state.idMapPath = "";
    state.idMapImgEl = null;
    state.idMapDataCache = null;
    state.wandSource = "image";
    state.wandDirectAllowed = false;
    state.thinkingTouched = false;
    state.autoHighNotified = false;
    if (thinkingSelect) thinkingSelect.value = "auto";
    renderRefChips();
    renderModeUI();
    updateSubToolbar();
    state.comparingBase = false;
    state.splitCompare = false;
    state.splitRatio = 0.5;
    state.baseImgEl = null;
    state.baseImagePath = baseImagePath || "";
    state.diskHistorySnapshots = Array.isArray(data.historySnapshots) ? data.historySnapshots : [];
    state.lightGizmo.enabled = false;
    renderLightGizmo();
    updateSplitAndAlignUI();
    updateHistoryBadge();
    if (!state.projectDir && data.dir) {
      state.projectDir = data.dir;
      dirInput.value = data.dir;
    }

    fileTitle.textContent = data.name;
    fileTitle.title = data.path;
    dimBadge.textContent = `${data.origWidth}×${data.origHeight} · ${state.origAspectRatio}`;
    dimBadge.style.display = "inline-flex";
    updateAspectUI();
    emptyState.style.display = "none";
    directPathInput.value = data.path;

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
    const sameHistCnt = state.diskHistorySnapshots.filter((x) => x.sameImage).length;
    showToast(
      sameHistCnt > 0
        ? `已载入 ${data.name}（发现 ${sameHistCnt} 份本图历史标注，点顶栏「🕘 快照」可一键回载）`
        : `已载入 ${data.name}（${data.origWidth}×${data.origHeight}）`,
      "success",
      sameHistCnt > 0 ? 3400 : 2200
    );
  } catch (err) {
    showToast(`加载失败: ${err.message || err}`, "error", 4500);
  } finally {
    setBusy(false);
  }
}

async function loadIdMapViaDialog() {
  if (!state.imgEl || state.busy) return;
  setBusy(true, "正在选择材质通道图 / 分割图...");
  try {
    const pickRes = await app.callServerTool({
      name: "app_pick_file",
      arguments: { initialDir: state.projectDir || "" },
    });
    const pickData = pickRes.structuredContent || {};
    if (!pickData.ok) {
      showToast(pickData.error || "无法打开选图窗口", "error", 4000);
      return;
    }
    if (pickData.cancelled || !pickData.path) return;

    const loadRes = await app.callServerTool({
      name: "app_load_image",
      arguments: { imagePath: pickData.path, maxEdge: 1600 },
    });
    const ld = loadRes.structuredContent || {};
    if (!ld.ok || !ld.dataUrl) {
      showToast(ld.error || "通道图加载失败", "error", 4000);
      return;
    }
    const idImg = await loadImageElement(ld.dataUrl);
    state.idMapPath = ld.path;
    state.idMapImgEl = idImg;
    const refW = state.imgDataCache?.width || state.imgEl.naturalWidth;
    const refH = state.imgDataCache?.height || state.imgEl.naturalHeight;
    state.idMapDataCache = extractImageData(idImg, refW, refH);
    state.wandSource = "idmap";
    // Recommend clean tolerance & global same-color for Material ID maps
    state.wandTolerance = 10;
    if (wandTolRange) wandTolRange.value = "10";
    if (wandTolVal) wandTolVal.textContent = "10";
    state.wandContiguous = false;
    if (wandGlobalCheck) wandGlobalCheck.checked = true;

    setTool("wand");
    renderModeUI();
    showToast(`已叠加通道图并切到「魔棒（全局同色）」：点击任意色块即可一键全选同材质！`, "success", 3600);
  } catch (err) {
    showToast(`载入通道图失败: ${err?.message || err}`, "error", 4000);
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
  const aspectSt = getAspectState();
  if (state.taskMode === "cutout" && state.boxes.length === 0 && !globalNote) {
    showToast("请先在图片上标注要提取的物件区域，或在下方填写补充说明", "error", 3600);
    return;
  }
  if (state.taskMode === "edit" && state.boxes.length === 0 && !globalNote && !aspectSt.isChanged && !state.lightGizmo.enabled) {
    showToast("请先在图片上标注至少一个区域、启用 3D 主光源、切换目标画幅，或在下方填写整图补充说明", "error", 3600);
    return;
  }

  setBusy(true, "正在渲染指引图与原图黑白蒙版...");
  try {
    const effectiveStyle =
      state.taskMode !== "edit" && stylePresetSelect.value === "auto" ? "raw" : stylePresetSelect.value;
    const effectiveThinking =
      state.taskMode !== "edit" && (!thinkingSelect || thinkingSelect.value === "auto")
        ? "high"
        : thinkingSelect
        ? thinkingSelect.value
        : "auto";

    const parsedAiStrength = Number(comfyAiStrengthSelect?.value || state.comfyAiStrength);
    const validAiStrength =
      Number.isFinite(parsedAiStrength) && parsedAiStrength >= 0.1 && parsedAiStrength <= 1.0
        ? parsedAiStrength
        : undefined;

    const buildPayload = (legacyCompat = false) => ({
      imagePath: state.imagePath,
      baseImagePath: state.baseImagePath || undefined,
      idMapPath: state.idMapPath || undefined,
      engineMode: legacyCompat && state.engineMode === "comfy_route_c" ? "banana3" : state.engineMode,
      comfyEditType: !legacyCompat && state.engineMode === "comfy_route_c" ? (comfyEditTypeSelect?.value || state.comfyEditType) : undefined,
      comfyAiStrength: !legacyCompat && state.engineMode === "comfy_route_c" ? validAiStrength : undefined,
      comfyFast: !legacyCompat && state.engineMode === "comfy_route_c" ? Boolean(comfyFastCheck?.checked ?? state.comfyFast) : undefined,
      comfyRelight: !legacyCompat && state.engineMode === "comfy_route_c" ? Boolean(comfyRelightCheck?.checked ?? state.comfyRelight) : undefined,
      lightGizmo:
        !legacyCompat && state.lightGizmo.enabled
          ? { ...state.lightGizmo, ...buildLightGizmoPrompts(state.lightGizmo) }
          : undefined,
      taskMode: state.taskMode,
      splitLayers: state.taskMode === "split" ? state.splitLayers : undefined,
      refImages: state.refImages.map((r) => ({ path: r.path, role: r.role || "material" })),
      guardSwitches: !legacyCompat && state.taskMode === "edit" ? state.guardSwitches : undefined,
      recipeHint: !legacyCompat && state.recipeHint ? state.recipeHint : undefined,
      globalNote,
      aspectRatio: aspectSt.allowChange ? aspectSt.selected : "auto",
      sizeTier: sizeTierSelect.value,
      thinkingLevel: state.engineMode === "banana3" ? effectiveThinking : "auto",
      stylePreset: effectiveStyle,
      restoreComposite: state.taskMode === "edit" && !aspectSt.isChanged ? restoreCheck.checked : false,
      boxes: state.boxes.map((b) => {
        const isPin = b.shape === "pin";
        const isLightStrip = b.shape === "light_strip";
        const isProtect = b.role === "protect";
        let inst = b.instruction || "";
        if (legacyCompat && b.refImagePath) {
          inst = `${inst}${inst ? "；" : ""}【专属参考图：${b.refImagePath}】`;
        }
        if (legacyCompat && isPin) {
          inst = `【引线点选整片材质/软装】${inst}`;
        }
        if (legacyCompat && isProtect) {
          inst = `【蓝色硬保护区·严禁改动】${inst}`;
        }
        return {
          x1: b.x1,
          y1: b.y1,
          x2: b.x2,
          y2: b.y2,
          role: !legacyCompat ? b.role || "edit" : undefined,
          shape: legacyCompat && (isPin || isLightStrip) ? "rect" : b.shape || "rect",
          points: b.shape === "polygon" ? b.points : undefined,
          strokes: b.shape === "brush" ? b.strokes : undefined,
          line: !legacyCompat && isLightStrip ? b.line : undefined,
          lightMeta: !legacyCompat && isLightStrip ? b.lightMeta : undefined,
          maskDataUrl: b.shape === "wand" ? b.maskDataUrl : undefined,
          wandMeta: b.shape === "wand" ? b.wandMeta : undefined,
          pinLeader: !legacyCompat && isPin ? b.pinLeader : undefined,
          arrow: b.arrow || undefined,
          hexColor: b.hexColor || undefined,
          refImagePath: !legacyCompat ? b.refImagePath || undefined : undefined,
          tag: b.tag || "",
          instruction: inst,
        };
      }),
    });

    let res;
    try {
      res = await app.callServerTool({
        name: "app_export_annotations",
        arguments: buildPayload(false),
      });
      if (res?.isError && !res?.structuredContent?.ok) {
        res = await app.callServerTool({
          name: "app_export_annotations",
          arguments: buildPayload(true),
        });
      }
    } catch {
      res = await app.callServerTool({
        name: "app_export_annotations",
        arguments: buildPayload(true),
      });
    }
    const data = res.structuredContent || {};
    if (!data.ok) {
      showToast(data.error || "导出标注失败", "error", 4500);
      return;
    }

    saveCurrentDraftSnapshot(`已导出 ${new Date().toTimeString().slice(0, 8)}`);

    if (!copyOnly && state.canMessage) {
      setBusy(true, "正在发送给当前对话...");
      const msgRes = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: data.message }],
      });
      if (msgRes?.isError) {
        await copyTextFallback(data.message);
        showToast("已保存标注与黑白蒙版；自动发送被拦截，指令已复制到剪贴板。", "warn", 5000);
      } else {
        showToast(
          state.taskMode === "edit"
            ? data.aspectChanged && data.boxCount === 0
              ? `已发送智能扩图任务（${data.origAspectRatio} → ${data.aspectRatio}）到对话，AI 即将出图！`
              : `已发送 ${data.boxCount} 处标注（含黑白蒙版）到对话，AI 即将出图！`
            : `已发送「${state.taskMode}」任务到对话，AI 即将开始生成！`,
          "success",
          4200
        );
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
          ? `已保存标注图/黑白蒙版并复制指令（${data.boxCount} 个区域），可直接粘贴到对话！`
          : `已导出至：${data.annotationJsonPath}`,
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

function handleMagicWandClick(nx, ny, addToExisting) {
  if (!state.idMapImgEl && !state.wandDirectAllowed) {
    if (wandGuideCard) {
      wandGuideCard.classList.add("open");
      wandGuideCard.classList.remove("shake");
      void wandGuideCard.offsetWidth;
      wandGuideCard.classList.add("shake");
    }
    showToast("建议先导入或生成材质通道图；如需直接点原图请点卡片右下「直接在原图试用魔棒」", "warn", 2800);
    return;
  }
  const useIdMap = state.wandSource === "idmap" && state.idMapDataCache;
  const imgData = useIdMap ? state.idMapDataCache : state.imgDataCache;
  if (!imgData) {
    showToast("图像像素尚未就绪，请稍候再试", "warn", 2000);
    return;
  }
  const existingBox = addToExisting
    ? state.boxes.find((b) => b.uid === state.selectedUid && b.shape === "wand")
    : null;
  const result = magicWandSelect(imgData, nx, ny, {
    tolerance: state.wandTolerance,
    contiguous: state.wandContiguous,
    existingMask: existingBox?._mask || null,
  });
  if (!result || result.pixelCount < 16) {
    showToast("选中像素过少，请适当调大容差或换个位置点选", "warn", 2200);
    return;
  }

  const maskDataUrl = maskToBinaryDataUrl(result.mask, result.width, result.height);
  if (existingBox) {
    const idx = state.boxes.indexOf(existingBox);
    const col = getBoxColor(idx);
    existingBox._mask = result.mask;
    existingBox._maskWidth = result.width;
    existingBox._maskHeight = result.height;
    existingBox._overlayCanvas = maskToColoredCanvas(result.mask, result.width, result.height, col.rgb);
    existingBox.maskDataUrl = maskDataUrl;
    existingBox.x1 = result.bbox.x1;
    existingBox.y1 = result.bbox.y1;
    existingBox.x2 = result.bbox.x2;
    existingBox.y2 = result.bbox.y2;
    existingBox.wandMeta = {
      source: useIdMap ? "idmap" : "image",
      colorHex: result.colorHex,
      tolerance: state.wandTolerance,
      contiguous: state.wandContiguous,
    };
    renderBoxList();
    draw();
    showToast(`已加选同色区到区域 ${idx + 1}（${result.pixelCount} px）`, "success", 1800);
  } else {
    const uid = state.nextUid++;
    const col = getBoxColor(state.boxes.length);
    const overlayCanvas = maskToColoredCanvas(result.mask, result.width, result.height, col.rgb);
    state.boxes.push({
      uid,
      shape: "wand",
      ...result.bbox,
      _mask: result.mask,
      _maskWidth: result.width,
      _maskHeight: result.height,
      _overlayCanvas: overlayCanvas,
      maskDataUrl,
      wandMeta: {
        source: useIdMap ? "idmap" : "image",
        colorHex: result.colorHex,
        tolerance: state.wandTolerance,
        contiguous: state.wandContiguous,
      },
      hexColor: "",
      arrow: null,
      tag: "",
      instruction: "",
    });
    state.selectedUid = uid;
    renderBoxList(uid);
    renderLexiconHeader();
    maybeAutoRecommendThinking();
    draw();
  }
}

// Canvas mouse interactions
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (state.tool === "polygon" && state.draftPolygon.length) {
    state.draftPolygon = [];
    state.cursorNorm = null;
    draw();
    showToast("已取消当前多边形草稿", "info", 1400);
  }
});

canvas.addEventListener("dblclick", (e) => {
  if (state.tool === "polygon" && state.draftPolygon.length >= 3) {
    e.preventDefault();
    finalizePolygon();
  }
});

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

  // Check A/B split slider drag first
  if (state.splitCompare && state.baseImgEl) {
    const rect = canvasWrap.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const drawW = state.imgEl.naturalWidth * state.scale;
    const splitX = state.offsetX + drawW * state.splitRatio;
    if (Math.abs(px - splitX) <= 18) {
      state.dragMode = "split";
      canvasWrap.style.cursor = "ew-resize";
      return;
    }
  }

  const pt = clientToNorm(e.clientX, e.clientY);
  const nx = clamp01(pt.x);
  const ny = clamp01(pt.y);

  // Temporary canvas eyedropper
  if (state.tool === "eyedropper") {
    const pickedHex = sampleHexAt(state.imgDataCache, nx, ny);
    const target = state.boxes.find((b) => b.uid === state.eyedropperTargetUid);
    if (target && pickedHex) {
      target.hexColor = pickedHex;
      renderBoxList();
      maybeAutoRecommendThinking();
      showToast(`已吸取原图色号：${pickedHex}`, "success", 2000);
    }
    setTool(state.prevToolBeforeEyedropper || "box");
    return;
  }

  if (state.tool === "polygon") {
    if (state.draftPolygon.length >= 3) {
      const firstC = normToCanvas(state.draftPolygon[0][0], state.draftPolygon[0][1]);
      const rect = canvasWrap.getBoundingClientRect();
      if (Math.hypot(e.clientX - rect.left - firstC.x, e.clientY - rect.top - firstC.y) <= 13) {
        finalizePolygon();
        return;
      }
    }
    state.draftPolygon.push([nx, ny]);
    state.cursorNorm = { x: nx, y: ny };
    draw();
    return;
  }

  if (state.tool === "pin") {
    const pad = 0.015;
    const x1 = clamp01(nx - pad);
    const y1 = clamp01(ny - pad);
    const x2 = clamp01(nx + pad);
    const y2 = clamp01(ny + pad);
    const leaderX = clamp01(nx + (nx > 0.78 ? -0.07 : 0.07));
    const leaderY = clamp01(ny + (ny < 0.2 ? 0.07 : -0.07));
    const kind = pinKindSelect?.value || "material";
    const uid = state.nextUid++;
    state.boxes.push({
      uid,
      shape: "pin",
      x1,
      y1,
      x2,
      y2,
      hexColor: "",
      refImagePath: "",
      pinLeader: { fromX: leaderX, fromY: leaderY, toX: nx, toY: ny },
      arrow: null,
      tag: kind === "furniture" ? "软装单品（自动识别）" : "材质面（自动识别）",
      instruction:
        kind === "furniture"
          ? "识别箭头所指的独立软装单品，按本编号绑定的参考图或文字描述精准替换，保持原空间透视与光影"
          : "识别箭头所指的整片连续材质面及所在位置，按本编号绑定的材质贴图或文字描述整片精准替换，保持透视与收口不变",
    });
    state.selectedUid = uid;
    renderBoxList(uid);
    renderLexiconHeader();
    maybeAutoRecommendThinking();
    draw();
    showToast(`已落点引线编号 ${state.boxes.length}，可在右侧挂专属贴图或选主材`, "success", 2200);
    return;
  }

  if (state.tool === "brush") {
    state.dragMode = "brush";
    state.draftStroke = { points: [[nx, ny]], radius: getNormalizedBrushRadius() };
    draw();
    return;
  }

  if (state.tool === "light") {
    const hit = hitTestBox(e.clientX, e.clientY);
    if (hit && (hit.mode === "light-endpoint" || hit.mode === "light-move")) {
      state.selectedUid = hit.box.uid;
      state.dragMode = hit.mode;
      state.resizeCorner = hit.corner;
      state.dragStartImg = pt;
      state.dragOrigBox = { ...hit.box, line: { ...hit.box.line } };
      renderBoxList();
      draw();
      return;
    }
    state.dragMode = "light-create";
    state.draftLightStrip = { x1: nx, y1: ny, x2: nx, y2: ny };
    draw();
    return;
  }

  if (state.tool === "wand") {
    handleMagicWandClick(nx, ny, e.shiftKey);
    return;
  }

  if (state.tool === "arrow") {
    const hit = hitTestBox(e.clientX, e.clientY);
    let targetBox = hit?.box || state.boxes.find((b) => b.uid === state.selectedUid) || state.boxes[state.boxes.length - 1];
    if (!targetBox) {
      showToast("请先用框选/画笔/魔棒标出要移动的物件区域，再画箭头", "warn", 2600);
      return;
    }
    state.selectedUid = targetBox.uid;
    state.dragMode = "arrow";
    state.draftArrow = { boxUid: targetBox.uid, fromX: nx, fromY: ny, toX: nx, toY: ny };
    renderBoxList();
    draw();
    return;
  }

  // Default "box" or "protect" tool
  const hit = hitTestBox(e.clientX, e.clientY);
  if (hit) {
    state.selectedUid = hit.box.uid;
    if (hit.mode === "move" || hit.mode === "resize" || hit.mode === "light-endpoint" || hit.mode === "light-move") {
      state.dragMode = hit.mode;
      state.resizeCorner = hit.corner;
      state.dragStartImg = pt;
      state.dragOrigBox = { ...hit.box, line: hit.box.line ? { ...hit.box.line } : undefined };
    }
    renderBoxList();
    draw();
    return;
  }

  state.dragMode = "create";
  state.draftBox = { x1: nx, y1: ny, x2: nx, y2: ny };
  draw();
});

canvas.addEventListener("pointermove", (e) => {
  if (!state.imgEl) return;

  if (!state.dragMode) {
    if (state.splitCompare && state.baseImgEl) {
      const rect = canvasWrap.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const drawW = state.imgEl.naturalWidth * state.scale;
      const splitX = state.offsetX + drawW * state.splitRatio;
      if (Math.abs(px - splitX) <= 18) {
        canvasWrap.style.cursor = "ew-resize";
        return;
      }
    }
    if (state.tool === "polygon" && state.draftPolygon.length > 0) {
      const pt = clientToNorm(e.clientX, e.clientY);
      state.cursorNorm = { x: clamp01(pt.x), y: clamp01(pt.y) };
      draw();
      return;
    }
    if (state.tool === "pan" || state.spaceHeld) {
      canvasWrap.style.cursor = "grab";
    } else if (state.tool === "wand" || state.tool === "eyedropper") {
      canvasWrap.style.cursor = "cell";
    } else if (state.tool === "box" || state.tool === "protect" || state.tool === "light") {
      const hit = hitTestBox(e.clientX, e.clientY);
      if (hit?.mode === "resize") {
        canvasWrap.style.cursor = hit.corner === "tl" || hit.corner === "br" ? "nwse-resize" : "nesw-resize";
      } else if (hit?.mode === "light-endpoint") {
        canvasWrap.style.cursor = "grab";
      } else if (hit?.mode === "move" || hit?.mode === "light-move") {
        canvasWrap.style.cursor = "move";
      } else {
        canvasWrap.style.cursor = "crosshair";
      }
    } else {
      canvasWrap.style.cursor = "crosshair";
    }
    return;
  }

  if (state.dragMode === "split") {
    const pt = clientToNorm(e.clientX, e.clientY);
    state.splitRatio = Math.max(0.03, Math.min(0.97, pt.x));
    draw();
    return;
  }

  if (state.dragMode === "pan") {
    state.offsetX = state.dragStartOffset.x + (e.clientX - state.dragStartClient.x);
    state.offsetY = state.dragStartOffset.y + (e.clientY - state.dragStartClient.y);
    draw();
    return;
  }

  const pt = clientToNorm(e.clientX, e.clientY);
  const nx = clamp01(pt.x);
  const ny = clamp01(pt.y);

  if (state.dragMode === "light-create" && state.draftLightStrip) {
    const snapped = snapLineEndpoint(state.draftLightStrip.x1, state.draftLightStrip.y1, nx, ny, e.shiftKey);
    state.draftLightStrip.x2 = snapped.x;
    state.draftLightStrip.y2 = snapped.y;
    draw();
    return;
  }

  if (state.dragMode === "light-endpoint" && state.dragOrigBox?.line) {
    const b = state.boxes.find((x) => x.uid === state.selectedUid);
    if (!b || !b.line) return;
    if (state.resizeCorner === "start") {
      const snapped = snapLineEndpoint(b.line.x2, b.line.y2, nx, ny, e.shiftKey);
      b.line.x1 = snapped.x;
      b.line.y1 = snapped.y;
    } else {
      const snapped = snapLineEndpoint(b.line.x1, b.line.y1, nx, ny, e.shiftKey);
      b.line.x2 = snapped.x;
      b.line.y2 = snapped.y;
    }
    Object.assign(b, computeRegionBbox(b));
    draw();
    return;
  }

  if (state.dragMode === "light-move" && state.dragOrigBox?.line) {
    const b = state.boxes.find((x) => x.uid === state.selectedUid);
    if (!b || !b.line) return;
    const dx = pt.x - state.dragStartImg.x;
    const dy = pt.y - state.dragStartImg.y;
    const ol = state.dragOrigBox.line;
    const minX = Math.min(ol.x1, ol.x2);
    const maxX = Math.max(ol.x1, ol.x2);
    const minY = Math.min(ol.y1, ol.y2);
    const maxY = Math.max(ol.y1, ol.y2);
    const cdx = Math.max(-minX, Math.min(1 - maxX, dx));
    const cdy = Math.max(-minY, Math.min(1 - maxY, dy));
    b.line.x1 = ol.x1 + cdx;
    b.line.y1 = ol.y1 + cdy;
    b.line.x2 = ol.x2 + cdx;
    b.line.y2 = ol.y2 + cdy;
    Object.assign(b, computeRegionBbox(b));
    draw();
    return;
  }

  if (state.dragMode === "brush" && state.draftStroke) {
    const pts = state.draftStroke.points;
    const last = pts[pts.length - 1];
    if (Math.hypot(nx - last[0], ny - last[1]) >= 0.0025) {
      pts.push([nx, ny]);
      draw();
    }
    return;
  }

  if (state.dragMode === "arrow" && state.draftArrow) {
    state.draftArrow.toX = nx;
    state.draftArrow.toY = ny;
    draw();
    return;
  }

  if (state.dragMode === "create" && state.draftBox) {
    state.draftBox.x2 = nx;
    state.draftBox.y2 = ny;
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
    const nx1 = Math.max(0, Math.min(1 - w, state.dragOrigBox.x1 + dx));
    const ny1 = Math.max(0, Math.min(1 - h, state.dragOrigBox.y1 + dy));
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
      const isProtect = state.tool === "protect";
      state.boxes.push({
        uid,
        role: isProtect ? "protect" : "edit",
        shape: "rect",
        x1,
        y1,
        x2,
        y2,
        hexColor: "",
        arrow: null,
        tag: isProtect ? "硬保护锁定" : "",
        instruction: isProtect ? "锁定此区域（LOGO/文字/核心构件），严禁任何重绘、变形或模糊" : "",
      });
      state.selectedUid = uid;
      renderBoxList(uid);
      renderLexiconHeader();
      maybeAutoRecommendThinking();
      if (isProtect) {
        showToast("已添加蓝色硬保护区（导出自动生成 1:1 保护蒙版直通 --protect-mask）", "success", 2200);
      }
    }
  } else if (state.dragMode === "light-create" && state.draftLightStrip) {
    const seg = state.draftLightStrip;
    state.draftLightStrip = null;
    if (Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) > 0.015) {
      const meta = getCurrentLightMeta();
      const spec = buildLightStripSpec(meta);
      const line = { x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 };
      const bbox = computeRegionBbox({ shape: "light_strip", line, lightMeta: meta });
      const uid = state.nextUid++;
      state.boxes.push({
        uid,
        role: "edit",
        shape: "light_strip",
        ...bbox,
        line,
        lightMeta: meta,
        hexColor: spec.hexColor,
        arrow: null,
        tag: spec.tag,
        instruction: spec.instruction,
      });
      state.selectedUid = uid;
      renderBoxList(uid);
      renderLexiconHeader();
      maybeAutoRecommendThinking();
      if (state.engineMode === "comfy_route_c") {
        state.comfyRelight = true;
        if (comfyRelightCheck) comfyRelightCheck.checked = true;
        if ((comfyEditTypeSelect?.value || state.comfyEditType) === "auto") {
          state.comfyEditType = "lighting";
          if (comfyEditTypeSelect) comfyEditTypeSelect.value = "lighting";
        }
      }
      showToast("已生成矢量锚点灯带（选中可拖拽黄色端点微调，支持「✓ 同步全部」）", "success", 2200);
    } else {
      showToast("请按住拖拽拉出一段灯带路径（按住 Shift 自动吸附 0°/45°/90°）", "info", 2000);
    }
  } else if (state.dragMode === "brush" && state.draftStroke) {
    const stroke = state.draftStroke;
    state.draftStroke = null;
    const appendTarget = e.shiftKey
      ? state.boxes.find((b) => b.uid === state.selectedUid && b.shape === "brush")
      : null;
    if (appendTarget) {
      appendTarget.strokes.push(stroke);
      const bbox = computeRegionBbox(appendTarget);
      Object.assign(appendTarget, bbox);
      renderBoxList();
    } else {
      const bbox = computeRegionBbox({ shape: "brush", strokes: [stroke] });
      const uid = state.nextUid++;
      state.boxes.push({
        uid,
        role: "edit",
        shape: "brush",
        ...bbox,
        strokes: [stroke],
        hexColor: "",
        arrow: null,
        tag: "",
        instruction: "",
      });
      state.selectedUid = uid;
      renderBoxList(uid);
      renderLexiconHeader();
      maybeAutoRecommendThinking();
    }
  } else if (state.dragMode === "arrow" && state.draftArrow) {
    const da = state.draftArrow;
    state.draftArrow = null;
    const targetBox = state.boxes.find((b) => b.uid === da.boxUid);
    if (targetBox && Math.hypot(da.toX - da.fromX, da.toY - da.fromY) > 0.015) {
      targetBox.arrow = { fromX: da.fromX, fromY: da.fromY, toX: da.toX, toY: da.toY };
      renderBoxList();
      maybeAutoRecommendThinking();
      showToast("已绑定移动指引箭头", "success", 1600);
    }
  } else if (state.dragMode === "move" || state.dragMode === "resize" || state.dragMode === "light-endpoint" || state.dragMode === "light-move") {
    renderBoxList();
  }

  state.dragMode = null;
  state.resizeCorner = null;
  state.dragOrigBox = null;
  if (canvas.hasPointerCapture(e.pointerId)) {
    canvas.releasePointerCapture(e.pointerId);
  }
  if (state.tool === "pan" || state.spaceHeld) {
    canvasWrap.style.cursor = "grab";
  } else if (state.tool === "wand" || state.tool === "eyedropper") {
    canvasWrap.style.cursor = "cell";
  } else {
    canvasWrap.style.cursor = "crosshair";
  }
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
  } else if (e.key === "Enter" && !inInput && state.tool === "polygon" && state.draftPolygon.length >= 3) {
    e.preventDefault();
    finalizePolygon();
  } else if (e.key === "Escape" && !inInput) {
    if (state.tool === "eyedropper") {
      setTool(state.prevToolBeforeEyedropper || "box");
    } else if (state.draftPolygon.length) {
      state.draftPolygon = [];
      state.cursorNorm = null;
      draw();
    }
  } else if ((e.key === "[" || e.key === "]") && !inInput && state.tool === "brush") {
    const delta = e.key === "[" ? -4 : 4;
    state.brushRadiusPx = Math.max(8, Math.min(80, state.brushRadiusPx + delta));
    if (brushSizeRange) brushSizeRange.value = String(state.brushRadiusPx);
    if (brushSizeVal) brushSizeVal.textContent = `${state.brushRadiusPx}px`;
  } else if ((e.key === "g" || e.key === "G") && !inInput && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    setTool(state.tool === "protect" ? "box" : "protect");
  } else if ((e.key === "Delete" || e.key === "Backspace") && !inInput && state.selectedUid != null) {
    e.preventDefault();
    deleteBox(state.selectedUid);
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    state.spaceHeld = false;
    if (state.tool === "pan") canvasWrap.style.cursor = "grab";
    else if (state.tool === "wand" || state.tool === "eyedropper") canvasWrap.style.cursor = "cell";
    else canvasWrap.style.cursor = "crosshair";
  }
});

// Toolbar & sub-toolbar wiring
btnBoxTool.addEventListener("click", () => setTool("box"));
btnProtectTool?.addEventListener("click", () => setTool("protect"));
btnPinTool?.addEventListener("click", () => setTool("pin"));
btnPolyTool?.addEventListener("click", () => setTool("polygon"));
btnBrushTool?.addEventListener("click", () => setTool("brush"));
btnLightTool?.addEventListener("click", () => setTool("light"));
lightIntensityRange?.addEventListener("input", () => {
  state.lightIntensity = Number(lightIntensityRange.value) || 100;
  if (lightIntensityVal) lightIntensityVal.textContent = `${state.lightIntensity}%`;
});
lightWidthRange?.addEventListener("input", () => {
  state.lightWidthPx = Number(lightWidthRange.value) || 18;
});
btnLightSyncAll?.addEventListener("click", () => syncAllLightStrips());
btnSplitCompare?.addEventListener("click", () => toggleSplitCompare());
btnAlignGrid?.addEventListener("click", () => {
  state.alignGrid = !state.alignGrid;
  updateSplitAndAlignUI();
  draw();
});
const COMMERCIAL_MATERIALS = [
  { name: "胡桃木饰面", en: "natural walnut wood veneer with fine vertical grain and shadow-gap joints" },
  { name: "侘寂微水泥", en: "hand-troweled microcement plaster with subtle mineral texture" },
  { name: "天然洞石", en: "honed beige travertine stone slabs with crisp mortar joints" },
  { name: "精细水磨石", en: "architectural fine-aggregate terrazzo flooring" },
  { name: "拉丝香槟铜", en: "fine brushed champagne bronze stainless steel cladding" },
  { name: "吸音布艺硬包", en: "woven linen acoustic fabric wall panels with clean bevel seams" },
  { name: "深灰岩板", en: "large-format dark grey sintered stone slabs" },
  { name: "艺术肌理漆", en: "artisanal lime-wash textured architectural paint" },
  { name: "人字拼橡木", en: "natural oak herringbone wood flooring" },
  { name: "长虹压花玻璃", en: "reeded fluted architectural glass partition" },
  { name: "拉丝黑钛金属", en: "brushed dark titanium black stainless steel trim" },
  { name: "暖白烤漆板", en: "warm off-white architectural lacquered wood panels" },
];
if (matChipGrid) {
  matChipGrid.innerHTML = COMMERCIAL_MATERIALS.map(
    (m, i) => `<button type="button" class="mat-chip" data-mat-idx="${i}" title="${m.en}">${m.name}</button>`
  ).join("");
  matChipGrid.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".mat-chip");
    if (!btn) return;
    const mat = COMMERCIAL_MATERIALS[Number(btn.dataset.matIdx)];
    if (!mat) return;
    const tone = matToneSelect?.value || "原色自然";
    const finish = matFinishSelect?.value || "超哑光低反射";
    const snippet = `替换为${tone}${mat.name}（${finish}；${mat.en}），严格保持原建筑透视与收口不变`;
    const target = state.boxes.find((b) => b.uid === state.selectedUid);
    if (target) {
      target.tag = target.tag || mat.name;
      target.instruction = target.instruction ? `${target.instruction}；${snippet}` : snippet;
      renderBoxList(target.uid);
      showToast(`已填入「${mat.name}」到当前标注框`, "success", 1800);
    } else if (globalNoteInput) {
      globalNoteInput.value = globalNoteInput.value ? `${globalNoteInput.value}；${snippet}` : snippet;
      showToast(`未选中标注框，已将「${mat.name}」填入整图补充说明`, "info", 2000);
    }
  });
}
btnMatQuick?.addEventListener("click", () => {
  const open = !matQuickPanel?.classList.contains("open");
  matQuickPanel?.classList.toggle("open", open);
  btnMatQuick.textContent = open ? "🧱 主材 ▴" : "🧱 主材 ▾";
});
const toggleLightGizmoPanel = (forceOpen) => {
  if (!lightGizmoPanel) return;
  const open = typeof forceOpen === "boolean" ? forceOpen : !lightGizmoPanel.classList.contains("open");
  lightGizmoPanel.classList.toggle("open", open);
  renderLightGizmo();
};
btnLightGizmo?.addEventListener("click", () => toggleLightGizmoPanel());
btnSubLightGizmo?.addEventListener("click", () => toggleLightGizmoPanel(true));
lightGizmoEnable?.addEventListener("change", () => {
  state.lightGizmo.enabled = Boolean(lightGizmoEnable.checked);
  if (state.lightGizmo.enabled) enableLightGizmoAndLinkRouteC();
  else {
    renderLightGizmo();
    updateSendButtonLabel();
  }
});
btnLightGizmoReset?.addEventListener("click", () => {
  state.lightGizmo = { enabled: false, azimuth: -45, elevation: 38, tempK: 3000, intensity: 90, style: "morning_left" };
  renderLightGizmo();
  updateSendButtonLabel();
  showToast("已关闭并重置 3D 主光源方向控制", "info", 1800);
});
gizmoAzRange?.addEventListener("input", () => {
  state.lightGizmo.azimuth = Number(gizmoAzRange.value);
  state.lightGizmo.style = "custom";
  enableLightGizmoAndLinkRouteC();
});
gizmoElRange?.addEventListener("input", () => {
  state.lightGizmo.elevation = Number(gizmoElRange.value);
  state.lightGizmo.style = "custom";
  enableLightGizmoAndLinkRouteC();
});
gizmoIntRange?.addEventListener("input", () => {
  state.lightGizmo.intensity = Number(gizmoIntRange.value);
  enableLightGizmoAndLinkRouteC();
});
gizmoTempRow?.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-temp]");
  if (!btn) return;
  state.lightGizmo.tempK = Number(btn.dataset.temp) || 3000;
  enableLightGizmoAndLinkRouteC();
});
gizmoPresetRow?.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-preset]");
  if (!btn) return;
  const preset = LIGHT_GIZMO_PRESETS[btn.dataset.preset];
  if (!preset) return;
  state.lightGizmo = { ...state.lightGizmo, ...preset, style: btn.dataset.preset, enabled: true };
  enableLightGizmoAndLinkRouteC();
  showToast(`已切换 3D 主光源预设：${preset.label}`, "success", 1800);
});
if (lightGizmoSvg) {
  const updateSphereFromPointer = (clientX, clientY) => {
    const rect = lightGizmoSvg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((clientX - rect.left) / rect.width) * 140 - 70;
    const ny = ((clientY - rect.top) / rect.height) * 120 - 60;
    state.lightGizmo.azimuth = Math.max(-180, Math.min(180, Math.round((nx / 42) * 110)));
    state.lightGizmo.elevation = Math.max(-20, Math.min(80, Math.round((-ny / 42) * 75)));
    state.lightGizmo.style = "custom";
    enableLightGizmoAndLinkRouteC();
  };
  lightGizmoSvg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    lightGizmoSvg.setPointerCapture(e.pointerId);
    updateSphereFromPointer(e.clientX, e.clientY);
  });
  lightGizmoSvg.addEventListener("pointermove", (e) => {
    if (!lightGizmoSvg.hasPointerCapture(e.pointerId)) return;
    updateSphereFromPointer(e.clientX, e.clientY);
  });
  lightGizmoSvg.addEventListener("pointerup", (e) => {
    if (lightGizmoSvg.hasPointerCapture(e.pointerId)) {
      lightGizmoSvg.releasePointerCapture(e.pointerId);
    }
  });
}
btnHistorySnap?.addEventListener("click", () => {
  if (!historyPopover) return;
  const open = !historyPopover.classList.contains("open");
  historyPopover.classList.toggle("open", open);
  if (open) renderHistoryPopover();
});
btnCloseHistory?.addEventListener("click", () => {
  historyPopover?.classList.remove("open");
});
btnSaveDraftSnap?.addEventListener("click", () => saveCurrentDraftSnapshot());
btnWandTool?.addEventListener("click", () => setTool("wand"));
btnArrowTool?.addEventListener("click", () => setTool("arrow"));
btnPanTool.addEventListener("click", () => setTool("pan"));

$("btnPolyFinish")?.addEventListener("click", () => finalizePolygon());
$("btnPolyCancel")?.addEventListener("click", () => {
  state.draftPolygon = [];
  state.cursorNorm = null;
  draw();
});
$("btnCancelEyedropper")?.addEventListener("click", () => {
  setTool(state.prevToolBeforeEyedropper || "box");
});

if (brushSizeRange) {
  brushSizeRange.addEventListener("input", () => {
    state.brushRadiusPx = Number(brushSizeRange.value) || 26;
    if (brushSizeVal) brushSizeVal.textContent = `${state.brushRadiusPx}px`;
  });
}
if (wandTolRange) {
  wandTolRange.addEventListener("input", () => {
    state.wandTolerance = Number(wandTolRange.value) || 0;
    if (wandTolVal) wandTolVal.textContent = String(state.wandTolerance);
  });
}
if (wandGlobalCheck) {
  wandGlobalCheck.addEventListener("change", () => {
    state.wandContiguous = !wandGlobalCheck.checked;
  });
}
if (btnLoadIdMap) {
  btnLoadIdMap.addEventListener("click", () => loadIdMapViaDialog());
}
if (btnWandSource) {
  btnWandSource.addEventListener("click", () => {
    if (!state.idMapDataCache) return;
    state.wandSource = state.wandSource === "idmap" ? "image" : "idmap";
    updateSubToolbar();
    showToast(`魔棒采样已切到：${state.wandSource === "idmap" ? "材质通道图" : "原图"}`, "info", 1600);
  });
}
if (idMapAlphaRange) {
  idMapAlphaRange.addEventListener("input", () => {
    state.idMapOpacity = (Number(idMapAlphaRange.value) || 0) / 100;
    draw();
  });
}
if (btnClearIdMap) {
  btnClearIdMap.addEventListener("click", () => {
    state.idMapPath = "";
    state.idMapImgEl = null;
    state.idMapDataCache = null;
    state.wandSource = "image";
    updateSubToolbar();
    renderModeUI();
    draw();
    showToast("已移除叠加材质通道图", "info", 1600);
  });
}

if (modeBar) {
  modeBar.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => setTaskMode(btn.dataset.mode));
  });
}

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
  state.draftPolygon = [];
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
if (aspectRatioSelect) {
  aspectRatioSelect.addEventListener("change", () => {
    state.aspectRatio = aspectRatioSelect.value || "auto";
    updateAspectUI();
    maybeAutoRecommendThinking();
    renderBoxList();
    if (state.imgEl) {
      fitToView();
      const aspectSt = getAspectState();
      if (aspectSt.isChanged) {
        showToast(`已切换目标画幅 ${aspectSt.selected}（虚线区域将由 AI 自动扩图补全）`, "info", 2600);
      }
    }
  });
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
  if (force && btnCheckUpdateNow) {
    btnCheckUpdateNow.disabled = true;
    btnCheckUpdateNow.classList.add("spinning");
    showToast("正在检测 GitHub 最新版本...", "info", 1800);
  }
  try {
    const res = await app.callServerTool({
      name: "app_check_update",
      arguments: { force },
    });
    const data = res?.structuredContent;
    if (data?.ok && data?.hasUpdate) {
      state.updateInfo = data;
      renderUpdateUI();
      if (force) {
        if (updatePopover) updatePopover.classList.add("open");
        showToast(`发现新版本 v${data.latestVersion}，可在弹窗内一键升级！`, "success", 3200);
      }
    } else if (force) {
      if (data?.disabled) {
        showToast("已在本地 config.json 关闭更新检查", "info", 2400);
      } else if (data?.checked) {
        showToast(`✓ 当前已是最新版本 v${data.currentVersion || state.engineStatus?.pluginVersion || ""}`, "success", 2400);
      } else {
        showToast("检测更新失败，请确认网络可访问 GitHub 后重试", "warn", 2800);
      }
    }
  } catch {
    if (force) {
      showToast("检测更新失败，请稍后重试", "warn", 2600);
    }
  } finally {
    if (force && btnCheckUpdateNow) {
      btnCheckUpdateNow.disabled = false;
      btnCheckUpdateNow.classList.remove("spinning");
    }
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

if (btnGuideImportIdMap) {
  btnGuideImportIdMap.addEventListener("click", () => loadIdMapViaDialog());
}
if (btnGuideGenIdMap) {
  btnGuideGenIdMap.addEventListener("click", () => {
    if (state.engineMode !== "banana3") {
      if (enginePopover) enginePopover.classList.add("open");
      showToast("AI 生成材质通道图需使用 Nano Banana 3 模式，可在此一键切换（或点击导入 SU/Enscape 通道图）", "warn", 3500);
      return;
    }
    state.wandDirectAllowed = true;
    setTool("box");
    setTaskMode("segment");
    showToast("已切换到「材质通道」模式，点击右下角「发送到对话 · 生成通道图」即可生成！", "success", 3200);
  });
}
if (btnGuideDirectWand) {
  btnGuideDirectWand.addEventListener("click", () => {
    state.wandDirectAllowed = true;
    updateSubToolbar();
    showToast("已解锁原图魔棒（可在顶部悬浮条调大容差 / 勾选全局同色）", "info", 2400);
  });
}

if (btnEngineBadge) {
  btnEngineBadge.addEventListener("click", () => {
    if (enginePopover) enginePopover.classList.toggle("open");
  });
}
if (btnCloseEngine) {
  btnCloseEngine.addEventListener("click", () => {
    if (enginePopover) enginePopover.classList.remove("open");
  });
}
if (btnModeComfyC) {
  btnModeComfyC.addEventListener("click", () => {
    state.engineUserOverride = true;
    state.engineMode = "comfy_route_c";
    applyEngineModeUI();
    if (enginePopover) enginePopover.classList.remove("open");
    showToast("已切至路线 C 免费局改模式（0 费用 · 蒙版外 0px 零漂移）", "success", 2400);
  });
}
if (btnModeBanana3) {
  btnModeBanana3.addEventListener("click", () => {
    state.engineUserOverride = true;
    state.engineMode = "banana3";
    applyEngineModeUI();
    showToast("已切至 Nano Banana 3 全功能模式", "success", 2200);
  });
}
if (btnModeStandard) {
  btnModeStandard.addEventListener("click", () => {
    state.engineUserOverride = true;
    state.engineMode = "standard";
    applyEngineModeUI();
    if (enginePopover) enginePopover.classList.remove("open");
    showToast("已切至通用生图兼容模式（适配内置生图 / Codex）", "info", 2400);
  });
}
if (comfyEditTypeSelect) {
  comfyEditTypeSelect.addEventListener("change", () => {
    state.comfyEditType = comfyEditTypeSelect.value;
    if (state.comfyEditType === "lighting" && comfyRelightCheck) {
      comfyRelightCheck.checked = true;
      state.comfyRelight = true;
    }
  });
}
if (comfyAiStrengthSelect) {
  comfyAiStrengthSelect.addEventListener("change", () => {
    state.comfyAiStrength = comfyAiStrengthSelect.value || "";
  });
}
if (comfyFastCheck) {
  comfyFastCheck.addEventListener("change", () => {
    state.comfyFast = Boolean(comfyFastCheck.checked);
  });
}
if (comfyRelightCheck) {
  comfyRelightCheck.addEventListener("change", () => {
    state.comfyRelight = Boolean(comfyRelightCheck.checked);
  });
}
if (btnEngineAuto) {
  btnEngineAuto.addEventListener("click", () => {
    state.engineUserOverride = false;
    if (state.engineStatus) {
      applyDetectedEngineStatus(state.engineStatus);
      const label =
        state.engineMode === "comfy_route_c"
          ? "路线 C 免费局改"
          : state.engineMode === "banana3"
          ? "Nano Banana 3"
          : "通用兼容模式";
      showToast(`已恢复自动检测：${label}`, "info", 2200);
    }
  });
}
if (btnCheckUpdateNow) {
  btnCheckUpdateNow.addEventListener("click", () => checkForUpdates(true));
}

function renderGuardSwitchBar() {
  if (!guardSwitchBar) return;
  guardSwitchBar.querySelectorAll(".guard-chip").forEach((btn) => {
    const key = btn.dataset.guard;
    btn.classList.toggle("active", state.guardSwitches.includes(key));
  });
}

if (guardSwitchBar) {
  guardSwitchBar.querySelectorAll(".guard-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.guard;
      if (!key) return;
      if (state.guardSwitches.includes(key)) {
        state.guardSwitches = state.guardSwitches.filter((k) => k !== key);
      } else {
        state.guardSwitches = [...state.guardSwitches, key];
      }
      renderGuardSwitchBar();
      maybeAutoRecommendThinking();
    });
  });
}

new ResizeObserver(() => resizeCanvas()).observe(canvasWrap);

// Initialize MCP App SDK (register handlers BEFORE connect!)
const app = new App({ name: "JOYUAN 改图画板", version: "2.7.0" }, {});

function handleToolPayload(structured) {
  if (!structured || typeof structured !== "object") return;
  if (structured.engineStatus) {
    applyDetectedEngineStatus(structured.engineStatus);
  }
  if (Array.isArray(structured.customLexicon)) {
    state.customLexicon = structured.customLexicon;
    if (state.lexiconOpen) renderLexicon();
  }
  if (typeof structured.recipeHint === "string") {
    state.recipeHint = structured.recipeHint;
  }
  if (Array.isArray(structured.guardSwitches) && structured.guardSwitches.length) {
    state.guardSwitches = structured.guardSwitches.filter((x) => typeof x === "string");
    renderGuardSwitchBar();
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
    app
      .callServerTool({ name: "app_get_engine_status", arguments: {} })
      .then((res) => {
        if (res?.structuredContent?.ok) {
          applyDetectedEngineStatus(res.structuredContent);
        }
      })
      .catch(() => {});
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
  applyEngineModeUI();
  renderGuardSwitchBar();
  renderLightGizmo();
  updateHistoryBadge();
  updateSubToolbar();
  renderBoxList();
  renderLexicon();
}

boot();

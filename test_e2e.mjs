import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const serverPath =
  process.env.JOYUAN_SERVER_PATH ||
  path.join(os.homedir(), ".gemini", "config", "plugins", "joyuan-annotator", "dist", "server.mjs");

assert.ok(fs.existsSync(serverPath), `Built server not found at ${serverPath}. Run \`npm run build\` first.`);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "joyuan-annotator-e2e-"));
const testImg = path.join(tmpDir, "sample_room.png");
const refImg = path.join(tmpDir, "ref_material.png");
const mockLedger = path.join(tmpDir, "mock_ledger.json");

// Generate synthetic 800x600 base and 400x400 reference images via Python + Pillow
const pyCmd = process.platform === "win32" ? "python" : "python3";
const gen = spawnSync(
  pyCmd,
  [
    "-c",
    "from PIL import Image, ImageDraw; import sys; img = Image.new('RGB', (800, 600), (232, 228, 220)); d = ImageDraw.Draw(img); d.rectangle([120, 140, 680, 520], outline=(110, 95, 80), width=4); img.save(sys.argv[1]); ref = Image.new('RGB', (400, 400), (160, 145, 125)); ref.save(sys.argv[2])",
    testImg,
    refImg,
  ],
  { encoding: "utf8", windowsHide: true }
);
assert.equal(gen.status, 0, `Failed to create synthetic test image: ${gen.stderr || gen.stdout}`);

fs.writeFileSync(
  mockLedger,
  JSON.stringify(
    {
      months: {
        "2026-12": {
          entries: [
            {
              output: testImg,
              size_tier: "2K",
              timestamp: "2026-12-13T10:00:00",
            },
          ],
        },
      },
    },
    null,
    2
  ),
  "utf8"
);

const proc = spawn(process.execPath, [serverPath], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    JOYUAN_ANNOTATOR_NO_UPDATE_CHECK: "1",
    JOYUAN_ANNOTATOR_LEDGER_PATHS: mockLedger,
  },
});
proc.stderr.on("data", (d) => process.stderr.write("[SERVER STDERR] " + d.toString()));

let buf = "";
const pending = new Map();
proc.stdout.setEncoding("utf8");
proc.stdout.on("data", (chunk) => {
  buf += chunk;
  while (true) {
    const nl = buf.indexOf("\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout on " + method)), 15000);
    pending.set(id, (msg) => {
      clearTimeout(t);
      resolve(msg);
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "e2e-test", version: "1.0.0" },
  });
  assert.ok(init.result?.capabilities, "initialize did not return capabilities");
  console.log("1. INIT OK:", JSON.stringify(init.result.capabilities));
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const tools = await rpc("tools/list");
  const toolList = tools.result?.tools || [];
  const toolNames = toolList.map((t) => t.name);
  const expectedTools = [
    "open_annotator",
    "app_load_image",
    "app_browse_images",
    "app_recent_images",
    "app_pick_file",
    "app_get_lexicon",
    "app_get_engine_status",
    "app_check_update",
    "app_apply_update",
    "app_export_annotations",
  ];
  for (const name of expectedTools) {
    assert.ok(toolNames.includes(name), `missing ${name} tool`);
  }
  for (const t of toolList) {
    assert.ok(t.annotations && typeof t.annotations === "object", `${t.name} missing annotations`);
    for (const hintKey of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof t.annotations[hintKey], "boolean", `${t.name} missing boolean annotations.${hintKey}`);
    }
  }
  const pickTool = toolList.find((t) => t.name === "app_pick_file");
  assert.ok(pickTool?.description?.includes("Python"), "app_pick_file description should declare Python helper");
  assert.equal(pickTool?.annotations?.readOnlyHint, true);
  assert.equal(pickTool?.annotations?.idempotentHint, false);
  console.log("2. TOOLS (10/10 annotated):", toolNames);

  const resRead = await rpc("resources/read", { uri: "ui://joyuan-annotator/app.html" });
  const c0 = resRead.result?.contents?.[0];
  assert.equal(c0?.mimeType, "text/html;profile=mcp-app");
  assert.ok(c0?.text?.length > 1000, "app.html resource looks too small");
  assert.ok(c0?.text?.includes("lexiconPanel"), "app.html missing lexiconPanel UI");
  assert.ok(c0?.text?.includes("btnUpdateBadge"), "app.html missing btnUpdateBadge UI");
  assert.ok(c0?.text?.includes("updatePopover"), "app.html missing updatePopover UI");
  assert.ok(c0?.text?.includes("thinkingLevel"), "app.html missing thinkingLevel select");
  assert.ok(c0?.text?.includes("btnAddRef"), "app.html missing btnAddRef button");
  assert.ok(c0?.text?.includes("btnPolyTool"), "app.html missing v2 polygon tool");
  assert.ok(c0?.text?.includes("btnBrushTool"), "app.html missing v2 brush tool");
  assert.ok(c0?.text?.includes("btnWandTool"), "app.html missing v2 magic-wand tool");
  assert.ok(c0?.text?.includes("btnArrowTool"), "app.html missing v2 arrow tool");
  assert.ok(c0?.text?.includes("modeBar"), "app.html missing v2 modeBar");
  assert.ok(c0?.text?.includes("subToolbar"), "app.html missing v2 subToolbar");
  assert.ok(c0?.text?.includes("btnLoadIdMap"), "app.html missing v2 btnLoadIdMap");
  assert.ok(c0?.text?.includes("canvasToolDock"), "app.html missing v2.1 canvasToolDock");
  assert.ok(c0?.text?.includes("wandGuideCard"), "app.html missing v2.1 wandGuideCard");
  assert.ok(c0?.text?.includes("btnEngineBadge"), "app.html missing v2.1 btnEngineBadge");
  assert.ok(c0?.text?.includes("enginePopover"), "app.html missing v2.1 enginePopover");
  assert.ok(c0?.text?.includes("versionBadge"), "app.html missing v2.1 versionBadge");
  assert.ok(c0?.text?.includes("btnCheckUpdateNow"), "app.html missing v2.1 btnCheckUpdateNow");
  assert.ok(c0?.text?.includes('id="aspectRatio"'), "app.html missing v2.2 aspectRatio select");
  assert.ok(c0?.text?.includes('id="guardSwitchBar"'), "app.html missing v2.4 guardSwitchBar");
  assert.ok(c0?.text?.includes("熄灭灯带"), "app.html missing v2.4 light-strip OFF option");
  assert.ok(c0?.text?.includes('id="btnProtectTool"'), "app.html missing v2.6 btnProtectTool");
  assert.ok(c0?.text?.includes('id="btnSplitCompare"'), "app.html missing v2.6 btnSplitCompare");
  assert.ok(c0?.text?.includes('id="btnAlignGrid"'), "app.html missing v2.6 btnAlignGrid");
  assert.ok(c0?.text?.includes('id="btnLightSyncAll"'), "app.html missing v2.6 btnLightSyncAll");
  assert.ok(c0?.text?.includes('id="comfyAiStrength"'), "app.html missing v2.6 comfyAiStrength");
  assert.ok(c0?.text?.includes('id="btnLightGizmo"'), "app.html missing v2.7 btnLightGizmo");
  assert.ok(c0?.text?.includes('id="lightGizmoPanel"'), "app.html missing v2.7 lightGizmoPanel");
  assert.ok(c0?.text?.includes('id="lightGizmoSvg"'), "app.html missing v2.7 lightGizmoSvg");
  assert.ok(c0?.text?.includes('id="btnHistorySnap"'), "app.html missing v2.7 btnHistorySnap");
  assert.ok(c0?.text?.includes('id="historyPopover"'), "app.html missing v2.7 historyPopover");
  assert.ok(c0?.text?.includes("btnModeComfyC"), "app.html missing Route C btnModeComfyC");
  assert.ok(c0?.text?.includes("comfyOptRow"), "app.html missing Route C comfyOptRow");
  assert.ok(c0?.text?.includes("comfyFastCheck"), "app.html missing Route C comfyFastCheck");
  assert.ok(c0?.text?.includes("comfyRelightCheck"), "app.html missing Route C comfyRelightCheck");
  console.log("3. RESOURCE:", { uri: c0.uri, mimeType: c0.mimeType, len: c0.text.length });

  const lexRes = await rpc("tools/call", { name: "app_get_lexicon", arguments: {} });
  const lexData = lexRes.result?.structuredContent;
  assert.equal(lexData?.ok, true, "app_get_lexicon failed");
  assert.ok(Array.isArray(lexData?.customLexicon), "customLexicon should be an array");
  console.log("3b. LEXICON:", { ok: lexData.ok, customCount: lexData.customLexicon.length });

  const engRes = await rpc("tools/call", { name: "app_get_engine_status", arguments: {} });
  const engData = engRes.result?.structuredContent;
  assert.equal(engData?.ok, true, "app_get_engine_status failed");
  assert.ok(["comfy_route_c", "banana3", "standard"].includes(engData?.recommendedMode), `unexpected recommendedMode: ${engData?.recommendedMode}`);
  assert.ok(typeof engData?.pluginVersion === "string" && engData.pluginVersion.length >= 5, "missing pluginVersion");
  assert.ok(typeof engData?.engineModelLabel === "string" && engData.engineModelLabel.length > 0, "missing engineModelLabel");
  console.log("3b2. ENGINE_STATUS:", {
    recommendedMode: engData.recommendedMode,
    pluginVersion: engData.pluginVersion,
    engineModelLabel: engData.engineModelLabel,
  });

  const chkRes = await rpc("tools/call", { name: "app_check_update", arguments: {} });
  const chkData = chkRes.result?.structuredContent;
  assert.equal(chkData?.ok, true, "app_check_update failed");
  assert.equal(chkData?.disabled, true, "expected update check disabled under JOYUAN_ANNOTATOR_NO_UPDATE_CHECK=1");

  const badUpdRes = await rpc("tools/call", {
    name: "app_apply_update",
    arguments: { downloadUrl: "https://evil.example.com/fake.zip", latestVersion: "9.9.9" },
  });
  assert.equal(badUpdRes.result?.structuredContent?.ok, false, "expected untrusted downloadUrl to be rejected");
  console.log("3c. UPDATE_GUARD:", { disabledCheck: chkData.disabled, rejectedUntrusted: true });

  const openRes = await rpc("tools/call", { name: "open_annotator", arguments: { imagePath: testImg } });
  assert.equal(openRes.result?.structuredContent?.imagePath, testImg);
  console.log("4. OPEN_ANNOTATOR:", openRes.result.structuredContent);

  const loadRes = await rpc("tools/call", { name: "app_load_image", arguments: { imagePath: testImg } });
  const ld = loadRes.result?.structuredContent;
  assert.equal(ld?.ok, true, `app_load_image failed: ${JSON.stringify(ld)}`);
  assert.equal(ld.origWidth, 800);
  assert.equal(ld.origHeight, 600);
  assert.ok(ld.dataUrl?.startsWith("data:image/jpeg;base64,"));
  console.log("5. LOAD_IMAGE:", {
    ok: ld.ok,
    orig: `${ld.origWidth}x${ld.origHeight}`,
    previewBytes: ld.previewBytes,
  });

  const browseRes = await rpc("tools/call", { name: "app_browse_images", arguments: { dirPath: tmpDir } });
  const bd = browseRes.result?.structuredContent;
  assert.equal(bd?.ok, true, `app_browse_images failed: ${JSON.stringify(bd)}`);
  assert.ok((bd.images?.length || 0) >= 1, "expected at least 1 image in temp dir");
  console.log("6. BROWSE:", { ok: bd.ok, count: bd.images.length });

  const recentRes = await rpc("tools/call", { name: "app_recent_images", arguments: { limit: 8 } });
  const rd = recentRes.result?.structuredContent;
  assert.equal(rd?.ok, true, `app_recent_images failed: ${JSON.stringify(rd)}`);
  assert.equal(rd.images?.length, 1, "expected 1 recent image from mock ledger");
  assert.equal(rd.images[0].path, testImg);
  assert.equal(rd.images[0].sizeTier, "2K");
  console.log("6b. RECENT_IMAGES:", { ok: rd.ok, count: rd.images.length, tier: rd.images[0].sizeTier });

  const expRes = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      refImagePaths: [refImg],
      sizeTier: "8K",
      thinkingLevel: "high",
      stylePreset: "arch-render-enhance",
      restoreComposite: true,
      globalNote: "保持4000K柔和日光质感",
      boxes: [
        { x1: 0.60, y1: 0.45, x2: 0.88, y2: 0.85, tag: "换材质", instruction: "接待台换成深色拉丝古铜+天然黑金沙大理石台面" },
        { x1: 0.25, y1: 0.44, x2: 0.36, y2: 0.72, tag: "删杂物", instruction: "移除这盆绿植，改为极简雕塑摆件" },
      ],
    },
  });
  const ed = expRes.result?.structuredContent;
  assert.equal(ed?.ok, true, `app_export_annotations failed: ${JSON.stringify(ed)}`);
  assert.equal(ed.boxCount, 2);
  assert.equal(ed.aspectRatio, "4:3");
  assert.equal(ed.thinkingLevel, "high");
  assert.equal(ed.refCount, 1);
  assert.ok(ed.message.includes("--aspect 4:3"), "missing inferred --aspect 4:3");
  assert.ok(ed.message.includes("--thinking high"), "missing --thinking high");
  assert.ok(ed.message.includes("8K"), "missing 8K tier");
  assert.ok(ed.message.includes("IMAGE 3"), "missing IMAGE 3 reference image");
  assert.ok(fs.existsSync(ed.annotatedImagePath), "annotated image file missing");
  assert.ok(fs.existsSync(ed.annotationJsonPath), "annotation json file missing");
  console.log("7. EXPORT:", { ok: ed.ok, boxCount: ed.boxCount, png: ed.annotatedImagePath, json: ed.annotationJsonPath });

  // 7b. Irregular shapes (polygon + brush + magic wand) + B&W mask + arrow + HEX + font ref
  const wandGen = spawnSync(
    pyCmd,
    [
      "-c",
      "import base64, io; from PIL import Image, ImageDraw; m = Image.new('L', (200, 150), 0); d = ImageDraw.Draw(m); d.rectangle([40, 30, 160, 120], fill=255); b = io.BytesIO(); m.save(b, format='PNG'); print('data:image/png;base64,' + base64.b64encode(b.getvalue()).decode())",
    ],
    { encoding: "utf8", windowsHide: true }
  );
  assert.equal(wandGen.status, 0, `Failed to make synthetic wand mask: ${wandGen.stderr}`);
  const wandDataUrl = wandGen.stdout.trim();

  const expV2 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "edit",
      refImages: [{ path: refImg, role: "font" }],
      sizeTier: "2K",
      thinkingLevel: "high",
      stylePreset: "arch-render-enhance",
      restoreComposite: true,
      boxes: [
        {
          x1: 0.1,
          y1: 0.1,
          x2: 0.4,
          y2: 0.4,
          shape: "polygon",
          points: [[0.1, 0.1], [0.4, 0.12], [0.35, 0.4], [0.12, 0.35]],
          hexColor: "#002FA7",
          tag: "换材质",
          instruction: "弧形沙发改克莱因蓝绒面",
        },
        {
          x1: 0.5,
          y1: 0.2,
          x2: 0.7,
          y2: 0.5,
          shape: "brush",
          strokes: [{ points: [[0.52, 0.25], [0.65, 0.42]], radius: 0.04 }],
          arrow: { fromX: 0.6, fromY: 0.35, toX: 0.85, toY: 0.65 },
          tag: "改造型",
          instruction: "单椅移至右侧靠窗",
        },
        {
          x1: 0.2,
          y1: 0.2,
          x2: 0.8,
          y2: 0.8,
          shape: "wand",
          maskDataUrl: wandDataUrl,
          wandMeta: { source: "idmap", colorHex: "#D4A373", tolerance: 10, contiguous: false },
          tag: "去文字",
          instruction: "招牌文字参照字体图替换",
        },
      ],
    },
  });
  const ed2 = expV2.result?.structuredContent;
  assert.equal(ed2?.ok, true, `v2 irregular export failed: ${JSON.stringify(ed2)}`);
  assert.equal(ed2.hasIrregularMask, true, "expected hasIrregularMask=true");
  assert.equal(ed2.arrowCount, 1, "expected arrowCount=1");
  assert.equal(ed2.hexCount, 1, "expected hexCount=1");
  assert.ok(ed2.maskImagePath && fs.existsSync(ed2.maskImagePath), "missing generated B&W mask PNG");
  assert.ok(ed2.message.includes("原生黑白精准蒙版"), "missing B&W mask reference in prompt");
  assert.ok(ed2.message.includes("#002FA7"), "missing HEX color in prompt");
  assert.ok(ed2.message.includes("涂鸦箭头移动"), "missing arrow move instruction in prompt");
  assert.ok(ed2.message.includes("自定义字体样式参考图"), "missing font specimen reference description");
  assert.ok(ed2.message.includes("--mask"), "missing --mask composite hint");

  const maskVerify = spawnSync(
    pyCmd,
    [
      "-c",
      "import sys; from PIL import Image; im = Image.open(sys.argv[1]); print(im.mode, im.size[0], im.size[1], im.getextrema()[0], im.getextrema()[1])",
      ed2.maskImagePath,
    ],
    { encoding: "utf8", windowsHide: true }
  );
  assert.equal(maskVerify.status, 0);
  assert.equal(maskVerify.stdout.trim(), "L 800 600 0 255", `Unexpected mask PNG properties: ${maskVerify.stdout}`);
  console.log("7b. V2 IRREGULAR MASK + ARROW + HEX + FONT OK:", { mask: ed2.maskImagePath });

  // 7c. Cutout mode
  const expCutout = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "cutout",
      sizeTier: "2K",
      boxes: [{ x1: 0.2, y1: 0.2, x2: 0.5, y2: 0.7, shape: "rect", instruction: "提取单人休闲椅" }],
    },
  });
  const edCut = expCutout.result?.structuredContent;
  assert.equal(edCut?.ok, true, `cutout export failed: ${JSON.stringify(edCut)}`);
  assert.equal(edCut.thinkingLevel, "high");
  assert.equal(edCut.stylePreset, "raw");
  assert.ok(edCut.message.includes("Alpha 透明通道"), "missing Alpha cutout instruction");
  console.log("7c. CUTOUT MODE OK");

  // 7d. Split mode (empty boxes allowed)
  const expSplit = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "split",
      splitLayers: ["建筑墙顶", "地面", "软装家具"],
      boxes: [],
    },
  });
  const edSplit = expSplit.result?.structuredContent;
  assert.equal(edSplit?.ok, true, `split export failed: ${JSON.stringify(edSplit)}`);
  assert.equal(edSplit.thinkingLevel, "high");
  assert.ok(edSplit.message.includes("场景多图层拆解"), "missing layer split header");
  assert.ok(edSplit.message.includes("建筑墙顶"), "missing selected split layers");
  console.log("7d. SPLIT MODE OK");

  // 7e. Segment mode (empty boxes allowed)
  const expSeg = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "segment",
      boxes: [],
    },
  });
  const edSeg = expSeg.result?.structuredContent;
  assert.equal(edSeg?.ok, true, `segment export failed: ${JSON.stringify(edSeg)}`);
  assert.equal(edSeg.thinkingLevel, "high");
  assert.equal(edSeg.stylePreset, "raw");
  assert.ok(edSeg.message.includes("Color-ID"), "missing Color-ID segmentation prompt");
  console.log("7e. SEGMENT MODE OK");

  // 7f. Standard compatible engine mode (no --thinking / no CLI flags)
  const expStd = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "standard",
      taskMode: "edit",
      sizeTier: "2K",
      boxes: [{ x1: 0.15, y1: 0.2, x2: 0.6, y2: 0.7, shape: "rect", instruction: "桌面改为浅色橡木" }],
    },
  });
  const edStd = expStd.result?.structuredContent;
  assert.equal(edStd?.ok, true, `standard export failed: ${JSON.stringify(edStd)}`);
  assert.equal(edStd.engineMode, "standard");
  assert.ok(!edStd.message.includes("--thinking"), "standard mode should not emit --thinking flag");
  assert.ok(edStd.message.includes("桌面改为浅色橡木"), "standard mode missing edit instruction");
  assert.ok(edStd.message.includes("IMAGE 1"), "standard mode missing source image");
  assert.ok(edStd.message.includes("IMAGE 2"), "standard mode missing annotated guide image");
  console.log("7f. STANDARD ENGINE COMPAT MODE OK");

  // 7g. Pure aspect-ratio outpainting (4:3 -> 16:9, zero boxes allowed)
  const expExpandOnly = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "edit",
      aspectRatio: "16:9",
      sizeTier: "2K",
      thinkingLevel: "high",
      boxes: [],
    },
  });
  const edExpOnly = expExpandOnly.result?.structuredContent;
  assert.equal(edExpOnly?.ok, true, `expand-only export failed: ${JSON.stringify(edExpOnly)}`);
  assert.equal(edExpOnly.origAspectRatio, "4:3");
  assert.equal(edExpOnly.aspectRatio, "16:9");
  assert.equal(edExpOnly.aspectChanged, true);
  assert.equal(edExpOnly.meta?.restore_composite, false);
  assert.ok(edExpOnly.message.includes("--aspect 16:9"), "missing target --aspect 16:9");
  assert.ok(edExpOnly.message.includes("左右两侧自然延伸扩展"), "missing horizontal outpainting guidance");
  console.log("7g. PURE ASPECT OUTPAINTING (4:3 -> 16:9) OK");

  // 7h. Vertical aspect change + box edit with restoreComposite auto-disabled
  const expExpandBox = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "edit",
      aspectRatio: "9:16",
      sizeTier: "2K",
      restoreComposite: true,
      boxes: [{ x1: 0.2, y1: 0.3, x2: 0.7, y2: 0.8, shape: "rect", instruction: "桌面换浅橡木" }],
    },
  });
  const edExpBox = expExpandBox.result?.structuredContent;
  assert.equal(edExpBox?.ok, true, `vertical expand + box failed: ${JSON.stringify(edExpBox)}`);
  assert.equal(edExpBox.aspectRatio, "9:16");
  assert.equal(edExpBox.aspectChanged, true);
  assert.equal(edExpBox.meta?.restore_composite, false, "expected restore_composite forced false when aspectChanged");
  assert.ok(edExpBox.message.includes("--aspect 9:16"), "missing target --aspect 9:16");
  assert.ok(edExpBox.message.includes("上下"), "missing vertical outpainting guidance");
  assert.ok(!edExpBox.message.includes("开启原片无损局部回贴"), "restore composite prompt should be omitted when aspectChanged");
  console.log("7h. VERTICAL EXPAND + RESTORE GUARD (4:3 -> 9:16) OK");

  // 7i. Pin shape preservation + Guard switches + JSON guard + Cockpit state v1.1 sync
  const agyMemDir = path.join(tmpDir, ".agy-memory");
  fs.mkdirSync(agyMemDir, { recursive: true });
  const expV24 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      taskMode: "edit",
      recipeHint: "light_strip_enhance",
      guardSwitches: ["lock_geometry", "existing_lights_only", "preserve_coarse_texture", "json_guard"],
      sizeTier: "2K",
      boxes: [
        {
          x1: 0.45,
          y1: 0.45,
          x2: 0.55,
          y2: 0.55,
          shape: "pin",
          pinLeader: { fromX: 0.62, fromY: 0.35, toX: 0.5, toY: 0.5 },
          tag: "熄灭灯带",
          instruction: "精准关闭吊顶左侧多余灯带",
        },
      ],
    },
  });
  const ed24 = expV24.result?.structuredContent;
  assert.equal(ed24?.ok, true, `v2.4 guard+pin export failed: ${JSON.stringify(ed24)}`);
  assert.equal(ed24.meta?.boxes?.[0]?.shape, "pin", "expected pin shape preserved (bugfix)");
  assert.equal(ed24.recipeHint, "light_strip_enhance", "missing recipeHint");
  assert.ok(ed24.message.includes("仅点亮原图已有的灯具与灯槽"), "missing existing_lights_only constraint");
  assert.ok(ed24.message.includes("layer2_hard_constraints"), "missing JSON guard payload");
  const cockpitStatePath = path.join(agyMemDir, "cockpit_state.json");
  assert.ok(fs.existsSync(cockpitStatePath), "expected cockpit_state.json synced");
  const cockpitState = JSON.parse(fs.readFileSync(cockpitStatePath, "utf8"));
  assert.equal(cockpitState.schemaVersion, "1.1", "expected cockpit_state schemaVersion 1.1");
  assert.equal(cockpitState.modules?.annotator?.recipeHint, "light_strip_enhance");
  assert.ok(cockpitState.modules?.annotator?.guardSwitches?.includes("json_guard"));
  console.log("7i. V2.4 PIN FIX + GUARD SWITCHES + JSON GUARD + COCKPIT v1.1 SYNC OK");

  // 7j. Route C (ComfyUI free local edit) material & auto-detected lighting exports
  const expC1 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "comfy_route_c",
      comfyFast: true,
      taskMode: "edit",
      refImages: [{ path: refImg, role: "material" }],
      boxes: [
        {
          x1: 0.1,
          y1: 0.2,
          x2: 0.4,
          y2: 0.5,
          shape: "polygon",
          points: [[0.1, 0.2], [0.4, 0.2], [0.38, 0.5], [0.12, 0.5]],
          tag: "换材质",
          instruction: "沙发改为焦糖色哑光真皮",
        },
      ],
    },
  });
  const edC1 = expC1.result?.structuredContent;
  assert.equal(edC1?.ok, true, `Route C material export failed: ${JSON.stringify(edC1)}`);
  assert.equal(edC1.engineMode, "comfy_route_c");
  assert.equal(edC1.comfyEditType, "material");
  assert.ok(edC1.maskImagePath && fs.existsSync(edC1.maskImagePath), "missing Route C mask PNG");
  assert.ok(edC1.message.includes("--edit-type material"), "missing --edit-type material");
  assert.ok(edC1.message.includes("--mask"), "missing --mask");
  assert.ok(edC1.message.includes("--fast"), "missing --fast");

  const expC2 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "comfy_route_c",
      comfyEditType: "auto",
      comfyFast: true,
      taskMode: "edit",
      boxes: [
        {
          x1: 0.2,
          y1: 0.2,
          x2: 0.6,
          y2: 0.35,
          shape: "brush",
          strokes: [{ points: [[0.22, 0.25], [0.58, 0.28]], radius: 0.02 }],
          tag: "光带 3000K",
          instruction: "沿格栅顶部点亮 3000K 暖光暗藏灯带",
        },
      ],
    },
  });
  const edC2 = expC2.result?.structuredContent;
  assert.equal(edC2?.ok, true, `Route C lighting export failed: ${JSON.stringify(edC2)}`);
  assert.equal(edC2.comfyEditType, "lighting", "expected auto-detected lighting edit type");
  assert.ok(edC2.message.includes("--relight"), "expected --relight flag for lighting edit");
  console.log("7j. ROUTE C COMFYUI MATERIAL + AUTO RELIGHT EXPORT OK");

  // 7k. V2.6 Blue hard protect box + Vector anchor light_strip + ai-strength + protect subtraction + Cockpit v1.1 sync
  const expV26 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "comfy_route_c",
      comfyEditType: "auto",
      comfyAiStrength: 0.65,
      comfyFast: true,
      taskMode: "edit",
      guardSwitches: ["lock_geometry", "json_guard"],
      boxes: [
        {
          x1: 0.15,
          y1: 0.25,
          x2: 0.75,
          y2: 0.35,
          role: "edit",
          shape: "light_strip",
          line: { x1: 0.18, y1: 0.3, x2: 0.72, y2: 0.3 },
          lightMeta: {
            kelvin: "3000K",
            colorHex: "#FFE1A8",
            label: "3000K 暖白",
            direction: "向下洗墙",
            intensity: 120,
            widthPx: 20,
          },
          tag: "光带 3000K · 120%",
          instruction: "沿起止锚点隐蔽灯槽新增 3000K 暖白洗墙暗藏灯带（向下洗墙，亮度 120%）",
        },
        {
          x1: 0.4,
          y1: 0.2,
          x2: 0.55,
          y2: 0.4,
          role: "protect",
          shape: "rect",
          tag: "硬保护锁定",
          instruction: "锁定主墙 LOGO 与字体区域，严禁重绘",
        },
      ],
    },
  });
  const ed26 = expV26.result?.structuredContent;
  assert.equal(ed26?.ok, true, `v2.6 protect+light_strip export failed: ${JSON.stringify(ed26)}`);
  assert.equal(ed26.editCount, 1, "expected editCount 1");
  assert.equal(ed26.protectCount, 1, "expected protectCount 1");
  assert.equal(ed26.comfyEditType, "lighting", "expected light_strip auto-detected as lighting");
  assert.equal(ed26.comfyAiStrength, 0.65, "expected comfyAiStrength 0.65");
  assert.ok(ed26.maskImagePath && fs.existsSync(ed26.maskImagePath), "missing edit mask PNG");
  assert.ok(ed26.protectMaskImagePath && fs.existsSync(ed26.protectMaskImagePath), "missing protect mask PNG");
  assert.ok(ed26.message.includes("--protect-mask"), "missing --protect-mask in Route C command");
  assert.ok(ed26.message.includes("--ai-strength 0.65"), "missing --ai-strength 0.65 in Route C command");
  assert.ok(ed26.message.includes("--relight"), "missing --relight in Route C command");
  assert.ok(ed26.message.includes("硬保护区"), "missing protect section in prompt");
  assert.ok(ed26.message.includes("见光不见灯"), "missing two-stage illumination guidance");

  // Verify protect mask dimensions/mode and that protect area was subtracted from edit mask
  const checkMasks = spawnSync(
    pyCmd,
    [
      "-c",
      "from PIL import Image; import sys; em = Image.open(sys.argv[1]); pm = Image.open(sys.argv[2]); assert pm.mode == 'L' and pm.size == (800, 600), f'bad pm {pm.mode} {pm.size}'; p_ext = pm.getextrema(); assert p_ext == (0, 255), f'bad pm extrema {p_ext}'; assert em.getpixel((360, 180)) == 0, 'protect pixel should be subtracted from edit mask'; assert em.getpixel((200, 180)) == 255, 'non-protected light strip pixel should be white'; print('MASKS_VERIFIED')",
      ed26.maskImagePath,
      ed26.protectMaskImagePath,
    ],
    { encoding: "utf8", windowsHide: true }
  );
  assert.equal(checkMasks.status, 0, `mask pixel verification failed: ${checkMasks.stderr || checkMasks.stdout}`);
  assert.ok(checkMasks.stdout.includes("MASKS_VERIFIED"));

  const cockpitState26 = JSON.parse(fs.readFileSync(cockpitStatePath, "utf8"));
  assert.equal(cockpitState26.modules?.annotator?.protectCount, 1, "cockpit_state missing protectCount");
  assert.equal(cockpitState26.modules?.annotator?.protectMaskImagePath, ed26.protectMaskImagePath, "cockpit_state missing protectMaskImagePath");
  assert.equal(cockpitState26.modules?.annotator?.comfyAiStrength, 0.65, "cockpit_state missing comfyAiStrength");
  console.log("7k. V2.6 PROTECT BOX + VECTOR LIGHT STRIP + AI-STRENGTH + MASK SUBTRACT + COCKPIT SYNC OK");

  // 7l. V2.7 3D Light Gizmo relighting (zero boxes allowed) + History snapshots auto-discovery
  const expV27 = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "comfy_route_c",
      comfyEditType: "auto",
      comfyFast: true,
      taskMode: "edit",
      guardSwitches: ["lock_geometry", "json_guard"],
      lightGizmo: {
        enabled: true,
        azimuth: -45,
        elevation: 38,
        tempK: 3000,
        intensity: 95,
        style: "morning_left",
      },
      boxes: [],
    },
  });
  const ed27 = expV27.result?.structuredContent;
  assert.equal(ed27?.ok, true, `v2.7 3D light gizmo export failed: ${JSON.stringify(ed27)}`);
  assert.equal(ed27.comfyEditType, "lighting", "expected lightGizmo to trigger lighting mode");
  assert.equal(ed27.comfyRelight, true, "expected lightGizmo to enable --relight");
  assert.equal(ed27.lightGizmo?.azimuth, -45);
  assert.ok(ed27.message.includes("3D Light Gizmo"), "missing 3D Light Gizmo section");
  assert.ok(ed27.message.includes("-45°"), "missing azimuth in prompt");
  assert.ok(ed27.message.includes("--relight"), "missing --relight flag");

  const cockpitState27 = JSON.parse(fs.readFileSync(cockpitStatePath, "utf8"));
  assert.equal(cockpitState27.modules?.annotator?.lightGizmo?.azimuth, -45, "cockpit_state missing lightGizmo");

  // Rapid back-to-back export within the same second must never overwrite previous snapshot
  const expV27b = await rpc("tools/call", {
    name: "app_export_annotations",
    arguments: {
      imagePath: testImg,
      engineMode: "comfy_route_c",
      taskMode: "edit",
      globalNote: "同秒第二次快速导出防覆盖校验",
      boxes: [],
    },
  });
  const ed27b = expV27b.result?.structuredContent;
  assert.equal(ed27b?.ok, true, `rapid second export failed: ${JSON.stringify(ed27b)}`);
  assert.notEqual(ed27b.annotationJsonPath, ed27.annotationJsonPath, "same-second export overwrote previous JSON path");
  assert.ok(fs.existsSync(ed27.annotationJsonPath) && fs.existsSync(ed27b.annotationJsonPath), "both rapid snapshots must exist on disk");

  // Reload image and verify historySnapshots auto-discovery returns recent annotations (including v2.6 protect/light_strip & v2.7 gizmo & rapid second export)
  const reloadRes = await rpc("tools/call", {
    name: "app_load_image",
    arguments: { imagePath: testImg, maxEdge: 800 },
  });
  const reloadData = reloadRes.result?.structuredContent;
  assert.equal(reloadData?.ok, true);
  assert.ok(Array.isArray(reloadData.historySnapshots) && reloadData.historySnapshots.length >= 3, "expected >=3 discovered historySnapshots");
  const hasGizmoSnap = reloadData.historySnapshots.some((s) => s.snapshot?.lightGizmo?.azimuth === -45);
  const hasProtectSnap = reloadData.historySnapshots.some((s) => s.protectCount === 1 && s.snapshot?.boxes?.some((b) => b.shape === "light_strip"));
  const hasRapidSnap = reloadData.historySnapshots.some((s) => s.snapshot?.globalNote?.includes("防覆盖校验"));
  assert.ok(hasGizmoSnap, "historySnapshots missing v2.7 gizmo snapshot");
  assert.ok(hasProtectSnap, "historySnapshots missing v2.6 protect + light_strip snapshot");
  assert.ok(hasRapidSnap, "historySnapshots missing rapid back-to-back snapshot");
  console.log("7l. V2.7 3D LIGHT GIZMO + RAPID NO-OVERWRITE + HISTORY SNAPSHOTS AUTO-DISCOVERY OK:", { count: reloadData.historySnapshots.length });
} finally {
  proc.kill();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

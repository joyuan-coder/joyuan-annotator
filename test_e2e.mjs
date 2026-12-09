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

const proc = spawn(process.execPath, [serverPath], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, JOYUAN_ANNOTATOR_NO_UPDATE_CHECK: "1" },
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
  const toolNames = tools.result?.tools?.map((t) => t.name) || [];
  assert.ok(toolNames.includes("open_annotator"), "missing open_annotator tool");
  assert.ok(toolNames.includes("app_get_lexicon"), "missing app_get_lexicon tool");
  assert.ok(toolNames.includes("app_check_update"), "missing app_check_update tool");
  assert.ok(toolNames.includes("app_apply_update"), "missing app_apply_update tool");
  assert.ok(toolNames.includes("app_export_annotations"), "missing app_export_annotations tool");
  console.log("2. TOOLS:", toolNames);

  const resRead = await rpc("resources/read", { uri: "ui://joyuan-annotator/app.html" });
  const c0 = resRead.result?.contents?.[0];
  assert.equal(c0?.mimeType, "text/html;profile=mcp-app");
  assert.ok(c0?.text?.length > 1000, "app.html resource looks too small");
  assert.ok(c0?.text?.includes("lexiconPanel"), "app.html missing lexiconPanel UI");
  assert.ok(c0?.text?.includes("btnUpdateBadge"), "app.html missing btnUpdateBadge UI");
  assert.ok(c0?.text?.includes("updatePopover"), "app.html missing updatePopover UI");
  assert.ok(c0?.text?.includes("thinkingLevel"), "app.html missing thinkingLevel select");
  assert.ok(c0?.text?.includes("btnAddRef"), "app.html missing btnAddRef button");
  console.log("3. RESOURCE:", { uri: c0.uri, mimeType: c0.mimeType, len: c0.text.length });

  const lexRes = await rpc("tools/call", { name: "app_get_lexicon", arguments: {} });
  const lexData = lexRes.result?.structuredContent;
  assert.equal(lexData?.ok, true, "app_get_lexicon failed");
  assert.ok(Array.isArray(lexData?.customLexicon), "customLexicon should be an array");
  console.log("3b. LEXICON:", { ok: lexData.ok, customCount: lexData.customLexicon.length });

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
  console.log("8. GENERATED MESSAGE PREVIEW:\n" + ed.message);
} finally {
  proc.kill();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

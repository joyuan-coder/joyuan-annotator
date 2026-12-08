import * as esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const pluginOut = process.argv[2] || path.join(os.homedir(), ".gemini", "config", "plugins", "joyuan-annotator");
const distDir = path.join(pluginOut, "dist");
const assetsDir = path.join(pluginOut, "assets");

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });

// 1. Bundle MCP server into a single self-contained ESM file (zero node_modules needed at runtime!)
await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "server.mjs")],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  outfile: path.join(distDir, "server.mjs"),
  banner: {
    js: 'import { createRequire as __joyuanCreateRequire } from "node:module"; const require = __joyuanCreateRequire(import.meta.url);',
  },
});

// 2. Bundle frontend MCP App JS and inline into a single self-contained HTML document
const appBuild = await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "app.js")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: true,
  write: false,
});

const jsCode = appBuild.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const template = fs.readFileSync(path.join(__dirname, "src", "app.template.html"), "utf8");
const marker = "<!-- INLINE_APP_BUNDLE -->";
if (!template.includes(marker)) {
  throw new Error("Template missing INLINE_APP_BUNDLE marker");
}
// Use function replacer so '$' sequences inside minified JS (like $` or $') are NEVER interpreted!
const finalHtml = template.replace(marker, () => `<script>\n${jsCode}\n</script>`);
fs.writeFileSync(path.join(distDir, "app.html"), finalHtml, "utf8");

// 3. Copy pure-Pillow helper script
fs.copyFileSync(path.join(__dirname, "src", "image_helper.py"), path.join(distDir, "image_helper.py"));

// 4. Write plugin.json, mcp_config.json, and crisp SVG logo
const pluginJson = {
  name: "joyuan-annotator",
  version: "1.2.0",
  description: "JOYUAN 建筑与室内局部框选改图画板（Antigravity 原生侧边栏 MCP App：半透明编号方框标注 + 旁注修改要求 + 一键发回对话触发改图与原片回贴）",
  logo: "assets/logo.svg",
};
fs.writeFileSync(path.join(pluginOut, "plugin.json"), JSON.stringify(pluginJson, null, 2) + "\n", "utf8");

const mcpConfig = {
  mcpServers: {
    annotator: {
      command: "node",
      args: ["${PLUGIN_ROOT}/dist/server.mjs"],
    },
  },
};
fs.writeFileSync(path.join(pluginOut, "mcp_config.json"), JSON.stringify(mcpConfig, null, 2) + "\n", "utf8");

const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#18181B"/>
  <rect x="13" y="16" width="38" height="32" rx="4" stroke="#94A3B8" stroke-width="2.5"/>
  <rect x="20" y="23" width="20" height="15" rx="2" fill="#EF4444" fill-opacity="0.25" stroke="#EF4444" stroke-width="2.5"/>
  <circle cx="20" cy="23" r="6" fill="#EF4444" stroke="#FFFFFF" stroke-width="1.8"/>
  <text x="20" y="26.5" text-anchor="middle" fill="#FFFFFF" font-family="Arial, sans-serif" font-size="9" font-weight="700">1</text>
</svg>
`;
fs.writeFileSync(path.join(assetsDir, "logo.svg"), logoSvg, "utf8");

const serverSize = fs.statSync(path.join(distDir, "server.mjs")).size;
const htmlSize = fs.statSync(path.join(distDir, "app.html")).size;
const pySize = fs.statSync(path.join(distDir, "image_helper.py")).size;
console.log(`BUILD_OK -> ${pluginOut}`);
console.log(`  dist/server.mjs     : ${(serverSize / 1024).toFixed(1)} KB`);
console.log(`  dist/app.html       : ${(htmlSize / 1024).toFixed(1)} KB`);
console.log(`  dist/image_helper.py: ${(pySize / 1024).toFixed(1)} KB`);

// 5. Mandatory post-build verification gates (fail fast, never ship broken bundles)
function runCheck(label, cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    ...opts,
  });
  if (res.error) {
    throw new Error(`[GATE FAIL] ${label}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`[GATE FAIL] ${label} (exit ${res.status}):\n${detail}`);
  }
  console.log(`  [PASS] ${label}`);
  return (res.stdout || "").trim();
}

function verifyBuild() {
  console.log("Running post-build verification gates...");

  // Gate 1: Verify HTML template integrity & inline <script> syntax via node --check
  const builtHtml = fs.readFileSync(path.join(distDir, "app.html"), "utf8");
  const doctypeMatches = builtHtml.match(/<!doctype\s+html>/gi) || [];
  if (doctypeMatches.length !== 1) {
    throw new Error(`[GATE FAIL] dist/app.html expected 1 <!doctype html>, got ${doctypeMatches.length}`);
  }
  if (builtHtml.includes(marker)) {
    throw new Error(`[GATE FAIL] dist/app.html still contains unreplaced ${marker}`);
  }
  const scriptMatches = [...builtHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  if (scriptMatches.length === 0) {
    throw new Error("[GATE FAIL] dist/app.html contains no <script> block");
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "joyuan-annotator-check-"));
  try {
    scriptMatches.forEach((m, idx) => {
      const tmpJs = path.join(tmpDir, `inline_script_${idx}.js`);
      fs.writeFileSync(tmpJs, m[1], "utf8");
      runCheck(`app.html inline <script>#${idx + 1} (node --check)`, process.execPath, ["--check", tmpJs]);
    });

    // Gate 2: Verify bundled MCP server JS syntax
    runCheck("dist/server.mjs (node --check)", process.execPath, ["--check", path.join(distDir, "server.mjs")]);

    // Gate 3: Verify Python helper syntax without dirtying dist/__pycache__
    const pyCmd = process.platform === "win32" ? "python" : "python3";
    const tmpPyc = path.join(tmpDir, "image_helper.pyc");
    runCheck("dist/image_helper.py (py_compile)", pyCmd, [
      "-c",
      "import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True)",
      path.join(distDir, "image_helper.py"),
      tmpPyc,
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Gate 4: Validate plugin manifests & run `agy plugin validate --strict` if CLI is installed
  JSON.parse(fs.readFileSync(path.join(pluginOut, "plugin.json"), "utf8"));
  JSON.parse(fs.readFileSync(path.join(pluginOut, "mcp_config.json"), "utf8"));
  console.log("  [PASS] plugin.json & mcp_config.json JSON parse");

  const agyCandidates =
    process.platform === "win32"
      ? [
          "agy.exe",
          path.join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe"),
        ]
      : ["agy"];
  const agyCmd = agyCandidates.find((cmd) => {
    if (!cmd) return false;
    const probe = spawnSync(cmd, ["--version"], { encoding: "utf8", windowsHide: true });
    return !probe.error && probe.status === 0;
  });
  if (agyCmd) {
    runCheck("agy plugin validate --strict", agyCmd, ["plugin", "validate", "--strict", pluginOut]);
  } else {
    console.log("  [SKIP] agy CLI not found; skipped `agy plugin validate --strict`");
  }

  console.log("VERIFY_OK -> All gates passed.");
}

verifyBuild();

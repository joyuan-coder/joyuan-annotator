import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = "ui://joyuan-annotator/app.html";
const APP_HTML_PATH = process.env.JOYUAN_ANNOTATOR_HTML || path.join(__dirname, "app.html");
const HELPER_PY_PATH = path.join(__dirname, "image_helper.py");
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".agy-memory", "_annotations", "#recycle"]);
const GITHUB_REPO = "joyuan-coder/joyuan-annotator";
const RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const ALLOWED_DOWNLOAD_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;
const UPDATE_CACHE_TTL_SEC = 86400;

function findPythonExe() {
  const candidates = [];
  if (process.env.JOYUAN_PYTHON) candidates.push(process.env.JOYUAN_PYTHON);
  const localAppData = process.env.LOCALAPPDATA || "";
  if (localAppData) {
    const pyRoot = path.join(localAppData, "Programs", "Python");
    if (fs.existsSync(pyRoot)) {
      const dirs = fs
        .readdirSync(pyRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^Python3/i.test(d.name))
        .map((d) => d.name)
        .sort()
        .reverse();
      for (const d of dirs) {
        const exe = path.join(pyRoot, d, "python.exe");
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    }
  }
  candidates.push("python");
  for (const c of candidates) {
    if (c === "python" || fs.existsSync(c)) return c;
  }
  return "python";
}

const PYTHON_EXE = findPythonExe();

function runHelper(payload) {
  return new Promise((resolve, reject) => {
    const isGuiAction = payload?.action === "pick_file";
    let exe = PYTHON_EXE;
    if (isGuiAction && exe.toLowerCase().endsWith("python.exe")) {
      const pyw = exe.slice(0, -10) + "pythonw.exe";
      if (fs.existsSync(pyw)) exe = pyw;
    }
    const child = spawn(exe, ["-X", "utf8", "-B", HELPER_PY_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: !isGuiAction,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => reject(err));
    child.on("close", () => {
      try {
        const parsed = JSON.parse(stdout || "{}");
        resolve(parsed);
      } catch (e) {
        reject(new Error(`image_helper 输出解析失败: ${stderr || stdout || e.message}`));
      }
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

function loadLocalConfig() {
  const cfgPath =
    (process.env.JOYUAN_ANNOTATOR_CONFIG || "").trim() ||
    path.join(os.homedir(), ".gemini", "plugin_data", "joyuan-annotator", "config.json");
  try {
    if (!fs.existsSync(cfgPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function expandDirPlaceholders(raw) {
  const year = new Date().getFullYear();
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replaceAll("{year}", String(year)).replaceAll("{prev_year}", String(year - 1));
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    s = path.join(os.homedir(), s.slice(2));
  }
  return s;
}

function normalizeInputPath(raw) {
  const s = String(raw || "").trim().replace(/^["']|["']$/g, "");
  if (!s) return "";
  if (s.toLowerCase().startsWith("file://")) {
    try {
      const u = new URL(s);
      let p = decodeURIComponent(u.pathname || "");
      if (process.platform === "win32" && /^\/[A-Za-z]:\//.test(p)) {
        p = p.slice(1);
      }
      if (u.hostname) {
        p = `\\\\${u.hostname}${p.replace(/\//g, "\\")}`;
      }
      return p;
    } catch {
      return s;
    }
  }
  return s;
}

function getDefaultDirs() {
  const envDirs = (process.env.JOYUAN_ANNOTATOR_DEFAULT_DIRS || "")
    .split(/[;,]/)
    .map((s) => expandDirPlaceholders(s))
    .filter(Boolean);
  const cfg = loadLocalConfig();
  const cfgDirs = Array.isArray(cfg.defaultDirs)
    ? cfg.defaultDirs.map((s) => expandDirPlaceholders(s)).filter(Boolean)
    : [];
  return [
    ...envDirs,
    ...cfgDirs,
    process.cwd(),
    path.join(os.homedir(), "Pictures"),
    os.homedir(),
  ].filter(Boolean);
}

function getLedgerPaths() {
  const envLedgers = (process.env.JOYUAN_ANNOTATOR_LEDGER_PATHS || "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const cfgLedgers = loadLocalConfig().ledgerPaths;
  const fromCfg = Array.isArray(cfgLedgers)
    ? cfgLedgers.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  return [...envLedgers, ...fromCfg];
}

function formatLocalDateTime(ms) {
  const d = new Date(ms);
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function defaultProjectDir() {
  for (const p of getDefaultDirs()) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return process.cwd();
}

function browseDirectoryNative(rawDirPath) {
  let target = String(rawDirPath || "").trim();
  if (!target) {
    for (const fallback of getDefaultDirs()) {
      try {
        if (fs.existsSync(fallback) && fs.statSync(fallback).isDirectory()) {
          target = fallback;
          break;
        }
      } catch {
        // ignore
      }
    }
  }
  let root = normalizeInputPath(target);
  try {
    if (root && fs.existsSync(root) && fs.statSync(root).isFile()) {
      root = path.dirname(root);
    }
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      return { ok: false, error: `目录不存在: ${root}` };
    }
  } catch (err) {
    return { ok: false, error: `读取目录失败: ${err?.message || err}` };
  }

  const rootResolved = path.resolve(root);
  const parentCandidate = path.dirname(rootResolved);
  const parentDir = parentCandidate !== rootResolved ? parentCandidate : "";
  const folders = [];
  const images = [];

  try {
    const entries = fs.readdirSync(rootResolved, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith(".") || SKIP_DIRS.has(name) || entry.isSymbolicLink()) continue;
      const fullPath = path.join(rootResolved, name);
      try {
        if (entry.isDirectory()) {
          folders.push({ name, path: fullPath });
        } else if (entry.isFile()) {
          const ext = path.extname(name).toLowerCase();
          if (IMAGE_EXTS.has(ext)) {
            const st = fs.statSync(fullPath);
            images.push({
              path: fullPath,
              name,
              sizeBytes: st.size,
              mtime: formatLocalDateTime(st.mtimeMs),
              _mtimeMs: st.mtimeMs,
            });
          }
        }
      } catch {
        // ignore unreadable entries
      }
    }
  } catch (err) {
    return { ok: false, error: `读取目录失败: ${err?.message || err}` };
  }

  const isYearDir = /^\d{4}$/.test(path.basename(rootResolved));
  folders.sort((a, b) =>
    isYearDir
      ? b.name.toLowerCase().localeCompare(a.name.toLowerCase())
      : a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  );
  images.sort((a, b) => b._mtimeMs - a._mtimeMs);

  return {
    ok: true,
    dir: rootResolved,
    parentDir,
    folders: folders.slice(0, 120),
    images: images.slice(0, 120).map(({ _mtimeMs, ...rest }) => rest),
  };
}

function listRecentImagesNative(limit = 16) {
  const maxItems = Math.max(1, Number(limit) || 16);
  const ledgerFile = getLedgerPaths().find((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!ledgerFile) return { ok: true, images: [] };

  let data;
  try {
    data = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
  } catch {
    return { ok: true, images: [] };
  }

  const months = data?.months || {};
  const allEntries = [];
  for (const mkey of Object.keys(months).sort().reverse()) {
    const entries = months[mkey]?.entries;
    if (Array.isArray(entries)) allEntries.push(...entries);
  }

  const seen = new Set();
  const recentImages = [];
  for (let i = allEntries.length - 1; i >= 0; i--) {
    const ent = allEntries[i];
    const rawOut = String(ent?.output || "").trim();
    if (!rawOut) continue;
    const normKey = rawOut.toLowerCase();
    if (seen.has(normKey)) continue;
    try {
      if (!fs.existsSync(rawOut) || !fs.statSync(rawOut).isFile()) continue;
      seen.add(normKey);
      const st = fs.statSync(rawOut);
      const resolved = path.resolve(rawOut);
      const parts = resolved.split(path.sep).filter(Boolean);
      const name = path.basename(resolved);
      const shortHint = parts.length >= 3 ? parts.slice(-3).join("/") : name;
      recentImages.push({
        path: rawOut,
        name,
        hint: shortHint,
        sizeTier: String(ent?.size_tier || ""),
        sizeBytes: st.size,
        mtime: String(ent?.timestamp || "").slice(0, 16).replace("T", " "),
      });
      if (recentImages.length >= maxItems) break;
    } catch {
      // ignore invalid paths
    }
  }

  return { ok: true, images: recentImages };
}

function parseSemver(ver) {
  const cleaned = String(ver || "").trim().replace(/^[vV]/, "").split("-", 1)[0];
  const parts = cleaned.split(".");
  if (parts.length !== 3) return [0, 0, 0];
  const nums = parts.map((x) => Number.parseInt(x, 10));
  return nums.every((n) => Number.isFinite(n) && n >= 0) ? nums : [0, 0, 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function getUpdateCachePath() {
  return path.join(os.homedir(), ".gemini", "plugin_data", "joyuan-annotator", "update_check_cache.json");
}

function writeUpdateCache(payload) {
  try {
    const fp = getUpdateCachePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // ignore cache write failure
  }
}

async function checkUpdateNative(currentVersion, force = false) {
  const cleanCur = String(currentVersion || "0.0.0").trim().replace(/^[vV]/, "");
  const cfg = loadLocalConfig();
  if (process.env.JOYUAN_ANNOTATOR_NO_UPDATE_CHECK === "1" || cfg.checkUpdates === false) {
    return {
      ok: true,
      checked: false,
      disabled: true,
      currentVersion: cleanCur,
      hasUpdate: false,
    };
  }

  const cachePath = getUpdateCachePath();
  const nowSec = Date.now() / 1000;
  if (!force && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (nowSec - Number(cached?.checkedAt || 0) < UPDATE_CACHE_TTL_SEC) {
        const latestVer = String(cached?.latestVersion || "").replace(/^[vV]/, "");
        return {
          ok: true,
          checked: true,
          fromCache: true,
          currentVersion: cleanCur,
          latestVersion: latestVer,
          hasUpdate: compareSemver(latestVer, cleanCur) > 0,
          releaseUrl: String(cached?.releaseUrl || ""),
          downloadUrl: String(cached?.downloadUrl || ""),
          releaseNotes: String(cached?.releaseNotes || ""),
        };
      }
    } catch {
      // fall through to live query
    }
  }

  let data;
  try {
    const resp = await fetch(RELEASE_API_URL, {
      headers: {
        "User-Agent": `joyuan-annotator/${cleanCur}`,
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) {
      return { ok: true, checked: false, currentVersion: cleanCur, hasUpdate: false };
    }
    data = await resp.json();
  } catch {
    return { ok: true, checked: false, currentVersion: cleanCur, hasUpdate: false };
  }

  const latestVer = String(data?.tag_name || "").trim().replace(/^[vV]/, "");
  const releaseUrl = String(data?.html_url || `https://github.com/${GITHUB_REPO}/releases`).trim();
  const notesRaw = String(data?.body || "").trim();
  const releaseNotes = notesRaw.length > 400 ? `${notesRaw.slice(0, 400)}...` : notesRaw;

  let downloadUrl = "";
  for (const asset of Array.isArray(data?.assets) ? data.assets : []) {
    const cand = String(asset?.browser_download_url || "").trim();
    if (cand.startsWith(ALLOWED_DOWNLOAD_PREFIX) && cand.toLowerCase().endsWith(".zip")) {
      downloadUrl = cand;
      break;
    }
  }

  writeUpdateCache({
    checkedAt: nowSec,
    latestVersion: latestVer,
    releaseUrl,
    downloadUrl,
    releaseNotes,
  });

  return {
    ok: true,
    checked: true,
    fromCache: false,
    currentVersion: cleanCur,
    latestVersion: latestVer,
    hasUpdate: compareSemver(latestVer, cleanCur) > 0,
    releaseUrl,
    downloadUrl,
    releaseNotes,
  };
}

function getCustomLexicon() {
  const raw = loadLocalConfig().customLexicon;
  if (!Array.isArray(raw)) return [];
  const out = [];
  raw.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const label = String(item.label || "").trim();
    const en = String(item.en || "").trim();
    if (!label && !en) return;
    out.push({
      id: String(item.id || `custom-${idx + 1}`),
      category: String(item.category || "custom").trim() || "custom",
      label: label || en,
      en: en || label,
      tag: String(item.tag || "").trim(),
    });
  });
  return out;
}

function httpGetJsonNoProxy(rawUrl, timeoutMs = 700) {
  return new Promise((resolve) => {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== "http:") {
        resolve(null);
        return;
      }
      const req = http.get(
        {
          hostname: u.hostname,
          port: u.port || 80,
          path: u.pathname + u.search,
          agent: false,
          timeout: timeoutMs,
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            resolve(null);
            return;
          }
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
            if (body.length > 512 * 1024) req.destroy();
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      req.on("error", () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

async function detectEngineStatus() {
  const cfg = loadLocalConfig();
  const hasGeminiApiKey = Boolean(
    (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()
  );
  const promptEngineName = String(
    process.env.JOYUAN_ANNOTATOR_PROMPT_ENGINE || cfg.promptEngine || ""
  ).trim();
  const hasCustomPromptEngine = Boolean(promptEngineName);

  const comfyServer = String(
    process.env.JOYUAN_ANNOTATOR_COMFY_SERVER || process.env.JOYUAN_COMFY_SERVER || cfg.comfyServer || ""
  )
    .trim()
    .replace(/\/+$/, "");
  const comfyEngineCmd = String(
    process.env.JOYUAN_ANNOTATOR_COMFY_ENGINE_CMD || cfg.comfyEngineCmd || ""
  ).trim();
  const comfyEngineLabel = String(
    process.env.JOYUAN_ANNOTATOR_COMFY_ENGINE_LABEL || cfg.comfyEngineLabel || "ComfyUI Local/LAN GPU"
  ).trim();
  const hasComfyRouteC = Boolean(comfyEngineCmd || comfyServer);

  let comfyOnline = false;
  let comfyGpu = "";
  let comfyHasTurbo = false;
  let comfyHasRelight = false;
  if (comfyServer) {
    const stats = await httpGetJsonNoProxy(`${comfyServer}/system_stats`, 700);
    if (stats && typeof stats === "object") {
      comfyOnline = true;
      const dev = Array.isArray(stats.devices) ? stats.devices[0] : null;
      comfyGpu = String(dev?.name || "").trim();
      const loraInfo = await httpGetJsonNoProxy(`${comfyServer}/object_info/LoraLoaderModelOnly`, 700);
      const loraList = loraInfo?.LoraLoaderModelOnly?.input?.required?.lora_name?.[0];
      if (Array.isArray(loraList)) {
        comfyHasTurbo = loraList.some((n) => /turbo/i.test(String(n)));
        comfyHasRelight = loraList.some((n) => /relight/i.test(String(n)));
      }
    }
  }

  const rawCfgMode = String(
    process.env.JOYUAN_ANNOTATOR_ENGINE_MODE || cfg.engineMode || "auto"
  )
    .trim()
    .toLowerCase();
  const configuredMode = ["auto", "comfy_route_c", "banana3", "standard"].includes(rawCfgMode)
    ? rawCfgMode
    : "auto";
  const recommendedMode =
    configuredMode === "comfy_route_c" || configuredMode === "banana3" || configuredMode === "standard"
      ? configuredMode
      : comfyOnline || Boolean(comfyEngineCmd)
      ? "comfy_route_c"
      : hasGeminiApiKey || hasCustomPromptEngine
      ? "banana3"
      : "standard";

  let reason = "";
  if (configuredMode === "comfy_route_c") {
    reason = comfyOnline
      ? `已按本地配置默认启用路线 C 免费局改（GPU 在线${comfyGpu ? "：" + comfyGpu : ""}）`
      : "已按本地配置默认启用路线 C 免费局改（若节点离线将自动提示回退路线 A）";
  } else if (configuredMode === "banana3") {
    reason = "已按本地配置固定为 Nano Banana 3 完整模式";
  } else if (configuredMode === "standard") {
    reason = "已按本地配置固定为通用生图兼容模式";
  } else if (comfyOnline) {
    reason = `已检测到 ComfyUI GPU 节点在线（${comfyGpu || comfyServer}），默认优先路线 C 免费局改`;
  } else if (comfyEngineCmd) {
    reason = "已检测到本地配置的路线 C ComfyUI 命令，局改默认优先走路线 C（离线自动回退）";
  } else if (hasCustomPromptEngine) {
    reason = "已检测到本地配置了自定义生图引擎，自动启用 Nano Banana 3 全功能模式";
  } else if (hasGeminiApiKey) {
    reason = "已检测到本机配置了 Gemini API 环境变量，自动启用 Nano Banana 3 全功能模式";
  } else {
    reason = "未检测到 Gemini API 或自定义引擎，已默认切至通用生图兼容模式（兼容内置生图与 Codex 等 Agent）";
  }

  const engineModelLabel = String(
    process.env.JOYUAN_ANNOTATOR_ENGINE_MODEL || cfg.engineModel || ""
  ).trim() || "gemini-nano-banana-3";

  return {
    ok: true,
    pluginVersion: getCurrentPluginVersion(),
    recommendedMode,
    configuredMode,
    hasGeminiApiKey,
    hasCustomPromptEngine,
    promptEngineName,
    engineModelLabel,
    hasComfyRouteC,
    comfyOnline,
    comfyGpu,
    comfyEngineLabel,
    comfyEngineCmd,
    comfyHasTurbo,
    comfyHasRelight,
    reason,
  };
}

function getCurrentPluginVersion() {
  try {
    const manifestPath = path.resolve(__dirname, "..", "plugin.json");
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (parsed?.version) return String(parsed.version);
    }
  } catch {
    // ignore
  }
  return "2.0.0";
}

const server = new McpServer({
  name: "joyuan-annotator",
  version: "2.2.0",
});

// UI Resource (SEP-1865 / Antigravity MCP Apps)
server.registerResource(
  "JOYUAN Image Annotator App",
  APP_URI,
  {
    mimeType: "text/html;profile=mcp-app",
    description: "JOYUAN 室内/建筑局部框选改图画板",
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = fs.readFileSync(APP_HTML_PATH, "utf8");
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: "text/html;profile=mcp-app",
          text: html,
        },
      ],
    };
  }
);

// 1. Primary tool (Model + Side Pane + Global Sidebar entrypoints)
server.registerTool(
  "open_annotator",
  {
    title: "JOYUAN 改图画板",
    description:
      "打开 JOYUAN 建筑与室内改图画板（支持矩形框、多边形套索、自由涂抹画笔与同色魔棒黑白蒙版导出、Enscape/AI 材质通道图叠加点选、移动箭头、精准 HEX 取色、自定义字体参考、一键透明 PNG 抠图与场景拆图层，并联动原片无损回贴）。所有参数均可选；不传参数时打开默认目录浏览器。",
    inputSchema: {
      imagePath: z.string().optional().describe("待标注的效果图或实景照片绝对路径（可选）"),
      baseImagePath: z.string().optional().describe("可选：对应的原始高清 Enscape/实景底图路径（用于按住对比原图与高清锚定）"),
      projectDir: z.string().optional().describe("可选：项目目录路径，便于在画板内快速切换该项目下其他图片"),
      title: z.string().optional().describe("可选：本次改图任务标题"),
      recipeHint: z.string().optional().describe("可选（领航舱预留接口）：传入配方 ID 上下文（如 light_strip_enhance / material_swap）"),
      guardSwitches: z.array(z.string()).optional().describe("可选（领航舱预留接口）：预勾选的防跑偏锁定开关列表"),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "JOYUAN 改图画板" },
          { type: "global", title: "JOYUAN 改图画板" },
        ],
      },
    },
  },
  async (args = {}) => {
    const imagePath = (args.imagePath || "").trim();
    const baseImagePath = (args.baseImagePath || "").trim();
    let projectDir = (args.projectDir || "").trim();
    if (!projectDir && imagePath) {
      projectDir = path.dirname(imagePath);
    }
    if (!projectDir) {
      projectDir = defaultProjectDir();
    }

    let recentImages = [];
    if (!imagePath) {
      try {
        const recRes = listRecentImagesNative(12);
        if (recRes?.ok && Array.isArray(recRes.images)) {
          recentImages = recRes.images;
        }
      } catch {
        recentImages = [];
      }
    }

    const structured = {
      imagePath,
      baseImagePath,
      projectDir,
      recentImages,
      customLexicon: getCustomLexicon(),
      engineStatus: await detectEngineStatus(),
      recipeHint: (args.recipeHint || "").trim(),
      guardSwitches: Array.isArray(args.guardSwitches) ? args.guardSwitches : [],
      title: (args.title || "").trim() || (imagePath ? path.basename(imagePath) : "JOYUAN 局部改图画板"),
    };

    const summary = imagePath
      ? `已在右侧边栏打开 JOYUAN 改图画板，载入图片：${imagePath}。请在画板上拖拽半透明编号框并在下方/右侧输入各区修改要求，点击“发送到对话开始改图”即可自动触发改图。`
      : `已打开 JOYUAN 改图画板（当前浏览目录：${projectDir}）。请在画板内选择要修改的图片并框选区域。`;

    return {
      content: [{ type: "text", text: summary }],
      structuredContent: structured,
    };
  }
);

// 2. App-only tool: load scaled preview image (keeps trajectory CallToolResult small)
server.registerTool(
  "app_load_image",
  {
    title: "Load Image Preview",
    description:
      "App-only: execute the bundled local Python Pillow helper to read, resize, and encode a local or network image into a preview DataURL with original dimensions.",
    inputSchema: {
      imagePath: z.string().describe("Image path"),
      maxEdge: z.number().optional().describe("Max preview edge in pixels (default 1600)"),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ imagePath, maxEdge }) => {
    const res = await runHelper({ action: "load", imagePath, maxEdge: maxEdge || 1600 });
    return {
      content: [{ type: "text", text: res.ok ? `Loaded ${res.name}` : res.error || "Failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

// 3. App-only tool: fast single-level directory & image browser (pure Node.js)
server.registerTool(
  "app_browse_images",
  {
    title: "Browse Directory Images",
    description:
      "App-only: read-only single-level directory listing of subfolders and image files inside a local or network directory.",
    inputSchema: {
      dirPath: z.string().optional().describe("Directory path to browse"),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ dirPath }) => {
    const res = browseDirectoryNative(dirPath || defaultProjectDir());
    return {
      content: [{ type: "text", text: res.ok ? `Browsed ${res.dir}` : res.error || "Failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

// 3b. App-only tool: list most recent generated images from configured usage ledger (pure Node.js)
server.registerTool(
  "app_recent_images",
  {
    title: "Recent Generated Images",
    description:
      "App-only: read-only lookup of the most recent existing AI-generated images recorded in the optional local JSON usage ledger.",
    inputSchema: {
      limit: z.number().optional(),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ limit }) => {
    const res = listRecentImagesNative(limit || 16);
    return {
      content: [{ type: "text", text: `Found ${res.images?.length || 0} recent images` }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

// 3c. App-only tool: open native Windows OpenFileDialog to pick any image
server.registerTool(
  "app_pick_file",
  {
    title: "Pick Image File Dialog",
    description:
      "App-only: execute the bundled local Python tkinter helper to open the native OS file-picker dialog and return the selected image path.",
    inputSchema: {
      initialDir: z.string().optional(),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ initialDir }) => {
    const res = await runHelper({ action: "pick_file", initialDir: initialDir || defaultProjectDir() });
    return {
      content: [{ type: "text", text: res.path || "cancelled" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

// 3d. App-only tool: load optional custom prompt lexicon entries from local config
server.registerTool(
  "app_get_lexicon",
  {
    title: "Get Custom Prompt Lexicon",
    description: "App-only: read-only lookup of optional user-configured prompt lexicon entries from local config.json.",
    inputSchema: {},
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async () => {
    const customLexicon = getCustomLexicon();
    return {
      content: [{ type: "text", text: `Loaded ${customLexicon.length} custom lexicon items` }],
      structuredContent: { ok: true, customLexicon },
    };
  }
);

// 3d-2. App-only tool: auto-detect whether Gemini / Banana 3 API or custom engine is available
server.registerTool(
  "app_get_engine_status",
  {
    title: "Detect Image Engine Mode",
    description:
      "App-only: read-only detection of local environment flags and config.json to recommend banana3 vs standard prompt engine mode (never exposes secret values).",
    inputSchema: {},
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async () => {
    const status = await detectEngineStatus();
    return {
      content: [{ type: "text", text: `Engine mode: ${status.recommendedMode}` }],
      structuredContent: status,
    };
  }
);

// 3e. App-only tool: GitHub release update check (pure Node.js) & one-click updater
server.registerTool(
  "app_check_update",
  {
    title: "Check Plugin Update",
    description:
      "App-only: query GitHub Releases over HTTPS for a newer plugin version and cache the check result locally for 24 hours.",
    inputSchema: {
      force: z.boolean().optional(),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ force }) => {
    const res = await checkUpdateNative(getCurrentPluginVersion(), Boolean(force));
    return {
      content: [{ type: "text", text: res.hasUpdate ? `Update available: v${res.latestVersion}` : "Up to date" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

server.registerTool(
  "app_apply_update",
  {
    title: "Apply Plugin Update",
    description:
      "App-only: execute the bundled local Python helper to download the official GitHub release ZIP archive and overwrite the installed plugin bundle files (preserving user config).",
    inputSchema: {
      downloadUrl: z.string(),
      latestVersion: z.string().optional(),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ downloadUrl, latestVersion }) => {
    const res = await runHelper({
      action: "apply_update",
      downloadUrl,
      latestVersion: latestVersion || "",
      pluginRoot: path.resolve(__dirname, ".."),
    });
    return {
      content: [{ type: "text", text: res.ok ? `Updated to v${res.updatedTo}` : res.error || "Update failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

function syncAnnotatorToCockpitState(params, res) {
  try {
    const startDir = params.imagePath ? path.dirname(path.resolve(params.imagePath)) : "";
    if (!startDir) return;
    let cur = startDir;
    let memDir = "";
    for (let i = 0; i < 5; i++) {
      const candidate = path.join(cur, ".agy-memory");
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        memDir = candidate;
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (!memDir) return;
    const stateFile = path.join(memDir, "cockpit_state.json");
    let stateObj = { schemaVersion: "1.1", modules: {} };
    if (fs.existsSync(stateFile)) {
      try {
        stateObj = JSON.parse(fs.readFileSync(stateFile, "utf8")) || stateObj;
      } catch {
        // keep default
      }
    }
    stateObj.schemaVersion = "1.1";
    if (!stateObj.modules || typeof stateObj.modules !== "object") stateObj.modules = {};
    stateObj.updatedAt = new Date().toISOString();
    stateObj.modules.annotator = {
      schemaVersion: "1.1",
      updatedAt: stateObj.updatedAt,
      engineMode: params.engineMode || "",
      taskMode: params.taskMode || "edit",
      recipeHint: params.recipeHint || "",
      guardSwitches: Array.isArray(params.guardSwitches) ? params.guardSwitches : [],
      imagePath: params.imagePath,
      annotatedImagePath: res.annotatedImagePath || "",
      maskImagePath: res.maskImagePath || "",
      protectMaskImagePath: res.protectMaskImagePath || "",
      annotationJsonPath: res.annotationJsonPath || "",
      refImages: Array.isArray(params.refImages) ? params.refImages : [],
      boxCount: res.boxCount ?? (params.boxes?.length || 0),
      editCount: res.editCount ?? (res.boxCount ?? 0),
      protectCount: res.protectCount ?? 0,
      comfyAiStrength: typeof params.comfyAiStrength === "number" ? params.comfyAiStrength : null,
      lightGizmo: params.lightGizmo?.enabled ? params.lightGizmo : null,
    };
    fs.writeFileSync(stateFile, JSON.stringify(stateObj, null, 2), "utf8");
  } catch {
    // non-fatal cockpit state sync
  }
}

// 4. App-only tool: render high-DPI annotated image + B&W mask & build conversation edit prompt
server.registerTool(
  "app_export_annotations",
  {
    title: "Export Annotations",
    description:
      "App-only: execute the bundled local Python Pillow helper to render and write the numbered guide PNG, 1:1 B&W mask PNG, and coordinates JSON into an _annotations subfolder, and return a structured prompt.",
    inputSchema: {
      imagePath: z.string(),
      baseImagePath: z.string().optional(),
      idMapPath: z.string().optional(),
      engineMode: z.enum(["banana3", "comfy_route_c", "standard"]).optional(),
      comfyEditType: z.enum(["auto", "object", "material", "lighting"]).optional(),
      comfyAiStrength: z.number().min(0.1).max(1.0).optional(),
      comfyFast: z.boolean().optional(),
      comfyRelight: z.boolean().optional(),
      lightGizmo: z
        .object({
          enabled: z.boolean(),
          azimuth: z.number(),
          elevation: z.number(),
          tempK: z.number().optional(),
          intensity: z.number().optional(),
          style: z.string().optional(),
          promptZh: z.string().optional(),
          promptEn: z.string().optional(),
        })
        .nullable()
        .optional(),
      taskMode: z.enum(["edit", "cutout", "split", "segment"]).optional(),
      splitLayers: z.array(z.string()).optional(),
      refImagePaths: z.array(z.string()).max(3).optional(),
      refImages: z
        .array(
          z.object({
            path: z.string(),
            role: z.enum(["material", "font"]).optional(),
          })
        )
        .max(3)
        .optional(),
      globalNote: z.string().optional(),
      guardSwitches: z.array(z.string()).optional(),
      recipeHint: z.string().optional(),
      aspectRatio: z
        .enum(["auto", "16:9", "3:2", "4:3", "5:4", "1:1", "4:5", "3:4", "2:3", "9:16", "21:9", "4:1", "1:4"])
        .optional(),
      sizeTier: z.enum(["1K", "2K", "4K", "8K"]).optional(),
      thinkingLevel: z.enum(["auto", "minimal", "low", "medium", "high"]).optional(),
      stylePreset: z.string().optional(),
      restoreComposite: z.boolean().optional(),
      boxes: z.array(
        z.object({
          x1: z.number(),
          y1: z.number(),
          x2: z.number(),
          y2: z.number(),
          role: z.enum(["edit", "protect"]).optional(),
          shape: z.enum(["rect", "polygon", "brush", "wand", "pin", "light_strip"]).optional(),
          line: z
            .object({
              x1: z.number(),
              y1: z.number(),
              x2: z.number(),
              y2: z.number(),
            })
            .nullable()
            .optional(),
          lightMeta: z
            .object({
              kelvin: z.string().optional(),
              colorHex: z.string().optional(),
              label: z.string().optional(),
              direction: z.string().optional(),
              intensity: z.number().optional(),
              widthPx: z.number().optional(),
            })
            .nullable()
            .optional(),
          points: z.array(z.array(z.number()).length(2)).optional(),
          strokes: z
            .array(
              z.object({
                points: z.array(z.array(z.number()).length(2)),
                radius: z.number(),
              })
            )
            .optional(),
          maskDataUrl: z.string().optional(),
          wandMeta: z
            .object({
              source: z.string().optional(),
              colorHex: z.string().optional(),
              tolerance: z.number().optional(),
              contiguous: z.boolean().optional(),
            })
            .optional(),
          pinLeader: z
            .object({
              fromX: z.number(),
              fromY: z.number(),
              toX: z.number(),
              toY: z.number(),
            })
            .nullable()
            .optional(),
          arrow: z
            .object({
              fromX: z.number(),
              fromY: z.number(),
              toX: z.number(),
              toY: z.number(),
            })
            .nullable()
            .optional(),
          hexColor: z.string().optional(),
          refImagePath: z.string().optional(),
          tag: z.string().optional(),
          instruction: z.string().optional(),
        })
      ),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (params) => {
    const res = await runHelper({ action: "export", ...params });
    if (res.ok) {
      syncAnnotatorToCockpitState(params, res);
    }
    return {
      content: [{ type: "text", text: res.ok ? `Exported ${res.annotatedImagePath}` : res.error || "Export failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = "ui://joyuan-annotator/app.html";
const APP_HTML_PATH = process.env.JOYUAN_ANNOTATOR_HTML || path.join(__dirname, "app.html");
const HELPER_PY_PATH = path.join(__dirname, "image_helper.py");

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

function defaultProjectDir() {
  const envDirs = (process.env.JOYUAN_ANNOTATOR_DEFAULT_DIRS || "")
    .split(/[;,]/)
    .map((s) => expandDirPlaceholders(s))
    .filter(Boolean);
  const cfg = loadLocalConfig();
  const cfgDirs = Array.isArray(cfg.defaultDirs)
    ? cfg.defaultDirs.map((s) => expandDirPlaceholders(s)).filter(Boolean)
    : [];
  const candidates = [
    ...envDirs,
    ...cfgDirs,
    process.cwd(),
    path.join(os.homedir(), "Pictures"),
    os.homedir(),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return process.cwd();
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

function detectEngineStatus() {
  const cfg = loadLocalConfig();
  const hasGeminiApiKey = Boolean(
    (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()
  );
  const promptEngineName = String(
    process.env.JOYUAN_ANNOTATOR_PROMPT_ENGINE || cfg.promptEngine || ""
  ).trim();
  const hasCustomPromptEngine = Boolean(promptEngineName);
  const rawCfgMode = String(
    process.env.JOYUAN_ANNOTATOR_ENGINE_MODE || cfg.engineMode || "auto"
  )
    .trim()
    .toLowerCase();
  const configuredMode = ["auto", "banana3", "standard"].includes(rawCfgMode)
    ? rawCfgMode
    : "auto";
  const recommendedMode =
    configuredMode === "banana3" || configuredMode === "standard"
      ? configuredMode
      : hasGeminiApiKey || hasCustomPromptEngine
      ? "banana3"
      : "standard";

  let reason = "";
  if (configuredMode === "banana3") {
    reason = "已按本地配置固定为 Nano Banana 3 完整模式";
  } else if (configuredMode === "standard") {
    reason = "已按本地配置固定为通用生图兼容模式";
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
        const recRes = await runHelper({ action: "recent", limit: 12 });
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
      engineStatus: detectEngineStatus(),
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
    description: "App-only: load a crisp preview DataURL and original dimensions for a local or network image.",
    inputSchema: {
      imagePath: z.string().describe("Image path"),
      maxEdge: z.number().optional().describe("Max preview edge in pixels (default 1600)"),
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

// 3. App-only tool: fast single-level directory & image browser
server.registerTool(
  "app_browse_images",
  {
    title: "Browse Directory Images",
    description: "App-only: fast single-level list of subfolders and images inside a directory.",
    inputSchema: {
      dirPath: z.string().optional().describe("Directory path to browse"),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ dirPath }) => {
    const res = await runHelper({
      action: "browse",
      dirPath: dirPath || defaultProjectDir(),
    });
    return {
      content: [{ type: "text", text: res.ok ? `Browsed ${res.dir}` : res.error || "Failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

// 3b. App-only tool: list most recent generated images from configured usage ledger
server.registerTool(
  "app_recent_images",
  {
    title: "Recent Generated Images",
    description: "App-only: list most recent AI-generated images from the configured usage ledger.",
    inputSchema: {
      limit: z.number().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ limit }) => {
    const res = await runHelper({ action: "recent", limit: limit || 16 });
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
    description: "App-only: open native Windows OpenFileDialog to pick a local or network image.",
    inputSchema: {
      initialDir: z.string().optional(),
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
    description: "App-only: load optional user-configured prompt lexicon entries from local config.",
    inputSchema: {},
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
    description: "App-only: detect whether Gemini/Banana 3 API or custom engine is configured to pick banana3 vs standard mode.",
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async () => {
    const status = detectEngineStatus();
    return {
      content: [{ type: "text", text: `Engine mode: ${status.recommendedMode}` }],
      structuredContent: status,
    };
  }
);

// 3e. App-only tool: silent GitHub release update check & one-click updater
server.registerTool(
  "app_check_update",
  {
    title: "Check Plugin Update",
    description: "App-only: silently check GitHub Releases for a newer plugin version (24h cached).",
    inputSchema: {
      force: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ force }) => {
    const res = await runHelper({
      action: "check_update",
      currentVersion: getCurrentPluginVersion(),
      force: Boolean(force),
    });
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
    description: "App-only: download official GitHub release archive and update plugin bundle without touching user config.",
    inputSchema: {
      downloadUrl: z.string(),
      latestVersion: z.string().optional(),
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

// 4. App-only tool: render high-DPI annotated image + B&W mask & build conversation edit prompt
server.registerTool(
  "app_export_annotations",
  {
    title: "Export Annotations",
    description:
      "App-only: render numbered guide image & native B&W mask PNG, save exact coordinates JSON, and return structured prompt.",
    inputSchema: {
      imagePath: z.string(),
      baseImagePath: z.string().optional(),
      idMapPath: z.string().optional(),
      engineMode: z.enum(["banana3", "standard"]).optional(),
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
          shape: z.enum(["rect", "polygon", "brush", "wand"]).optional(),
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
          tag: z.string().optional(),
          instruction: z.string().optional(),
        })
      ),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (params) => {
    const res = await runHelper({ action: "export", ...params });
    return {
      content: [{ type: "text", text: res.ok ? `Exported ${res.annotatedImagePath}` : res.error || "Export failed" }],
      structuredContent: res,
      isError: !res.ok,
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);

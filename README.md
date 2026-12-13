# JOYUAN 改图画板（`joyuan-annotator`）

[![M8ven Score](https://m8ven.ai/badge/mcp/joyuan-coder-joyuan-annotator-j3z9hp?v=218f0c9114fef2ac908d77daa6b2a733)](https://m8ven.ai/mcp/joyuan-coder-joyuan-annotator-j3z9hp?s=readme)

> 📖 **第一次使用？** 请先查看 [**新手功能使用指南（USER_GUIDE.md）**](./docs/USER_GUIDE.md) — 30 秒看懂 6 合一选区、通道图魔棒、词库选词到一键出图的全流程。
>
> 🍌 **引擎定位**：本插件专为 **Google Nano Banana 3（Gemini 图像模型 API）** 深度优化；同时内置 **自动降级的通用生图兼容模式**——即使未配置 Gemini API 或运行在内置生图工具、Codex 等多模态 Agent 中，也能开箱即用。

一个面向 **Antigravity MCP Apps（SEP-1865）** 的原生侧边栏图像标注插件，专为建筑、室内效果图的局部改图工作流设计：支持画布上方醒目 6 合一工具坞（框选、多边形、画笔、魔棒、箭头、平移）、自动生成与原图 1:1 等分辨率的黑白 `mask.png`、叠加 SU/Enscape 材质通道图大面换材，并一键发回当前对话触发局部重绘与原片无损回贴。

## 核心特性

- **双引擎智能检测与版本显式标识**：
  - 顶栏实时展示插件版本号与紧邻的一键检测更新图标，右侧引擎条明确展示当前处于 **Nano Banana 3 全功能模式** 还是 **通用/内置引擎兼容模式**（并可手动切换）。
  - 自动检测系统 `GEMINI_API_KEY` / `GOOGLE_API_KEY` 或本地自定义 `promptEngine`：有 API/引擎时自动启用 Banana 3 全特性（8K、思考深度、透明抠图、一键拆层、AI 材质通道生成、字体参考）；无 API 时自动输出通用自然语言指令，无缝兼容默认内置生图与 Codex 等 Agent。
- **原生侧边栏交互（MCP App）**：无需切出编辑器，直接作为侧边栏画板运行，并支持通过 `@modelcontextprotocol/ext-apps` 将结构化改图指令一键发回对话。
- **多形态精准蒙版（Native B&W Mask）**：除半透明彩色编号方框外，内置 **多边形套索、自由涂抹画笔、魔棒同色块选区**；导出时自动生成与原图 1:1 等分辨率的纯黑白 `mask.png`（白=改，黑=锁），既直接喂给 AI 做像素级遮罩编辑，也直接对接局部无损羽化回贴（`--mask`）。
- **材质通道 ID 图引导 + 魔棒大面换材**：魔棒内置通道图前置引导卡，支持一键导入 Enscape / SU Material ID 通道图或由 AI 生成语义分割色块图半透明叠在画布上，配合「魔棒 + 全局同色」一键选中被柱子隔开的所有同材质墙面/地面。
- **涂鸦移动箭头 + 精准 HEX 取色 + 字体参考图**：可从任意标注区域拉出移动箭头（迁移物品并补全原背景）；每区配备原生取色器 / 画布吸色 / `#RRGGBB` 输入；参考图支持切换「材质/软装」或「字体样式参考」。
- **四大工作模式切换**：内置 **局部改图 / 透明 PNG 抠素材 / 一键拆对齐透明图层 / AI 生成 Color-ID 材质通道图**（高阶透明/拆层/通道模式专为 Nano Banana 3 深度优化）。
- **画幅比例识别与 AI 智能扩图预览**：默认自动识别原图画幅比例；可自由切换为 `16:9`、`9:16`、`1:1`、`21:9`、`4:1` 等 12 种目标比例，画布外围实时显示蓝色虚线扩图框提示 AI 将延伸补全的区域，支持纯扩图（免画框直发）与改图同步扩图，并自动锁定防回贴冲突。
- **内置建筑/室内实拍词库助手**：侧边栏集成 6 大分类 45+ 中英双语词条，支持实时搜索、中英/中文/英文格式切换及一键填入选中区域或整图说明，并可通过 `config.json` 扩展团队专用词库。
- **轻量高速图库浏览**：
  - 单层 `os.scandir` 目录扫描，浏览本地或共享网络目录不卡顿。
  - 支持调用系统原生置顶选图弹窗（`tkinter.filedialog` + HiDPI 适配）。
  - 支持挂载可选的近期出图 JSON 账本，快速回溯历史成图。
- **单文件零运行时依赖打包**：`build.mjs` 将服务端与前端界面分别打包为单个 `dist/server.mjs` 与内联版 `dist/app.html`，运行时插件目录无需携带 `node_modules`。

## 环境要求

- **Node.js**：`20+`
- **Python**：`3.9+`（需安装 Pillow：`pip install pillow`；Windows 自带 `tkinter` 用于原生选图弹窗）

## 快速开始

### 方式一：一行命令安装 / 升级（推荐，无需 Node.js 与 Git）

首次安装与后续版本升级均使用同一行命令，自动从 GitHub Releases 拉取最新版成品并保留你的本地配置文件：

- **Windows（PowerShell）**：
  ```powershell
  irm https://raw.githubusercontent.com/joyuan-coder/joyuan-annotator/main/scripts/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/joyuan-coder/joyuan-annotator/main/scripts/install.sh | bash
  ```

> 插件已内置 **24 小时静默检查新版** 与 **画板内一键安全更新**（检测到新版时顶栏出现 `↑ 新版` 提示徽章，点击即可一键更新；也可在仓库右上角 **Watch → Custom → Releases** 订阅更新邮件）。

### 方式二：手动下载 Releases 安装包

1. 前往仓库右侧 [**Releases**](https://github.com/joyuan-coder/joyuan-annotator/releases) 页面，下载最新版本的 `joyuan-annotator-v*.zip`。
2. 解压到 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\joyuan-annotator`
   - **macOS / Linux**：`~/.gemini/config/plugins/joyuan-annotator`
3. 确保本机 Python 3.9+ 已安装 Pillow（`pip install pillow`），重启 Antigravity 即可使用。

### 方式三：从源码构建（二次开发）

1. 克隆仓库并安装构建依赖：
   ```bash
   git clone https://github.com/joyuan-coder/joyuan-annotator.git
   cd joyuan-annotator
   npm install
   ```

2. 构建插件（默认输出到 `~/.gemini/config/plugins/joyuan-annotator`，也可传入自定义输出目录）：
   ```bash
   npm run build
   # 或指定输出路径：
   node build.mjs /path/to/plugins/joyuan-annotator
   ```
   构建脚本内置 4 道质量门禁：
   - `dist/app.html` 模板完整性与内联 `<script>` `node --check`
   - `dist/server.mjs` `node --check`
   - `dist/image_helper.py` `py_compile` 语法检查
   - `plugin.json` / `mcp_config.json` 校验（若本机安装 `agy` CLI，会自动执行 `agy plugin validate --strict`）

3. 运行端到端冒烟测试：
   ```bash
   npm test
   ```
   测试会自动生成临时测试图片，通过标准输入输出 JSON-RPC 完整验证 `initialize`、`tools/list`、`resources/read`、`open_annotator`、`app_load_image`、`app_browse_images` 与 `app_export_annotations`。

## 可选本地配置（零硬编码）

插件开箱即用，未配置时默认使用当前工作目录 / 系统图片目录与通用改图指令模板。如需对接团队共享目录、近期出图账本或自定义生图引擎文案，可通过以下任意一种方式配置：

### 方式一：本地配置文件（推荐）

在 `~/.gemini/plugin_data/joyuan-annotator/config.json` 创建配置文件（路径也可通过环境变量 `JOYUAN_ANNOTATOR_CONFIG` 指定；`defaultDirs` 支持 `{year}` 当年与 `{prev_year}` 上一年动态年份占位符）：

```json
{
  "defaultDirs": [
    "D:\\Projects\\{year}",
    "D:\\Projects\\{prev_year}",
    "D:\\Renderings"
  ],
  "ledgerPaths": [
    "D:\\Renderings\\ledger\\monthly_usage.json"
  ],
  "promptEngine": "My Image Studio",
  "engineMode": "auto",
  "engineModel": "gemini-nano-banana-3",
  "compositeCmd": "`my_composite.py`",
  "checkUpdates": true,
  "customLexicon": [
    {
      "label": "公司高频专用材质",
      "en": "honed matte warm travertine with 10mm recessed bronze shadow gap",
      "tag": "换材质"
    }
  ]
}
```

### 方式二：环境变量

- `JOYUAN_ANNOTATOR_CONFIG`：自定义 `config.json` 路径
- `JOYUAN_ANNOTATOR_DEFAULT_DIRS`：默认浏览目录列表（分号 `;` 或逗号 `,` 分隔）
- `JOYUAN_ANNOTATOR_LEDGER_PATHS`：近期出图账本 JSON 路径列表（分号 `;` 或逗号 `,` 分隔）
- `JOYUAN_ANNOTATOR_PROMPT_ENGINE`：导出提示词中的改图引擎名称
- `JOYUAN_ANNOTATOR_ENGINE_MODE`：强制指定模式（`auto` / `banana3` / `standard`）
- `JOYUAN_ANNOTATOR_ENGINE_MODEL`：界面显示与提示词使用的引擎模型版本号（默认 `gemini-nano-banana-3`）
- `JOYUAN_ANNOTATOR_COMPOSITE_CMD`：开启“原片无损局部回贴”时提示的回贴命令
- `JOYUAN_PYTHON`：指定运行 `image_helper.py` 的 Python 可执行文件路径

## 目录结构

- `src/server.mjs`：MCP Server 与工具注册（`open_annotator`、`app_load_image`、`app_browse_images`、`app_recent_images`、`app_pick_file`、`app_export_annotations`、`app_check_update`、`app_apply_update`）
- `src/app.template.html`：侧边栏画板界面 HTML / CSS 模板
- `src/app.js`：前端画布交互、多工具标注、模式切换与悬浮子工具栏
- `src/mask_engine.mjs`：纯前端像素级魔棒泛洪选区、HEX 吸色与黑白蒙版渲染引擎
- `src/prompt_lexicon.mjs`：内置建筑/室内实拍双语词库数据
- `src/image_helper.py`：基于 Pillow 的图像读取、目录浏览、账本查询、原生选图弹窗与标注图/黑白蒙版导出脚本
- `build.mjs`：esbuild 单文件打包与 4 道发布校验脚本
- `test_e2e.mjs`：自包含 MCP JSON-RPC 端到端冒烟测试

## License

[MIT](./LICENSE)

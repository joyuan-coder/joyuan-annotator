# 参与贡献（Contributing Guide）

欢迎一起完善 **JOYUAN 改图画板（`joyuan-annotator`）**！无论你是建筑/室内设计师还是开发者，都可以通过 Issue 或 Pull Request（PR）参与共建。

## 欢迎贡献的方向

1. **建筑 / 室内实拍提示词词库扩充**：为设计改图场景补充高质量材质、灯光、软装、镜头与局部编辑句式。
2. **画板交互与标注工具增强**：如多边形/画笔、快捷键优化、对齐辅助等。
3. **跨平台兼容与 Bug 修复**：改进 macOS / Linux / Windows 下的适配体验与测试覆盖。
4. **文档与示例完善**：使用截图、场景模板、语言翻译等。

---

## 1 分钟贡献生图词条（无需前端开发经验）

画板内置词库全部位于 [`src/prompt_lexicon.mjs`](./src/prompt_lexicon.mjs)。只需按以下格式追加一条记录即可：

```js
{
  id: "mat-your-material-id",
  category: "materials", // 可选: materials | wood_metal | lighting | decor | edit_ops | camera_detail
  label: "材料中文名称",
  en: "authentic physical photography description in English",
  tag: "换材质", // 可选快捷标签: 换材质 | 删杂物 | 调灯光 | 改造型 | 去文字 | 保原片肌理 | ""
},
```

> **词库质量约定**：请使用真实摄影与物理材质工艺描述（表面肌理、光泽度、色温、自然光影衰减），**不要写入** `3D render`、`CGI`、`V-Ray`、`Unreal Engine`、`hyper-glossy`、`ultra HDR` 等容易产生塑料 CG 感的词汇。

---

## 本地开发与验证

```bash
git clone https://github.com/你的账号/joyuan-annotator.git
cd joyuan-annotator
npm install
```

修改源码后，运行构建门禁与自包含端到端测试：

```bash
npm run build
npm test
```

- `npm run build` 会自动运行 HTML 内联脚本检查、`server.mjs` 语法检查、`image_helper.py` 编译检查与插件清单校验。
- `npm test` 会通过标准输入输出 JSON-RPC 验证所有 MCP 工具与标号导出流程。

---

## Pull Request 提交流程

1. Fork 本仓库并基于 `main` 创建你的分支（如 `feat/add-stone-lexicon` 或 `fix/canvas-zoom`）。
2. 确保本地 `npm run build` 与 `npm test` 均通过，且不包含任何个人本地路径或私有密钥。
3. 发起 Pull Request 至主仓库 `main` 分支。GitHub Actions 会自动运行 **CI** 体检，待检查亮绿灯后即可等待维护者审核合并。

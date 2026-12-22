# 会话体检 / Session Doctor

一个只读的 DeepSeek Harness（DSH）插件：解释**一个会话或某一轮为什么慢**，而不是只报“工具耗时多”。

它把一轮的墙钟时间拆成模型、工具、步间等待、压缩和收尾，并把慢工具归因到具体原因——例如 `git push` 触发的 pre-push 校验、显式等待/轮询、递归扫描与整文件读取、模型推理——同时给出来源步骤、命令描述和耗时证据。报告里另附 15 类指标发现、慢调用明细、步骤时间线、后台任务、子代理和压缩记录。

- 插件显示名：**会话体检**（英文：Session Doctor）
- npm 包名：`dsh-plugin-session-doctor`
- 源码仓库：<https://github.com/whathegithub/DSH-SESSION-DOCTOR>
- 只读：不修改会话日志、不调用模型、不修改任何被分析的会话

## 安装

在 DSH Web 的 **Plugins** 页面点击 **添加插件**（或 **Add plugin**），输入：

```text
dsh-plugin-session-doctor
```

选择安装源（官方 npm 或中国大陆镜像源），点击安装，完成后选择 **立即启用**。也可以在 Creator 模式的会话里让 Agent 执行：

```text
plugin_manager action=install_bundle target="dsh-plugin-session-doctor"
```

> 需要 DSH `>=0.2.1-rc.2 <0.3.0`（在 0.2.1-rc.2 上验证）。第三方插件升级方式是**卸载后重新安装**；插件页面不提供官方插件那样的 Update。

## 用法

### 1. 会话右上角「体检」

打开任意会话，点右上角的「体检」，抽屉会预填当前会话 ID。支持完整 ID、唯一前缀或裸子代理 ID；默认选耗时最长的回合，也可以切换回合（≤8 轮显示标签，9 轮以上收成单行「轮次」下拉）。可以把报告复制为 Markdown 或下载 `.md`。

### 2. Agent 工具 `session_doctor`

```text
用 session_doctor 看一下 <session-id> 第 1 轮为什么慢
```

参数：`sessionId`（可选，默认调用者自己的会话）、`turn`（1-based，可选，默认最长回合）、`top`（1–50，默认 10）。工具返回结构化报告，其中 `markdown` 是可直接展示的中文报告。

### 3. HTTP API

`POST /api/session-doctor`（通过 DSH 已认证的 `/api` 通道，只读）

```json
{ "sessionId": "3f2a9c1d", "turn": 1, "top": 10 }
```

成功返回 `{ "ok": true, "report": { ... } }`；失败返回 `{ "ok": false, "code": "...", "message": "...", "candidates"?: [...] }`。错误码：`BAD_REQUEST`、`AMBIGUOUS_SESSION`、`SESSION_NOT_FOUND`、`SESSION_UNAVAILABLE`、`TURN_NOT_FOUND`、`INTERNAL`。

## 报告里有什么

### 为什么慢（根因 + 证据）

`report.causes` 是 `findings` 之上的因果层。UI 在体检发现之前渲染「为什么慢」卡片；Markdown 和 `session_doctor` 工具也会输出 `## 为什么慢`。

| 根因 id | 含义 |
| --- | --- |
| `push-validation` / `git-push` | 长 `git push` 后台任务；本轮出现 `pre-push` 证据时归为 `push-validation`，否则归为 `git-push` |
| `wait-poll` | `Start-Sleep`、`job_output(wait:true)`、`wait_agent` 等显式等待/轮询 |
| `broad-search` | 递归扫描 + 整文件读取 |
| `model-inference` | 模型推理本身占比 ≥35% |

每条根因包含严重级别、影响时间/占比、中文/英文说明、建议，以及最多 6 条（扫描类 3 条）步骤证据 `{step, description, durationMs, kind}`。**根因时间可能重叠，不能相加**（例如 push 后台任务运行时，Agent 正在前台轮询）。

### 指标发现（findings）

固定的 15 类发现：`tool-dominated`、`llm-dominated`、`slow-tools`、`timeout-background`、`recursive-scans`、`whole-log-reads`、`tool-errors`、`inter-step-gaps`、`git-state`、`compaction`、`large-outputs`、`subagent-overlap`、`in-progress`、`empty`、`ok`。另含慢调用、工具耗时分布、逐步时间线、后台任务、子代理和压缩明细。

完整字段定义以 `core.mjs` 的实现为准（报告为 JSON，所有字段均可直接序列化）。

## 权限与隐私

- 只读分析 `sessionQuery` 读到的会话日志；不写会话、不改配置、不发起外部网络请求、不调用模型。
- Host 侧注册 `POST /api/session-doctor` 和 Agent 工具 `session_doctor`；二者复用 DSH 已认证的会话读取通道。
- 报告只包含诊断数据（时长、命令描述、步骤、工具类别、输出字节数等），不包含完整工具输出；但**诊断数据可能包含命令文本和路径**，把报告复制/分享给他人前请自行检查。
- 插件运行在 DSH Host 进程中，拥有与 DSH 进程相同的本机文件访问能力；请只安装来源可信的插件。

## 开发

要求 Node.js ≥ 22。

```text
npm test
```

测试使用合成会话夹具（`test/fixtures.mjs`、`test/test-causes.mjs`），不依赖任何本地会话日志。运行：

- `node test/test-core.mjs`：计时、归因、发现顺序、Markdown、会话解析、错误码等 29 项；
- `node test/test-causes.mjs`：根因识别、证据、回退与 Markdown 等 4 项。

运行时文件全部是纯 JavaScript/ESM，零运行时依赖；Client 只依赖 `react`（由 Host 页面注入）。`cordis.patch.yml` 注册三个行：

- `session-doctor`：根行；
- `session-doctor-host`：`POST /api/session-doctor`；
- `session-doctor-tool`：Agent 工具 `session_doctor`。

浏览器端在会话头部注册「体检」入口，在 `shell.overlay` 注册抽屉；样式只使用 DSH 主题 token。

## 已知限制

- 根因层是启发式识别，基于工具命令、后台任务和轮询文本；它不能覆盖所有慢因，未识别的时间仍可在慢调用/步骤明细中查看。
- 根因时间可重叠，不相加；`push-validation` 的 job 时间是后台任务时长，不是前台等待。
- 回合选择器对 100+ 回合做单行下拉处理，但步骤时间线没有虚拟化；特别大的回合在浏览器中可能较慢。
- 工作台/浏览器视觉与交互仍需在真实 DSH 中确认；本仓库的自动化覆盖核心逻辑和 jsdom 组件交互。
- 第三方插件没有官方目录的 Update 流程，升级需卸载重装。

## License

MIT。见 [LICENSE](LICENSE)。

---

说明：npm 上另有一个名为 `dsh-session-doctor` 的日志修复插件（它不是本包）。本包是 `dsh-plugin-session-doctor`，**只做耗时诊断，不修复/改写会话日志**；两个包可以同时安装，但都使用「会话体检」这个显示名，安装时请核对包名。

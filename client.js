/**
 * Client half of Session Doctor.
 *
 * Adds one compact icon button to every conversation header
 * (`conversation.session.header.utilities`) that opens a right-side diagnosis
 * drawer rendered by the frame-wide `shell.overlay` slot. The drawer asks the
 * Host half, through the authenticated same-origin `/api` channel, for a
 * timing report of one session (or one turn):
 *
 *   POST api/session-doctor  body { sessionId, turn? }
 *   -> { ok: true, report }
 *   -> { ok: false, code, message, candidates? }
 *
 * It renders the verdict, the stacked time composition (model / tools / gaps /
 * compaction / other), localized finding cards (server text is the fallback for
 * finding ids this Client does not know), the slowest tool calls, a scalable
 * step timeline, background jobs, subagents, compactions, stats, and lets the
 * user copy or download the Host-generated Markdown report.
 *
 * The header entry and the overlay share no props (`shell.overlay` is
 * root-scoped), so a module-level store carries the open flag, the session
 * identity, and the trigger element to refocus on close. The header entry
 * closes the panel when its session disappears, so switching sessions can
 * never leave a report for another session on screen.
 *
 * Only `react` is required. Every visible string comes from the Client locale
 * service, and every color comes from `--dsw-alias-*` theme tokens under the
 * `dshsd-` class prefix.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-doctor',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // ------------------------------------------------------------- constants --
    /** Locale namespace owned by this plugin (matches the package name). */
    const NS = 'dsh-session-doctor'
    /** Entry id inside `conversation.session.header.utilities`. */
    const ENTRY_ID = 'session-doctor'
    /** Entry id inside `shell.overlay`. */
    const PANEL_ID = 'session-doctor-panel'
    /** Stable DOM id of the dialog, referenced by the header entry's aria-controls. */
    const PANEL_DOM_ID = 'dshsd-panel'
    /**
     * Browser-relative form of the Host route `/api/session-doctor`. Resolved
     * against `document.baseURI` (like the official session-log client), so a
     * deployment under a path prefix still works.
     */
    const ENDPOINT = 'api/session-doctor'
    /** A hung request must not leave the drawer loading forever. */
    const REQUEST_TIMEOUT_MS = 60000
    /** How long copy / download feedback stays on the controls. */
    const ACTION_RESET_MS = 1800
    /**
     * Up to this many turns, one-click pills fit in a row or two. Beyond it a
     * compact selector replaces the tabs, so a session with dozens of turns
     * never pushes the report itself off-screen.
     */
    const SMALL_TURN_TABS_MAX = 8
    /** Composition buckets in display order. */
    const BUCKETS = ['llm', 'tool', 'gap', 'compaction', 'other']
    /** Focusable controls considered by the dialog's Tab trap. */
    const FOCUSABLE_SELECTOR = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'summary',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',')
    /** Severity → display order, also the fallback for unknown severities. */
    const SEVERITY_ORDER = ['critical', 'warn', 'info', 'ok']
    /** Statuses accepted by the contract, per entity. */
    const TURN_STATUSES = ['completed', 'aborted', 'error', 'blocked', 'max-tokens', 'interrupted', 'forked', 'in-progress']
    const CALL_STATUSES = ['completed', 'error', 'timeout-background', 'pending']
    const JOB_STATUSES = ['completed', 'killed', 'running']
    const SUBAGENT_STATUSES = ['settled', 'running']
    const CATEGORY_KEYS = {
      'recursive-fs-scan': 'category.recursive-fs-scan',
      'whole-log-read': 'category.whole-log-read',
      'git-state': 'category.git-state',
      'content-search': 'category.content-search',
      // Pre-rename value kept as an alias so an older Host still localizes.
      'search-other': 'category.content-search',
      other: 'category.other',
    }

    // --------------------------------------------------------------- copy ----
    const ZH = {
      // header entry
      'entry.label': '会话体检',
      'entry.tooltip': '会话体检：分析本会话的耗时构成与慢调用',

      // drawer chrome
      'panel.title': '会话体检',
      'panel.subtitle': '诊断当前会话的耗时构成，定位慢工具、冗余步骤与可优化项。',
      'panel.close': '关闭',

      // session input + analyze / refresh
      'controls.inputLabel': '会话 ID',
      'controls.inputHint': '输入完整会话 ID、无歧义的前缀，或子代理 ID。',
      'controls.placeholder': '会话 ID 或前缀',
      'controls.analyze': '分析',
      'controls.analyzing': '分析中…',
      'controls.refresh': '刷新',
      'controls.refreshing': '刷新中…',
      'controls.required': '请输入会话 ID 或前缀。',

      // states
      'state.loading.title': '正在分析会话…',
      'state.loading.hint': '正在读取会话日志并计算耗时构成，请稍候。',
      'state.error.title': '无法完成分析',
      'state.retry': '重试',
      'state.refreshFailed': '刷新失败：{message}',
      'state.idle.title': '准备分析会话',
      'state.idle.hint': '输入会话 ID 或前缀，然后点「分析」。',

      // friendly errors by kind / server code
      'error.unavailable.title': '会话体检后端尚未启用',
      'error.unavailable.hint': '安装或启用插件后点「重试」即可，无需刷新页面。',
      'error.network.title': '无法连接到会话服务',
      'error.network.hint': '请检查与 Host 的连接后重试。',
      'error.timeout.title': '分析请求超时',
      'error.timeout.hint': '会话较大时分析可能需要更久，请稍后重试。',
      'error.badResponse.title': '接口返回了无法识别的数据',
      'error.badResponse.hint': 'Host 与客户端的版本可能不一致，请确认插件已正确安装。',
      'error.http.title': '请求失败（HTTP {status}）',
      'error.http.unauthorized': '登录状态可能已失效，请刷新页面后重试。',
      'error.retryHint': '请稍后重试；若持续失败，请查看 Host 日志。',
      'error.badRequest.title': '请求无效',
      'error.badRequest.hint': '请检查输入的会话 ID 后重试。',
      'error.ambiguous.title': '会话 ID 匹配到多个会话',
      'error.ambiguous.hint': '请从下面的候选中选择，或输入更长的 ID。',
      'error.notFound.title': '找不到这个会话',
      'error.notFound.hint': '请检查会话 ID 或前缀；子代理 ID 也可以分析。',
      'error.unavailableSession.title': '这个会话暂时无法分析',
      'error.unavailableSession.hint': '会话日志可能尚未写入或不可读，请稍后再试。',
      'error.turnNotFound.title': '找不到这一轮',
      'error.turnNotFound.hint': '请刷新会话后重新选择轮次。',
      'error.internal.title': '分析会话时出错',
      'error.generic.title': '分析会话失败',
      'error.candidatesLabel': '候选会话',
      'error.candidateAria': '分析候选会话 {id}',

      // turn tabs
      'tabs.label': '轮次',
      'tabs.turn': '第 {n} 轮',
      'tabs.reason.longest': '当前展示最长的一轮',
      'tabs.reason.latest': '当前展示最新的一轮',
      'tabs.reason.only': '本会话只有这一轮',
      'tabs.caption': '轮次',
      'tabs.count': '共 {count} 轮',
      'tabs.prev': '上一轮',
      'tabs.next': '下一轮',
      'tabs.loading': '正在加载第 {n} 轮…',
      'tabs.refreshing': '正在刷新…',
      'tabs.report': '回合报告',

      // session card
      'session.section': '会话信息',
      'session.untitled': '未命名会话',
      'session.other': '其他会话',
      'session.live': '实时',
      'session.createdAt': '创建于 {time}',
      'session.lastEvent': '最后活动 {time}',
      'session.events': '{count} 条事件',
      'session.preset': '预设 {name}',
      'session.origin': '来源 {name}',
      'session.origin.subagent': '子代理',
      'session.parent': '父会话 {id}',
      'session.cwd': '目录 {path}',

      // hero / verdict
      'hero.duration': '本轮耗时',
      'hero.inProgress': '本轮尚未结束；以下数据是当前日志的快照。',
      'hero.window': '时间 {start} → {end}',
      'hero.idleBefore': '此前空闲 {duration}',
      'hero.idleHint': '空闲时间不计入本轮耗时。',
      'hero.empty.title': '这个会话还没有可分析的轮次',
      'hero.empty.hint': '日志中尚未出现任何轮次。开始一轮对话后，点「刷新」再试。',
      'hero.steps': '步骤',
      'hero.toolCalls': '工具调用',
      'hero.slowCalls': '慢调用',
      'hero.slowSteps': '慢步骤',
      'hero.backgroundJobs': '后台任务',
      'hero.subagents': '子代理',
      'hero.threshold': '≥ {duration}',
      'hero.bgTotal': '后台 {duration}',
      'hero.subagentLongest': '最长 {duration}',

      // turn / call / job / subagent statuses
      'status.completed': '已完成',
      'status.aborted': '已中止',
      'status.error': '出错',
      'status.blocked': '被阻塞',
      'status.max-tokens': '达到输出上限',
      'status.interrupted': '被中断',
      'status.forked': '已分叉',
      'status.in-progress': '进行中',
      'status.unknown': '未知状态',
      'status.job.completed': '已完成',
      'status.job.killed': '已终止',
      'status.job.running': '运行中',
      'status.subagent.settled': '已结束',
      'status.subagent.running': '运行中',
      'status.call.completed': '完成',
      'status.call.error': '失败',
      'status.call.timeout-background': '转后台',
      'status.call.pending': '未结束',
      'status.call.unknown': '未知',

      // composition bar
      'comp.llm': '模型推理',
      'comp.tool': '工具执行',
      'comp.gap': '步骤间等待',
      'comp.compaction': '上下文压缩',
      'comp.other': '其他',
      'composition.aria': '耗时构成：模型 {llm}，工具 {tool}，等待 {gap}，压缩 {compaction}，其他 {other}',

      // root causes ("why")
      'causes.title': '为什么慢',
      'causes.hint': '按可识别原因分组；时间可能重叠、不相加；证据列出对应步骤。',
      'causes.evidence': '证据',
      'causes.evidenceStep': '步骤 {n}',
      'causes.evidenceJob': '后台任务',
      'cause.push-validation.title': 'git push 触发的 pre-push 校验',
      'cause.push-validation.detail': '本轮 {attempts} 次 git push 中，{background} 次形成后台长任务，合计 {jobMs}（最长一次 {longestMs}，步骤 {longestStep}）；仓库的 pre-push 校验会随 push 同步执行构建与测试，这是本轮最主要的耗时来源。另有 {quickFailed} 次 push 很快失败。',
      'cause.push-validation.recommendation': 'push 前先确认构建环境（JDK、Android SDK、本地 Maven 仓库等）并预跑校验；先修复或单独验证失败的校验节点再重试 push，避免每次 push 都重跑完整校验；可缓存的构建/测试节点尽量前置。',
      'cause.git-push.title': 'git push 后台任务',
      'cause.git-push.detail': '本轮 {attempts} 次 git push 中，{background} 次形成后台长任务，合计 {jobMs}（最长一次 {longestMs}，步骤 {longestStep}）；push 在后台被远程校验或传输阻塞。另有 {quickFailed} 次 push 很快失败。',
      'cause.git-push.recommendation': 'push 前确认认证、分支租约和环境；避免重复 push；若 push 长时间不返回，先确认是在传输、pre-push 校验还是远程检查，再决定等待或修复。',
      'cause.wait-poll.title': '显式等待与轮询',
      'cause.wait-poll.detail': '检测到 {count} 次显式等待/轮询（Start-Sleep {sleepCount} 次、job_output 等待 {jobWaitCount} 次、wait_agent {agentWaitCount} 次），合计 {durationMs}（占本轮 {share}）。这些调用在前台空等后台任务或子代理，期间没有推进其他工作。',
      'cause.wait-poll.recommendation': '启动长任务后用 job_output 一次性等待（或等待完成通知），不要在循环里 Start-Sleep + 反复读日志；等待前先估算耗时并设合理超时；push 这类同步校验先确认预计耗时，避免反复轮询。',
      'cause.broad-search.title': '反复递归扫描与整文件读取',
      'cause.broad-search.detail': '递归扫描 {recursiveCount} 次（{recursiveMs}）、整文件读取 {wholeCount} 次（{wholeMs}），合计 {totalMs}（占本轮 {share}）。这类调用通常用于环境、凭据或配置探测；证据列出其中最慢的几次。',
      'cause.broad-search.recommendation': '先查仓库文档/环境变量定位 SDK、凭据和钩子配置；用 rg / Select-String 定向搜索并限定目录；大日志先定位行号再按范围读取；相同扫描结果复用。',
      'cause.model-inference.title': '模型推理自身耗时',
      'cause.model-inference.detail': '模型推理 {llmMs}（占本轮 {share}），共 {steps} 步，平均每步 {avgLlmMs}；这部分是模型生成/排队本身，与工具等待无关。',
      'cause.model-inference.recommendation': '降低推理强度或换用更快模型、合并步骤、减少超大上下文与大输出；检查是否存在长上下文重试或推理服务排队。',

      // findings
      'findings.title': '诊断发现',
      'findings.recommendation': '建议',
      'findings.impact': '影响 {duration}',
      'findings.impactTitle': '可归因于该问题的时间',
      'findings.shareTitle': '占本轮耗时比例',
      'severity.critical': '严重',
      'severity.warn': '注意',
      'severity.info': '提示',
      'severity.ok': '良好',
      'verdict.none': '本轮暂无诊断结论',

      'finding.tool-dominated.title': '工具执行占了大头',
      'finding.tool-dominated.detail': '本轮 {turnMs} 中，工具执行耗时 {toolMs}（{toolShare}）；模型推理 {llmMs}（{llmShare}），步骤间等待 {gapMs}（{gapShare}）。',
      'finding.tool-dominated.recommendation': '先区分耗时来源：可避免的扫描/整读改为定向读取或复用结果；必须等待的构建/校验则优化环境与流程，避免反复重跑；不要给所有命令盲目加超时。',

      'finding.llm-dominated.title': '模型推理占了大头',
      'finding.llm-dominated.detail': '本轮 {turnMs} 中，模型推理耗时 {llmMs}（{llmShare}），共 {steps} 步，平均每步 {avgLlmMs}。',
      'finding.llm-dominated.recommendation': '减少不必要的步骤和重复上下文：精简系统提示与工具输出，合并小步骤，避免把超长文件整体塞进上下文。',

      'finding.slow-tools.title': '慢工具调用拉长了耗时',
      'finding.slow-tools.detail': '{count} 次工具调用达到 {thresholdMs} 的慢调用阈值，合计 {durationMs}（占本轮 {share}）。',
      'finding.slow-tools.recommendation': '先区分慢调用性质：扫描/整读收窄目录与范围；等待/轮询改为一次性 job_output 等待或完成通知；push 校验等必跑流程先排查环境与失败节点，避免反复重跑。',

      'finding.recursive-scans.title': '存在整仓递归扫描',
      'finding.recursive-scans.detail': '{count} 次调用在递归枚举文件系统，合计 {durationMs}（占本轮 {share}）。',
      'finding.recursive-scans.recommendation': '改用忽略规则感知的搜索，或直接指定目标目录，排除 node_modules、构建产物与日志目录。',

      'finding.whole-log-reads.title': '整文件读取日志或大文件',
      'finding.whole-log-reads.detail': '{count} 次调用一次性读取整个文件，合计 {durationMs}（占本轮 {share}）。',
      'finding.whole-log-reads.recommendation': '先用 Select-String / rg 定位关键字，再按行范围或字节上限分段读取，避免整份日志进入上下文。',

      'finding.git-state.title': '多次查询 git 状态',
      'finding.git-state.detail': '{count} 次 git 查询合计 {durationMs}（占本轮 {share}）。',
      'finding.git-state.recommendation': '合并为一次 git status 或 git diff --stat；大仓库可加路径过滤或 --no-renames 降低开销。',

      'finding.timeout-background.title': '工具超时后转入后台',
      'finding.timeout-background.detail': '{count} 次调用在等待 {foregroundMs} 后转入后台，后台又运行了 {backgroundMs}（其中 {extraMs} 超出前台等待）。后台任务在后续步骤期间仍未结束，可能继续运行并与后续操作重叠。',
      'finding.timeout-background.recommendation': '先确认超时调用的性质：若在等待/轮询，改为一次性 job_output 等待必要任务；若是扫描/构建，收窄范围或拆分。确认不再需要后及时 job_kill；后台额外时间不计入本轮工具耗时，但会真实拖慢其他调用。',

      'finding.compaction.title': '上下文发生过压缩',
      'finding.compaction.detail': '本轮发生 {count} 次上下文压缩，合计 {durationMs}（占本轮 {share}）。',
      'finding.compaction.recommendation': '控制进入上下文的工具输出体积，可减少压缩次数与摘要耗时。',

      'finding.inter-step-gaps.title': '步骤之间存在明显等待',
      'finding.inter-step-gaps.detail': '有 {count} 段步骤间等待超过阈值，合计 {durationMs}（占本轮 {share}），不含上下文压缩。',
      'finding.inter-step-gaps.recommendation': '这类等待通常来自调度、审批或宿主排队；若耗时持续偏高，检查审批策略与并行任务。',

      'finding.subagent-overlap.title': '本轮有子代理并行工作',
      'finding.subagent-overlap.detail': '共 {count} 个子代理，最长持续 {longestMs}；这部分时间与主会话重叠，不计入本轮耗时。',
      'finding.subagent-overlap.recommendation': '子代理适合独立子任务；留意不要让它们重复主会话已经做过的扫描或读取。',

      'finding.large-outputs.title': '工具输出体积偏大',
      'finding.large-outputs.detail': '{count} 次工具结果超过 32 KiB，合计 {bytes}，最大单次 {largestBytes}。',
      'finding.large-outputs.recommendation': '只取需要的字段或片段（如 Select-Object、head、jq），避免整表、整文件回传。',

      'finding.tool-errors.title': '存在失败的工具调用',
      'finding.tool-errors.detail': '本轮有 {count} 次工具调用返回错误。',
      'finding.tool-errors.recommendation': '查看失败调用的报错，修正参数或路径后再重试，避免同类失败反复出现。',

      'finding.in-progress.title': '本轮尚未结束',
      'finding.in-progress.detail': '日志中只有本轮的开始事件（目前 {steps} 步），耗时与占比是截至生成时的快照。',
      'finding.in-progress.recommendation': '等本轮结束后点「刷新」获取完整分析。',

      'finding.empty.title': '会话还没有执行轮次',
      'finding.empty.detail': '日志中没有找到任何轮次，暂时无法分析耗时构成。',
      'finding.empty.recommendation': '开始一轮对话后再点「刷新」；若确认已有对话，请检查会话日志是否已写入。',

      'finding.ok.title': '本轮耗时构成健康',
      'finding.ok.detail': '本轮 {turnMs}、{steps} 步：模型推理占 {llmShare}，工具执行占 {toolShare}，没有发现明显瓶颈。',

      // slow-call categories
      'category.recursive-fs-scan': '递归扫描',
      'category.whole-log-read': '整文件读取',
      'category.git-state': 'git 状态',
      'category.content-search': '内容搜索',
      'category.other': '其他',

      // slow calls table
      'slow.title': '最慢的工具调用',
      'slow.hint': '仅列出达到 {threshold} 的调用',
      'slow.none': '没有达到慢调用阈值（{threshold}）的工具调用。',
      'slow.summary': '{count} 次 ≥ {threshold} · 合计 {duration}（占本轮 {share}）',
      'slow.capped': '仅显示最慢的 {shown} 条，共 {total} 次慢调用。',
      'slow.col.duration': '耗时',
      'slow.col.call': '工具 / 描述',
      'slow.col.category': '分类',
      'slow.col.status': '状态',
      'slow.col.output': '输出',
      'slow.col.step': '步骤',
      'slow.step': '第 {n} 步',
      'slow.unknownTool': '未知工具',
      'slow.background': '后台 {duration}',

      // tool breakdown
      'tools.title': '工具耗时排行',
      'tools.calls': '{count} 次',
      'tools.more': '另有 {count} 个工具未列出',

      // step timeline
      'steps.title': '步骤时间线',
      'steps.hint': '色条按耗时比例绘制；下方为每一步的构成，悬停查看详情。',
      'steps.col.step': '步骤',
      'steps.col.mix': '构成与占比',
      'steps.col.duration': '耗时',
      'steps.none': '本轮没有记录到步骤。',
      'steps.slow': '慢',
      'steps.slowCalls': '{count} 次慢调用',
      'steps.gap': '间隔 {duration}',
      'steps.compactionGap': '含压缩 {duration}',
      'steps.slowOnly': '仅看慢步骤（{count}）',
      'steps.inProgress': '未结束',
      'steps.mix': '模型 {llm} · 工具 {tool}',
      'steps.segmentTitle': '第 {step} 步 · {duration} · 模型 {llm} · 工具 {tool}',
      'steps.stripAria': '步骤时间线：共 {count} 步，色条宽度与耗时成正比',
      'steps.slowFlagTitle': '达到慢步骤阈值 {threshold}',
      'steps.count': '{count} 步',

      // background jobs
      'jobs.title': '后台任务',
      'jobs.hint': '后台任务与后续步骤并行运行；额外耗时单独列出，不计入本轮耗时。',
      'jobs.step': '第 {n} 步',
      'jobs.foregroundWait': '前台等待 {duration}',
      'jobs.extra': '额外 {duration}',
      'jobs.overlaps': '跨 {count} 步',
      'jobs.started': '开始于 {time}',
      'jobs.label': '后台任务 {id}',

      // subagents
      'subagents.title': '子代理',
      'subagents.hint': '子代理与主会话并行，耗时仅作参考，不计入本轮耗时。',
      'subagents.created': '创建于 {time}',
      'subagents.settled': '结束于 {time}',
      'subagents.label': '子代理 {id}',

      // compactions
      'compactions.title': '上下文压缩',
      'compactions.row': '第 {n} 次压缩',
      'compactions.summaryChars': '摘要 {count} 字符',
      'compactions.share': '占本轮 {share}',
      'compactions.started': '开始于 {time}',

      // stats
      'stats.title': '统计与信号',
      'stats.turns': '会话轮次',
      'stats.totalDuration': '会话总耗时',
      'stats.acrossTurns': '跨 {count} 轮',
      'stats.totalSteps': '总步骤',
      'stats.totalToolCalls': '总工具调用',
      'stats.toolOutput': '工具输出',
      'stats.largest': '最大 {size}',
      'stats.toolErrors': '工具错误',
      'stats.shell': 'Shell 调用',
      'stats.shareOfTurn': '占本轮 {share}',

      // footer + actions
      'footer.copy': '复制 Markdown',
      'footer.copyDone': '已复制',
      'footer.copyFailed': '复制失败',
      'footer.download': '下载 .md',
      'footer.downloadDone': '已开始下载',
      'footer.downloadFailed': '下载失败',
      'footer.hint': '报告由 Host 端根据会话日志生成。',
      'footer.generatedAt': '生成于 {time}',
      'footer.disabledHint': '完成一次分析后可复制或下载报告。',

      // live announcements
      'a11y.ready': '分析完成：第 {turn} 轮，耗时 {duration}。',
      'a11y.readyEmpty': '分析完成：该会话还没有可分析的轮次。',
    }

    const EN = {
      // header entry
      'entry.label': 'Session Doctor',
      'entry.tooltip': 'Session Doctor: analyze the time breakdown and slow calls in this session',

      // drawer chrome
      'panel.title': 'Session Doctor',
      'panel.subtitle': 'Diagnose where this session spent its time and surface slow tools, wasted steps, and fixable overhead.',
      'panel.close': 'Close',

      // session input + analyze / refresh
      'controls.inputLabel': 'Session ID',
      'controls.inputHint': 'Enter a full session ID, an unambiguous prefix, or a subagent ID.',
      'controls.placeholder': 'Session ID or prefix',
      'controls.analyze': 'Analyze',
      'controls.analyzing': 'Analyzing…',
      'controls.refresh': 'Refresh',
      'controls.refreshing': 'Refreshing…',
      'controls.required': 'Enter a session ID or prefix.',

      // states
      'state.loading.title': 'Analyzing the session…',
      'state.loading.hint': 'Reading the session log and computing the time breakdown.',
      'state.error.title': 'Could not analyze the session',
      'state.retry': 'Retry',
      'state.refreshFailed': 'Refresh failed: {message}',
      'state.idle.title': 'Ready to analyze',
      'state.idle.hint': 'Enter a session ID or prefix, then select Analyze.',

      // friendly errors by kind / server code
      'error.unavailable.title': 'Session Doctor backend is not enabled',
      'error.unavailable.hint': 'Install or enable the plugin, then select Retry — no page reload needed.',
      'error.network.title': 'Could not reach the session service',
      'error.network.hint': 'Check the connection to the Host and try again.',
      'error.timeout.title': 'The analysis request timed out',
      'error.timeout.hint': 'Large sessions can take longer to analyze. Try again in a moment.',
      'error.badResponse.title': 'The endpoint returned an unexpected response',
      'error.badResponse.hint': 'The Host and Client versions may not match. Make sure the plugin is installed correctly.',
      'error.http.title': 'Request failed (HTTP {status})',
      'error.http.unauthorized': 'Your sign-in may have expired. Refresh the page and try again.',
      'error.retryHint': 'Try again in a moment; if it keeps failing, check the Host logs.',
      'error.badRequest.title': 'Invalid request',
      'error.badRequest.hint': 'Check the session ID and try again.',
      'error.ambiguous.title': 'That session ID matches several sessions',
      'error.ambiguous.hint': 'Pick a candidate below or enter a longer ID.',
      'error.notFound.title': 'Session not found',
      'error.notFound.hint': 'Check the session ID or prefix. Subagent IDs can be analyzed too.',
      'error.unavailableSession.title': 'This session cannot be analyzed right now',
      'error.unavailableSession.hint': 'Its log may not be written yet or cannot be read. Try again later.',
      'error.turnNotFound.title': 'That turn was not found',
      'error.turnNotFound.hint': 'Refresh the session and choose a turn again.',
      'error.internal.title': 'The analysis failed',
      'error.generic.title': 'Could not analyze the session',
      'error.candidatesLabel': 'Candidate sessions',
      'error.candidateAria': 'Analyze candidate session {id}',

      // turn tabs
      'tabs.label': 'Turns',
      'tabs.turn': 'Turn {n}',
      'tabs.reason.longest': 'Showing the longest turn',
      'tabs.reason.latest': 'Showing the latest turn',
      'tabs.reason.only': 'The only turn in this session',
      'tabs.caption': 'Turn',
      'tabs.count': '{count} turns',
      'tabs.prev': 'Previous turn',
      'tabs.next': 'Next turn',
      'tabs.loading': 'Loading turn {n}…',
      'tabs.refreshing': 'Refreshing…',
      'tabs.report': 'Turn report',

      // session card
      'session.section': 'Session information',
      'session.untitled': 'Untitled session',
      'session.other': 'Other session',
      'session.live': 'Live',
      'session.createdAt': 'Created {time}',
      'session.lastEvent': 'Last activity {time}',
      'session.events': '{count} events',
      'session.preset': 'Preset {name}',
      'session.origin': 'Origin {name}',
      'session.origin.subagent': 'subagent',
      'session.parent': 'Parent {id}',
      'session.cwd': 'Directory {path}',

      // hero / verdict
      'hero.duration': 'Turn duration',
      'hero.inProgress': 'This turn is still running; the numbers below are a snapshot of the log so far.',
      'hero.window': 'Time {start} → {end}',
      'hero.idleBefore': 'Idle before {duration}',
      'hero.idleHint': 'Idle time is not counted in the turn duration.',
      'hero.empty.title': 'No turns to analyze yet',
      'hero.empty.hint': 'The log has no turns yet. Start a turn, then select Refresh.',
      'hero.steps': 'Steps',
      'hero.toolCalls': 'Tool calls',
      'hero.slowCalls': 'Slow calls',
      'hero.slowSteps': 'Slow steps',
      'hero.backgroundJobs': 'Background jobs',
      'hero.subagents': 'Subagents',
      'hero.threshold': '≥ {duration}',
      'hero.bgTotal': 'Background {duration}',
      'hero.subagentLongest': 'Longest {duration}',

      // turn / call / job / subagent statuses
      'status.completed': 'Completed',
      'status.aborted': 'Aborted',
      'status.error': 'Error',
      'status.blocked': 'Blocked',
      'status.max-tokens': 'Max tokens',
      'status.interrupted': 'Interrupted',
      'status.forked': 'Forked',
      'status.in-progress': 'In progress',
      'status.unknown': 'Unknown',
      'status.job.completed': 'Completed',
      'status.job.killed': 'Killed',
      'status.job.running': 'Running',
      'status.subagent.settled': 'Settled',
      'status.subagent.running': 'Running',
      'status.call.completed': 'Completed',
      'status.call.error': 'Error',
      'status.call.timeout-background': 'Backgrounded',
      'status.call.pending': 'Pending',
      'status.call.unknown': 'Unknown',

      // composition bar
      'comp.llm': 'Model',
      'comp.tool': 'Tools',
      'comp.gap': 'Gaps',
      'comp.compaction': 'Compaction',
      'comp.other': 'Other',
      'composition.aria': 'Time breakdown: model {llm}, tools {tool}, gaps {gap}, compaction {compaction}, other {other}',

      // root causes ("why")
      'causes.title': 'Why it was slow',
      'causes.hint': 'Grouped by cause; times may overlap and are not additive. Evidence lists the steps involved.',
      'causes.evidence': 'Evidence',
      'causes.evidenceStep': 'Step {n}',
      'causes.evidenceJob': 'background job',
      'cause.push-validation.title': 'Pre-push validation triggered by git push',
      'cause.push-validation.detail': 'Of {attempts} git push calls this turn, {background} became long background jobs totaling {jobMs} (longest {longestMs}, step {longestStep}). The repository pre-push validation runs the build and tests on each push, which is the main cost of this turn. Quick failures: {quickFailed}.',
      'cause.push-validation.recommendation': 'Confirm the build environment (JDK, Android SDK, local Maven repository) and run validation before pushing. Fix or verify failing validation nodes before retrying push, so each push does not rerun the full validation; warm or pre-cache build/test nodes where possible.',
      'cause.git-push.title': 'git push background job',
      'cause.git-push.detail': 'Of {attempts} git push calls this turn, {background} became long background jobs totaling {jobMs} (longest {longestMs}, step {longestStep}); pushes were blocked in the background by remote checks or transfer. Quick failures: {quickFailed}.',
      'cause.git-push.recommendation': 'Confirm authentication, lease, and environment before pushing; avoid repeated pushes. If a push does not return, determine whether it is transfer, pre-push validation, or remote checks before waiting or fixing.',
      'cause.wait-poll.title': 'Explicit waiting and polling',
      'cause.wait-poll.detail': 'Detected {count} explicit wait/poll calls (Start-Sleep {sleepCount}, job_output waits {jobWaitCount}, wait_agent {agentWaitCount}), totaling {durationMs} ({share} of the turn). These calls idled in the foreground waiting for background jobs or subagents without advancing other work.',
      'cause.wait-poll.recommendation': 'After starting a long task, wait with one job_output call (or a completion notice) instead of a Start-Sleep + read-log loop. Estimate the task time and set a sensible timeout; for synchronous gates such as push validation, confirm the expected duration before polling repeatedly.',
      'cause.broad-search.title': 'Repeated recursive scans and full-file reads',
      'cause.broad-search.detail': 'Recursive scans: {recursiveCount} ({recursiveMs}); full-file reads: {wholeCount} ({wholeMs}); total {totalMs} ({share} of the turn). These calls usually probe environment, credentials, or configuration; evidence lists the slowest ones.',
      'cause.broad-search.recommendation': 'Look up SDK paths, credentials, and hook configuration in repository docs/environment variables first. Use rg or Select-String with narrow paths; locate line numbers before reading a large log; reuse previous scan results.',
      'cause.model-inference.title': 'Model inference time',
      'cause.model-inference.detail': 'Model inference took {llmMs} ({share} of the turn) across {steps} steps, averaging {avgLlmMs} per step. This is generation/queueing time, independent of tool waits.',
      'cause.model-inference.recommendation': 'Reduce reasoning effort or use a faster model, merge steps, and avoid oversized context or outputs; check for long-context retries or inference queueing.',

      // findings
      'findings.title': 'Findings',
      'findings.recommendation': 'Recommendation',
      'findings.impact': 'Impact {duration}',
      'findings.impactTitle': 'Time attributable to this issue',
      'findings.shareTitle': 'Share of the turn',
      'severity.critical': 'Critical',
      'severity.warn': 'Warning',
      'severity.info': 'Info',
      'severity.ok': 'Healthy',
      'verdict.none': 'No findings for this turn',

      'finding.tool-dominated.title': 'Tool execution dominates',
      'finding.tool-dominated.detail': 'Of this {turnMs} turn, tool execution took {toolMs} ({toolShare}); model time was {llmMs} ({llmShare}) and gaps between steps {gapMs} ({gapShare}).',
      'finding.tool-dominated.recommendation': 'First distinguish the source: replace avoidable scans/full reads with targeted or reused reads; streamline required builds and gates instead of rerunning them repeatedly; do not blindly add timeouts to every command.',

      'finding.llm-dominated.title': 'Model time dominates',
      'finding.llm-dominated.detail': 'Of this {turnMs} turn, model time took {llmMs} ({llmShare}) across {steps} steps, an average of {avgLlmMs} per step.',
      'finding.llm-dominated.recommendation': 'Cut unnecessary steps and repeated context: trim system prompts and tool output, merge small steps, and keep oversized files out of the context.',

      'finding.slow-tools.title': 'Slow tool calls stretch the turn',
      'finding.slow-tools.detail': '{count} tool calls reached the {thresholdMs} slow-call threshold, totaling {durationMs} ({share} of the turn).',
      'finding.slow-tools.recommendation': 'First classify each slow call: scope scans/full reads; replace wait/poll loops with one job_output wait or a completion notice; for required gates such as push validation, fix the environment and failing nodes instead of rerunning the whole gate.',

      'finding.recursive-scans.title': 'Recursive repository scans',
      'finding.recursive-scans.detail': '{count} calls enumerated the filesystem recursively, totaling {durationMs} ({share} of the turn).',
      'finding.recursive-scans.recommendation': 'Use ignore-aware searches or target specific directories, and exclude node_modules, build artifacts, and log directories.',

      'finding.whole-log-reads.title': 'Whole-file reads of logs or large files',
      'finding.whole-log-reads.detail': '{count} calls read entire files at once, totaling {durationMs} ({share} of the turn).',
      'finding.whole-log-reads.recommendation': 'Locate the relevant lines with Select-String or rg first, then read bounded ranges instead of loading whole logs into the context.',

      'finding.git-state.title': 'Repeated git state queries',
      'finding.git-state.detail': '{count} git queries totaled {durationMs} ({share} of the turn).',
      'finding.git-state.recommendation': 'Batch them into one git status or git diff --stat, and scope large repositories with pathspecs or --no-renames.',

      'finding.timeout-background.title': 'Tool calls timed out into background jobs',
      'finding.timeout-background.detail': '{count} calls moved to the background after {foregroundMs}, then ran for {backgroundMs} more ({extraMs} beyond the foreground wait). The background task was still running during later steps and may overlap them.',
      'finding.timeout-background.recommendation': 'First identify what timed out: for a wait/poll call, replace it with one job_output wait for the needed task; for a scan/build, scope or split it. Call job_kill once the result is no longer needed; extra background time is not counted in this turn but can still slow later calls.',

      'finding.compaction.title': 'Context was compacted',
      'finding.compaction.detail': '{count} compaction(s) took {durationMs} ({share} of the turn).',
      'finding.compaction.recommendation': 'Keep unneeded tool output out of the context to reduce compactions and summary time.',

      'finding.inter-step-gaps.title': 'Notable waits between steps',
      'finding.inter-step-gaps.detail': '{count} gaps between steps exceeded the threshold, totaling {durationMs} ({share} of the turn), excluding compaction.',
      'finding.inter-step-gaps.recommendation': 'These waits usually come from scheduling, approvals, or host queueing. If they stay high, review approval policies and concurrent work.',

      'finding.subagent-overlap.title': 'Subagents ran alongside this turn',
      'finding.subagent-overlap.detail': '{count} subagent(s) ran in parallel, the longest for {longestMs}; that time overlaps the main turn and is not added to its duration.',
      'finding.subagent-overlap.recommendation': 'Subagents suit independent subtasks; make sure they do not repeat scans or reads the main session already did.',

      'finding.large-outputs.title': 'Large tool outputs',
      'finding.large-outputs.detail': '{count} tool results exceeded 32 KiB, totaling {bytes}; the largest was {largestBytes}.',
      'finding.large-outputs.recommendation': 'Return only the fields or slices you need (for example Select-Object, head, or jq) instead of whole tables or files.',

      'finding.tool-errors.title': 'Some tool calls failed',
      'finding.tool-errors.detail': '{count} tool calls returned an error in this turn.',
      'finding.tool-errors.recommendation': 'Review the failing calls and fix their arguments or paths before retrying so the same error does not repeat.',

      'finding.in-progress.title': 'Turn still in progress',
      'finding.in-progress.detail': 'The log only has the start of this turn ({steps} steps so far); durations and shares are a snapshot as of generation.',
      'finding.in-progress.recommendation': 'Select Refresh after the turn ends for the complete analysis.',

      'finding.empty.title': 'No turns recorded yet',
      'finding.empty.detail': 'No turns were found in the log, so there is no timing to analyze yet.',
      'finding.empty.recommendation': 'Start a turn and select Refresh. If the session already has activity, check that its log has been written.',

      'finding.ok.title': 'This turn looks healthy',
      'finding.ok.detail': 'This {turnMs} turn took {steps} steps: model time {llmShare}, tools {toolShare}, with no obvious bottleneck.',

      // slow-call categories
      'category.recursive-fs-scan': 'Recursive scan',
      'category.whole-log-read': 'Whole-file read',
      'category.git-state': 'Git state',
      'category.content-search': 'Content search',
      'category.other': 'Other',

      // slow calls table
      'slow.title': 'Slowest tool calls',
      'slow.hint': 'Only calls at or above {threshold}',
      'slow.none': 'No tool calls reached the slow-call threshold ({threshold}).',
      'slow.summary': '{count} calls ≥ {threshold} · {duration} total ({share} of the turn)',
      'slow.capped': 'Showing the {shown} slowest calls of {total} total.',
      'slow.col.duration': 'Duration',
      'slow.col.call': 'Tool / description',
      'slow.col.category': 'Category',
      'slow.col.status': 'Status',
      'slow.col.output': 'Output',
      'slow.col.step': 'Step',
      'slow.step': 'Step {n}',
      'slow.unknownTool': 'Unknown tool',
      'slow.background': 'Background {duration}',

      // tool breakdown
      'tools.title': 'Time by tool',
      'tools.calls': '{count} calls',
      'tools.more': '{count} more tools not listed',

      // step timeline
      'steps.title': 'Step timeline',
      'steps.hint': 'Bar segments are proportional to duration; per-step composition is listed below. Hover for details.',
      'steps.col.step': 'Step',
      'steps.col.mix': 'Mix & shares',
      'steps.col.duration': 'Duration',
      'steps.none': 'No steps were recorded for this turn.',
      'steps.slow': 'Slow',
      'steps.slowCalls': '{count} slow',
      'steps.gap': 'Gap {duration}',
      'steps.compactionGap': 'incl. compaction {duration}',
      'steps.slowOnly': 'Slow only ({count})',
      'steps.inProgress': 'Open',
      'steps.mix': 'Model {llm} · tools {tool}',
      'steps.segmentTitle': 'Step {step} · {duration} · model {llm} · tools {tool}',
      'steps.stripAria': 'Step timeline: {count} steps, widths proportional to duration',
      'steps.slowFlagTitle': 'Reached the slow-step threshold {threshold}',
      'steps.count': '{count} steps',

      // background jobs
      'jobs.title': 'Background jobs',
      'jobs.hint': 'Background jobs run in parallel with later steps; their extra time is reported separately and not added to the turn duration.',
      'jobs.step': 'Step {n}',
      'jobs.foregroundWait': 'Foreground wait {duration}',
      'jobs.extra': 'Extra {duration}',
      'jobs.overlaps': 'Overlaps {count} steps',
      'jobs.started': 'Started {time}',
      'jobs.label': 'Background job {id}',

      // subagents
      'subagents.title': 'Subagents',
      'subagents.hint': 'Subagents run alongside the main session; their durations are context only and not added to this turn.',
      'subagents.created': 'Created {time}',
      'subagents.settled': 'Settled {time}',
      'subagents.label': 'Subagent {id}',

      // compactions
      'compactions.title': 'Compactions',
      'compactions.row': 'Compaction {n}',
      'compactions.summaryChars': 'Summary {count} chars',
      'compactions.share': '{share} of the turn',
      'compactions.started': 'Started {time}',

      // stats
      'stats.title': 'Stats & signals',
      'stats.turns': 'Turns',
      'stats.totalDuration': 'Session duration',
      'stats.acrossTurns': 'across {count} turns',
      'stats.totalSteps': 'Total steps',
      'stats.totalToolCalls': 'Total tool calls',
      'stats.toolOutput': 'Tool output',
      'stats.largest': 'largest {size}',
      'stats.toolErrors': 'Tool errors',
      'stats.shell': 'Shell calls',
      'stats.shareOfTurn': '{share} of the turn',

      // footer + actions
      'footer.copy': 'Copy Markdown',
      'footer.copyDone': 'Copied',
      'footer.copyFailed': 'Copy failed',
      'footer.download': 'Download .md',
      'footer.downloadDone': 'Download started',
      'footer.downloadFailed': 'Download failed',
      'footer.hint': 'Reports are generated by the Host from the session log.',
      'footer.generatedAt': 'Generated {time}',
      'footer.disabledHint': 'Analyze a session to enable copy and download.',

      // live announcements
      'a11y.ready': 'Analysis ready: turn {turn}, {duration}.',
      'a11y.readyEmpty': 'Analysis ready: no turns to analyze yet.',
    }

    // ------------------------------------------------------------- helpers ---
    const hasOwn = Object.prototype.hasOwnProperty

    /** Fill `{name}` placeholders from a parameter map, leaving unknown names intact. */
    function interpolateText(template, params) {
      const text = typeof template === 'string' ? template : String(template === null || template === undefined ? '' : template)
      if (params === null || params === undefined || typeof params !== 'object') return text
      return text.replace(/\{(\w+)\}/g, (match, name) => {
        if (!hasOwn.call(params, name)) return match
        const value = params[name]
        return value === null || value === undefined ? match : String(value)
      })
    }
    /** Whether this Client ships localized copy for `key` (both dictionaries are complete). */
    function hasMessage(key) {
      return hasOwn.call(ZH, key) || hasOwn.call(EN, key)
    }
    /** Use the framework-injected translate function; fall back to bundled English. */
    function translatorOf(t) {
      if (typeof t === 'function') return t
      return (key, params) => interpolateText(hasOwn.call(EN, key) ? EN[key] : key, params)
    }
    /** Translate only when the key is shipped; otherwise return '' so callers can use server copy. */
    function localizedOrEmpty(t, key, params) {
      if (!hasMessage(key)) return ''
      try {
        const value = t(key, params)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }
    /** Translate a key that is guaranteed to exist in the bundled dictionaries. */
    function tr(t, key, params) {
      return localizedOrEmpty(t, key, params) || interpolateText(hasOwn.call(EN, key) ? EN[key] : key, params)
    }
    function finiteNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    }
    /** Normalize a timestamp to a finite positive number, or null. */
    function validTime(value) {
      const n = finiteNumber(value)
      return n !== null && n > 0 ? n : null
    }
    function clamp01(value) {
      const n = finiteNumber(value)
      if (n === null || n <= 0) return 0
      return n >= 1 ? 1 : n
    }
    /** Group integer digits with commas (locale-independent, stable in tests). */
    function formatCount(value) {
      const n = finiteNumber(value)
      if (n === null) return '—'
      const rounded = Math.round(n)
      const digits = String(Math.abs(rounded))
      let out = ''
      for (let i = 0; i < digits.length; i += 1) {
        if (i > 0 && (digits.length - i) % 3 === 0) out += ','
        out += digits[i]
      }
      return rounded < 0 ? `-${out}` : out
    }
    function pad2(value) {
      return value < 10 ? `0${value}` : String(value)
    }
    /**
     * Compact, language-neutral duration: `874ms`, `16.5s`, `30s`, `1m 05s`,
     * `27m 54s`, `2h 05m`. Invalid input renders as an em dash.
     */
    function formatDuration(value) {
      const ms = finiteNumber(value)
      if (ms === null || ms < 0) return '—'
      if (ms < 1000) return `${Math.round(ms)}ms`
      if (ms < 60000) {
        const rounded = Math.round((ms / 1000) * 10) / 10
        if (rounded >= 60) return '1m'
        return rounded % 1 === 0 ? `${rounded}s` : `${rounded.toFixed(1)}s`
      }
      const totalMinutes = Math.floor(ms / 60000)
      const seconds = Math.floor((ms - totalMinutes * 60000) / 1000)
      if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${pad2(seconds)}s` : `${totalMinutes}m`
      const hours = Math.floor(totalMinutes / 60)
      const minutes = totalMinutes % 60
      return minutes > 0 ? `${hours}h ${pad2(minutes)}m` : `${hours}h`
    }
    /** 0..1 share → `75.4%`, `0%`, `<0.1%`. */
    function formatPercent(value) {
      const share = finiteNumber(value)
      if (share === null) return '—'
      const percent = share * 100
      if (percent <= 0) return '0%'
      if (percent >= 100) return '100%'
      if (percent < 0.1) return '<0.1%'
      const rounded = Math.round(percent * 10) / 10
      return rounded % 1 === 0 ? `${rounded}%` : `${rounded.toFixed(1)}%`
    }
    /** Human byte size; unit symbols are language-neutral. */
    function formatBytes(value) {
      const bytes = finiteNumber(value)
      if (bytes === null || bytes < 0) return '—'
      if (bytes < 1024) return `${Math.round(bytes)} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
      if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
    }
    /** Local `YYYY-MM-DD HH:mm`; language-neutral and timezone-honest. */
    function formatDateTime(value) {
      const ms = validTime(value)
      if (ms === null) return ''
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return ''
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    }
    /** Local `HH:mm:ss` for compact row metadata. */
    function formatClock(value) {
      const ms = validTime(value)
      if (ms === null) return ''
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return ''
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    }
    /** ISO string for `<time dateTime>`, or undefined when the timestamp is unusable. */
    function isoTime(value) {
      const ms = validTime(value)
      if (ms === null) return undefined
      const date = new Date(ms)
      return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
    }
    function orDash(value) {
      return typeof value === 'string' && value.length > 0 ? value : '—'
    }
    /** Source URL for the Host endpoint, resolved against the page base. */
    function endpointUrl(baseUri) {
      const base = typeof baseUri === 'string' && baseUri.length > 0 ? baseUri : 'http://localhost/'
      try {
        return new URL(ENDPOINT, base).href
      } catch {
        return ENDPOINT
      }
    }
    function isBlank(value) {
      return typeof value !== 'string' || value.trim().length === 0
    }
    /** Stable sr-only announcement; toggling a ZWSP lets repeated text re-announce. */
    function announcementText(previous, next) {
      return previous === next ? `${next}\u200B` : next
    }

    // ------------------------------------------------- finding localization ---
    /**
     * Parameter kinds per finding id from docs/CONTRACT.md. Known params are
     * formatted (duration / percent / bytes / count) before interpolation, and
     * missing ones render as an em dash instead of leaking `{placeholder}`.
     */
    const FINDING_PARAM_TYPES = {
      'tool-dominated': { toolMs: 'duration', turnMs: 'duration', toolShare: 'percent', llmMs: 'duration', llmShare: 'percent', gapMs: 'duration', gapShare: 'percent' },
      'llm-dominated': { llmMs: 'duration', turnMs: 'duration', llmShare: 'percent', steps: 'count', avgLlmMs: 'duration' },
      'slow-tools': { thresholdMs: 'duration', count: 'count', durationMs: 'duration', share: 'percent' },
      'recursive-scans': { count: 'count', durationMs: 'duration', share: 'percent' },
      'whole-log-reads': { count: 'count', durationMs: 'duration', share: 'percent' },
      'git-state': { count: 'count', durationMs: 'duration', share: 'percent' },
      'timeout-background': { count: 'count', foregroundMs: 'duration', backgroundMs: 'duration', extraMs: 'duration' },
      compaction: { count: 'count', durationMs: 'duration', share: 'percent' },
      'inter-step-gaps': { count: 'count', durationMs: 'duration', share: 'percent' },
      'subagent-overlap': { count: 'count', longestMs: 'duration' },
      'large-outputs': { count: 'count', bytes: 'bytes', largestBytes: 'bytes' },
      'tool-errors': { count: 'count' },
      'in-progress': { steps: 'count' },
      empty: {},
      ok: { turnMs: 'duration', steps: 'count', llmShare: 'percent', toolShare: 'percent' },
    }
    /** Parameter kinds per root-cause id (same formatting rules as findings). */
    const CAUSE_PARAM_TYPES = {
      'push-validation': {
        attempts: 'count', background: 'count', quickFailed: 'count', longestStep: 'count',
        jobMs: 'duration', longestMs: 'duration', turnMs: 'duration', share: 'percent',
      },
      'git-push': {
        attempts: 'count', background: 'count', quickFailed: 'count', longestStep: 'count',
        jobMs: 'duration', longestMs: 'duration', turnMs: 'duration', share: 'percent',
      },
      'wait-poll': {
        count: 'count', sleepCount: 'count', jobWaitCount: 'count', agentWaitCount: 'count',
        durationMs: 'duration', turnMs: 'duration', share: 'percent',
      },
      'broad-search': {
        recursiveCount: 'count', recursiveMs: 'duration', wholeCount: 'count', wholeMs: 'duration',
        totalMs: 'duration', turnMs: 'duration', share: 'percent',
      },
      'model-inference': {
        llmMs: 'duration', turnMs: 'duration', share: 'percent', steps: 'count', avgLlmMs: 'duration',
      },
    }
    function formatParamValue(type, value) {
      if (value === null || value === undefined) return '—'
      if (type === 'duration') return formatDuration(value)
      if (type === 'percent') return formatPercent(value)
      if (type === 'bytes') return formatBytes(value)
      if (type === 'count') {
        const n = finiteNumber(value)
        return n === null ? '—' : formatCount(n)
      }
      if (typeof value === 'object') {
        try {
          return JSON.stringify(value)
        } catch {
          return '—'
        }
      }
      return String(value)
    }
    /** Heuristic for params an unknown (newer) finding id may carry. */
    function guessParamType(name) {
      if (name === 'share' || /Share$/.test(name)) return 'percent'
      if (/Ms$/.test(name)) return 'duration'
      if (/[bB]ytes$/.test(name)) return 'bytes'
      if (name === 'count' || name === 'steps' || name === 'turns') return 'count'
      return 'raw'
    }
    /** Build the interpolation map for one finding/cause: formatted values for known params. */
    function formatFindingParams(id, rawParams, schemaMap) {
      const params = rawParams !== null && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {}
      const schemas = schemaMap || FINDING_PARAM_TYPES
      const schema = typeof id === 'string' && hasOwn.call(schemas, id) ? schemas[id] : null
      const out = {}
      if (schema !== null) {
        for (const name of Object.keys(schema)) {
          out[name] = formatParamValue(schema[name], hasOwn.call(params, name) ? params[name] : null)
        }
      }
      for (const name of Object.keys(params)) {
        if (hasOwn.call(out, name)) continue
        out[name] = formatParamValue(guessParamType(name), params[name])
      }
      return out
    }
    /**
     * Localized finding copy. Known ids use the bundled zh/en strings with
     * formatted params; every field falls back to the server's `title`,
     * `detail`, and `recommendation` (params interpolated) when the Client has
     * no copy for that id (or no recommendation, as for `ok`).
     */
    function findingCopy(finding, t) {
      const id = finding && typeof finding.id === 'string' ? finding.id : ''
      const values = formatFindingParams(id, finding ? finding.params : null)
      const serverTitle = finding && typeof finding.title === 'string' ? finding.title : ''
      const serverDetail = finding && typeof finding.detail === 'string' ? finding.detail : ''
      const serverRecommendation = finding && typeof finding.recommendation === 'string' ? finding.recommendation : ''
      const titleKey = id ? `finding.${id}.title` : ''
      const detailKey = id ? `finding.${id}.detail` : ''
      const recommendationKey = id ? `finding.${id}.recommendation` : ''
      const title = (titleKey && localizedOrEmpty(t, titleKey, values)) || interpolateText(serverTitle, values) || id
      const detail = (detailKey && localizedOrEmpty(t, detailKey, values)) || interpolateText(serverDetail, values)
      const recommendation = (recommendationKey && localizedOrEmpty(t, recommendationKey, values)) || interpolateText(serverRecommendation, values)
      return { title, detail, recommendation }
    }
    /**
     * Localized root-cause copy. Causes use the same server fallback and param
     * formatting as findings, but keys are prefixed `cause.<id>.` and no
     * `recommendation` is required (unknown ids fall back to server copy).
     */
    function causeCopy(cause, t) {
      const id = cause && typeof cause.id === 'string' ? cause.id : ''
      const values = formatFindingParams(id, cause ? cause.params : null, CAUSE_PARAM_TYPES)
      const serverTitle = cause && typeof cause.title === 'string' ? cause.title : ''
      const serverDetail = cause && typeof cause.detail === 'string' ? cause.detail : ''
      const serverRecommendation = cause && typeof cause.recommendation === 'string' ? cause.recommendation : ''
      const titleKey = id ? `cause.${id}.title` : ''
      const detailKey = id ? `cause.${id}.detail` : ''
      const recommendationKey = id ? `cause.${id}.recommendation` : ''
      const title = (titleKey && localizedOrEmpty(t, titleKey, values)) || interpolateText(serverTitle, values) || id
      const detail = (detailKey && localizedOrEmpty(t, detailKey, values)) || interpolateText(serverDetail, values)
      const recommendation = (recommendationKey && localizedOrEmpty(t, recommendationKey, values)) || interpolateText(serverRecommendation, values)
      return { title, detail, recommendation }
    }
    /** Most urgent finding first, per the contract's ordering; tolerate odd ordering. */
    function pickVerdict(findings) {
      if (!Array.isArray(findings) || findings.length === 0) return null
      const usable = findings.filter((item) => item !== null && item !== undefined && typeof item === 'object')
      if (usable.length === 0) return null
      const critical = usable.find((item) => item.severity === 'critical')
      const warn = usable.find((item) => item.severity === 'warn')
      return critical || warn || usable[0] || null
    }

    // ------------------------------------------------------------ statuses ---
    function oneOf(value, allowed) {
      return typeof value === 'string' && allowed.indexOf(value) !== -1 ? value : ''
    }
    function turnStatusInfo(value, t) {
      const status = oneOf(value, TURN_STATUSES)
      const key = status ? `status.${status}` : 'status.unknown'
      const label = localizedOrEmpty(t, key) || tr(t, 'status.unknown')
      let tone = 'neutral'
      if (status === 'completed') tone = 'success'
      else if (status === 'error') tone = 'error'
      else if (status === 'aborted' || status === 'blocked' || status === 'max-tokens' || status === 'interrupted') tone = 'warn'
      else if (status === 'in-progress' || status === 'forked') tone = 'info'
      return { status, label, tone }
    }
    function callStatusInfo(value, t) {
      const status = oneOf(value, CALL_STATUSES)
      const key = status ? `status.call.${status}` : 'status.call.unknown'
      const label = localizedOrEmpty(t, key) || tr(t, 'status.call.unknown')
      let tone = 'neutral'
      if (status === 'completed') tone = 'success'
      else if (status === 'error') tone = 'error'
      else if (status === 'timeout-background') tone = 'warn'
      else if (status === 'pending') tone = 'info'
      return { status, label, tone }
    }
    function jobStatusInfo(value, t) {
      const status = oneOf(value, JOB_STATUSES)
      const key = status ? `status.job.${status}` : 'status.unknown'
      const label = localizedOrEmpty(t, key) || tr(t, 'status.unknown')
      const tone = status === 'completed' ? 'success' : status === 'killed' ? 'error' : status === 'running' ? 'info' : 'neutral'
      return { status, label, tone }
    }
    function subagentStatusInfo(value, t) {
      const status = oneOf(value, SUBAGENT_STATUSES)
      const key = status ? `status.subagent.${status}` : 'status.unknown'
      const label = localizedOrEmpty(t, key) || tr(t, 'status.unknown')
      const tone = status === 'settled' ? 'success' : status === 'running' ? 'info' : 'neutral'
      return { status, label, tone }
    }
    /** Localized slow-call category; unknown values fall back to the raw category. */
    function categoryLabel(category, t) {
      if (typeof category === 'string' && hasOwn.call(CATEGORY_KEYS, category)) {
        const key = CATEGORY_KEYS[category]
        const label = localizedOrEmpty(t, key)
        if (label) return label
      }
      if (typeof category === 'string' && category.length > 0) return category
      return tr(t, 'category.other')
    }

    // -------------------------------------------------------------- errors ---
    /** Turn a structured request/analysis error into localized title, hint, detail, candidates. */
    function describeError(error, t) {
      const info = error !== null && typeof error === 'object' ? error : {}
      const type = typeof info.type === 'string' ? info.type : ''
      const code = typeof info.code === 'string' ? info.code : ''
      const serverMessage = typeof info.message === 'string' ? info.message.trim() : ''
      const candidates = Array.isArray(info.candidates) ? info.candidates : []
      if (type === 'unavailable') return { title: tr(t, 'error.unavailable.title'), hint: tr(t, 'error.unavailable.hint'), detail: '', candidates: [] }
      if (type === 'network') return { title: tr(t, 'error.network.title'), hint: tr(t, 'error.network.hint'), detail: '', candidates: [] }
      if (type === 'timeout') return { title: tr(t, 'error.timeout.title'), hint: tr(t, 'error.timeout.hint'), detail: '', candidates: [] }
      if (type === 'badResponse') return { title: tr(t, 'error.badResponse.title'), hint: tr(t, 'error.badResponse.hint'), detail: '', candidates: [] }
      if (type === 'http') {
        const status = finiteNumber(info.status)
        const unauthorized = status === 401 || status === 403
        return {
          title: tr(t, 'error.http.title', { status: status === null ? '?' : status }),
          hint: unauthorized ? tr(t, 'error.http.unauthorized') : tr(t, 'error.retryHint'),
          detail: unauthorized ? '' : serverMessage,
          candidates: [],
        }
      }
      if (type === 'server') {
        const known = {
          BAD_REQUEST: ['error.badRequest.title', 'error.badRequest.hint'],
          AMBIGUOUS_SESSION: ['error.ambiguous.title', 'error.ambiguous.hint'],
          SESSION_NOT_FOUND: ['error.notFound.title', 'error.notFound.hint'],
          SESSION_UNAVAILABLE: ['error.unavailableSession.title', 'error.unavailableSession.hint'],
          TURN_NOT_FOUND: ['error.turnNotFound.title', 'error.turnNotFound.hint'],
          INTERNAL: ['error.internal.title', 'error.retryHint'],
        }
        if (code && hasOwn.call(known, code)) {
          return { title: tr(t, known[code][0]), hint: tr(t, known[code][1]), detail: serverMessage, candidates }
        }
        const pieces = []
        if (code) pieces.push(code)
        if (serverMessage) pieces.push(serverMessage)
        return { title: tr(t, 'error.generic.title'), hint: tr(t, 'error.retryHint'), detail: pieces.join(' · '), candidates }
      }
      if (type === 'input') {
        return { title: serverMessage || tr(t, 'controls.required'), hint: '', detail: '', candidates: [] }
      }
      return { title: tr(t, 'error.generic.title'), hint: tr(t, 'error.retryHint'), detail: serverMessage, candidates: [] }
    }
    /** Accept string or object candidates from the Host; cap the list for a calm error state. */
    function normalizeCandidates(raw) {
      if (!Array.isArray(raw)) return []
      const out = []
      const seen = new Set()
      for (const item of raw) {
        let candidate = null
        if (typeof item === 'string') {
          const id = item.trim()
          if (id) candidate = { id, title: '' }
        } else if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          const rawId = item.id !== undefined ? item.id : item.sessionId !== undefined ? item.sessionId : item.value !== undefined ? item.value : item.session
          const id = typeof rawId === 'string' ? rawId.trim() : ''
          if (id) {
            const title = typeof item.title === 'string' && item.title
              ? item.title
              : typeof item.displayTitle === 'string' && item.displayTitle
                ? item.displayTitle
                : typeof item.label === 'string'
                  ? item.label
                  : ''
            candidate = { id, title }
          }
        }
        if (candidate === null || seen.has(candidate.id)) continue
        seen.add(candidate.id)
        out.push(candidate)
        if (out.length >= 12) break
      }
      return out
    }

    // ------------------------------------------------------------- export ---
    /** Strip path-hostile characters from a session id for a safe download name. */
    function sanitizeFilenamePart(value) {
      return String(value === null || value === undefined ? '' : value)
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[.\s]+/, '')
        .slice(0, 60)
        .trim()
    }
    function reportFilename(report, fallbackId) {
      const sessionId = report && report.session && typeof report.session.id === 'string' && report.session.id
        ? report.session.id
        : fallbackId
      const part = sanitizeFilenamePart(sessionId) || 'session'
      const turn = report && report.primary && finiteNumber(report.primary.turn) !== null ? report.primary.turn : null
      return turn === null ? `session-doctor-${part}.md` : `session-doctor-${part}-turn-${turn}.md`
    }
    /**
     * Copy text with the async Clipboard API, falling back to a temporary
     * textarea inside the dialog (never appended to the document root).
     */
    async function writeClipboard(text, container) {
      const value = typeof text === 'string' ? text : String(text === null || text === undefined ? '' : text)
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(value)
          return true
        }
      } catch {
        /* permission or insecure-context failure: try the selection fallback */
      }
      try {
        if (typeof document === 'undefined') return false
        if (!container || container.nodeType !== 1 || container.isConnected !== true) return false
        const area = document.createElement('textarea')
        area.value = value
        area.setAttribute('readonly', '')
        area.setAttribute('aria-hidden', 'true')
        area.style.position = 'fixed'
        area.style.top = '0'
        area.style.left = '-9999px'
        area.style.opacity = '0'
        area.style.pointerEvents = 'none'
        container.appendChild(area)
        const previousFocus = document.activeElement
        area.focus({ preventScroll: true })
        area.select()
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
        area.remove()
        if (previousFocus && previousFocus.isConnected === true && typeof previousFocus.focus === 'function') {
          try {
            previousFocus.focus({ preventScroll: true })
          } catch {
            /* focus restoration is best effort */
          }
        }
        return ok === true
      } catch {
        return false
      }
    }
    /** Save the Markdown report without touching document.body. */
    function downloadFile(filename, content, mime, container) {
      try {
        if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          return false
        }
        const host = container && container.nodeType === 1 && container.isConnected === true ? container : null
        const blob = new Blob([content], { type: mime })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.rel = 'noopener'
        anchor.style.display = 'none'
        if (host !== null) host.appendChild(anchor)
        anchor.click()
        if (host !== null && anchor.parentNode === host) host.removeChild(anchor)
        setTimeout(() => {
          try {
            URL.revokeObjectURL(url)
          } catch {
            /* revoke is best effort */
          }
        }, 2000)
        return true
      } catch {
        return false
      }
    }

    // --------------------------------------------------------------- icons ---
    /** Original inline stroke icons (24×24, currentColor); no external assets. */
    function iconSvg(size, extraClass, children) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          className: extraClass || undefined,
        },
        ...children,
      )
    }
    function StethoscopeIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('path', { key: 'u', d: 'M6 3.4v5.1a5 5 0 0 0 10 0V3.4' }),
        h('path', { key: 'tube', d: 'M11 13.5v2.3a4.4 4.4 0 0 0 8.8 0v-2.3' }),
        h('circle', { key: 'chest', cx: 19.8, cy: 11.2, r: 2.3 }),
        h('path', { key: 'tips', d: 'M5.2 3.4h1.6M15.2 3.4h1.6' }),
      ])
    }
    function PulseIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('path', { key: 'pulse', d: 'M3 12h4l2.6-7 4.8 14L17 12h4' }),
      ])
    }
    function RefreshIcon(props) {
      const size = props && props.size ? props.size : 16
      const className = [props && props.className, props && props.spin ? 'dshsd-spin' : ''].filter(Boolean).join(' ') || undefined
      return iconSvg(size, className, [
        h('path', { key: 'a', d: 'M20 11a8 8 0 0 0-14.3-4.4L4 8.4' }),
        h('path', { key: 'b', d: 'M4 4.2v4.4h4.4' }),
        h('path', { key: 'c', d: 'M4 13a8 8 0 0 0 14.3 4.4L20 15.6' }),
        h('path', { key: 'd', d: 'M20 19.8v-4.4h-4.4' }),
      ])
    }
    function CloseIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('path', { key: 'x', d: 'M6 6l12 12M18 6L6 18' }),
      ])
    }
    function CopyIcon(props) {
      const size = props && props.size ? props.size : 14
      return iconSvg(size, props && props.className, [
        h('rect', { key: 'r', x: 9, y: 9, width: 11, height: 11, rx: 2.4 }),
        h('path', { key: 'p', d: 'M5 15V5.4A2.4 2.4 0 0 1 7.4 3H17' }),
      ])
    }
    function CheckIcon(props) {
      const size = props && props.size ? props.size : 14
      return iconSvg(size, props && props.className, [
        h('path', { key: 'c', d: 'M5 12.6l4.5 4.5L19 7.2' }),
      ])
    }
    function DownloadIcon(props) {
      const size = props && props.size ? props.size : 14
      return iconSvg(size, props && props.className, [
        h('path', { key: 'a', d: 'M12 3.6v11' }),
        h('path', { key: 'b', d: 'M7.5 10.6 12 15.1l4.5-4.5' }),
        h('path', { key: 'c', d: 'M4.6 19.6h14.8' }),
      ])
    }
    function ChevronIcon(props) {
      const size = props && props.size ? props.size : 14
      return iconSvg(size, props && props.className, [
        h('path', { key: 'c', d: 'M6 9l6 6 6-6' }),
      ])
    }
    function AlertTriangleIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('path', { key: 't', d: 'M12 3.9 21.1 19.5a1.2 1.2 0 0 1-1 1.8H3.9a1.2 1.2 0 0 1-1-1.8L12 3.9Z' }),
        h('path', { key: 'l', d: 'M12 9.4v4.4' }),
        h('path', { key: 'd', d: 'M12 17.1h.01', strokeWidth: 2.4 }),
      ])
    }
    function AlertOctagonIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('path', { key: 'o', d: 'M8.3 3.1h7.4L20.9 8.3v7.4l-5.2 5.2H8.3L3.1 15.7V8.3L8.3 3.1Z' }),
        h('path', { key: 'l', d: 'M12 8v4.7' }),
        h('path', { key: 'd', d: 'M12 16h.01', strokeWidth: 2.4 }),
      ])
    }
    function InfoIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('circle', { key: 'c', cx: 12, cy: 12, r: 9 }),
        h('path', { key: 'l', d: 'M12 11v5.3' }),
        h('path', { key: 'd', d: 'M12 7.5h.01', strokeWidth: 2.4 }),
      ])
    }
    function OkCircleIcon(props) {
      const size = props && props.size ? props.size : 16
      return iconSvg(size, props && props.className, [
        h('circle', { key: 'c', cx: 12, cy: 12, r: 9 }),
        h('path', { key: 'k', d: 'M8 12.2l2.8 2.8L16 9.2' }),
      ])
    }
    function BulbIcon(props) {
      const size = props && props.size ? props.size : 13
      return iconSvg(size, props && props.className, [
        h('path', { key: 'b', d: 'M12 3a6 6 0 0 1 3.7 10.7c-.6.5-1 1.1-1.1 1.8l-.1.7h-5l-.1-.7c-.1-.7-.5-1.3-1.1-1.8A6 6 0 0 1 12 3Z' }),
        h('path', { key: 'a', d: 'M9.4 18.4h5.2' }),
        h('path', { key: 'c', d: 'M10.4 21h3.2' }),
      ])
    }
    /** Severity → icon component. */
    function severityIcon(severity) {
      if (severity === 'critical') return AlertOctagonIcon
      if (severity === 'warn') return AlertTriangleIcon
      if (severity === 'ok') return OkCircleIcon
      return InfoIcon
    }

    // ---------------------------------------------------------- normalizers ---
    // Everything the drawer renders goes through these normalizers first, so a
    // missing or oddly typed field can never crash a render (and stale shapes
    // from an older Host degrade gracefully).
    function asObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }
    function asArray(value) {
      return Array.isArray(value) ? value : []
    }
    function asString(value) {
      return typeof value === 'string' ? value : ''
    }
    function numOr(value, fallback) {
      const n = finiteNumber(value)
      return n === null ? fallback : n
    }
    function nonNeg(value) {
      return Math.max(0, numOr(value, 0))
    }
    function nonNegInt(value) {
      return Math.floor(nonNeg(value))
    }
    function positiveTurn(value) {
      let n = finiteNumber(value)
      // Tolerate numeric strings ("3") from loosely-typed JSON payloads, but
      // never coerce booleans, arrays or other values into a turn number.
      if (n === null && typeof value === 'string' && value.trim().length > 0) {
        const parsed = Number(value.trim())
        if (Number.isFinite(parsed)) n = parsed
      }
      if (n === null || n < 1) return null
      return Math.floor(n)
    }
    function clampShare(value) {
      return clamp01(value)
    }
    function shareOr(source, key, ms, denominator) {
      const given = finiteNumber(source ? source[key] : undefined)
      if (given !== null) return clamp01(given)
      return denominator > 0 ? clamp01(ms / denominator) : 0
    }
    function durationOf(source, startedAt, endedAt) {
      const given = finiteNumber(source.durationMs)
      if (given !== null) return Math.max(0, given)
      return endedAt > startedAt ? endedAt - startedAt : 0
    }
    function normalizeSession(raw) {
      const src = asObject(raw)
      return {
        id: asString(src.id),
        title: asString(src.title),
        cwd: asString(src.cwd),
        createdAt: nonNeg(src.createdAt),
        agentPreset: asString(src.agentPreset),
        origin: asString(src.origin),
        parentSession: asString(src.parentSession),
        eventCount: nonNegInt(src.eventCount),
        firstEventAt: nonNeg(src.firstEventAt),
        lastEventAt: nonNeg(src.lastEventAt),
        live: src.live === true,
      }
    }
    function normalizeTurn(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const turn = positiveTurn(src.turn)
      const startedAt = nonNeg(src.startedAt)
      const endedAt = nonNeg(src.endedAt)
      const durationMs = durationOf(src, startedAt, endedAt)
      const llmMs = nonNeg(src.llmMs)
      const toolMs = nonNeg(src.toolMs)
      const gapMs = nonNeg(src.gapMs)
      const compactionMs = nonNeg(src.compactionMs)
      const otherMs = nonNeg(src.otherMs)
      const sum = llmMs + toolMs + gapMs + compactionMs + otherMs
      const denominator = durationMs > 0 ? durationMs : sum
      const status = oneOf(src.status, TURN_STATUSES)
      const inProgress = src.inProgress === true || status === 'in-progress'
      return {
        turn,
        startedAt,
        endedAt,
        durationMs,
        inProgress,
        status,
        reasonKind: asString(src.reasonKind),
        idleBeforeMs: nonNeg(src.idleBeforeMs),
        steps: nonNegInt(src.steps),
        toolCalls: nonNegInt(src.toolCalls),
        llmMs,
        toolMs,
        gapMs,
        compactionMs,
        otherMs,
        llmShare: shareOr(src, 'llmShare', llmMs, denominator),
        toolShare: shareOr(src, 'toolShare', toolMs, denominator),
        gapShare: shareOr(src, 'gapShare', gapMs, denominator),
        compactionShare: shareOr(src, 'compactionShare', compactionMs, denominator),
        otherShare: shareOr(src, 'otherShare', otherMs, denominator),
        slowCalls: nonNegInt(src.slowCalls),
        slowSteps: nonNegInt(src.slowSteps),
      }
    }
    function normalizeStep(raw, index) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const turn = positiveTurn(src.turn)
      const stepNumber = positiveTurn(src.step)
      const startedAt = nonNeg(src.startedAt)
      const endedAt = nonNeg(src.endedAt)
      const durationMs = durationOf(src, startedAt, endedAt)
      const llmMs = nonNeg(src.llmMs)
      const toolMs = nonNeg(src.toolMs)
      const residualMs = nonNeg(src.residualMs)
      const sum = llmMs + toolMs + residualMs
      const denominator = durationMs > 0 ? durationMs : sum
      const calls = asArray(src.calls)
      return {
        turn,
        step: stepNumber === null ? index + 1 : stepNumber,
        startedAt,
        endedAt,
        durationMs,
        inProgress: src.inProgress === true,
        llmMs,
        toolMs,
        residualMs,
        gapBeforeMs: nonNeg(src.gapBeforeMs),
        gapBeforeKind: asString(src.gapBeforeKind),
        callCount: finiteNumber(src.callCount) !== null ? nonNegInt(src.callCount) : calls.length,
        slowCalls: nonNegInt(src.slowCalls),
        llmShare: denominator > 0 ? clamp01(llmMs / denominator) : 0,
        toolShare: denominator > 0 ? clamp01(toolMs / denominator) : 0,
        otherShare: denominator > 0 ? clamp01(residualMs / denominator) : 0,
      }
    }
    function dominantOfStep(step) {
      if (step.toolMs > 0 && step.toolMs >= step.llmMs && step.toolMs >= step.residualMs) return 'tool'
      if (step.llmMs > 0 && step.llmMs >= step.residualMs) return 'llm'
      return 'other'
    }
    function normalizeTimelineEntry(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const step = positiveTurn(src.step)
      if (step === null) return null
      return {
        step,
        startedAt: nonNeg(src.startedAt),
        endedAt: nonNeg(src.endedAt),
        durationMs: nonNeg(src.durationMs),
        dominant: oneOf(src.dominant, BUCKETS) || 'other',
      }
    }
    function normalizeSlowCall(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const startedAt = nonNeg(src.startedAt)
      const endedAt = nonNeg(src.endedAt)
      const durationMs = durationOf(src, startedAt, endedAt)
      const isError = src.isError === true
      let status = oneOf(src.status, CALL_STATUSES)
      const timedOutToBackground = src.timedOutToBackground === true || status === 'timeout-background'
      if (!status) status = isError ? 'error' : timedOutToBackground ? 'timeout-background' : ''
      return {
        callId: asString(src.callId),
        step: positiveTurn(src.step),
        name: asString(src.name),
        description: asString(src.description),
        argumentsPreview: asString(src.argumentsPreview),
        durationMs,
        startedAt,
        endedAt,
        status,
        isError,
        outputBytes: nonNeg(src.outputBytes),
        timedOutToBackground,
        backgroundJobId: asString(src.backgroundJobId),
        backgroundJobMs: nonNeg(src.backgroundJobMs),
        category: asString(src.category) || 'other',
      }
    }
    function normalizeJob(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const startedAt = nonNeg(src.startedAt)
      const endedAt = nonNeg(src.endedAt)
      return {
        jobId: asString(src.jobId),
        toolCallId: asString(src.toolCallId),
        step: positiveTurn(src.step),
        kind: asString(src.kind),
        label: asString(src.label),
        startedAt,
        endedAt,
        durationMs: durationOf(src, startedAt, endedAt),
        status: oneOf(src.status, JOB_STATUSES),
        movedToBackground: src.movedToBackground === true,
        foregroundWaitMs: nonNeg(src.foregroundWaitMs),
        extraMs: nonNeg(src.extraMs),
        overlapsSteps: nonNegInt(src.overlapsSteps),
      }
    }
    function normalizeSubagent(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const createdAt = nonNeg(src.createdAt)
      const settledAt = nonNeg(src.settledAt)
      const givenDuration = finiteNumber(src.durationMs)
      const durationMs = givenDuration !== null
        ? Math.max(0, givenDuration)
        : settledAt > createdAt
          ? settledAt - createdAt
          : 0
      let status = oneOf(src.status, SUBAGENT_STATUSES)
      if (!status) status = settledAt > 0 ? 'settled' : createdAt > 0 ? 'running' : ''
      return {
        childId: asString(src.childId),
        label: asString(src.label),
        createdAt,
        settledAt,
        durationMs,
        status,
      }
    }
    function normalizeCompaction(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const startedAt = nonNeg(src.startedAt)
      const endedAt = nonNeg(src.endedAt)
      return {
        compactionId: asString(src.compactionId),
        startedAt,
        endedAt,
        durationMs: durationOf(src, startedAt, endedAt),
        summaryChars: nonNegInt(src.summaryChars),
      }
    }
    function normalizeBreakdown(raw, primary) {
      const src = asObject(raw)
      const llmMs = numOr(src.llmMs, primary.llmMs)
      const toolMs = numOr(src.toolMs, primary.toolMs)
      const gapMs = numOr(src.gapMs, primary.gapMs)
      const compactionMs = numOr(src.compactionMs, primary.compactionMs)
      const otherMs = numOr(src.otherMs, primary.otherMs)
      const denominator = primary.durationMs > 0 ? primary.durationMs : llmMs + toolMs + gapMs + compactionMs + otherMs
      return {
        llmMs: Math.max(0, llmMs),
        toolMs: Math.max(0, toolMs),
        gapMs: Math.max(0, gapMs),
        compactionMs: Math.max(0, compactionMs),
        otherMs: Math.max(0, otherMs),
        llmShare: shareOr(src, 'llmShare', llmMs, denominator),
        toolShare: shareOr(src, 'toolShare', toolMs, denominator),
        gapShare: shareOr(src, 'gapShare', gapMs, denominator),
        compactionShare: shareOr(src, 'compactionShare', compactionMs, denominator),
        otherShare: shareOr(src, 'otherShare', otherMs, denominator),
      }
    }
    function normalizePrimary(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const base = normalizeTurn(src)
      if (base === null) return null
      const stepList = asArray(src.stepList).map(normalizeStep).filter(Boolean)
      const timeline = asArray(src.timeline).map(normalizeTimelineEntry).filter(Boolean)
      return finishPrimary(base, src, stepList, timeline)
    }
    function finishPrimary(base, src, stepList, timeline) {
      let strip = timeline
      if (strip.length === 0 && stepList.length > 0) {
        strip = stepList.map((step) => ({
          step: step.step,
          startedAt: step.startedAt,
          endedAt: step.endedAt,
          durationMs: step.durationMs,
          dominant: dominantOfStep(step),
        }))
      }
      const slowCalls = asArray(src.slowCalls).map(normalizeSlowCall).filter(Boolean)
      return {
        turn: base.turn,
        startedAt: base.startedAt,
        endedAt: base.endedAt,
        durationMs: base.durationMs,
        inProgress: base.inProgress,
        status: base.status,
        reasonKind: base.reasonKind,
        idleBeforeMs: base.idleBeforeMs,
        steps: base.steps,
        toolCalls: base.toolCalls,
        llmMs: base.llmMs,
        toolMs: base.toolMs,
        gapMs: base.gapMs,
        compactionMs: base.compactionMs,
        otherMs: base.otherMs,
        llmShare: base.llmShare,
        toolShare: base.toolShare,
        gapShare: base.gapShare,
        compactionShare: base.compactionShare,
        otherShare: base.otherShare,
        slowCalls: base.slowCalls,
        slowSteps: base.slowSteps,
        breakdown: normalizeBreakdown(src.breakdown, base),
        stepList,
        timeline: strip,
        slowCallsList: slowCalls,
        backgroundJobs: asArray(src.backgroundJobs).map(normalizeJob).filter(Boolean),
        subagents: asArray(src.subagents).map(normalizeSubagent).filter(Boolean),
        compactions: asArray(src.compactions).map(normalizeCompaction).filter(Boolean),
      }
    }
    function normalizeToolBreakdown(raw) {
      const items = asArray(raw).map((item) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
        const name = asString(item.name)
        const durationMs = nonNeg(item.durationMs)
        if (!name && durationMs === 0) return null
        return {
          name: name || '—',
          calls: nonNegInt(item.calls),
          durationMs,
          share: finiteNumber(item.share) !== null ? clamp01(item.share) : null,
        }
      }).filter(Boolean)
      items.sort((a, b) => b.durationMs - a.durationMs || b.calls - a.calls)
      const sum = items.reduce((total, item) => total + item.durationMs, 0)
      for (const item of items) {
        if (item.share === null) item.share = sum > 0 ? clamp01(item.durationMs / sum) : 0
      }
      return items
    }
    function normalizeCountTriple(raw, denominator) {
      const src = asObject(raw)
      const durationMs = nonNeg(src.durationMs)
      return {
        count: nonNegInt(src.count),
        durationMs,
        share: finiteNumber(src.share) !== null ? clamp01(src.share) : denominator > 0 ? clamp01(durationMs / denominator) : 0,
      }
    }
    function normalizeSignals(raw, denominator) {
      const src = asObject(raw)
      const slowToolMs = nonNeg(src.slowToolMs)
      const slowStepMs = nonNeg(src.slowStepMs)
      return {
        slowToolCount: nonNegInt(src.slowToolCount),
        slowToolMs,
        slowToolShare: finiteNumber(src.slowToolShare) !== null ? clamp01(src.slowToolShare) : denominator > 0 ? clamp01(slowToolMs / denominator) : 0,
        slowStepCount: nonNegInt(src.slowStepCount),
        slowStepMs,
        shellCalls: nonNegInt(src.shellCalls),
        shellMs: nonNeg(src.shellMs),
        recursiveFsScans: normalizeCountTriple(src.recursiveFsScans, denominator),
        wholeLogReads: normalizeCountTriple(src.wholeLogReads, denominator),
        gitStateCalls: normalizeCountTriple(src.gitStateCalls, denominator),
        timeoutBackgroundCalls: (() => {
          const t = asObject(src.timeoutBackgroundCalls)
          return {
            count: nonNegInt(t.count),
            foregroundMs: nonNeg(t.foregroundMs),
            backgroundMs: nonNeg(t.backgroundMs),
            extraMs: nonNeg(t.extraMs),
          }
        })(),
        backgroundJobCount: nonNegInt(src.backgroundJobCount),
        backgroundJobMs: nonNeg(src.backgroundJobMs),
        backgroundOverlapSteps: nonNegInt(src.backgroundOverlapSteps),
        toolOutputBytes: nonNeg(src.toolOutputBytes),
        largestOutputBytes: nonNeg(src.largestOutputBytes),
        toolErrors: nonNegInt(src.toolErrors),
        compactionCount: nonNegInt(src.compactionCount),
        compactionMs: nonNeg(src.compactionMs),
        subagentCount: nonNegInt(src.subagentCount),
        subagentLongestMs: nonNeg(src.subagentLongestMs),
      }
    }
    function normalizeFinding(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const rawId = asString(src.id).trim()
      const title = asString(src.title)
      const detail = asString(src.detail)
      if (!rawId && !title && !detail) return null
      const severityRaw = asString(src.severity).toLowerCase()
      const severity = SEVERITY_ORDER.indexOf(severityRaw) !== -1 ? severityRaw : 'info'
      const impact = finiteNumber(src.impactMs)
      const share = finiteNumber(src.share)
      return {
        id: rawId || 'unknown',
        severity,
        impactMs: impact !== null && impact > 0 ? impact : null,
        share: share !== null ? clampShare(share) : null,
        params: asObject(src.params),
        title,
        detail,
        recommendation: asString(src.recommendation),
      }
    }
    function normalizeEvidence(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const step = positiveTurn(src.step)
      const durationMs = nonNeg(src.durationMs)
      const description = asString(src.description)
      if (step === null && description === '') return null
      return {
        step,
        description,
        durationMs,
        kind: asString(src.kind) === 'job' ? 'job' : 'call',
      }
    }
    function normalizeCause(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const rawId = asString(src.id).trim()
      const title = asString(src.title)
      const detail = asString(src.detail)
      if (!rawId && !title && !detail) return null
      const severityRaw = asString(src.severity).toLowerCase()
      const severity = SEVERITY_ORDER.indexOf(severityRaw) !== -1 ? severityRaw : 'info'
      const impact = finiteNumber(src.impactMs)
      const share = finiteNumber(src.share)
      return {
        id: rawId || 'unknown',
        severity,
        impactMs: impact !== null && impact > 0 ? impact : null,
        share: share !== null ? clampShare(share) : null,
        params: asObject(src.params),
        evidence: asArray(src.evidence).map(normalizeEvidence).filter(Boolean),
        title,
        detail,
        recommendation: asString(src.recommendation),
      }
    }
    function normalizeSelection(raw) {
      const src = asObject(raw)
      const reason = asString(src.reason)
      return {
        primaryTurn: positiveTurn(src.primaryTurn),
        requestedTurn: positiveTurn(src.requestedTurn),
        reason: ['requested', 'longest', 'latest', 'only', 'none'].indexOf(reason) !== -1 ? reason : '',
      }
    }
    function normalizeThresholds(raw) {
      const src = asObject(raw)
      const slowToolMs = finiteNumber(src.slowToolMs)
      const slowStepMs = finiteNumber(src.slowStepMs)
      const longGapMs = finiteNumber(src.longGapMs)
      return {
        slowToolMs: slowToolMs !== null ? Math.max(0, slowToolMs) : 30000,
        slowStepMs: slowStepMs !== null ? Math.max(0, slowStepMs) : 60000,
        longGapMs: longGapMs !== null ? Math.max(0, longGapMs) : 5000,
      }
    }
    function normalizeTotals(raw) {
      const src = asObject(raw)
      const llmMs = nonNeg(src.llmMs)
      const toolMs = nonNeg(src.toolMs)
      const gapMs = nonNeg(src.gapMs)
      const compactionMs = nonNeg(src.compactionMs)
      const otherMs = nonNeg(src.otherMs)
      const durationMs = nonNeg(src.durationMs)
      const sum = llmMs + toolMs + gapMs + compactionMs + otherMs
      const denominator = durationMs > 0 ? durationMs : sum
      return {
        turns: nonNegInt(src.turns),
        durationMs,
        llmMs,
        toolMs,
        gapMs,
        compactionMs,
        otherMs,
        llmShare: shareOr(src, 'llmShare', llmMs, denominator),
        toolShare: shareOr(src, 'toolShare', toolMs, denominator),
        gapShare: shareOr(src, 'gapShare', gapMs, denominator),
        compactionShare: shareOr(src, 'compactionShare', compactionMs, denominator),
        otherShare: shareOr(src, 'otherShare', otherMs, denominator),
        steps: nonNegInt(src.steps),
        toolCalls: nonNegInt(src.toolCalls),
        backgroundJobs: nonNegInt(src.backgroundJobs),
      }
    }
    /**
     * Validate + normalize one Report document. Returns null when the payload is
     * not a report object at all (the caller turns that into a bad-response
     * error); every field inside is optional and safely defaulted.
     */
    function normalizeReport(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const src = raw
      const turns = asArray(src.turns).map(normalizeTurn).filter((item) => item !== null && item.turn !== null)
      turns.sort((a, b) => a.turn - b.turn)
      const primary = normalizePrimary(src.primary)
      const findings = asArray(src.findings).map(normalizeFinding).filter(Boolean)
      const causes = asArray(src.causes).map(normalizeCause).filter(Boolean)
      const selection = normalizeSelection(src.selection)
      const generatedAt = nonNeg(src.generatedAt)
      const session = normalizeSession(src.session)
      const markdown = asString(src.markdown)
      const toolBreakdown = normalizeToolBreakdown(src.toolBreakdown)
      const signals = normalizeSignals(src.signals, primary !== null ? primary.durationMs : 0)
      return {
        schemaVersion: numOr(src.schemaVersion, 1),
        generatedAt,
        session,
        selection,
        thresholds: normalizeThresholds(src.thresholds),
        totals: normalizeTotals(src.totals),
        turns,
        primary,
        toolBreakdown,
        signals,
        causes,
        findings,
        markdown,
      }
    }

    // ------------------------------------------------------------- requests ---
    /**
     * Interpret one HTTP response. A structured `{ ok: false, code, message,
     * candidates? }` body wins over the HTTP status; a bare 404/405/501 means
     * the Host route is not mounted (backend not enabled); auth and other HTTP
     * failures become `http` errors; anything unparseable is a bad response.
     */
    async function interpretResponse(response) {
      if (response === null || typeof response !== 'object') return { kind: 'error', error: { type: 'badResponse' } }
      const status = typeof response.status === 'number' ? response.status : 0
      let body = null
      try {
        if (typeof response.json === 'function') {
          body = await response.json()
        } else if (typeof response.text === 'function') {
          const text = await response.text()
          try {
            body = text ? JSON.parse(text) : null
          } catch {
            body = null
          }
        }
      } catch {
        body = null
      }
      const isObject = body !== null && typeof body === 'object' && !Array.isArray(body)
      const structuredError = () => ({
        kind: 'error',
        error: {
          type: 'server',
          code: isObject ? asString(body.code) : '',
          message: isObject ? asString(body.message) : '',
          candidates: isObject ? normalizeCandidates(body.candidates) : [],
          status,
        },
      })
      if (isObject && body.ok === false) return structuredError()
      if (status === 404 || status === 405 || status === 501) return { kind: 'error', error: { type: 'unavailable', status } }
      if (status === 401 || status === 403 || status < 200 || status >= 300) {
        return {
          kind: 'error',
          error: { type: 'http', status, message: isObject ? asString(body.message) : '' },
        }
      }
      if (!isObject) return { kind: 'error', error: { type: 'badResponse' } }
      // Only an explicit `ok: false` is a structured server error; a 2xx with a
      // missing/odd `ok` field is a malformed envelope.
      if (body.ok !== true) return { kind: 'error', error: { type: 'badResponse' } }
      const report = normalizeReport(body.report)
      if (report === null) return { kind: 'error', error: { type: 'badResponse' } }
      return { kind: 'ok', report }
    }
    /**
     * POST `/api/session-doctor` and resolve — never reject — with
     * `{ kind: 'ok', report }`, `{ kind: 'error', error }`, or
     * `{ kind: 'aborted' }`. The request is bounded by `timeoutMs` and follows
     * an optional external AbortSignal, so a hung Host cannot pin the drawer in
     * a loading state and closing the drawer aborts the network call.
     */
    function requestReport(params, options) {
      const input = params !== null && typeof params === 'object' ? params : {}
      const opts = options !== null && typeof options === 'object' ? options : {}
      const sessionId = asString(input.sessionId).trim()
      const turn = positiveTurn(input.turn)
      const timeoutMs = finiteNumber(opts.timeoutMs) !== null && opts.timeoutMs > 0 ? opts.timeoutMs : REQUEST_TIMEOUT_MS
      const externalSignal = opts.signal && typeof opts.signal === 'object' ? opts.signal : null
      const baseUri = typeof opts.baseUri === 'string' && opts.baseUri
        ? opts.baseUri
        : typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI
          ? document.baseURI
          : 'http://localhost/'
      const fetchImpl = typeof opts.fetch === 'function'
        ? opts.fetch
        : typeof fetch === 'function'
          ? fetch.bind(typeof window !== 'undefined' ? window : globalThis)
          : null
      if (sessionId.length === 0) {
        return Promise.resolve({ kind: 'error', error: { type: 'server', code: 'BAD_REQUEST', message: '' } })
      }
      if (fetchImpl === null) {
        return Promise.resolve({ kind: 'error', error: { type: 'network' } })
      }
      if (externalSignal !== null && externalSignal.aborted === true) {
        return Promise.resolve({ kind: 'aborted' })
      }
      return new Promise((resolve) => {
        let settled = false
        let timedOut = false
        let abortedByCaller = false
        let controller = null
        let timer = null
        let externalHandler = null
        const finish = (result) => {
          if (settled) return
          settled = true
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
          if (externalSignal !== null && externalHandler !== null) {
            try {
              externalSignal.removeEventListener('abort', externalHandler)
            } catch {
              /* removal is best effort */
            }
            externalHandler = null
          }
          resolve(result)
        }
        try {
          if (typeof AbortController === 'function') controller = new AbortController()
        } catch {
          controller = null
        }
        if (externalSignal !== null && typeof externalSignal.addEventListener === 'function') {
          externalHandler = () => {
            abortedByCaller = true
            try {
              if (controller !== null) controller.abort()
            } catch {
              /* abort is best effort */
            }
            finish({ kind: 'aborted' })
          }
          try {
            externalSignal.addEventListener('abort', externalHandler, { once: true })
          } catch {
            externalHandler = null
          }
        }
        timer = setTimeout(() => {
          timedOut = true
          try {
            if (controller !== null) controller.abort()
          } catch {
            /* abort is best effort */
          }
          finish({ kind: 'error', error: { type: 'timeout' } })
        }, timeoutMs)
        const body = { sessionId }
        if (turn !== null) body.turn = turn
        const init = {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          credentials: 'same-origin',
          cache: 'no-store',
        }
        if (controller !== null) init.signal = controller.signal
        let pending
        try {
          pending = Promise.resolve(fetchImpl(endpointUrl(baseUri), init))
        } catch {
          finish({ kind: 'error', error: { type: 'network' } })
          return
        }
        pending.then(
          (response) => {
            if (settled) return
            Promise.resolve(interpretResponse(response)).then(
              (result) => {
                if (abortedByCaller) {
                  finish({ kind: 'aborted' })
                  return
                }
                finish(result)
              },
              () => {
                finish({ kind: 'error', error: { type: 'badResponse' } })
              },
            )
          },
          () => {
            if (timedOut || abortedByCaller) return
            finish({ kind: 'error', error: { type: 'network' } })
          },
        )
      })
    }

    // ---------------------------------------------------------------- store ---
    /**
     * Module-level bridge between the session-scoped header trigger and the
     * root-scoped overlay. It keeps the open flag, the session the drawer was
     * opened for, a monotonic sequence (so each open mounts a fresh dialog),
     * and the trigger element to refocus on an explicit close.
     */
    function createPanelStore() {
      let state = { open: false, sessionId: '', seq: 0, trigger: null }
      const listeners = new Set()
      const emit = () => {
        for (const listener of Array.from(listeners)) {
          try {
            listener()
          } catch {
            /* one broken listener must not break the rest */
          }
        }
      }
      const set = (patch) => {
        state = Object.assign({}, state, patch)
        emit()
      }
      return {
        get() {
          return state
        },
        subscribe(listener) {
          if (typeof listener !== 'function') return () => {}
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        /** Open (or switch) the drawer for one session; ignores empty ids. */
        open(sessionId, trigger) {
          const id = typeof sessionId === 'string' ? sessionId.trim() : ''
          if (id.length === 0) return false
          set({
            open: true,
            sessionId: id,
            seq: state.seq + 1,
            trigger: trigger !== null && typeof trigger === 'object' ? trigger : null,
          })
          return true
        },
        /** Explicit close: keeps the trigger so the dialog can restore focus. */
        close() {
          if (state.open !== true) return false
          set({ open: false })
          return true
        },
        /**
         * Close only when the drawer still belongs to `sessionId`. Used by the
         * header entry when its session disappears, so switching sessions can
         * never leave another session's report open. Drops the trigger so
         * focus is not stolen across sessions.
         */
        closeFor(sessionId) {
          if (state.open !== true || state.sessionId !== sessionId) return false
          set({ open: false, sessionId: '', trigger: null })
          return true
        },
        /** Drop everything (plugin disposal / HMR). */
        reset() {
          if (state.open !== true && state.sessionId === '' && state.trigger === null) return false
          set({ open: false, sessionId: '', trigger: null })
          return true
        },
        triggerOf() {
          return state.trigger
        },
      }
    }
    const panelStore = createPanelStore()
    function getPanelSnapshot() {
      return panelStore.get()
    }
    /** Subscribe a component to the panel store. */
    function usePanelSnapshot() {
      const [snapshot, setSnapshot] = React.useState(getPanelSnapshot)
      React.useEffect(() => {
        const unsubscribe = panelStore.subscribe(() => setSnapshot(getPanelSnapshot()))
        setSnapshot(getPanelSnapshot())
        return unsubscribe
      }, [])
      return snapshot
    }
    const EMPTY_SESSION_LIST = { byId: {} }
    /** Fallback used when the slot host does not provide `useSessions`. */
    function useNoSessions(selector) {
      return typeof selector === 'function' ? selector(EMPTY_SESSION_LIST) : undefined
    }

    // ------------------------------------------------------------- styling ---
    // All colors are `--dsw-alias-*` theme tokens (plus transparent/currentColor),
    // so the drawer follows light/dark and any theme the Host applies. Shape
    // tokens (radius, elevation, fonts, focus ring) match the host drawer chrome.
    const CSS_TEXT = [
      // header entry (28px round icon matching the other session utilities)
      '.dshsd-trigger{box-sizing:border-box;flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:28px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;cursor:pointer;transition:color .12s ease,background-color .12s ease}',
      '.dshsd-trigger:hover,.dshsd-trigger:focus-visible{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-trigger[aria-expanded="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-active)}',
      '.dshsd-trigger:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dshsd-trigger svg{display:block;flex:none}',
      // overlay + drawer shell
      '.dshsd-layer,.dshsd-layer *{box-sizing:border-box}',
      '.dshsd-layer{--dshsd-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;position:fixed;inset:0;z-index:1000;display:flex;justify-content:flex-end;padding:12px;pointer-events:auto;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,inherit);font-size:13px;line-height:1.5;text-align:left;-webkit-font-smoothing:antialiased}',
      '.dshsd-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);-webkit-backdrop-filter:var(--dsw-mask-blur);backdrop-filter:var(--dsw-mask-blur);animation:dshsd-fade .16s ease both}',
      '.dshsd-dialog{position:relative;z-index:1;display:flex;flex-direction:column;width:min(720px,92vw);height:100%;min-height:0;overflow:hidden;border:0;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);animation:dshsd-slide .18s ease both;outline:none}',
      '.dshsd-dialog:focus{outline:none}',
      '@keyframes dshsd-fade{from{opacity:0}to{opacity:1}}',
      '@keyframes dshsd-slide{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:translateX(0)}}',
      '@keyframes dshsd-rotate{to{transform:rotate(360deg)}}',
      '@keyframes dshsd-indeterminate{0%{left:-40%}100%{left:100%}}',
      '@keyframes dshsd-pulse{0%,100%{opacity:1}50%{opacity:.45}}',
      // header
      '.dshsd-header{flex:none;display:flex;align-items:flex-start;gap:10px;padding:16px 12px 10px 18px}',
      '.dshsd-mark{flex:none;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;margin-top:1px;border-radius:10px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-state-business-primary)}',
      '.dshsd-headings{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}',
      '.dshsd-title{margin:0;padding:0;font-size:16px;line-height:24px;font-weight:600;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}',
      '.dshsd-subtitle{margin:0;padding:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dshsd-icon-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;transition:color .12s ease,background-color .12s ease}',
      '.dshsd-icon-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-icon-btn:active{background:var(--dsw-alias-interactive-bg-active)}',
      '.dshsd-icon-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-icon-btn svg{display:block;flex:none}',
      // session input + analyze
      '.dshsd-controls{flex:none;display:flex;flex-direction:column;gap:5px;padding:0 16px 10px}',
      '.dshsd-controls-row{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dshsd-input{flex:1 1 auto;min-width:0;height:34px;margin:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:20px;outline:none;transition:border-color .12s ease}',
      '.dshsd-input::placeholder{color:var(--dsw-alias-label-tertiary);opacity:1}',
      '.dshsd-input:hover{border-color:var(--dsw-alias-border-l3)}',
      '.dshsd-input:focus{border-color:var(--dsw-alias-state-business-primary);outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-input.is-invalid{border-color:var(--dsw-alias-state-error-primary)}',
      '.dshsd-input-hint{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dshsd-input-error{margin:0;font-size:11.5px;line-height:16px;font-weight:500;color:var(--dsw-alias-state-error-primary)}',
      '.dshsd-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:30px;margin:0;padding:0 10px;border:1px solid transparent;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color .12s ease,background-color .12s ease,border-color .12s ease}',
      '.dshsd-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.dshsd-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-btn:disabled{opacity:.45;cursor:not-allowed}',
      '.dshsd-btn svg{display:block;flex:none}',
      '.dshsd-btn-primary{height:34px;padding:0 14px;border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-weight:600}',
      '.dshsd-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-foreground)}',
      '.dshsd-btn-primary:active:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
      '.dshsd-btn-default{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dshsd-btn-default:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-btn[data-action-state="done"]{color:var(--dsw-alias-state-success-primary)}',
      '.dshsd-progress{position:relative;flex:none;height:2px;overflow:hidden;background:var(--dsw-alias-border-l1)}',
      '.dshsd-progress>span{position:absolute;top:0;bottom:0;left:-40%;width:40%;border-radius:2px;background:var(--dsw-alias-state-business-primary);opacity:0}',
      '.dshsd-progress.is-active>span{opacity:1;animation:dshsd-indeterminate 1.1s ease-in-out infinite}',
      // turn navigation: pills for a few turns, one compact selector for long sessions
      '.dshsd-tabs-row,.dshsd-turns-row{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;min-height:42px;padding:8px 16px 9px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dshsd-tabs{display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}',
      '.dshsd-tab{display:inline-flex;align-items:center;gap:5px;height:26px;margin:0;padding:0 9px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11.5px;line-height:16px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color .12s ease,background-color .12s ease}',
      '.dshsd-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-tab:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-tab.is-active{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-overlay);border-color:var(--dsw-alias-border-l2);font-weight:600}',
      '.dshsd-tab.is-pending{color:var(--dsw-alias-label-secondary)}',
      '.dshsd-tab-spinner{display:inline-block;width:9px;height:9px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l3);border-top-color:var(--dsw-alias-state-business-primary)}',
      '.dshsd-tabs-note{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dshsd-turn-picker{display:flex;align-items:center;gap:2px;min-width:0;flex:0 1 auto;max-width:100%}',
      '.dshsd-turns-caption{flex:none;font-size:11.5px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.dshsd-turn-step{width:26px;height:26px}',
      '.dshsd-turn-prev svg{transform:rotate(90deg)}',
      '.dshsd-turn-next svg{transform:rotate(-90deg)}',
      '.dshsd-turn-step:disabled{opacity:.35;cursor:not-allowed;background:transparent;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-turn-select-wrap{position:relative;display:flex;align-items:center;min-width:0;flex:1 1 220px;max-width:300px}',
      '.dshsd-turn-select{appearance:none;-webkit-appearance:none;width:100%;height:30px;margin:0;padding:0 28px 0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;font-weight:500;text-align:left;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}',
      '.dshsd-turn-select:hover{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-turn-select:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-turn-select-chevron{position:absolute;top:50%;right:9px;transform:translateY(-50%);display:inline-flex;color:var(--dsw-alias-label-tertiary);pointer-events:none}',
      '.dshsd-turns-meta{display:flex;align-items:center;gap:5px;margin:0;min-width:0;flex:1 1 160px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      // scrollable body
      '.dshsd-content{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:12px;padding:14px 16px 18px;scrollbar-color:var(--dsw-alias-scrollbar-bg-l1) transparent;scrollbar-width:thin}',
      // shared section chrome
      '.dshsd-section{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dshsd-section-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;padding:0 2px;min-width:0}',
      '.dshsd-section-titles{flex:1 1 auto;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;min-width:0}',
      '.dshsd-section-title{margin:0;padding:0;font-size:13px;line-height:20px;font-weight:600;letter-spacing:0;color:var(--dsw-alias-label-primary)}',
      '.dshsd-section-hint{font-size:11px;line-height:16px;font-weight:400;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dshsd-section-sub{margin:0;padding:0 2px;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
      '.dshsd-empty-note{margin:0;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dshsd-card{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);min-width:0}',
      // chips + tone plumbing
      '.dshsd-chip,.dshsd-verdict-icon,.dshsd-verdict-label,.dshsd-finding-icon{--dshsd-tone:var(--dsw-alias-label-secondary)}',
      '.dshsd-chip[data-tone="error"],.dshsd-verdict-icon[data-tone="error"],.dshsd-verdict-label[data-tone="error"],.dshsd-finding-icon[data-tone="error"]{--dshsd-tone:var(--dsw-alias-state-error-primary)}',
      '.dshsd-chip[data-tone="warn"],.dshsd-verdict-icon[data-tone="warn"],.dshsd-verdict-label[data-tone="warn"],.dshsd-finding-icon[data-tone="warn"]{--dshsd-tone:var(--dsw-alias-state-warn-label)}',
      '.dshsd-chip[data-tone="success"],.dshsd-verdict-icon[data-tone="success"],.dshsd-verdict-label[data-tone="success"],.dshsd-finding-icon[data-tone="success"]{--dshsd-tone:var(--dsw-alias-state-success-primary)}',
      '.dshsd-chip[data-tone="info"],.dshsd-verdict-icon[data-tone="info"],.dshsd-verdict-label[data-tone="info"],.dshsd-finding-icon[data-tone="info"]{--dshsd-tone:var(--dsw-alias-state-business-primary)}',
      '.dshsd-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:1px 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-overlay);color:var(--dshsd-tone);font-size:11px;line-height:16px;font-weight:500;overflow:hidden}',
      '.dshsd-chip-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-chip-sm{padding:0 6px;font-size:10.5px;line-height:16px}',
      // session card
      '.dshsd-session-card{display:flex;flex-direction:column;gap:9px;padding:12px 14px}',
      '.dshsd-session-top{display:flex;align-items:flex-start;gap:8px;min-width:0}',
      '.dshsd-session-titles{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.dshsd-session-title{font-size:13.5px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-session-id{font-family:var(--dshsd-mono);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-session-chips{display:flex;flex-wrap:wrap;gap:4px;min-width:0}',
      // hero
      '.dshsd-hero{display:flex;flex-direction:column;gap:12px;padding:14px}',
      '.dshsd-hero-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0}',
      '.dshsd-hero-verdict{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}',
      '.dshsd-verdict-row{display:flex;align-items:center;gap:5px;min-width:0}',
      '.dshsd-verdict-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dshsd-tone)}',
      '.dshsd-verdict-label{font-size:11px;line-height:16px;font-weight:600;color:var(--dshsd-tone)}',
      '.dshsd-verdict-title{font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      '.dshsd-hero-duration{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:1px;padding-left:4px}',
      '.dshsd-duration-value{font-size:25px;line-height:29px;font-weight:600;letter-spacing:-.02em;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-duration-label{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.dshsd-comp{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dshsd-comp-bar{display:flex;gap:2px;height:10px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-skeleton)}',
      '.dshsd-comp-seg{display:block;height:100%;min-width:2px;border-radius:2px;transition:flex-grow .2s ease}',
      '.dshsd-comp-legend{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:3px 12px;min-width:0}',
      '.dshsd-legend-item{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.dshsd-swatch{flex:none;width:8px;height:8px;border-radius:2px}',
      '.dshsd-legend-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
      '.dshsd-legend-pct{flex:none;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dshsd-legend-ms{flex:none;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-bg-llm{background:var(--dsw-alias-state-business-primary)}',
      '.dshsd-bg-tool{background:var(--dsw-alias-state-warn-primary)}',
      '.dshsd-bg-gap{background:var(--dsw-alias-state-idle-primary)}',
      '.dshsd-bg-compaction{background:var(--dsw-alias-state-success-primary)}',
      '.dshsd-bg-other{background:var(--dsw-alias-label-tertiary)}',
      '.dshsd-tiles{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;min-width:0}',
      '.dshsd-tile{display:flex;flex-direction:column;gap:1px;min-width:0;padding:7px 9px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-overlay)}',
      '.dshsd-tile-value{font-size:14.5px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-tile-label{font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-tile-sub{font-size:10px;line-height:14px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-notice{display:flex;align-items:flex-start;gap:7px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:17px}',
      '.dshsd-notice-icon{flex:none;display:inline-flex;margin-top:2px;color:var(--dsw-alias-state-business-primary)}',
      '.dshsd-notice-text{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}',
      '.dshsd-hero-meta{display:flex;align-items:center;flex-wrap:wrap;gap:5px 8px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.dshsd-meta-item{overflow-wrap:anywhere}',
      '.dshsd-empty-hero{display:flex;flex-direction:column;align-items:center;gap:7px;padding:30px 20px;text-align:center}',
      // findings
      '.dshsd-findings,.dshsd-causes{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dshsd-cause-evidence{display:flex;flex-direction:column;gap:4px;min-width:0;padding:7px 9px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-overlay)}',
      '.dshsd-cause-evidence-label{font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-cause-evidence-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none;min-width:0}',
      '.dshsd-cause-evidence-item{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 6px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-cause-step{flex:none;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-cause-job{flex:none;padding:0 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;font-size:10px;line-height:15px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.dshsd-cause-desc{flex:1 1 160px;min-width:0;overflow-wrap:anywhere}',
      '.dshsd-cause-duration{flex:none;margin-left:auto;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-finding{display:flex;align-items:flex-start;gap:9px;min-width:0;padding:10px 12px 11px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}',
      '.dshsd-finding[data-severity="critical"]{border-left-color:var(--dsw-alias-state-error-primary)}',
      '.dshsd-finding[data-severity="warn"]{border-left-color:var(--dsw-alias-state-warn-primary)}',
      '.dshsd-finding[data-severity="info"]{border-left-color:var(--dsw-alias-state-business-primary)}',
      '.dshsd-finding[data-severity="ok"]{border-left-color:var(--dsw-alias-state-success-primary)}',
      '.dshsd-finding-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;margin-top:1px;color:var(--dshsd-tone)}',
      '.dshsd-finding-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:5px}',
      '.dshsd-finding-top{display:flex;align-items:flex-start;flex-wrap:wrap;gap:4px 8px;min-width:0}',
      '.dshsd-finding-title{flex:1 1 auto;min-width:0;margin:0;padding:0;font-size:13px;line-height:19px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      '.dshsd-finding-tags{flex:none;display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px}',
      '.dshsd-finding-detail{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dshsd-finding-rec{display:flex;align-items:flex-start;gap:6px;min-width:0;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-overlay)}',
      '.dshsd-finding-rec-icon{flex:none;display:inline-flex;margin-top:2px;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-finding-rec-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.dshsd-finding-rec-label{font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-finding-rec-text{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      // slow calls table
      '.dshsd-table-wrap{overflow-x:auto;overscroll-behavior-x:contain;scrollbar-color:var(--dsw-alias-scrollbar-bg-l1) transparent;scrollbar-width:thin}',
      '.dshsd-table{width:100%;min-width:620px;border-collapse:collapse;font-size:11.5px;line-height:17px}',
      '.dshsd-table th{padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);text-align:left;font-size:10.5px;line-height:15px;font-weight:600;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.dshsd-table td{padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);vertical-align:top;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dshsd-table tbody tr:last-child td{border-bottom:0}',
      '.dshsd-table tbody tr:hover td{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-table th:first-child,.dshsd-table td:first-child{padding-left:12px}',
      '.dshsd-table th:last-child,.dshsd-table td:last-child{padding-right:12px}',
      '.dshsd-table .dshsd-num{text-align:right}',
      '.dshsd-num{font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-cell-duration{font-weight:600;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}',
      '.dshsd-cell-call{min-width:200px}',
      '.dshsd-call-main{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 6px;min-width:0}',
      '.dshsd-call-name{font-family:var(--dshsd-mono);font-size:11px;line-height:17px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}',
      '.dshsd-call-desc{flex:1 1 120px;min-width:0;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-call-args{display:block;max-width:100%;margin-top:3px;padding:3px 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-markdown-code-block);color:var(--dsw-alias-label-secondary);font-family:var(--dshsd-mono);font-size:10.5px;line-height:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-cell-sub{margin-top:2px;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      // tool breakdown
      '.dshsd-tools{display:flex;flex-direction:column;gap:9px;padding:12px 14px}',
      '.dshsd-tool-row{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dshsd-tool-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 8px;min-width:0}',
      '.dshsd-tool-name{flex:1 1 auto;min-width:0;font-family:var(--dshsd-mono);font-size:11.5px;line-height:17px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-tool-meta{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-tool-track{height:6px;border-radius:999px;background:var(--dsw-alias-bg-skeleton);overflow:hidden}',
      '.dshsd-tool-bar{display:block;height:100%;min-width:2px;border-radius:999px;background:var(--dsw-alias-state-warn-primary)}',
      // step timeline
      '.dshsd-steps-strip{display:flex;gap:1px;height:16px;min-width:0;border-radius:var(--dsw-radius-xs);overflow:hidden;background:var(--dsw-alias-bg-skeleton)}',
      '.dshsd-strip-seg{display:block;height:100%;min-width:1px;flex-basis:0}',
      '.dshsd-steps-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;min-width:0}',
      '.dshsd-check{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}',
      '.dshsd-check input{width:14px;height:14px;margin:0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}',
      '.dshsd-check input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dshsd-steps-list{display:flex;flex-direction:column;max-height:336px;overflow-y:auto;overscroll-behavior:contain;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);scrollbar-color:var(--dsw-alias-scrollbar-bg-l1) transparent;scrollbar-width:thin}',
      '.dshsd-step-row{display:grid;grid-template-columns:46px minmax(0,1fr) auto;align-items:center;gap:4px 10px;min-width:0;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dshsd-step-row:last-child{border-bottom:0}',
      '.dshsd-step-cols{position:sticky;top:0;z-index:1;padding-top:6px;padding-bottom:6px;background:var(--dsw-alias-bg-layer-1);font-size:10.5px;line-height:15px;font-weight:600;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-step-index{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-width:0}',
      '.dshsd-step-num{font-family:var(--dshsd-mono);font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.dshsd-slow-flag{display:inline-flex;align-items:center;height:15px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-label);font-size:9.5px;line-height:15px;font-weight:700;letter-spacing:.02em;white-space:nowrap}',
      '.dshsd-step-main{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dshsd-step-bar{display:flex;gap:2px;height:5px;min-width:0;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-skeleton)}',
      '.dshsd-step-seg{display:block;height:100%;min-width:2px;flex-basis:0;border-radius:2px}',
      '.dshsd-step-mix{display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;min-width:0;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.dshsd-step-mix-text{white-space:nowrap}',
      '.dshsd-step-tags{display:inline-flex;align-items:center;flex-wrap:wrap;gap:3px;min-width:0}',
      '.dshsd-step-tag{font-size:10px;line-height:15px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.dshsd-step-duration{font-size:11.5px;line-height:17px;font-weight:600;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}',
      '.dshsd-step-row.is-slow .dshsd-step-duration{color:var(--dsw-alias-state-warn-label)}',
      '.dshsd-step-row.is-open .dshsd-step-num{color:var(--dsw-alias-state-business-primary)}',
      // collapsible secondary sections
      '.dshsd-details{min-width:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}',
      '.dshsd-summary{display:flex;align-items:center;gap:7px;padding:10px 12px;list-style:none;cursor:pointer;user-select:none;color:var(--dsw-alias-label-primary)}',
      '.dshsd-summary::-webkit-details-marker{display:none}',
      '.dshsd-summary:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshsd-summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px;border-radius:var(--dsw-radius-lg)}',
      '.dshsd-summary-chevron{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary);transform:rotate(-90deg);transition:transform .15s ease}',
      '.dshsd-details[open] .dshsd-summary-chevron{transform:rotate(0deg)}',
      '.dshsd-summary-title{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-summary-count{flex:none;display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);font-size:10.5px;line-height:18px;font-weight:600;font-variant-numeric:tabular-nums}',
      '.dshsd-details-body{padding:0 12px 10px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dshsd-details-hint{margin:8px 0 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dshsd-row{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dshsd-row:last-child{border-bottom:0;padding-bottom:2px}',
      '.dshsd-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.dshsd-row-titleline{display:flex;align-items:center;flex-wrap:wrap;gap:3px 6px;min-width:0}',
      '.dshsd-row-title{flex:1 1 auto;min-width:0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-row-duration{flex:none;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dshsd-row-sub{display:flex;flex-wrap:wrap;gap:2px 8px;min-width:0;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
      '.dshsd-row-sub .dshsd-mono{font-family:var(--dshsd-mono);font-size:10.5px;line-height:15px;overflow-wrap:anywhere;word-break:break-all}',
      // stats
      '.dshsd-stats-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;min-width:0}',
      '.dshsd-stat{display:flex;flex-direction:column;gap:1px;min-width:0;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}',
      '.dshsd-stat-value{font-size:15px;line-height:21px;font-weight:600;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-stat-label{font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshsd-stat-sub{font-size:10px;line-height:14px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // loading / empty / error states
      '.dshsd-state{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:40px 20px 48px;text-align:center}',
      '.dshsd-state-icon{display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-state-title{font-size:13.5px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      '.dshsd-state-hint{margin:0;max-width:360px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dshsd-spinner{width:22px;height:22px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-state-business-primary);animation:dshsd-rotate .85s linear infinite}',
      '.dshsd-spin{animation:dshsd-rotate .9s linear infinite}',
      '.dshsd-skeleton{display:flex;flex-direction:column;gap:7px;width:min(320px,100%);margin-top:8px}',
      '.dshsd-skeleton>span{display:block;height:10px;border-radius:6px;background:var(--dsw-alias-bg-skeleton);animation:dshsd-pulse 1.4s ease-in-out infinite}',
      '.dshsd-skeleton>span:nth-child(2){width:86%}',
      '.dshsd-skeleton>span:nth-child(3){width:64%}',
      '.dshsd-error{display:flex;flex-direction:column;gap:10px;min-width:0;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}',
      '.dshsd-error.is-full{align-items:center;padding:30px 20px 34px;text-align:center}',
      '.dshsd-error-head{display:flex;align-items:flex-start;gap:8px;min-width:0;width:100%}',
      '.dshsd-error.is-full .dshsd-error-head{flex-direction:column;align-items:center;gap:8px}',
      '.dshsd-error-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-state-error-primary)}',
      '.dshsd-error-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:4px}',
      '.dshsd-error.is-full .dshsd-error-body{align-items:center}',
      '.dshsd-error-title{font-size:13px;line-height:19px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      '.dshsd-error.is-full .dshsd-error-title{font-size:13.5px;line-height:20px}',
      '.dshsd-error-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.dshsd-error-detail{margin:0;font-family:var(--dshsd-mono);font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;word-break:break-word}',
      '.dshsd-error-actions{display:flex;flex-wrap:wrap;gap:6px}',
      '.dshsd-error.is-full .dshsd-error-actions{justify-content:center;margin-top:2px}',
      '.dshsd-candidates{display:flex;flex-direction:column;gap:5px;width:100%;min-width:0}',
      '.dshsd-candidates-label{font-size:10.5px;line-height:15px;font-weight:600;color:var(--dsw-alias-label-tertiary);text-align:left}',
      '.dshsd-candidates-list{display:flex;flex-wrap:wrap;gap:5px;min-width:0}',
      '.dshsd-candidate{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;height:28px;margin:0;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer;transition:background-color .12s ease,color .12s ease}',
      '.dshsd-candidate:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dshsd-candidate:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.dshsd-candidate-id{font-family:var(--dshsd-mono);font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}',
      '.dshsd-candidate-title{color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}',
      // footer
      '.dshsd-footer{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;min-height:44px;padding:8px 16px calc(8px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}',
      '.dshsd-footer-info{flex:1 1 160px;min-width:0;display:flex;flex-direction:column;gap:1px;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary)}',
      '.dshsd-footer-hint{overflow-wrap:anywhere}',
      '.dshsd-footer-meta{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
      '.dshsd-footer-error{color:var(--dsw-alias-state-error-primary)}',
      '.dshsd-footer-actions{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-left:auto}',
      // utilities
      '.dshsd-sr-only{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}',
      '.dshsd-mono{font-family:var(--dshsd-mono)}',
      '.dshsd-nowrap{white-space:nowrap}',
      // responsive: 92vw drawers pay attention to narrow widths; tiles reflow
      '@media (max-width:760px){',
      '.dshsd-tiles{grid-template-columns:repeat(3,minmax(0,1fr))}',
      '.dshsd-stats-grid{grid-template-columns:repeat(3,minmax(0,1fr))}',
      '}',
      '@media (max-width:640px){',
      '.dshsd-layer{padding:0}',
      '.dshsd-dialog{width:100%;max-width:92vw;border-radius:var(--dsw-radius-panel) 0 0 var(--dsw-radius-panel)}',
      '.dshsd-header{padding:calc(14px + env(safe-area-inset-top,0px)) 10px 8px 14px}',
      '.dshsd-controls{padding:0 12px 8px}',
      '.dshsd-tabs-row,.dshsd-turns-row{padding:7px 12px 8px}',
      '.dshsd-content{padding:12px 12px 16px;gap:10px}',
      '.dshsd-footer{padding:8px 12px calc(8px + env(safe-area-inset-bottom,0px))}',
      '.dshsd-hero-top{gap:8px}',
      '.dshsd-duration-value{font-size:23px;line-height:27px}',
      '.dshsd-stats-grid{grid-template-columns:repeat(2,minmax(0,1fr))}',
      '.dshsd-comp-legend{grid-template-columns:repeat(auto-fit,minmax(112px,1fr));gap:3px 8px}',
      '.dshsd-step-row{grid-template-columns:40px minmax(0,1fr) auto;padding:7px 10px}',
      '}',
      '@media (max-width:400px){',
      '.dshsd-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}',
      '}',
      '@media (prefers-reduced-motion:reduce){',
      '.dshsd-mask,.dshsd-dialog,.dshsd-progress>span,.dshsd-spinner,.dshsd-spin,.dshsd-skeleton>span{animation:none}',
      '.dshsd-tab,.dshsd-btn,.dshsd-icon-btn,.dshsd-trigger,.dshsd-summary-chevron,.dshsd-comp-seg{transition:none}',
      '}',
    ].join('')

    // ------------------------------------------------------------ components ---
    /** Small pill used for statuses, severities and metadata. */
    function Chip(props) {
      const className = ['dshsd-chip', props.small ? 'dshsd-chip-sm' : '', props.className || ''].filter(Boolean).join(' ')
      return h(
        'span',
        { className, 'data-tone': props.tone || undefined, title: props.title || undefined },
        h('span', { className: 'dshsd-chip-text' }, props.children),
      )
    }
    function severityTone(severity) {
      if (severity === 'critical') return 'error'
      if (severity === 'warn') return 'warn'
      if (severity === 'ok') return 'success'
      return 'info'
    }
    function severityLabel(severity, t) {
      const known = SEVERITY_ORDER.indexOf(severity) !== -1 ? severity : 'info'
      return localizedOrEmpty(t, `severity.${known}`) || tr(t, 'severity.info')
    }
    /** Section heading: title + optional right-aligned count/hint. */
    function SectionHeading(props) {
      return h(
        'div',
        { className: 'dshsd-section-head' },
        h(
          'div',
          { className: 'dshsd-section-titles' },
          h('h3', { className: 'dshsd-section-title' }, props.title),
          props.hint ? h('span', { className: 'dshsd-section-hint' }, props.hint) : null,
        ),
        props.action || null,
      )
    }

    // ---------------------------------------------------------- session card ---
    function SessionCard(props) {
      const session = props.session
      const t = props.t
      const knownTitle = props.sessionListTitle || ''
      const title = (session.title || knownTitle || '').trim() || tr(t, 'session.untitled')
      const id = session.id || ''
      const chips = []
      if (props.currentSessionId && id && props.currentSessionId !== id) {
        chips.push({ key: 'other', text: tr(t, 'session.other'), tone: 'warn' })
      }
      if (session.live) chips.push({ key: 'live', text: tr(t, 'session.live'), tone: 'success' })
      const created = formatDateTime(session.createdAt)
      if (created) chips.push({ key: 'created', text: tr(t, 'session.createdAt', { time: created }), title: isoTime(session.createdAt) })
      const last = formatDateTime(session.lastEventAt)
      if (last) chips.push({ key: 'last', text: tr(t, 'session.lastEvent', { time: last }), title: isoTime(session.lastEventAt) })
      if (session.eventCount > 0) chips.push({ key: 'events', text: tr(t, 'session.events', { count: formatCount(session.eventCount) }) })
      if (session.agentPreset) chips.push({ key: 'preset', text: tr(t, 'session.preset', { name: session.agentPreset }) })
      if (session.origin) {
        const origin = session.origin === 'subagent' ? tr(t, 'session.origin.subagent') : session.origin
        chips.push({ key: 'origin', text: tr(t, 'session.origin', { name: origin }) })
      }
      if (session.parentSession) {
        chips.push({ key: 'parent', text: tr(t, 'session.parent', { id: session.parentSession }), title: session.parentSession })
      }
      if (session.cwd) chips.push({ key: 'cwd', text: tr(t, 'session.cwd', { path: session.cwd }), title: session.cwd })
      return h(
        'section',
        { className: 'dshsd-card dshsd-session-card', 'aria-label': tr(t, 'session.section'), 'data-session-doctor-session': id || undefined },
        h(
          'div',
          { className: 'dshsd-session-top' },
          h(
            'div',
            { className: 'dshsd-session-titles' },
            h('div', { className: 'dshsd-session-title', title }, title),
            id ? h('div', { className: 'dshsd-session-id', title: id }, id) : null,
          ),
        ),
        chips.length > 0
          ? h(
              'div',
              { className: 'dshsd-session-chips' },
              chips.map((chip) => h(Chip, { key: chip.key, tone: chip.tone, title: chip.title }, chip.text)),
            )
          : null,
      )
    }

    // ------------------------------------------------------------ composition ---
    function CompositionBar(props) {
      const breakdown = props.breakdown
      const t = props.t
      const buckets = [
        { key: 'llm', label: tr(t, 'comp.llm'), ms: breakdown.llmMs, share: breakdown.llmShare },
        { key: 'tool', label: tr(t, 'comp.tool'), ms: breakdown.toolMs, share: breakdown.toolShare },
        { key: 'gap', label: tr(t, 'comp.gap'), ms: breakdown.gapMs, share: breakdown.gapShare },
        { key: 'compaction', label: tr(t, 'comp.compaction'), ms: breakdown.compactionMs, share: breakdown.compactionShare },
        { key: 'other', label: tr(t, 'comp.other'), ms: breakdown.otherMs, share: breakdown.otherShare },
      ]
      const aria = tr(t, 'composition.aria', {
        llm: formatPercent(breakdown.llmShare),
        tool: formatPercent(breakdown.toolShare),
        gap: formatPercent(breakdown.gapShare),
        compaction: formatPercent(breakdown.compactionShare),
        other: formatPercent(breakdown.otherShare),
      })
      return h(
        'div',
        { className: 'dshsd-comp' },
        h(
          'div',
          { className: 'dshsd-comp-bar', role: 'img', 'aria-label': aria },
          buckets
            .filter((bucket) => bucket.share > 0)
            .map((bucket) =>
              h('span', {
                key: bucket.key,
                className: `dshsd-comp-seg dshsd-bg-${bucket.key}`,
                style: { flexGrow: bucket.share, flexBasis: 0 },
                title: `${bucket.label} · ${formatPercent(bucket.share)} · ${formatDuration(bucket.ms)}`,
              }),
            ),
        ),
        h(
          'div',
          { className: 'dshsd-comp-legend' },
          buckets.map((bucket) =>
            h(
              'div',
              {
                key: bucket.key,
                className: 'dshsd-legend-item',
                title: `${bucket.label} · ${formatDuration(bucket.ms)} · ${formatPercent(bucket.share)}`,
              },
              h('span', { className: `dshsd-swatch dshsd-bg-${bucket.key}`, 'aria-hidden': 'true' }),
              h('span', { className: 'dshsd-legend-name' }, bucket.label),
              h('span', { className: 'dshsd-legend-pct' }, formatPercent(bucket.share)),
              h('span', { className: 'dshsd-legend-ms' }, formatDuration(bucket.ms)),
            ),
          ),
        ),
      )
    }

    // ------------------------------------------------------------------ hero ---
    function HeroCard(props) {
      const report = props.report
      const primary = report.primary
      const t = props.t
      if (primary === null) {
        return h(
          'section',
          { className: 'dshsd-card dshsd-empty-hero', 'data-session-doctor-empty': 'true' },
          h('span', { className: 'dshsd-state-icon', 'aria-hidden': 'true' }, h(StethoscopeIcon, { size: 26 })),
          h('div', { className: 'dshsd-state-title' }, tr(t, 'hero.empty.title')),
          h('p', { className: 'dshsd-state-hint' }, tr(t, 'hero.empty.hint')),
        )
      }
      const verdict = pickVerdict(report.findings)
      const verdictInfo = verdict !== null ? findingCopy(verdict, t) : null
      const verdictTone = verdict !== null ? severityTone(verdict.severity) : 'info'
      const VerdictIcon = verdict !== null ? severityIcon(verdict.severity) : InfoIcon
      const threshold = report.thresholds
      const signals = report.signals
      const slowToolSub = signals.slowToolCount > 0
        ? `${tr(t, 'hero.threshold', { duration: formatDuration(threshold.slowToolMs) })} · ${formatDuration(signals.slowToolMs)}`
        : ''
      const slowStepSub = signals.slowStepCount > 0
        ? `${tr(t, 'hero.threshold', { duration: formatDuration(threshold.slowStepMs) })} · ${formatDuration(signals.slowStepMs)}`
        : ''
      const tiles = [
        { key: 'steps', label: tr(t, 'hero.steps'), value: formatCount(primary.steps) },
        { key: 'calls', label: tr(t, 'hero.toolCalls'), value: formatCount(primary.toolCalls) },
        { key: 'slow-calls', label: tr(t, 'hero.slowCalls'), value: formatCount(signals.slowToolCount), sub: slowToolSub },
        { key: 'slow-steps', label: tr(t, 'hero.slowSteps'), value: formatCount(signals.slowStepCount), sub: slowStepSub },
        {
          key: 'jobs',
          label: tr(t, 'hero.backgroundJobs'),
          value: formatCount(signals.backgroundJobCount),
          sub: signals.backgroundJobCount > 0 ? tr(t, 'hero.bgTotal', { duration: formatDuration(signals.backgroundJobMs) }) : '',
        },
        {
          key: 'subagents',
          label: tr(t, 'hero.subagents'),
          value: formatCount(signals.subagentCount),
          sub: signals.subagentCount > 0 ? tr(t, 'hero.subagentLongest', { duration: formatDuration(signals.subagentLongestMs) }) : '',
        },
      ]
      const status = turnStatusInfo(primary.status, t)
      const startClock = formatClock(primary.startedAt)
      const endClock = formatClock(primary.endedAt || report.generatedAt)
      const windowText = startClock && endClock ? tr(t, 'hero.window', { start: startClock, end: endClock }) : ''
      const windowTitle = startClock && endClock
        ? `${formatDateTime(primary.startedAt)} → ${formatDateTime(primary.endedAt || report.generatedAt)}`
        : ''
      return h(
        'section',
        { className: 'dshsd-card dshsd-hero', 'data-session-doctor-hero': 'true' },
        h(
          'div',
          { className: 'dshsd-hero-top' },
          h(
            'div',
            { className: 'dshsd-hero-verdict' },
            verdictInfo !== null
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { className: 'dshsd-verdict-row' },
                    h('span', { className: 'dshsd-verdict-icon', 'data-tone': verdictTone, 'aria-hidden': 'true' }, h(VerdictIcon, { size: 16 })),
                    h('span', { className: 'dshsd-verdict-label', 'data-tone': verdictTone }, severityLabel(verdict.severity, t)),
                  ),
                  h('div', { className: 'dshsd-verdict-title', title: verdictInfo.title }, verdictInfo.title),
                )
              : h('div', { className: 'dshsd-verdict-title' }, tr(t, 'verdict.none')),
          ),
          h(
            'div',
            { className: 'dshsd-hero-duration' },
            h('div', { className: 'dshsd-duration-value' }, formatDuration(primary.durationMs)),
            h('div', { className: 'dshsd-duration-label' }, tr(t, 'hero.duration')),
          ),
        ),
        h(CompositionBar, { breakdown: primary.breakdown, t }),
        primary.inProgress
          ? h(
              'div',
              { className: 'dshsd-notice', 'data-session-doctor-in-progress': 'true' },
              h('span', { className: 'dshsd-notice-icon', 'aria-hidden': 'true' }, h(InfoIcon, { size: 14 })),
              h('span', { className: 'dshsd-notice-text' }, tr(t, 'hero.inProgress')),
            )
          : null,
        h(
          'div',
          { className: 'dshsd-tiles' },
          tiles.map((tile) =>
            h(
              'div',
              { key: tile.key, className: 'dshsd-tile' },
              h('span', { className: 'dshsd-tile-value' }, tile.value),
              h('span', { className: 'dshsd-tile-label' }, tile.label),
              tile.sub ? h('span', { className: 'dshsd-tile-sub' }, tile.sub) : null,
            ),
          ),
        ),
        h(
          'div',
          { className: 'dshsd-hero-meta' },
          status.status ? h(Chip, { tone: status.tone, small: true }, status.label) : null,
          windowText ? h('span', { className: 'dshsd-meta-item', title: windowTitle || undefined }, windowText) : null,
          primary.idleBeforeMs > 0
            ? h('span', { className: 'dshsd-meta-item', title: tr(t, 'hero.idleHint') }, tr(t, 'hero.idleBefore', { duration: formatDuration(primary.idleBeforeMs) }))
            : null,
        ),
      )
    }

    // ---------------------------------------------------------------- causes ---
    function CausesSection(props) {
      const causes = Array.isArray(props.causes) ? props.causes : []
      const t = props.t
      if (causes.length === 0) return null
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'causes.title'), 'data-session-doctor-causes': 'true' },
        h(SectionHeading, { title: tr(t, 'causes.title'), hint: tr(t, 'causes.hint') }),
        h(
          'div',
          { className: 'dshsd-causes' },
          causes.map((cause, index) => {
            const copy = causeCopy(cause, t)
            const Glyph = severityIcon(cause.severity)
            const tone = severityTone(cause.severity)
            const evidence = Array.isArray(cause.evidence) ? cause.evidence : []
            const tags = []
            if (cause.impactMs !== null && cause.impactMs > 0) {
              tags.push(
                h(Chip, { key: 'impact', small: true, title: tr(t, 'findings.impactTitle') }, tr(t, 'findings.impact', { duration: formatDuration(cause.impactMs) })),
              )
            }
            if (cause.share !== null) {
              tags.push(h(Chip, { key: 'share', small: true, title: tr(t, 'findings.shareTitle') }, formatPercent(cause.share)))
            }
            return h(
              'article',
              {
                key: `${cause.id}:${index}`,
                className: 'dshsd-finding',
                'data-severity': cause.severity,
                'data-cause-id': cause.id,
              },
              h('span', { className: 'dshsd-finding-icon', 'data-tone': tone, 'aria-hidden': 'true' }, h(Glyph, { size: 16 })),
              h(
                'div',
                { className: 'dshsd-finding-body' },
                h(
                  'div',
                  { className: 'dshsd-finding-top' },
                  h('h4', { className: 'dshsd-finding-title' }, copy.title),
                  h(
                    'div',
                    { className: 'dshsd-finding-tags' },
                    h(Chip, { tone, small: true, className: 'dshsd-chip-sev' }, severityLabel(cause.severity, t)),
                    tags,
                  ),
                ),
                copy.detail ? h('p', { className: 'dshsd-finding-detail' }, copy.detail) : null,
                evidence.length > 0
                  ? h(
                      'div',
                      { className: 'dshsd-cause-evidence' },
                      h('span', { className: 'dshsd-cause-evidence-label' }, tr(t, 'causes.evidence')),
                      h(
                        'ul',
                        { className: 'dshsd-cause-evidence-list' },
                        evidence.map((item, i) => h(
                          'li',
                          { key: `${item.step}:${i}`, className: 'dshsd-cause-evidence-item' },
                          h('span', { className: 'dshsd-cause-step' }, tr(t, 'causes.evidenceStep', { n: item.step === null ? '—' : String(item.step) })),
                          item.kind === 'job' ? h('span', { className: 'dshsd-cause-job' }, tr(t, 'causes.evidenceJob')) : null,
                          h('span', { className: 'dshsd-cause-desc' }, item.description || '—'),
                          h('span', { className: 'dshsd-cause-duration' }, formatDuration(item.durationMs)),
                        )),
                      ),
                    )
                  : null,
                copy.recommendation
                  ? h(
                      'div',
                      { className: 'dshsd-finding-rec' },
                      h('span', { className: 'dshsd-finding-rec-icon', 'aria-hidden': 'true' }, h(BulbIcon, { size: 13 })),
                      h(
                        'div',
                        { className: 'dshsd-finding-rec-body' },
                        h('span', { className: 'dshsd-finding-rec-label' }, tr(t, 'findings.recommendation')),
                        h('span', { className: 'dshsd-finding-rec-text' }, copy.recommendation),
                      ),
                    )
                  : null,
              ),
            )
          }),
        ),
      )
    }

    // -------------------------------------------------------------- findings ---
    function FindingsSection(props) {
      const findings = props.findings
      const t = props.t
      if (findings.length === 0) return null
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'findings.title'), 'data-session-doctor-findings': 'true' },
        h(SectionHeading, { title: tr(t, 'findings.title') }),
        h(
          'div',
          { className: 'dshsd-findings' },
          findings.map((finding, index) => {
            const copy = findingCopy(finding, t)
            const Glyph = severityIcon(finding.severity)
            const tone = severityTone(finding.severity)
            const tags = []
            if (finding.impactMs !== null && finding.impactMs > 0) {
              tags.push(
                h(Chip, { key: 'impact', small: true, title: tr(t, 'findings.impactTitle') }, tr(t, 'findings.impact', { duration: formatDuration(finding.impactMs) })),
              )
            }
            if (finding.share !== null) {
              tags.push(h(Chip, { key: 'share', small: true, title: tr(t, 'findings.shareTitle') }, formatPercent(finding.share)))
            }
            return h(
              'article',
              {
                key: `${finding.id}:${index}`,
                className: 'dshsd-finding',
                'data-severity': finding.severity,
                'data-finding-id': finding.id,
              },
              h('span', { className: 'dshsd-finding-icon', 'data-tone': tone, 'aria-hidden': 'true' }, h(Glyph, { size: 16 })),
              h(
                'div',
                { className: 'dshsd-finding-body' },
                h(
                  'div',
                  { className: 'dshsd-finding-top' },
                  h('h4', { className: 'dshsd-finding-title' }, copy.title),
                  h(
                    'div',
                    { className: 'dshsd-finding-tags' },
                    h(Chip, { tone, small: true, className: 'dshsd-chip-sev' }, severityLabel(finding.severity, t)),
                    tags,
                  ),
                ),
                copy.detail ? h('p', { className: 'dshsd-finding-detail' }, copy.detail) : null,
                copy.recommendation
                  ? h(
                      'div',
                      { className: 'dshsd-finding-rec' },
                      h('span', { className: 'dshsd-finding-rec-icon', 'aria-hidden': 'true' }, h(BulbIcon, { size: 13 })),
                      h(
                        'div',
                        { className: 'dshsd-finding-rec-body' },
                        h('span', { className: 'dshsd-finding-rec-label' }, tr(t, 'findings.recommendation')),
                        h('span', { className: 'dshsd-finding-rec-text' }, copy.recommendation),
                      ),
                    )
                  : null,
              ),
            )
          }),
        ),
      )
    }

    // ------------------------------------------------------ slow tool calls ---
    function SlowCallsSection(props) {
      const report = props.report
      const primary = report.primary
      const t = props.t
      const threshold = report.thresholds.slowToolMs
      const calls = primary.slowCallsList
      const signals = report.signals
      const total = Math.max(signals.slowToolCount, calls.length)
      const summary = total > 0
        ? tr(t, 'slow.summary', {
            count: formatCount(total),
            threshold: formatDuration(threshold),
            duration: formatDuration(signals.slowToolMs),
            share: formatPercent(signals.slowToolShare),
          })
        : ''
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'slow.title'), 'data-session-doctor-slow': 'true' },
        h(SectionHeading, { title: tr(t, 'slow.title'), hint: tr(t, 'slow.hint', { threshold: formatDuration(threshold) }) }),
        summary ? h('p', { className: 'dshsd-section-sub' }, summary) : null,
        calls.length === 0
          ? h('p', { className: 'dshsd-empty-note' }, tr(t, 'slow.none', { threshold: formatDuration(threshold) }))
          : h(
              'div',
              { className: 'dshsd-card dshsd-table-wrap' },
              h(
                'table',
                { className: 'dshsd-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { scope: 'col', className: 'dshsd-num' }, tr(t, 'slow.col.duration')),
                    h('th', { scope: 'col' }, tr(t, 'slow.col.call')),
                    h('th', { scope: 'col' }, tr(t, 'slow.col.category')),
                    h('th', { scope: 'col' }, tr(t, 'slow.col.status')),
                    h('th', { scope: 'col', className: 'dshsd-num' }, tr(t, 'slow.col.output')),
                    h('th', { scope: 'col' }, tr(t, 'slow.col.step')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  calls.map((call, index) => {
                    const info = callStatusInfo(call.status, t)
                    const name = call.name || tr(t, 'slow.unknownTool')
                    return h(
                      'tr',
                      { key: call.callId || `call-${index}`, 'data-call-id': call.callId || undefined },
                      h('td', { className: 'dshsd-cell-duration' }, formatDuration(call.durationMs)),
                      h(
                        'td',
                        { className: 'dshsd-cell-call' },
                        h(
                          'div',
                          { className: 'dshsd-call-main' },
                          h('span', { className: 'dshsd-call-name' }, name),
                          call.description ? h('span', { className: 'dshsd-call-desc', title: call.description }, call.description) : null,
                        ),
                        call.argumentsPreview ? h('code', { className: 'dshsd-call-args', title: call.argumentsPreview }, call.argumentsPreview) : null,
                      ),
                      h('td', null, h(Chip, { small: true }, categoryLabel(call.category, t))),
                      h(
                        'td',
                        null,
                        h(Chip, { small: true, tone: info.tone }, info.label),
                        call.timedOutToBackground && call.backgroundJobMs > 0
                          ? h('div', { className: 'dshsd-cell-sub' }, tr(t, 'slow.background', { duration: formatDuration(call.backgroundJobMs) }))
                          : null,
                      ),
                      h('td', { className: 'dshsd-num' }, call.outputBytes > 0 ? formatBytes(call.outputBytes) : '—'),
                      h('td', { className: 'dshsd-nowrap' }, call.step !== null ? tr(t, 'slow.step', { n: call.step }) : '—'),
                    )
                  }),
                ),
              ),
            ),
        total > calls.length && calls.length > 0
          ? h('p', { className: 'dshsd-empty-note' }, tr(t, 'slow.capped', { shown: formatCount(calls.length), total: formatCount(total) }))
          : null,
      )
    }

    // ---------------------------------------------------------- tool ranking ---
    function ToolBreakdownSection(props) {
      const tools = props.tools
      const t = props.t
      if (tools.length === 0) return null
      const limit = 8
      const shown = tools.slice(0, limit)
      const rest = tools.length - shown.length
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'tools.title'), 'data-session-doctor-tools': 'true' },
        h(SectionHeading, { title: tr(t, 'tools.title') }),
        h(
          'div',
          { className: 'dshsd-card dshsd-tools' },
          shown.map((tool, index) => {
            const share = tool.share === null ? 0 : clamp01(tool.share)
            return h(
              'div',
              { key: `${tool.name}:${index}`, className: 'dshsd-tool-row' },
              h(
                'div',
                { className: 'dshsd-tool-head' },
                h('span', { className: 'dshsd-tool-name', title: tool.name }, tool.name),
                h(
                  'span',
                  { className: 'dshsd-tool-meta' },
                  `${tr(t, 'tools.calls', { count: formatCount(tool.calls) })} · ${formatDuration(tool.durationMs)} · ${formatPercent(tool.share)}`,
                ),
              ),
              h(
                'div',
                { className: 'dshsd-tool-track', 'aria-hidden': 'true' },
                h('span', { className: 'dshsd-tool-bar', style: { width: `${share > 0 ? Math.max(share * 100, 1) : 0}%` } }),
              ),
            )
          }),
        ),
        rest > 0 ? h('p', { className: 'dshsd-empty-note' }, tr(t, 'tools.more', { count: formatCount(rest) })) : null,
      )
    }

    // ----------------------------------------------------------- step timeline ---
    function StepTimelineSection(props) {
      const report = props.report
      const primary = report.primary
      const t = props.t
      const steps = primary.stepList
      const timeline = primary.timeline
      const slowThreshold = report.thresholds.slowStepMs
      const [slowOnly, setSlowOnly] = React.useState(false)
      const isSlowStep = (step) => slowThreshold > 0 && step.durationMs >= slowThreshold
      const slowCount = steps.filter(isSlowStep).length
      const effectiveSlowOnly = slowOnly === true && slowCount > 0
      const visible = effectiveSlowOnly ? steps.filter(isSlowStep) : steps
      const stepByNumber = {}
      for (const step of steps) stepByNumber[String(step.step)] = step
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'steps.title'), 'data-session-doctor-steps': 'true' },
        h(SectionHeading, { title: tr(t, 'steps.title'), hint: tr(t, 'steps.count', { count: formatCount(steps.length) }) }),
        h('p', { className: 'dshsd-section-sub' }, tr(t, 'steps.hint')),
        timeline.length > 0
          ? h(
              'div',
              { className: 'dshsd-steps-strip', role: 'img', 'aria-label': tr(t, 'steps.stripAria', { count: formatCount(timeline.length) }) },
              timeline.map((entry, index) => {
                const step = stepByNumber[String(entry.step)] || null
                const duration = entry.durationMs > 0 ? entry.durationMs : step !== null ? step.durationMs : 0
                const title = tr(t, 'steps.segmentTitle', {
                  step: entry.step,
                  duration: formatDuration(duration),
                  llm: step !== null ? formatPercent(step.llmShare) : '—',
                  tool: step !== null ? formatPercent(step.toolShare) : '—',
                })
                return h('span', {
                  key: `${entry.step}:${index}`,
                  className: `dshsd-strip-seg dshsd-bg-${entry.dominant}`,
                  style: { flexGrow: duration > 0 ? duration : 0.001, flexBasis: 0 },
                  title,
                })
              }),
            )
          : null,
        slowCount > 0
          ? h(
              'div',
              { className: 'dshsd-steps-toolbar' },
              h(
                'label',
                { className: 'dshsd-check' },
                h('input', {
                  type: 'checkbox',
                  checked: effectiveSlowOnly,
                  onChange: (event) => setSlowOnly(event.target.checked === true),
                  'data-session-doctor-slow-only': 'true',
                }),
                h('span', null, tr(t, 'steps.slowOnly', { count: formatCount(slowCount) })),
              ),
            )
          : null,
        steps.length === 0
          ? h('p', { className: 'dshsd-empty-note' }, tr(t, 'steps.none'))
          : h(
              'div',
              { className: 'dshsd-steps-list', 'data-session-doctor-step-list': 'true' },
              h(
                'div',
                { className: 'dshsd-step-row dshsd-step-cols', 'aria-hidden': 'true' },
                h('span', null, tr(t, 'steps.col.step')),
                h('span', null, tr(t, 'steps.col.mix')),
                h('span', { className: 'dshsd-step-duration' }, tr(t, 'steps.col.duration')),
              ),
              visible.map((step, index) => {
                const slow = isSlowStep(step)
                const tags = []
                if (step.callCount > 0) {
                  tags.push(h('span', { key: 'calls', className: 'dshsd-step-tag' }, tr(t, 'tools.calls', { count: formatCount(step.callCount) })))
                }
                if (step.gapBeforeMs > 0) {
                  if (step.gapBeforeKind === 'compaction') {
                    tags.push(
                      h(Chip, { key: 'gap', small: true, tone: 'success' }, tr(t, 'steps.compactionGap', { duration: formatDuration(step.gapBeforeMs) })),
                    )
                  } else {
                    tags.push(h(Chip, { key: 'gap', small: true }, tr(t, 'steps.gap', { duration: formatDuration(step.gapBeforeMs) })))
                  }
                }
                if (step.slowCalls > 0) {
                  tags.push(h(Chip, { key: 'slow-calls', small: true, tone: 'warn' }, tr(t, 'steps.slowCalls', { count: formatCount(step.slowCalls) })))
                }
                if (step.inProgress) {
                  tags.push(h(Chip, { key: 'open', small: true, tone: 'info' }, tr(t, 'steps.inProgress')))
                }
                const barTitle = tr(t, 'steps.segmentTitle', {
                  step: step.step,
                  duration: formatDuration(step.durationMs),
                  llm: formatPercent(step.llmShare),
                  tool: formatPercent(step.toolShare),
                })
                return h(
                  'div',
                  {
                    key: `${step.step}:${index}`,
                    className: `dshsd-step-row${slow ? ' is-slow' : ''}${step.inProgress ? ' is-open' : ''}`,
                    'data-step': step.step,
                  },
                  h(
                    'div',
                    { className: 'dshsd-step-index' },
                    h('span', { className: 'dshsd-step-num' }, `#${step.step}`),
                    slow ? h('span', { className: 'dshsd-slow-flag', title: tr(t, 'steps.slowFlagTitle', { threshold: formatDuration(slowThreshold) }) }, tr(t, 'steps.slow')) : null,
                  ),
                  h(
                    'div',
                    { className: 'dshsd-step-main' },
                    h(
                      'div',
                      { className: 'dshsd-step-bar', 'aria-hidden': 'true', title: barTitle },
                      step.llmShare > 0
                        ? h('span', { className: 'dshsd-step-seg dshsd-bg-llm', style: { flexGrow: step.llmShare, flexBasis: 0 } })
                        : null,
                      step.toolShare > 0
                        ? h('span', { className: 'dshsd-step-seg dshsd-bg-tool', style: { flexGrow: step.toolShare, flexBasis: 0 } })
                        : null,
                      step.otherShare > 0
                        ? h('span', { className: 'dshsd-step-seg dshsd-bg-other', style: { flexGrow: step.otherShare, flexBasis: 0 } })
                        : null,
                    ),
                    h(
                      'div',
                      { className: 'dshsd-step-mix' },
                      h(
                        'span',
                        { className: 'dshsd-step-mix-text' },
                        tr(t, 'steps.mix', { llm: formatPercent(step.llmShare), tool: formatPercent(step.toolShare) }),
                      ),
                      tags.length > 0 ? h('span', { className: 'dshsd-step-tags' }, tags) : null,
                    ),
                  ),
                  h('div', { className: 'dshsd-step-duration' }, formatDuration(step.durationMs)),
                )
              }),
            ),
      )
    }

    // ----------------------------------------------- collapsible side lists ---
    function DetailsSection(props) {
      return h(
        'details',
        { className: 'dshsd-details', open: true, 'data-session-doctor-details': props.kind || undefined },
        h(
          'summary',
          { className: 'dshsd-summary' },
          h('span', { className: 'dshsd-summary-chevron', 'aria-hidden': 'true' }, h(ChevronIcon, { size: 14 })),
          h('span', { className: 'dshsd-summary-title' }, props.title),
          h('span', { className: 'dshsd-summary-count' }, formatCount(props.count)),
        ),
        h(
          'div',
          { className: 'dshsd-details-body' },
          props.hint ? h('p', { className: 'dshsd-details-hint' }, props.hint) : null,
          props.children,
        ),
      )
    }
    function JobsSection(props) {
      const jobs = props.jobs
      const t = props.t
      if (jobs.length === 0) return null
      return h(
        DetailsSection,
        { kind: 'jobs', title: tr(t, 'jobs.title'), count: jobs.length, hint: tr(t, 'jobs.hint') },
        jobs.map((job, index) => {
          const status = jobStatusInfo(job.status, t)
          const label = job.label || job.kind || job.jobId || '—'
          const subParts = []
          if (job.foregroundWaitMs > 0) subParts.push(tr(t, 'jobs.foregroundWait', { duration: formatDuration(job.foregroundWaitMs) }))
          if (job.extraMs > 0) subParts.push(tr(t, 'jobs.extra', { duration: formatDuration(job.extraMs) }))
          if (job.overlapsSteps > 0) subParts.push(tr(t, 'jobs.overlaps', { count: formatCount(job.overlapsSteps) }))
          if (job.step !== null) subParts.push(tr(t, 'jobs.step', { n: job.step }))
          const started = formatClock(job.startedAt)
          return h(
            'div',
            { key: job.jobId || `job-${index}`, className: 'dshsd-row', 'data-job-id': job.jobId || undefined },
            h(
              'div',
              { className: 'dshsd-row-main' },
              h(
                'div',
                { className: 'dshsd-row-titleline' },
                h('span', { className: 'dshsd-row-title', title: label }, label),
                job.kind && job.kind !== label ? h(Chip, { small: true }, job.kind) : null,
                h(Chip, { small: true, tone: status.tone }, status.label),
              ),
              h(
                'div',
                { className: 'dshsd-row-sub' },
                job.jobId && job.jobId !== label ? h('span', { className: 'dshsd-mono', title: job.jobId }, job.jobId) : null,
                subParts.length > 0 ? h('span', null, subParts.join(' · ')) : null,
                started ? h('span', { title: isoTime(job.startedAt) }, tr(t, 'jobs.started', { time: started })) : null,
              ),
            ),
            h('div', { className: 'dshsd-row-duration' }, formatDuration(job.durationMs)),
          )
        }),
      )
    }
    function SubagentsSection(props) {
      const subagents = props.subagents
      const t = props.t
      if (subagents.length === 0) return null
      return h(
        DetailsSection,
        { kind: 'subagents', title: tr(t, 'subagents.title'), count: subagents.length, hint: tr(t, 'subagents.hint') },
        subagents.map((subagent, index) => {
          const status = subagentStatusInfo(subagent.status, t)
          const label = subagent.label || subagent.childId || '—'
          const created = formatClock(subagent.createdAt)
          const settled = formatClock(subagent.settledAt)
          return h(
            'div',
            { key: subagent.childId || `subagent-${index}`, className: 'dshsd-row', 'data-child-id': subagent.childId || undefined },
            h(
              'div',
              { className: 'dshsd-row-main' },
              h(
                'div',
                { className: 'dshsd-row-titleline' },
                h('span', { className: 'dshsd-row-title', title: label }, label),
                h(Chip, { small: true, tone: status.tone }, status.label),
              ),
              h(
                'div',
                { className: 'dshsd-row-sub' },
                subagent.childId && subagent.childId !== label ? h('span', { className: 'dshsd-mono', title: subagent.childId }, subagent.childId) : null,
                created ? h('span', { title: isoTime(subagent.createdAt) }, tr(t, 'subagents.created', { time: created })) : null,
                settled ? h('span', { title: isoTime(subagent.settledAt) }, tr(t, 'subagents.settled', { time: settled })) : null,
              ),
            ),
            h('div', { className: 'dshsd-row-duration' }, formatDuration(subagent.durationMs)),
          )
        }),
      )
    }
    function CompactionsSection(props) {
      const compactions = props.compactions
      const t = props.t
      if (compactions.length === 0) return null
      return h(
        DetailsSection,
        { kind: 'compactions', title: tr(t, 'compactions.title'), count: compactions.length, hint: '' },
        compactions.map((compaction, index) => {
          const started = formatClock(compaction.startedAt)
          const share = props.turnDurationMs > 0 ? clamp01(compaction.durationMs / props.turnDurationMs) : 0
          return h(
            'div',
            { key: compaction.compactionId || `compaction-${index}`, className: 'dshsd-row' },
            h(
              'div',
              { className: 'dshsd-row-main' },
              h(
                'div',
                { className: 'dshsd-row-titleline' },
                h('span', { className: 'dshsd-row-title' }, tr(t, 'compactions.row', { n: index + 1 })),
                compaction.durationMs > 0 ? h(Chip, { small: true }, tr(t, 'compactions.share', { share: formatPercent(share) })) : null,
                compaction.summaryChars > 0
                  ? h(Chip, { small: true }, tr(t, 'compactions.summaryChars', { count: formatCount(compaction.summaryChars) }))
                  : null,
              ),
              h(
                'div',
                { className: 'dshsd-row-sub' },
                started ? h('span', { title: isoTime(compaction.startedAt) }, tr(t, 'compactions.started', { time: started })) : null,
              ),
            ),
            h('div', { className: 'dshsd-row-duration' }, formatDuration(compaction.durationMs)),
          )
        }),
      )
    }

    // ------------------------------------------------------------------ stats ---
    function StatsSection(props) {
      const report = props.report
      const t = props.t
      const totals = report.totals
      const signals = report.signals
      const turns = Math.max(totals.turns, report.turns.length)
      const tiles = [
        { key: 'turns', label: tr(t, 'stats.turns'), value: formatCount(turns) },
        {
          key: 'duration',
          label: tr(t, 'stats.totalDuration'),
          value: formatDuration(totals.durationMs),
          sub: turns > 1 ? tr(t, 'stats.acrossTurns', { count: formatCount(turns) }) : '',
        },
        { key: 'steps', label: tr(t, 'stats.totalSteps'), value: formatCount(totals.steps) },
        { key: 'calls', label: tr(t, 'stats.totalToolCalls'), value: formatCount(totals.toolCalls) },
        { key: 'shell', label: tr(t, 'stats.shell'), value: formatCount(signals.shellCalls), sub: signals.shellMs > 0 ? formatDuration(signals.shellMs) : '' },
        {
          key: 'slow-calls',
          label: tr(t, 'hero.slowCalls'),
          value: formatCount(signals.slowToolCount),
          sub: signals.slowToolCount > 0 ? tr(t, 'stats.shareOfTurn', { share: formatPercent(signals.slowToolShare) }) : '',
        },
        {
          key: 'slow-steps',
          label: tr(t, 'hero.slowSteps'),
          value: formatCount(signals.slowStepCount),
          sub: signals.slowStepCount > 0 ? formatDuration(signals.slowStepMs) : '',
        },
        {
          key: 'jobs',
          label: tr(t, 'hero.backgroundJobs'),
          value: formatCount(signals.backgroundJobCount),
          sub: signals.backgroundJobCount > 0 ? formatDuration(signals.backgroundJobMs) : '',
        },
        {
          key: 'subagents',
          label: tr(t, 'hero.subagents'),
          value: formatCount(signals.subagentCount),
          sub: signals.subagentCount > 0 ? tr(t, 'hero.subagentLongest', { duration: formatDuration(signals.subagentLongestMs) }) : '',
        },
        {
          key: 'compactions',
          label: tr(t, 'compactions.title'),
          value: formatCount(signals.compactionCount),
          sub: signals.compactionCount > 0 ? formatDuration(signals.compactionMs) : '',
        },
        {
          key: 'output',
          label: tr(t, 'stats.toolOutput'),
          value: formatBytes(signals.toolOutputBytes),
          sub: signals.largestOutputBytes > 0 ? tr(t, 'stats.largest', { size: formatBytes(signals.largestOutputBytes) }) : '',
        },
        { key: 'errors', label: tr(t, 'stats.toolErrors'), value: formatCount(signals.toolErrors) },
      ]
      return h(
        'section',
        { className: 'dshsd-section', 'aria-label': tr(t, 'stats.title'), 'data-session-doctor-stats': 'true' },
        h(SectionHeading, { title: tr(t, 'stats.title') }),
        h(
          'div',
          { className: 'dshsd-stats-grid' },
          tiles.map((tile) =>
            h(
              'div',
              { key: tile.key, className: 'dshsd-stat' },
              h('span', { className: 'dshsd-stat-value', title: tile.value }, tile.value),
              h('span', { className: 'dshsd-stat-label', title: tile.label }, tile.label),
              tile.sub ? h('span', { className: 'dshsd-stat-sub', title: tile.sub }, tile.sub) : null,
            ),
          ),
        ),
      )
    }

    // ------------------------------------------------------- loading / error ---
    function LoadingState(props) {
      const t = props.t
      return h(
        'div',
        { className: 'dshsd-state', 'data-session-doctor-state': 'loading' },
        h('span', { className: 'dshsd-spinner', 'aria-hidden': 'true' }),
        h('div', { className: 'dshsd-state-title' }, tr(t, 'state.loading.title')),
        h('p', { className: 'dshsd-state-hint' }, tr(t, 'state.loading.hint')),
        h('div', { className: 'dshsd-skeleton', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
      )
    }
    function IdleState(props) {
      const t = props.t
      return h(
        'div',
        { className: 'dshsd-state', 'data-session-doctor-state': 'idle' },
        h('span', { className: 'dshsd-state-icon', 'aria-hidden': 'true' }, h(StethoscopeIcon, { size: 26 })),
        h('div', { className: 'dshsd-state-title' }, tr(t, 'state.idle.title')),
        h('p', { className: 'dshsd-state-hint' }, tr(t, 'state.idle.hint')),
      )
    }
    /**
     * Error presentation shared by the full error state and the refresh banner.
     * `full` renders the centered empty-state variant; otherwise it is a compact
     * card shown above the still-valid previous report.
     */
    function ErrorPanel(props) {
      const error = props.error
      const t = props.t
      const full = props.full === true
      const info = describeError(error, t)
      const request = error !== null && typeof error === 'object' && error.request !== null && typeof error.request === 'object' ? error.request : null
      const candidates = info.candidates || []
      return h(
        'div',
        {
          className: `dshsd-error${full ? ' is-full' : ''}`,
          role: full ? 'alert' : undefined,
          'data-session-doctor-error': full ? 'full' : 'banner',
        },
        h(
          'div',
          { className: 'dshsd-error-head' },
          h('span', { className: 'dshsd-error-icon', 'aria-hidden': 'true' }, h(AlertTriangleIcon, { size: full ? 26 : 15 })),
          h(
            'div',
            { className: 'dshsd-error-body' },
            h('div', { className: 'dshsd-error-title' }, full ? info.title : tr(t, 'state.refreshFailed', { message: info.title })),
            info.hint ? h('p', { className: 'dshsd-error-hint' }, info.hint) : null,
            info.detail ? h('p', { className: 'dshsd-error-detail' }, info.detail) : null,
          ),
        ),
        candidates.length > 0
          ? h(
              'div',
              { className: 'dshsd-candidates', role: 'group', 'aria-label': tr(t, 'error.candidatesLabel') },
              h('div', { className: 'dshsd-candidates-label' }, tr(t, 'error.candidatesLabel')),
              h(
                'div',
                { className: 'dshsd-candidates-list' },
                candidates.map((candidate) =>
                  h(
                    'button',
                    {
                      key: candidate.id,
                      type: 'button',
                      className: 'dshsd-candidate',
                      title: candidate.title ? `${candidate.id} · ${candidate.title}` : candidate.id,
                      'aria-label': tr(t, 'error.candidateAria', { id: candidate.id }),
                      onClick: () => props.onCandidate(candidate.id),
                    },
                    h('span', { className: 'dshsd-candidate-id' }, candidate.id),
                    candidate.title ? h('span', { className: 'dshsd-candidate-title' }, candidate.title) : null,
                  ),
                ),
              ),
            )
          : null,
        request !== null
          ? h(
              'div',
              { className: 'dshsd-error-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshsd-btn dshsd-btn-default',
                  'data-session-doctor-retry': 'true',
                  onClick: props.onRetry,
                },
                h(RefreshIcon, { size: 14 }),
                h('span', null, tr(t, 'state.retry')),
              ),
            )
          : null,
      )
    }

    // ---------------------------------------------------------------- dialog ---
    /** Whether `input` names the same session/turn target as the loaded report. */
    function targetMatchesInput(value, report, loaded) {
      if (report === null || report === undefined || loaded === null || loaded === undefined) return false
      const lower = asString(value).trim().toLowerCase()
      if (lower.length === 0) return false
      if (typeof loaded.sessionId === 'string' && loaded.sessionId.length > 0 && loaded.sessionId.toLowerCase() === lower) return true
      if (typeof loaded.input === 'string' && loaded.input.length > 0 && loaded.input.toLowerCase() === lower) return true
      const session = report.session
      if (session && typeof session.id === 'string' && session.id.length > 0 && session.id.toLowerCase() === lower) return true
      return false
    }
    /** Filter for the Tab trap: enabled, visible, not inside a hidden/closed region. */
    function isUsableControl(element) {
      if (element === null || element === undefined) return false
      if (element.disabled === true) return false
      if (typeof element.getAttribute === 'function' && element.getAttribute('aria-hidden') === 'true') return false
      if (typeof element.closest === 'function') {
        if (element.closest('[hidden]') !== null) return false
        const details = element.closest('details')
        if (details !== null && details.open !== true && element.tagName !== 'SUMMARY') return false
      }
      return true
    }

    /**
     * Header entry: a compact 28px round icon button matching the host's other
     * session utilities. It only owns the shared store; the dialog lives in
     * `shell.overlay`. Unmounting or switching sessions closes a panel that was
     * opened for the old session, so a report can never outlive its session.
     */
    function SessionDoctorTrigger(props) {
      const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : ''
      const t = translatorOf(props && props.t)
      const snapshot = usePanelSnapshot()
      const buttonRef = React.useRef(null)
      React.useEffect(() => {
        return () => {
          panelStore.closeFor(sessionId)
        }
      }, [sessionId])
      if (sessionId.length === 0) return null
      const expanded = snapshot.open === true && snapshot.sessionId === sessionId
      const onClick = (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        const current = panelStore.get()
        if (current.open === true && current.sessionId === sessionId) {
          panelStore.close()
          return
        }
        panelStore.open(sessionId, buttonRef.current || (event && event.currentTarget) || null)
      }
      return h(
        React.Fragment,
        null,
        h('style', null, CSS_TEXT),
        h(
          'button',
          {
            ref: buttonRef,
            type: 'button',
            className: 'dshsd-trigger',
            'data-session-doctor-entry': '',
            'aria-label': tr(t, 'entry.label'),
            'aria-haspopup': 'dialog',
            'aria-expanded': expanded,
            'aria-controls': expanded ? PANEL_DOM_ID : undefined,
            title: tr(t, 'entry.tooltip'),
            onClick,
          },
          h(StethoscopeIcon, { size: 16 }),
        ),
      )
    }

    /**
     * Overlay half: subscribes to the shared store and mounts a fresh dialog for
     * each open (`sessionId:seq` key). It closes over no session itself.
     */
    function SessionDoctorOverlay(props) {
      const snapshot = usePanelSnapshot()
      const t = translatorOf(props && props.t)
      const sessionId = snapshot.open === true && typeof snapshot.sessionId === 'string' ? snapshot.sessionId : ''
      return h(
        React.Fragment,
        null,
        h('style', null, CSS_TEXT),
        sessionId.length > 0
          ? h(SessionDoctorDialog, {
              key: `${sessionId}:${snapshot.seq}`,
              sessionId,
              useSessions: props ? props.useSessions : undefined,
              t,
            })
          : null,
      )
    }

    /**
     * Right-side drawer: analyzes the current session on open, supports numeric
     * or prefix session ids, switches turns by refetching with `turn`, keeps the
     * previous report only while refreshing the same target, and aborts any
     * in-flight request on close, unmount, or a newer request (token guard, so
     * a slow response can never overwrite a newer one or a different session).
     */
    function SessionDoctorDialog(props) {
      const sessionId = props.sessionId
      const t = translatorOf(props.t)
      const tRef = React.useRef(t)
      tRef.current = t
      const useSessions = typeof props.useSessions === 'function' ? props.useSessions : useNoSessions

      const [input, setInput] = React.useState(sessionId)
      const [report, setReport] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(sessionId.length > 0)
      const [pendingTurn, setPendingTurn] = React.useState(null)
      const [loadedAt, setLoadedAt] = React.useState(0)
      const [inputError, setInputError] = React.useState('')
      const [copyState, setCopyState] = React.useState('')
      const [downloadState, setDownloadState] = React.useState('')
      const [announce, setAnnounce] = React.useState('')

      const reportRef = React.useRef(null)
      reportRef.current = report
      const loadedRequestRef = React.useRef(null)
      const requestRef = React.useRef({ token: 0, controller: null })
      const mountedRef = React.useRef(true)
      const copyTimerRef = React.useRef(null)
      const downloadTimerRef = React.useRef(null)
      const dialogRef = React.useRef(null)
      const maskRef = React.useRef(null)
      const inputRef = React.useRef(null)
      const contentRef = React.useRef(null)
      const tabRefsRef = React.useRef({})

      const lookupId = report !== null && report.session.id ? report.session.id : sessionId
      const sessionListTitle = useSessions((list) => {
        const row = list && list.byId ? list.byId[lookupId] : null
        if (!row) return ''
        const value = row.displayTitle || row.title || ''
        return typeof value === 'string' ? value : ''
      })

      const announceNow = React.useCallback((text) => {
        if (typeof text !== 'string' || text.length === 0) return
        setAnnounce((previous) => announcementText(previous, text))
      }, [])

      /**
       * Start one analysis request. `sameTarget` (same resolved session as the
       * displayed report) decides whether the old report stays visible while
       * loading; otherwise report + selection are cleared immediately so a
       * different session's data is never shown.
       */
      const load = React.useCallback((rawRequest) => {
        const request = rawRequest !== null && typeof rawRequest === 'object' ? rawRequest : {}
        const inputSnap = asString(request.sessionId).trim()
        const kind = typeof request.kind === 'string' && request.kind.length > 0 ? request.kind : 'analyze'
        const requestedTurn = positiveTurn(request.turn)
        if (inputSnap.length === 0) {
          setInputError(tr(tRef.current, 'controls.required'))
          return
        }
        setInputError('')
        setError(null)
        const displayed = reportRef.current
        const previous = loadedRequestRef.current
        const lower = inputSnap.toLowerCase()
        const sameTarget = displayed !== null && previous !== null && (
          (typeof previous.sessionId === 'string' && previous.sessionId.toLowerCase() === lower) ||
          (typeof previous.input === 'string' && previous.input.toLowerCase() === lower) ||
          (displayed.session && typeof displayed.session.id === 'string' && displayed.session.id.length > 0 && displayed.session.id.toLowerCase() === lower)
        )
        if (!sameTarget) {
          reportRef.current = null
          loadedRequestRef.current = null
          setReport(null)
        }
        setLoading(true)
        setPendingTurn(requestedTurn)
        const before = requestRef.current
        if (before.controller !== null) {
          try {
            before.controller.abort()
          } catch {
            /* abort is best effort */
          }
        }
        let controller = null
        try {
          if (typeof AbortController === 'function') controller = new AbortController()
        } catch {
          controller = null
        }
        const token = before.token + 1
        requestRef.current = { token, controller }
        const requestRecord = { sessionId: inputSnap, turn: requestedTurn, kind }
        Promise.resolve(
          requestReport({ sessionId: inputSnap, turn: requestedTurn }, { signal: controller !== null ? controller.signal : undefined }),
        ).then(
          (result) => {
            if (mountedRef.current !== true) return
            if (requestRef.current.token !== token) return
            requestRef.current = { token, controller: null }
            if (result === null || typeof result !== 'object' || result.kind === 'aborted') {
              setLoading(false)
              setPendingTurn(null)
              return
            }
            if (result.kind !== 'ok') {
              const info = result.error !== null && typeof result.error === 'object' ? result.error : { type: 'generic' }
              const nextError = Object.assign({}, info, { request: requestRecord })
              setLoading(false)
              setPendingTurn(null)
              setError(nextError)
              announceNow(describeError(nextError, tRef.current).title)
              return
            }
            const next = result.report
            if (next === null || typeof next !== 'object') {
              const nextError = { type: 'badResponse', request: requestRecord }
              setLoading(false)
              setPendingTurn(null)
              setError(nextError)
              announceNow(describeError(nextError, tRef.current).title)
              return
            }
            const resolvedId = next.session.id || inputSnap
            const nextTurn = next.primary !== null && next.primary.turn !== null ? next.primary.turn : null
            loadedRequestRef.current = { sessionId: resolvedId, turn: nextTurn, input: inputSnap }
            reportRef.current = next
            setReport(next)
            setError(null)
            setLoadedAt(next.generatedAt > 0 ? next.generatedAt : Date.now())
            setLoading(false)
            setPendingTurn(null)
            setInput((previousInput) => {
              if (previousInput.trim().toLowerCase() !== inputSnap.toLowerCase()) return previousInput
              return next.session.id || previousInput
            })
            if (next.primary !== null) {
              announceNow(
                tr(tRef.current, 'a11y.ready', {
                  turn: next.primary.turn === null ? '—' : String(next.primary.turn),
                  duration: formatDuration(next.primary.durationMs),
                }),
              )
            } else {
              announceNow(tr(tRef.current, 'a11y.readyEmpty'))
            }
          },
          () => {
            if (mountedRef.current !== true) return
            if (requestRef.current.token !== token) return
            requestRef.current = { token, controller: null }
            const nextError = { type: 'generic', request: requestRecord }
            setLoading(false)
            setPendingTurn(null)
            setError(nextError)
            announceNow(describeError(nextError, tRef.current).title)
          },
        )
      }, [announceNow])

      // Auto-analyze the session this drawer was opened for, once per mount.
      React.useEffect(() => {
        mountedRef.current = true
        if (sessionId.length > 0) {
          load({ sessionId, turn: null, kind: 'initial' })
        } else {
          setLoading(false)
        }
        return () => {
          mountedRef.current = false
          const current = requestRef.current
          requestRef.current = { token: current.token + 1, controller: null }
          if (current.controller !== null) {
            try {
              current.controller.abort()
            } catch {
              /* abort is best effort */
            }
          }
          if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current)
            copyTimerRef.current = null
          }
          if (downloadTimerRef.current !== null) {
            clearTimeout(downloadTimerRef.current)
            downloadTimerRef.current = null
          }
        }
      }, [load, sessionId])

      // Modal keyboard ownership: initial focus, Escape, Tab trap, return focus.
      React.useEffect(() => {
        const dialog = dialogRef.current
        if (dialog === null) return undefined
        try {
          dialog.focus({ preventScroll: true })
        } catch {
          try {
            dialog.focus()
          } catch {
            /* focus is best effort */
          }
        }
        const doc = dialog.ownerDocument
        const onKeyDown = (event) => {
          if (event.defaultPrevented === true || event.isComposing === true) return
          if (event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault()
            event.stopPropagation()
            panelStore.close()
            return
          }
          if (event.key !== 'Tab') return
          const items = Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isUsableControl)
          if (items.length === 0) {
            event.preventDefault()
            event.stopPropagation()
            try {
              dialog.focus({ preventScroll: true })
            } catch {
              /* focus is best effort */
            }
            return
          }
          const first = items[0]
          const last = items[items.length - 1]
          const active = doc.activeElement
          const inside = active !== null && active !== undefined && dialog.contains(active)
          if (event.shiftKey) {
            if (inside !== true || active === dialog || active === first) {
              event.preventDefault()
              event.stopPropagation()
              try {
                last.focus()
              } catch {
                /* focus is best effort */
              }
            }
          } else if (inside !== true || active === dialog || active === last) {
            event.preventDefault()
            event.stopPropagation()
            try {
              first.focus()
            } catch {
              /* focus is best effort */
            }
          }
        }
        doc.addEventListener('keydown', onKeyDown, true)
        return () => {
          doc.removeEventListener('keydown', onKeyDown, true)
          // Only an explicit close leaves the trigger recorded; session switches
          // and forced unmounts clear it so focus is not stolen from navigation.
          const trigger = panelStore.triggerOf()
          if (trigger !== null && trigger !== undefined && trigger.isConnected === true && typeof trigger.focus === 'function') {
            try {
              trigger.focus({ preventScroll: true })
            } catch {
              try {
                trigger.focus()
              } catch {
                /* focus is best effort */
              }
            }
          }
        }
      }, [])

      // Keep wheel / touch scrolling on the mask from scrolling the page behind.
      React.useEffect(() => {
        const mask = maskRef.current
        if (mask === null) return undefined
        const block = (event) => {
          event.preventDefault()
        }
        mask.addEventListener('wheel', block, { passive: false })
        mask.addEventListener('touchmove', block, { passive: false })
        return () => {
          mask.removeEventListener('wheel', block)
          mask.removeEventListener('touchmove', block)
        }
      }, [])

      const submitRequest = (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        const trimmed = input.trim()
        if (trimmed.length === 0) {
          setInputError(tr(t, 'controls.required'))
          if (inputRef.current !== null && typeof inputRef.current.focus === 'function') {
            try {
              inputRef.current.focus()
            } catch {
              /* focus is best effort */
            }
          }
          return
        }
        setInputError('')
        const displayed = reportRef.current
        const previous = loadedRequestRef.current
        const lower = trimmed.toLowerCase()
        const matches = displayed !== null && previous !== null && (
          (typeof previous.sessionId === 'string' && previous.sessionId.toLowerCase() === lower) ||
          (typeof previous.input === 'string' && previous.input.toLowerCase() === lower) ||
          (displayed.session && typeof displayed.session.id === 'string' && displayed.session.id.length > 0 && displayed.session.id.toLowerCase() === lower)
        )
        if (matches) {
          const resolved = (displayed.session && displayed.session.id) || previous.sessionId || trimmed
          const turn = displayed.primary !== null && displayed.primary.turn !== null ? displayed.primary.turn : null
          load({ sessionId: resolved, turn, kind: 'refresh' })
        } else {
          load({ sessionId: trimmed, turn: null, kind: 'analyze' })
        }
      }
      const onChangeInput = (event) => {
        const value = event !== null && event !== undefined && event.target !== null && event.target !== undefined && typeof event.target.value === 'string'
          ? event.target.value
          : ''
        setInput(value)
        if (inputError !== '') setInputError('')
      }
      const onSelectTurn = (turnNumber, event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        const displayed = reportRef.current
        if (displayed === null) return
        const pendingOtherTurn = loading === true && pendingTurn !== null && pendingTurn !== turnNumber
        if (displayed.primary !== null && displayed.primary.turn === turnNumber && !pendingOtherTurn) return
        const previous = loadedRequestRef.current
        const resolved = (displayed.session && displayed.session.id) || (previous && previous.sessionId) || input.trim()
        load({ sessionId: resolved, turn: turnNumber, kind: 'turn' })
      }
      const onCandidate = (candidateId) => {
        const id = asString(candidateId).trim()
        if (id.length === 0) return
        setInput(id)
        setInputError('')
        load({ sessionId: id, turn: null, kind: 'analyze' })
      }
      const onRetry = () => {
        if (error !== null && typeof error === 'object' && error.request !== null && typeof error.request === 'object') {
          load(error.request)
        }
      }
      const onTabKeyDown = (event, index) => {
        if (event === null || event === undefined || report === null) return
        const turns = report.turns
        if (turns.length === 0) return
        let nextIndex = null
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % turns.length
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + turns.length) % turns.length
        else if (event.key === 'Home') nextIndex = 0
        else if (event.key === 'End') nextIndex = turns.length - 1
        if (nextIndex === null) return
        event.preventDefault()
        const target = turns[nextIndex]
        if (!target) return
        const node = tabRefsRef.current[String(target.turn)]
        if (node !== null && node !== undefined && typeof node.focus === 'function') {
          try {
            node.focus()
          } catch {
            /* focus is best effort */
          }
        }
      }
      const onMaskClick = (event) => {
        if (event) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
        }
        panelStore.close()
      }

      const onCopy = React.useCallback(async () => {
        const current = reportRef.current
        const text = current !== null && typeof current.markdown === 'string' ? current.markdown : ''
        if (text.length === 0) return
        const ok = await writeClipboard(text, dialogRef.current)
        if (mountedRef.current !== true) return
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current)
          copyTimerRef.current = null
        }
        setCopyState(ok ? 'done' : 'failed')
        announceNow(tr(tRef.current, ok ? 'footer.copyDone' : 'footer.copyFailed'))
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null
          if (mountedRef.current === true) setCopyState('')
        }, ACTION_RESET_MS)
      }, [announceNow])
      const onDownload = React.useCallback(() => {
        const current = reportRef.current
        const text = current !== null && typeof current.markdown === 'string' ? current.markdown : ''
        if (text.length === 0) return
        const fallbackId = current.session.id || (loadedRequestRef.current && loadedRequestRef.current.sessionId) || ''
        const ok = downloadFile(reportFilename(current, fallbackId), text, 'text/markdown;charset=utf-8', dialogRef.current)
        if (mountedRef.current !== true) return
        if (downloadTimerRef.current !== null) {
          clearTimeout(downloadTimerRef.current)
          downloadTimerRef.current = null
        }
        setDownloadState(ok ? 'done' : 'failed')
        announceNow(tr(tRef.current, ok ? 'footer.downloadDone' : 'footer.downloadFailed'))
        downloadTimerRef.current = setTimeout(() => {
          downloadTimerRef.current = null
          if (mountedRef.current === true) setDownloadState('')
        }, ACTION_RESET_MS)
      }, [announceNow])

      const ids = {
        title: `${PANEL_DOM_ID}-title`,
        desc: `${PANEL_DOM_ID}-desc`,
        input: `${PANEL_DOM_ID}-input`,
        hint: `${PANEL_DOM_ID}-input-hint`,
        inputError: `${PANEL_DOM_ID}-input-error`,
        turnSelect: `${PANEL_DOM_ID}-turn-select`,
        tabpanel: `${PANEL_DOM_ID}-tabpanel`,
        live: `${PANEL_DOM_ID}-live`,
      }
      const tabId = (n) => `${PANEL_DOM_ID}-tab-${n}`
      const busy = loading === true
      const sameTarget = targetMatchesInput(input, report, loadedRequestRef.current)
      const tabs = report !== null ? report.turns : []
      const activeTurn = report !== null && report.primary !== null && report.primary.turn !== null ? report.primary.turn : null
      // A newly loaded turn starts at its own top; refreshing the same turn keeps
      // the reading position. Failures leave the old report/selection alone.
      React.useEffect(() => {
        const node = contentRef.current
        if (node === null || node === undefined) return
        try {
          node.scrollTop = 0
        } catch {
          /* scroll reset is best effort */
        }
      }, [activeTurn])
      const focusableTurn = activeTurn !== null ? activeTurn : tabs.length > 0 ? tabs[0].turn : null
      const reason = report !== null ? report.selection.reason : ''
      const reasonNote = reason === 'longest' || reason === 'latest' || reason === 'only' ? tr(t, `tabs.reason.${reason}`) : ''
      const compactTurns = tabs.length > SMALL_TURN_TABS_MAX
      const pickerTurn = pendingTurn !== null && tabs.some((item) => item.turn === pendingTurn) ? pendingTurn : activeTurn
      const pickerIndex = pickerTurn === null ? -1 : tabs.findIndex((item) => item.turn === pickerTurn)
      const turnLoadingNote = busy
        ? (pendingTurn !== null ? tr(t, 'tabs.loading', { n: pendingTurn }) : tr(t, 'tabs.refreshing'))
        : ''
      const turnOptionText = (turn) => {
        const base = `${tr(t, 'tabs.turn', { n: turn.turn })} · ${formatDuration(turn.durationMs)}`
        const statusLabel = turn.status && turn.status !== 'completed' ? turnStatusInfo(turn.status, t).label : ''
        return statusLabel ? `${base} · ${statusLabel}` : base
      }
      const submitLabel = busy
        ? tr(t, sameTarget ? 'controls.refreshing' : 'controls.analyzing')
        : tr(t, sameTarget ? 'controls.refresh' : 'controls.analyze')
      const markdown = report !== null ? report.markdown : ''
      const canAct = typeof markdown === 'string' && markdown.length > 0
      const generatedAt = report !== null && report.generatedAt > 0
        ? formatDateTime(report.generatedAt)
        : loadedAt > 0
          ? formatDateTime(loadedAt)
          : ''
      const inputDescribedBy = inputError !== '' ? `${ids.hint} ${ids.inputError}` : ids.hint
      const dialogState = busy ? 'busy' : report !== null ? 'ready' : error !== null ? 'error' : 'idle'

      const renderReport = (data) => {
        const primary = data.primary
        const nodes = [
          h(SessionCard, {
            key: 'session',
            session: data.session,
            currentSessionId: sessionId,
            sessionListTitle: typeof sessionListTitle === 'string' ? sessionListTitle : '',
            t,
          }),
          h(HeroCard, { key: 'hero', report: data, t }),
        ]
        if (Array.isArray(data.causes) && data.causes.length > 0) {
          nodes.push(h(CausesSection, { key: 'causes', causes: data.causes, t }))
        }
        if (data.findings.length > 0) {
          nodes.push(h(FindingsSection, { key: 'findings', findings: data.findings, t }))
        }
        if (primary !== null) {
          nodes.push(h(SlowCallsSection, { key: 'slow', report: data, t }))
          nodes.push(h(ToolBreakdownSection, { key: 'tools', tools: data.toolBreakdown, t }))
          nodes.push(h(StepTimelineSection, { key: `steps:${primary.turn === null ? 'x' : primary.turn}`, report: data, t }))
          nodes.push(h(JobsSection, { key: 'jobs', jobs: primary.backgroundJobs, t }))
          nodes.push(h(SubagentsSection, { key: 'subagents', subagents: primary.subagents, t }))
          nodes.push(h(CompactionsSection, { key: 'compactions', compactions: primary.compactions, turnDurationMs: primary.durationMs, t }))
          nodes.push(h(StatsSection, { key: 'stats', report: data, t }))
        }
        return nodes
      }

      let content
      if (report !== null) {
        content = h(
          React.Fragment,
          null,
          error !== null ? h(ErrorPanel, { error, t, onRetry, onCandidate, full: false }) : null,
          renderReport(report),
        )
      } else if (busy) {
        content = h(LoadingState, { t })
      } else if (error !== null) {
        content = h(ErrorPanel, { error, t, onRetry, onCandidate, full: true })
      } else {
        content = h(IdleState, { t })
      }

      let tabsRow = null
      if (tabs.length > 0) {
        if (compactTurns) {
          tabsRow = h(
            'div',
            { className: 'dshsd-turns-row', 'data-session-doctor-turn-mode': 'select' },
            h(
              'div',
              { className: 'dshsd-turn-picker' },
              h('label', { className: 'dshsd-turns-caption', htmlFor: ids.turnSelect }, tr(t, 'tabs.caption')),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshsd-icon-btn dshsd-turn-step dshsd-turn-prev',
                  'aria-label': tr(t, 'tabs.prev'),
                  title: tr(t, 'tabs.prev'),
                  disabled: pickerIndex <= 0,
                  'data-session-doctor-turn-prev': 'true',
                  onClick: () => {
                    const target = pickerIndex > 0 ? tabs[pickerIndex - 1] : null
                    if (target) onSelectTurn(target.turn)
                  },
                },
                h(ChevronIcon, { size: 15 }),
              ),
              h(
                'div',
                { className: 'dshsd-turn-select-wrap' },
                h(
                  'select',
                  {
                    id: ids.turnSelect,
                    className: 'dshsd-turn-select',
                    value: pickerTurn === null ? '' : String(pickerTurn),
                    'aria-busy': busy ? 'true' : undefined,
                    'data-session-doctor-turn-select': 'true',
                    onChange: (event) => {
                      const value = Number(event && event.target ? event.target.value : '')
                      if (Number.isInteger(value) && value > 0) onSelectTurn(value)
                    },
                  },
                  tabs.map((turn) => h('option', { key: turn.turn, value: String(turn.turn) }, turnOptionText(turn))),
                ),
                h('span', { className: 'dshsd-turn-select-chevron', 'aria-hidden': 'true' }, h(ChevronIcon, { size: 14 })),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshsd-icon-btn dshsd-turn-step dshsd-turn-next',
                  'aria-label': tr(t, 'tabs.next'),
                  title: tr(t, 'tabs.next'),
                  disabled: pickerIndex < 0 || pickerIndex >= tabs.length - 1,
                  'data-session-doctor-turn-next': 'true',
                  onClick: () => {
                    const target = pickerIndex >= 0 && pickerIndex < tabs.length - 1 ? tabs[pickerIndex + 1] : null
                    if (target) onSelectTurn(target.turn)
                  },
                },
                h(ChevronIcon, { size: 15 }),
              ),
            ),
            h(
              'p',
              { className: 'dshsd-turns-meta', 'data-session-doctor-turn-meta': 'true' },
              busy ? h('span', { className: 'dshsd-tab-spinner dshsd-spin', 'aria-hidden': 'true' }) : null,
              h(
                'span',
                null,
                [tr(t, 'tabs.count', { count: formatCount(tabs.length) }), turnLoadingNote || reasonNote]
                  .filter((part) => part.length > 0)
                  .join(' · '),
              ),
            ),
          )
        } else {
          tabsRow = h(
            'div',
            { className: 'dshsd-tabs-row', 'data-session-doctor-turn-mode': 'pills' },
            h(
              'div',
              { className: 'dshsd-tabs', role: 'tablist', 'aria-label': tr(t, 'tabs.label') },
              tabs.map((turn, index) => {
                const selected = activeTurn === turn.turn
                const pending = busy === true && pendingTurn === turn.turn
                const label = tr(t, 'tabs.turn', { n: turn.turn })
                const statusLabel = turn.status ? turnStatusInfo(turn.status, t).label : ''
                const tip = `${label} · ${formatDuration(turn.durationMs)}${statusLabel ? ` · ${statusLabel}` : ''}`
                return h(
                  'button',
                  {
                    key: turn.turn,
                    ref: (el) => {
                      tabRefsRef.current[String(turn.turn)] = el
                    },
                    type: 'button',
                    role: 'tab',
                    id: tabId(turn.turn),
                    'aria-selected': selected ? 'true' : 'false',
                    'aria-controls': ids.tabpanel,
                    tabIndex: turn.turn === focusableTurn ? 0 : -1,
                    className: `dshsd-tab${selected ? ' is-active' : ''}${pending ? ' is-pending' : ''}`,
                    title: tip,
                    'data-turn': turn.turn,
                    'aria-busy': pending ? 'true' : undefined,
                    onClick: (event) => onSelectTurn(turn.turn, event),
                    onKeyDown: (event) => onTabKeyDown(event, index),
                  },
                  h('span', { className: 'dshsd-tab-label' }, label),
                  pending ? h('span', { className: 'dshsd-tab-spinner dshsd-spin', 'aria-hidden': 'true' }) : null,
                )
              }),
            ),
            reasonNote ? h('p', { className: 'dshsd-tabs-note' }, reasonNote) : null,
          )
        }
      }

      return h(
        'div',
        { className: 'dshsd-layer', 'data-session-doctor-layer': 'true' },
        h('div', { ref: maskRef, className: 'dshsd-mask', 'aria-hidden': 'true', onClick: onMaskClick }),
        h(
          'div',
          {
            ref: dialogRef,
            id: PANEL_DOM_ID,
            className: 'dshsd-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': ids.title,
            'aria-describedby': ids.desc,
            tabIndex: -1,
            'data-session-doctor-panel': sessionId,
            'data-session-doctor-state': dialogState,
          },
          h(
            'header',
            { className: 'dshsd-header' },
            h('span', { className: 'dshsd-mark', 'aria-hidden': 'true' }, h(StethoscopeIcon, { size: 18 })),
            h(
              'div',
              { className: 'dshsd-headings' },
              h('h2', { id: ids.title, className: 'dshsd-title' }, tr(t, 'panel.title')),
              h('p', { id: ids.desc, className: 'dshsd-subtitle' }, tr(t, 'panel.subtitle')),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshsd-icon-btn',
                'aria-label': tr(t, 'panel.close'),
                title: tr(t, 'panel.close'),
                'data-session-doctor-close': 'true',
                onClick: () => panelStore.close(),
              },
              h(CloseIcon, { size: 18 }),
            ),
          ),
          h(
            'form',
            { className: 'dshsd-controls', onSubmit: submitRequest, noValidate: true },
            h('label', { className: 'dshsd-sr-only', htmlFor: ids.input }, tr(t, 'controls.inputLabel')),
            h(
              'div',
              { className: 'dshsd-controls-row' },
              h('input', {
                id: ids.input,
                ref: inputRef,
                className: `dshsd-input${inputError !== '' ? ' is-invalid' : ''}`,
                type: 'text',
                value: input,
                onChange: onChangeInput,
                placeholder: tr(t, 'controls.placeholder'),
                autoComplete: 'off',
                autoCorrect: 'off',
                autoCapitalize: 'off',
                spellCheck: false,
                dir: 'ltr',
                maxLength: 256,
                'aria-invalid': inputError !== '' ? 'true' : undefined,
                'aria-describedby': inputDescribedBy,
                'data-session-doctor-input': 'true',
              }),
              h(
                'button',
                {
                  type: 'submit',
                  className: 'dshsd-btn dshsd-btn-primary',
                  'aria-busy': busy ? 'true' : undefined,
                  'data-session-doctor-submit': 'true',
                },
                busy ? h(RefreshIcon, { size: 15, spin: true }) : sameTarget ? h(RefreshIcon, { size: 15 }) : h(PulseIcon, { size: 15 }),
                h('span', null, submitLabel),
              ),
            ),
            h('p', { id: ids.hint, className: 'dshsd-input-hint' }, tr(t, 'controls.inputHint')),
            inputError !== ''
              ? h('p', { id: ids.inputError, className: 'dshsd-input-error', role: 'alert' }, inputError)
              : null,
          ),
          h('div', { className: `dshsd-progress${busy ? ' is-active' : ''}`, 'aria-hidden': 'true' }, h('span')),
          tabsRow,
          h(
            'div',
            {
              ref: contentRef,
              className: 'dshsd-content',
              id: ids.tabpanel,
              role: tabs.length > 0 && report !== null ? (compactTurns ? 'region' : 'tabpanel') : undefined,
              'aria-labelledby': tabs.length > 0 && report !== null && !compactTurns && activeTurn !== null ? tabId(activeTurn) : undefined,
              'aria-label': tabs.length > 0 && report !== null
                ? (compactTurns ? tr(t, 'tabs.report') : activeTurn === null ? tr(t, 'tabs.label') : undefined)
                : undefined,
              'aria-busy': busy ? 'true' : undefined,
              'data-session-doctor-content': 'true',
            },
            content,
          ),
          h(
            'footer',
            { className: 'dshsd-footer' },
            h(
              'div',
              { className: 'dshsd-footer-info' },
              h('span', { className: 'dshsd-footer-hint' }, tr(t, canAct ? 'footer.hint' : 'footer.disabledHint')),
              generatedAt ? h('span', { className: 'dshsd-footer-meta' }, tr(t, 'footer.generatedAt', { time: generatedAt })) : null,
              copyState === 'failed' ? h('span', { className: 'dshsd-footer-error', 'data-session-doctor-copy-error': 'true' }, tr(t, 'footer.copyFailed')) : null,
              downloadState === 'failed' ? h('span', { className: 'dshsd-footer-error', 'data-session-doctor-download-error': 'true' }, tr(t, 'footer.downloadFailed')) : null,
            ),
            h(
              'div',
              { className: 'dshsd-footer-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshsd-btn dshsd-btn-default',
                  disabled: !canAct,
                  'data-action-state': copyState === 'done' ? 'done' : undefined,
                  'data-session-doctor-copy': 'true',
                  title: canAct ? (copyState === 'done' ? tr(t, 'footer.copyDone') : tr(t, 'footer.copy')) : tr(t, 'footer.disabledHint'),
                  onClick: onCopy,
                },
                copyState === 'done' ? h(CheckIcon, { size: 14 }) : h(CopyIcon, { size: 14 }),
                h('span', null, copyState === 'done' ? tr(t, 'footer.copyDone') : tr(t, 'footer.copy')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshsd-btn dshsd-btn-default',
                  disabled: !canAct,
                  'data-action-state': downloadState === 'done' ? 'done' : undefined,
                  'data-session-doctor-download': 'true',
                  title: canAct ? tr(t, 'footer.download') : tr(t, 'footer.disabledHint'),
                  onClick: onDownload,
                },
                downloadState === 'done' ? h(CheckIcon, { size: 14 }) : h(DownloadIcon, { size: 14 }),
                h('span', null, downloadState === 'done' ? tr(t, 'footer.downloadDone') : tr(t, 'footer.download')),
              ),
            ),
          ),
          h('span', { className: 'dshsd-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-session-doctor-live': 'true' }, announce),
        ),
      )
    }

    // ---------------------------------------------------------------- plugin ---
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'session-doctor: dictionaries')
        ctx.effect(() => () => panelStore.reset(), 'session-doctor: panel store')
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: ENTRY_ID,
              order: 20,
              locale: NS,
            },
            SessionDoctorTrigger,
          ),
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: PANEL_ID,
              order: 110,
              locale: NS,
            },
            SessionDoctorOverlay,
          ),
        )
      },
      // Exported for offline verification only; the module loader reads apply/inject.
      NS,
      ENTRY_ID,
      PANEL_ID,
      PANEL_DOM_ID,
      ENDPOINT,
      CSS_TEXT,
      messages: { zh: ZH, en: EN },
      store: panelStore,
      endpointUrl,
      requestReport,
      interpretResponse,
      normalizeReport,
      normalizeCandidates,
      normalizeFinding,
      normalizeCause,
      normalizeEvidence,
      normalizeSession,
      normalizeTurn,
      normalizePrimary,
      normalizeSignals,
      normalizeToolBreakdown,
      normalizeThresholds,
      normalizeTotals,
      normalizeSelection,
      FINDING_PARAM_TYPES,
      CAUSE_PARAM_TYPES,
      findingCopy,
      causeCopy,
      formatFindingParams,
      pickVerdict,
      severityTone,
      severityLabel,
      categoryLabel,
      turnStatusInfo,
      callStatusInfo,
      jobStatusInfo,
      subagentStatusInfo,
      describeError,
      targetMatchesInput,
      isUsableControl,
      announceOnChange: announcementText,
      formatDuration,
      formatPercent,
      formatBytes,
      formatCount,
      formatDateTime,
      formatClock,
      isoTime,
      interpolateText,
      reportFilename,
      sanitizeFilenamePart,
      SessionDoctorTrigger,
      SessionDoctorOverlay,
      SessionDoctorDialog,
    }
  },
})

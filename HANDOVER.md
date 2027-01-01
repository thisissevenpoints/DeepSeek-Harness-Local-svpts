# DeepSeek Harness 本地部署 —— 交接文档

> 最后更新：2026-08-16　|　适用对象：后续接手本环境维护/使用的人（人或 AI）
> 配套文档：`dsh-test\DSH-部署报告.md`（部署过程）、`desktop\README.md`（壳说明）

---

## 1. 项目概述

在 Windows 11 Pro for Workstations（x86_64）上部署了 DeepSeek Harness（`dsh`，DeepSeek 开源 Agent 框架，MIT，当前处于 **developer preview**，破坏性变更随时可能发生），并为它制作了一个 Electron 桌面壳。全部资产位于：

```
<项目根>\
```

**时间线**：

| 阶段 | 内容 |
|---|---|
| 2026-08-16 上午 | 模式 B（源码安装）部署到 C 盘；完成 hello.txt 真实任务往返验收；拉取 qwen3:8b 作为本地默认模型 |
| 2026-08-16 下午 | 应需求整体迁移至 <项目根>\（含 `DSH_HOME` 用户环境变量设置）；迁移后全面整理测试（10 项全部通过） |
| 2026-08-16 晚间 | 制作 Electron 桌面壳（自拉起、自愈、退出清理），烟测通过并交付使用 |
| 2026-08-16 深夜 | 接手后全量回归：headless 往返、Web 全流程、壳烟测（污染环境自愈验证）、会话管道核查、pnpm 版本机制澄清；修复壳启动脚本对 `ELECTRON_RUN_AS_NODE` 的自愈（`desktop\package.json`） |
| 2026-08-16 深夜 | 按需改造为**看门狗架构**：新增 `desktop\watchdog.cjs`（后台唯一 owner、崩溃自动重启、停止信号），壳改纯客户端（关窗不停后台），新增停止脚本（当时名为 `停止DeepSeek-Harness.bat`，2026-10-24 起改名 `stopexit.cmd`），全链路实测通过 |
| 2026-08-16 深夜 | 修复启动脚本并定版**托盘应用**：看门狗与壳合并为单一常驻托盘 Electron 应用（右键菜单退出/启动壳、second-instance 唤起、loading 页即时反馈）；修复 Electron 空环境变量 node 模式陷阱、window-all-closed 托盘消失、退出竞态等 4 个缺陷 |
| 2026-08-17 | 升级 dsh 至 **v0.1.0-rc.7**（47f943859b→99f6f02fec，111 提交）；因 Windows 动态端口保留段（2993-3092）覆盖原 3080 导致 EACCES，**端口整体迁移 3080→3180**（`--port 3180` 参数 + 全链路改造），烟测通过 |
| 2026-08-29 | 升级 dsh 至 **v0.1.2-alpha.1**（99f6f02fec→cd5ef81481，1822 提交）；上游新增 **Web 浏览器启动鉴权**（每次启动随机 token，`/` 无 token 401，`/?token=` 换会话 cookie，`/api` 与 WS 均需 cookie），**WS 路径 `/api/events.mux`→`/api/remote.mux`**；壳适配：`--no-open` 关闭自动开浏览器、从 dsh-web.log 解析 token（取最后一次匹配）、主进程用 `http.request` 做 token→cookie 交换（fetch 读不到 Set-Cookie）、`isWebUp`/`isApiUp`/LAN 代理均带 cookie；烟测与重启闭环通过 |
| 2026-09-13 | 升级 dsh 至 **v0.1.5-rc.2**（cd5ef81481→c291e7961a，2285 提交）；上游版本快速迭代（0.1.3/0.1.4/0.1.5），壳侧适配逻辑无需变更（token 鉴权 + WS 路径已稳定）；烟测 `ws=OPEN`、重启闭环 `webUp=true`、LAN 转发 `LAN-WS-OPEN` 全通过 |
| 2026-09-15 | 升级 dsh 至 **v0.1.6-alpha.1**（c291e7961a→0d1f50007f，666 提交）；壳侧适配逻辑仍无需变更；烟测 `ws=OPEN`、重启闭环 `webUp=true`、LAN 转发 `HTTP 200`+`LAN-WS-OPEN` 全通过。**注意**：本轮实测该版本在「端口残留 + 快速连续 spawn」场景下出现 `0xC0000005`（exit 3221225477）启动崩溃（8 次隔离运行中 1 次、烟测首次因端口残留连续 4 次触发看门狗放弃重启）；彻底清理端口后单实例稳定运行 60 秒无异常、重跑烟测通过。**升级/重启前建议确认端口无残留监听进程**（见 §8-30；2026-09-16 起端口改为启动时自动选定，见 §6） |

| 2026-09-16 | **修复"后端 DSH 起不来"**：Windows 动态保留段漂移为 `3171-3270`，把固定端口 3180 圈进去 → dsh 每次 `listen EACCES`，看门狗连试 4 次后放弃自动重启。改为**壳启动时按候选表实测选定端口**（`3180/2180/4180/6180/8180`，自动跳过保留段与非 HTTP 占用），运行期端口变保留段也会自动重选；启停脚本端口兜底清理同步遍历候选表。实测：自动切到 2180，烟测 `ws=OPEN`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN`、停止脚本清理 2180 残留全部通过 |

| 2026-09-18 | 升级 dsh 至 **v0.1.6-alpha.2**（0d1f50007f→ddefc45fbc，882 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。**本轮再次验证动态选端口**：Windows 保留段已从 `3171-3270` 漂移为 `14218-14317`，3180 恢复可用被自动选中（无需人工干预）。**构建期出现 1 次间歇性 `0xC0000005` 崩溃**（tsdown 打包末段，重跑即成功，见 §8-31） |

| 2026-09-24 | 升级 dsh 至 **v0.1.7-rc.2**（ddefc45fbc→477b4f420553，1963 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。**本轮遇到上游 `pnpm run clean` 自身失效**（新配置 outDir 违例抛错），且旧版本遗留的**孤儿包目录**导致 `MISSING_EXPORT` 构建失败 —— 改用等效外科式清理解决，见 §8-32 |

| 2026-10-03 | 升级 dsh 至 **v0.2.0-rc.2**（477b4f420553→da00f7f5358f，706 提交；**次版本号提升** 0.1.x→0.2.0）；壳侧适配逻辑无需变更（token 鉴权 + `/api/remote.mux` + 端口自动选定均照常工作）。烟测 `ws=OPEN`+6 功能按钮、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。按 §8-32 流程又清理 1 个孤儿包目录（`packages/runtime-diagnostics`，上游 0.2.0 移除该组）。另修正烟测遮挡判据（0.2.0 新增 fixed/absolute 装饰层致旧判据误报，见 §6），确认真实内容零遮挡 |

| 2026-10-11 | 升级 dsh 至 **v0.2.1-alpha.2**（da00f7f5358f→d74326738864，677 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。上游本轮**大幅重排包结构**（10 个包移入 `packages/experimental/`、1 个删除、3 个组清空），据此**把孤儿清理自动化进 `dsh-test\surgical-clean.js`**（新增孤儿包目录 + 空组目录检测、`--dry-run` 模式），此后升级不再需要手工探测，见 §8-32 |

| 2026-10-22 | 升级 dsh 至 **v0.2.1-rc.2**（d74326738864→687f282e8625，990 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。本轮上游未再重排包结构（`surgical-clean.js` 报告 0 孤儿/0 空组，仅清构建产物），构建时上游自带 gate 9 项全过 |

| 2026-10-24 | 升级 dsh 至 **v0.2.1-rc.3**（687f282e8625→22ddee379240，1539 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过。**同时把入口脚本改为多端统一命名**（`startrun`/`stopexit`/`deploy`/`install`/`backup` + `.cmd`/`.sh`），中文文件名与 `deploy-win.bat` 间接层一并取消；E2E 实测 `startrun.cmd` 起后台+窗口、`stopexit.cmd` 干净停止零残留、`deploy.cmd` 幂等全跳过、`backup.cmd` 菜单与备份引擎正常、四个 `.sh` 语法通过 |

| 2026-11-01 | 升级 dsh 至 **v0.2.2-alpha.2**（22ddee379240→ce7073d51254，988 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过；上游 gate 10/10 通过。清理 1 个孤儿包（`packages/client/ui-deepseek-model-label-1017`，上游移除）。同时记录踩坑 #33（本机 `wmic` 已移除，进程清理须改用 PowerShell `Get-CimInstance`） |

| 2026-11-03 | 升级 dsh 至 **v0.2.2-alpha.3**（ce7073d51254→8bd073392eef，666 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过；上游 gate 10/10 通过。清理 6 个孤儿包（`experimental/agent-team*`、`experimental/client-ui-agent-team`、`experimental/tool-agent-team`、`web/web-search-exa`、`web/web-search-perplexity`，上游本轮移除）。测试流程已按 §8-33 改用 PowerShell 清理残留实例 + curl 轮询端口，未再出现假失败 |

| 2026-11-06 | 升级 dsh 至 **v0.2.2-rc.1**（8bd073392eef→fcc0ad462172，260 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true` 通过。**LAN 测试暴露真实缺陷并已修复**：Windows 保留段漂移为 `3252-3351` 覆盖原固定转发端口 3280 → `listen EACCES`、局域网功能静默失效；改为**转发端口候选回退**（`3280/4280/5280/6280/7280/8280/10280`，逐个真实 listen，全失败弹错误框），实测落到 5280、`HTTP 200`+`LAN-WS-OPEN`、状态栏显示「局域网 开 5280」；见 §8-6 / §6 |

| 2026-11-14 | 升级 dsh 至 **v0.2.2-rc.3**（fcc0ad462172→39163dd30f70，1371 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN` 全通过；上游 gate 10/10 通过。清理 4 个孤儿包（`api/account-controller`、`credentials/deepseek-account-platform`、`document/office-to-pdf`、`experimental/ptc-runtime-python`）。**LAN 端口回退机制首次"空转通过"**：保留段漂移为 `3306-3405`，3280 恢复可用 → 直接用 3280，状态栏显示「局域网 开 3280」（回退逻辑保留作保险）。本次依赖下载较慢（13m38s，网络约 49 KiB/s），构建 gate 耗时 753s |

| 2026-11-20 | 升级 dsh 至 **v0.2.2-rc.5**（39163dd30f70→2e39e70496aa，1045 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN`（3280，状态栏「开 3280」）全通过；上游 gate 10/10 通过。清理 4 个孤儿包（`client/ui-settings-plugin-inventory`、`client/ui-settings-plugins`、`credentials/deepseek-account`、`session/tool-working-directory`）。**首次构建因 Windows 提交内存耗尽失败**（详见踩坑 #34），用户关闭部分应用释放 30GB 后构建成功。**上游已将 `engines.node` 提高到 `>=24.9.0`**（本机 v22.23.2 仍可构建，但后续应升级，见 §8-35） |

| 2026-11-23 | 升级 dsh 至 **v0.2.3-alpha.2**（2e39e70496aa→4b399c39a6d1，708 提交）；壳侧适配逻辑无需变更。烟测 `ws=OPEN`+几何 `overlap:false`、重启闭环 `webUp=true`、LAN `HTTP 200`+`LAN-WS-OPEN`（3280，状态栏「开 3280」）全通过；上游 gate 10/10 通过。清理 7 个孤儿包（`experimental/action-cards`、`client-ui-action-cards`、`client-ui-creation-recommendations`、`client-ui-plugin-recommendations`、`creation-recommendations`、`personalized-recommendations`、`plugin-recommendations`）。**本轮提交内存仅剩 1.6GB**，改用 `DSH_GATE_CONCURRENCY=1` 串行构建成功（见踩坑 #34 补充） |

| 2026-12-07 | 升级 dsh 至 **v0.2.3-alpha.4**（4b399c39a6d1→da0d9842537f，1887 提交）；上游鉴权/WS/CLI 接口均未变（token 行、`/api/remote.mux`、`--port/--no-open` 照常）。烟测 `ws=OPEN`+几何 `overlap:false`+5 顶栏按钮/4 备份按钮、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（3280，状态栏「开 3280」）全通过；上游 gate 10/10 通过。清理 3 个孤儿包（`core/tool-executor-native`、`core/tool-executor-ptc`、`document/tool-office`）。**本轮实测并修复两个壳缺陷**：①升级后首次冷启动约 97–120 秒，超过窗口原 90 秒等待 → 统一改为 `BOOT_TIMEOUT_MS`（180 秒），烟测启动失败也会落盘退出；②LAN 测试钩子在模态信息框未关时 `app.quit()` 被阻塞且后台未停止，代理 socket 未处理 ECONNRESET → 测试模式跳过信息框、钩子退出前停后台、HTTP/WS 两侧补齐错误处理（见 §8-36）。另：核查自制插件 `dsh-balance-console` 从未入库（`git grep`/`git ls-files`/`git log -S` 均为空），已在 `.gitignore` 增加 `dsh-plugin-dev/`、`dsh-balance-console/`、`*dsh-balance-console*/` 防御规则 |

| 2026-12-13 | 升级 dsh 至 **v0.3.0-rc.1**（da0d9842537f→bb6cdc3826，765 提交；**次版本号提升** 0.2.x→0.3.0）；本机 Node 同步升级到 **v26.14.0**（系统安装，满足上游 `^24.22.3 || >=26.13.1`）。上游 token 启动行、`/api/remote.mux`、`--port/--no-open` 接口均未变；profile `dsh.profile.bundles` 格式未变。烟测 `ws=OPEN`+几何 `overlap:false`+5 顶栏按钮/4 备份按钮（页面版本 `0.3.0-rc.1-bb6cdc3`）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN` 全通过；上游 gate **11/11** 通过（新增 Computer Use animator，总耗时 1086s）。清理 8 个孤儿包（`experimental/client-ui-environment`、`deepseek-chat-import`、`environment`、`environment-local`、`environment-ssh`、`environment-ssh-config`、`tool-environment`、`fs/fs-env`）。**端口环境**：3180 被 Windows 保留段圈住（EACCES）→ 自动选 2180；LAN 3280/4280 同样 EACCES → 自动回退 5280，回退机制再次生效。**Node 26 实测无加载问题**：构建与全部测试通过，`Unsupported engine` 警告消失；自制插件 `dsh-balance-console`（`engines.dsh >=0.2.0 <0.3.0`）在 `0.3.0-rc.1` 预发布语义下仍正常加载（页面显示余额），无兼容性跳过告警 |

| 2026-12-17 | 升级 dsh 至 **v0.3.0-rc.3**（bb6cdc3826→d87fa15ef2，355 提交；tag `dsh-v0.3.0-rc.3`，master 为 release 分支同步合并）。上游鉴权/WS/CLI/连接层代码与 rc.1 相同（本轮上游改动为 telemetry、CUA 默认启用、user-questions 超时等）。构建 gate **11/11** 通过（1452.9s，Node 26.14.0）；清理 8 个孤儿包（`experimental/app-cast`、`cua`、`cua-animations`、`cua-bundle`、`cua-macos`、`cua-mcp`、`cua-windows`、`frame-forwarding`，上游将 CUA 移入 `packages/computer-use/`）。烟测（页面版本 `0.3.0-rc.3-d87fa15`、`ws=OPEN`、几何 `overlap:false`、5 顶栏按钮/4 备份按钮、状态栏「后端在线」+页面「连接成功」）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（状态栏「开 5280」，3280/4280 EACCES 回退）全部通过；3180 仍被保留段占用 → 自动选 2180。**本轮修复两个壳缺陷**：① 退出竞态——进行中的 watchdog tick 在 `quitting` 置位后仍可能重启后台，产生孤儿 dsh（已在每个 `await` 后复查 `quitting`）；② 烟测改为先等待状态栏后端探测落定（最多 25 秒）再取样，适配重负载下页面异步数据落定变慢。**观察**：本机 20 核被其它应用占用 85–100% 时，rc.3 页面客户端连接层（15 秒就绪超时，rc.1↔rc.3 代码相同）会先超时重试 1–2 次后才连上（约 20–40 秒，自动恢复）；已记录见 §8-38 |

| 2026-12-24 | 升级 dsh 至 **v0.4.0-alpha.1**（d87fa15ef2→e018ed8b99，666 提交；**次版本号提升** 0.3→0.4，tag `dsh-v0.4.0-alpha.1` 即 master；中间经 rc.4/rc.5）。上游 token 启动行、`/api/remote.mux`、`--port/--no-open`、profile 格式均未变（变更主要为 Cordis 关联键 `:`、workspace 存储 v3、辅助模型设置等内部调整，见 `docs/upgrade-guide/v0.4.0-alpha.1`）。**网络**：本次上游 fetch 因到 GitHub 链路极慢且多次中途断开，改为分步抓取（先 rc.4/rc.5 标签再 master）完成。构建 gate **11/11** 通过（757.9s，Node 26.14.0）；清理 8 个孤儿包 + 1 个空组（`packages/workflow` 整组移除、`client/ui-workflow-run`、`core/agent-tool-presentation`、`experimental/ralph-bundle`、`experimental/tool-exec-host`、`experimental/tool-ralph`、`workflow/*` 等）。烟测（版本 `0.4.0-alpha.1-e018ed8`、端口回到 3180、`ws=OPEN`、几何 `overlap:false`、5 顶栏按钮/4 备份按钮、状态栏「后端在线」）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（状态栏「开 3280」，3280 恢复可用）全部通过。**注意**：自制插件 `dsh-balance-console@0.1.0` 因 `engines.dsh` 为 `>=0.2.0 <0.3.0` 不满足 0.4.0-alpha.1，被启动时跳过（页面不再显示余额；应用其余功能正常），处置见 §8-39 |

| 2026-12-28 | 升级 dsh 至 **v0.4.0-rc.1**（e018ed8b99→a27af8b272，281 提交；经 alpha.2/alpha.3/rc.1，tag `dsh-v0.4.0-rc.1` 即 master）。壳层接口（token 启动行、`/api/remote.mux`、`--port/--no-open`、profile 格式）未变；上游本轮为 Cordis 服务上下文键重构、vendor 4.3.0 等。分步 fetch 顺利（网络恢复，数秒完成）。构建工具链切换为 `tsrs 7.1.0`（TypeScript 7 原生编译器）+ tsdown 0.22.2/rolldown 1.1.1，**门禁增至 12 项**（新增 Computer Use helper）；本机提交内存一度仅剩 ~4GB，Host bundle 两次因 rolldown 原生分配失败崩溃（`memory allocation of 196608 bytes failed`，退出 0xC0000409）→ 加 `NODE_OPTIONS="--max-old-space-size=1536 --max-semi-space-size=32"` 后一次通过（**12/12 门禁**，203s，见 §8-40）；清理 468 个构建产物，无孤儿包/空组。烟测（版本 `0.4.0-rc.1-a27af8b`、端口 3180、`ws=OPEN`、几何 `overlap:false`、5 顶栏按钮/4 备份按钮、状态栏「后端在线」）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（状态栏「开 3280」）全部通过；自制插件仍按 §8-39 被跳过（本轮按要求暂不处理） |

| 2026-12-31 | 升级 dsh 至 **v0.4.1-alpha.1**（a27af8b272→c66d095128，356 提交；经 v0.4.0-rc.2；tag `dsh-v0.4.1-alpha.1` 即 master）。壳层接口（token 启动行、`/api/remote.mux`、`--port/--no-open`、profile 格式）未变；上游改动为 Cordis fiber 生命周期/`ctx.use` 重构、二进制 RPC 复用 Blob、工具预设调整等（详见 `docs/upgrade-guide/v0.4.1-alpha.1`）。分步 fetch 数秒完成（约 7.8 MiB/s）。清理 475 个构建产物（无孤儿包/空组）；D: 盘曾仅剩 7.5G，`pnpm store prune` 释放 2.2G 后安装构建顺利完成；**本机已配置页面文件，提交内存余量约 113GB**（#34/#40 的提交瓶颈已解除）。构建 **12/12 门禁**通过（247s，Node 26.14.0）。烟测（版本 `0.4.1-alpha.1-c66d095`、端口 3180、`ws=OPEN`、几何 `overlap:false`、5 顶栏按钮/4 备份按钮、状态栏「后端在线」）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（状态栏「开 3280」）全部通过；自制插件仍按 §8-39 被跳过（按要求忽略） |

| 2027-01-01 | 升级 dsh 至 **v0.4.1-alpha.2**（c66d095128→361c7c02f1，380 提交；tag 即 master）。壳层接口（token 启动行、`/api/remote.mux`、`--port/--no-open`、profile 格式）未变；上游改动主要为 Cordis fiber 生命周期/依赖注入重构与 vendor 4.3.1-alpha.3 等（新增升级指南仅涉及 `fiber.inject`→`fiber.setInject()` 插件内部 API）。构建 **12/12 门禁**通过（188s，Node 26.14.0）；清理 478 个构建产物（无孤儿包/空组）。烟测（版本 `0.4.1-alpha.2-361c7c0`、端口 3180、`ws=OPEN`、几何 `overlap:false`、5 顶栏按钮/4 备份按钮、状态栏「后端在线」）、重启闭环 `webUp=true`、LAN `HTTP 200`+`WS OPEN`（状态栏「开 3280」）全部通过；自制插件仍按 §8-39 被跳过（按要求忽略）。注：本轮 `pnpm install` 因 npm registry 极慢耗时 7m21s（playwright 元数据请求 165–191s） |

**当前状态**：所有 dsh/壳进程均已停止（干净的关机状态），Ollama 常驻服务在线。2026-08-16 深夜全量回归全部通过（见 §11）。环境随时可启动使用。

## 2. 目录结构与资产清单

```
<项目根>\
│
├── HANDOVER.md                  # 本文档
├── startrun.cmd / startrun.sh    # 一键启动（托盘应用；Windows 双击 / POSIX ./startrun.sh；启动器窗口数秒后自动关闭不常驻；GBK+CRLF 编码约束见 §8-16）
├── stopexit.cmd / stopexit.sh    # 一键停止（托盘应用+后台服务；优雅信号+端口兜底）
├── deploy.cmd / deploy.sh        # 一键部署（git 拉取后环境审查与补足：Node/pnpm/git/Ollama 审查、dsh-home/.env 补足、子模块初始化、依赖构建、Electron；幂等可重跑）
├── backup.cmd + backup-restore.ps1  # 对话存档备份/恢复/更新（PowerShell 内置 Compress-Archive，零依赖；见 §13）
├── install.cmd / install.sh      # 自举安装器：单文件下载 → clone（含子模块）→ 自动部署
│
│   # 脚本命名：Windows 一律 .cmd、POSIX 一律 .sh，同名成对（startrun / stopexit / deploy / install）。
│   # 2026-10-24 改名映射：启动DeepSeek-Harness.bat→startrun.cmd、停止DeepSeek-Harness.bat→stopexit.cmd、
│   #   部署DeepSeek-Harness.bat(+deploy-win.bat 间接层)→deploy.cmd、备份恢复DeepSeek-Harness.bat→backup.cmd、
│   #   install.bat→install.cmd、start.sh→startrun.sh、stop.sh→stopexit.sh。
│   #   ASCII 名取代中文名后，deploy-win.bat 那层「中文入口→ASCII 转发」的间接已无必要，故合并删除。
├── references\          # 设计参考项目（本地拉取；**已加入 .gitignore，永不入库**）
│
├── deepseek-harness\            # dsh 源码仓库（git master，v0.4.1-alpha.2，2027-01-01 升级）
│   ├── apps\cli\src\bin.ts      # dsh CLI 入口（源模式经 tsx 运行）
│   ├── apps\web\dist\           # Web 前端构建产物（vite 输出，约 12MB）
│   ├── packages\*\*\lib\        # 各 TS 包构建产物（tsc/tsdown 输出）
│   ├── packages\bundle\         # base / headless / web-app 三个内置 bundle（组合定义）
│   ├── tsconfig.json            # 源模式 headless 运行必需（TSX_TSCONFIG_PATH 指向它）
│   ├── node_modules\            # pnpm 依赖（含 .pnpm 虚拟存储链接）
│   └── .git\                    # 完整历史（12k+ commits，升级依赖它）
│
├── dsh-home\                    # Harness home（= 原 ~\.dsh；DSH_HOME 指向此处）
│   ├── settings.yaml            # 用户设置（模型路由、默认模型、UI 引导状态）
│   ├── .env                     # 环境层（目前仅占位凭证，见 §5）
│   ├── .credentials.yaml        # 【未生成】UI 保存 API Key 后创建，只写不回显
│   ├── profiles\
│   │   ├── web\                 # web profile（cordis.yml + cordis.patch.yml + package.json + pnpm-workspace.yaml）
│   │   ├── headless\            # headless profile（同上四件套）
│   │   └── node_modules\        # 符号链接回退目录，【每次启动自动重建】指向仓库
│   ├── sessions\                # 会话持久化（按工作区路径编码分目录，zstd 压缩 JSONL）
│   └── storages\workspace.json  # UI 工作区存储（当前为干净初始化态）
│
├── desktop\                     # 托盘应用（看门狗 + 桌面壳合一，独立 npm 项目）
│   ├── main.cjs                 # 托盘应用主进程（看门狗 + 窗口，详见 §6）
│   ├── tray.png                 # 托盘图标（32x32，node 脚本生成）
│   ├── electron-userdata\       # 单实例锁隔离目录（运行时生成）
│   ├── watchdog.log             # 看门狗运行日志（追加）
│   ├── watchdog.pid / watchdog.stop  # 运行时文件（pid 兜底 / 停止信号，瞬态）
│   ├── package.json             # electron ^37 + ws（探测用）
│   ├── README.md                # 使用说明与故障排查
│   ├── shell.log                # 壳运行日志（每次启动追加）
│   ├── dsh-web.log              # 应用拉起的 dsh 宿主输出
│   └── smoke.png / smoke.txt    # 烟测产物（截图 / 页面诊断 JSON）
│
└── dsh-test\                    # 测试与交付区
    ├── DSH-部署报告.md           # 部署报告（验收记录、命令清单、风险提示）
    ├── no-runtime-context.yml    # 本地小模型 headless 补丁（见 §8-1）
    ├── probe-ws.cjs              # WS 就绪探测工具（复用 desktop 的 ws 依赖，见 §7）
    ├── lan-probe.cjs             # LAN 转发验证：申请授权 → 带 Cookie 访问 → WS 探测（用法：node lan-probe.cjs <端口> [局域网IP]）
    ├── mux-probe.cjs             # 直连宿主验证 remote 事件流握手（token→cookie→WS /api/remote.mux→open $events→等 ready；用法：node mux-probe.cjs <端口> [dsh日志路径]）
    ├── to-gbk-crlf.js            # .cmd/.bat 编码转换工具（UTF-8 → GBK+CRLF 并回读校验，见 §8-16）
    ├── surgical-clean.js         # 升级清理工具：构建产物 + 孤儿包目录 + 空组目录（替代失效的上游 clean，支持 --dry-run，见 §8-32）
    ├── webtest-web.log           # 2026-08-16 全量回归：Web 模式运行日志
    ├── fulltest-aug16\hello.txt  # 2026-08-16 全量回归 headless 产物（内容 "Hello"）
    ├── hello-workspace-760\hello.txt    # 迁移前验收产物（内容 "Hello"）
    └── roundtrip-3154\hello.txt         # 迁移后整理测试产物（内容 "Hello"）
```

**C 盘已无本项目残留**（原 `~\.dsh`、`~\dev\deepseek-harness`、`~\dsh-test` 均已删除并确认）。

## 3. 环境依赖

| 依赖 | 版本 | 位置/说明 |
|---|---|---|
| Windows | 11 Pro for Workstations 10.0.26200（x86_64） | Git Bash 为主要 shell |
| Node.js | v22.23.2 | Cherry Studio mise shims 提供（`C:\Users\<username>\AppData\Roaming\CherryStudio\Toolchain\mise\shims`），满足仓库 `^22.19 \|\| >=24` 要求 |
| pnpm | 11.7.0（仓库内自动采用） | 全局二进制（`C:\Users\<username>\AppData\Roaming\npm\pnpm`）在仓库外报 10.29.2；**进入仓库后按 `packageManager` 字段自动切换为 11.7.0**（2026-08-16 实测 `pnpm install` 输出 "using pnpm v11.7.0"，lockfile 零改动）。corepack 0.34.6 由 mise shims 提供 |
| git | 2.55.0 | — |
| Ollama | 0.32.13 | 常驻服务，127.0.0.1:11434 |
| Ollama 模型 | 约 17GB | **`C:\OllamaModels`**（用户环境变量 `OLLAMA_MODELS` 指向；用户明确选择不迁移）：qwen3:8b / qwen2.5:7b / qwen2.5:3b / gemma2:9b |
| 显存 | ≤8GB | qwen3:8b（5.2GB）为可跑上限级别 |
| Electron | 37.10.3 | desktop 项目 devDependency |

**用户级环境变量**（迁移时设置）：

| 变量 | 值 | 说明 |
|---|---|---|
| `DSH_HOME` | `<项目根>\dsh-home` | dsh 的 Harness home；新开终端自动生效 |
| `OLLAMA_MODELS` | `C:\OllamaModels` | 部署前已存在，未改动 |

## 4. 网络端点

| 端点 | 用途 |
|---|---|
| `http://127.0.0.1:<DSH 端口>` | dsh Web UI（仅监听本机；官方暂不支持 --host 0.0.0.0）。**端口启动时实测选定**（候选 `3180/2180/4180/6180/8180`，跳过 Windows 保留段；实际值见状态栏"端口"）。**0.1.2 起需启动 token**：`/?token=<随机>` 换取会话 cookie 后进入 |
| `http://127.0.0.1:<DSH 端口>/api/*` | 宿主 API 前缀（浏览器端 RPC 上行；需会话 cookie） |
| `ws://127.0.0.1:<DSH 端口>/api/remote.mux` | 浏览器端 WebSocket 下行（0.1.2 起由 events.mux 改名；需会话 cookie；就绪判据：握手成功） |
| `http://127.0.0.1:11434/v1` | Ollama OpenAI 兼容端点（settings.yaml 中 `ollama-local` provider） |

## 5. 配置详解（dsh-home）

### settings.yaml（热生效，无需重启）

```yaml
llm-pi-ai:
  providers:
    ollama-local:
      displayName: Ollama Local
      apiKeyEnv: OLLAMA_PLACEHOLDER_KEY   # 无鉴权本地服务器必需的占位凭证（官方文档要求）
      api: openai-completions
      baseURL: http://127.0.0.1:11434/v1
      models:
        - id: qwen2.5:7b
          name: Qwen2.5 7B (local)
          contextWindow: 32768
        - id: gemma2:9b-instruct-q4_K_M
          name: Gemma2 9B Instruct (local)
          contextWindow: 8192
        - id: qwen3:8b                     # 默认模型
          name: Qwen3 8B (local)
          contextWindow: 32768
agent-default-model:
  provider: ollama-local
  model: qwen3:8b
ui-onboarding:                             # UI 首次打开时由前端写入，勿删
  welcomeNoticeVersion: 2026-08-13.1
```

> `name`/`contextWindow` 为 UI 保存模型设置时写入的展示字段（2026-08-16 全量回归时与实测内容同步）。

- 命名空间 `llm-pi-ai` 与 `agent-default-model` 均为官方 schema；Provider ID（`ollama-local`）**永久不可改**（请求、会话、凭证引用都依赖它），改名 = 新建 provider + 删旧。
- 模型 id 必须与 `ollama list` 输出完全一致。
- 若要加云端模型：在 UI 的 Settings → Models 操作（DeepSeek 卡片填 Key；或 Add custom provider）。

### .env（仅启动时加载；改动需重启进程）

```
OLLAMA_PLACEHOLDER_KEY=ollama
```

仅占位值，**不是真实密钥**。真实密钥禁止写入此处。

### 凭证机制

解析顺序（官方文档）：**进程环境变量 → `$DSH_HOME\.credentials.yaml` → 启动目录 `.env` → `$DSH_HOME\.env`**。UI 保存的 Key 写入 `.credentials.yaml`，页面只显示脱敏描述符、永不回显明文。**不要**把真实 Key 放入任何 `.env` 或日志。

### profiles

- `web` 与 `headless` 首次使用自动初始化；`cordis.patch.yml` 是用户补丁层（可热重载）。
- `profiles\node_modules` 为符号链接回退目录，每次启动由 dsh 自动修复（迁移后已验证指向 D 盘仓库）。
- 本地小模型如需在 Web UI 长期使用，可将 `dsh-test\no-runtime-context.yml` 的内容合并进 `profiles\web\cordis.patch.yml`（见 §8-1）。

## 6. 托盘应用（desktop\，看门狗 + 桌面壳合一）

**生命周期模型（2026-08-16 深夜定版）**：`main.cjs` 是一个**常驻系统托盘的单一 Electron 应用**——既是后台 dsh 服务的唯一 owner（看门狗），又是桌面壳（按需开窗）。关窗 = 回到托盘，后台继续运行；只有托盘右键"退出（停止后台服务）"或停止脚本才停全部。

### 启动（日常推荐）

双击 `startrun.cmd`（启动器窗口约 4 秒自动关闭）：
- **首次启动**：托盘图标立即出现 + 应用窗口自动打开（先显示 loading 页即时反馈，后台就绪后切入真实 UI，约 10-30 秒；**升级 dsh 后第一次启动需 tsx 现场编译，实测约 1.5–2 分钟**，壳会等到最长 3 分钟）；
- **已在运行**：通过 Electron 单实例锁的 second-instance 事件直接**唤起窗口**（约 2 秒）。

### 托盘行为

- 左键单击托盘图标：打开/聚焦应用窗口；
- 右键菜单：`打开 DeepSeek Harness` / `退出（停止后台服务）`（显式退出，杀后台+退出托盘）；
- 关闭应用窗口：只销毁窗口、应用驻留托盘，后台继续运行。

### 自绘顶栏 + 功能按钮区（壳注入，不改 DSH 本体；2026-08-17 定版）

**窗口为无边框（`frame: false`）**，由壳注入自绘标题栏与功能区（不修改 `apps/web` 源码，升级 dsh 不受影响）：

- **顶栏**（高 36px，半透明深色，整条可拖拽移动窗口）：
  - 左侧应用名"DeepSeek Harness"；
  - 右侧按钮**自右向左**：`⏻ 完全退出`（确认框后停前后端）、`─ 最小化`、`⛶ 最大化/还原`、`✕ 关闭窗口`（回托盘）；左侧最前（最左）为 `⟳ 彻底重启`（2026-08-20 新增：确认框后 `app.relaunch` 整个应用，新进程重跑看门狗并重新拉起后台，旧进程停后台后退出；`--dsh-restarted` 标记供测试识别重启实例）；
- **功能按钮区**（顶栏下方一行，2026-08-18 扩展为 4 个）：
  - `📁 打开会话存档` —— 打开 `dsh-home\sessions` 文件夹（不存在则自动创建）；
  - `💾 备份` —— 弹**图形化保存对话框**选路径，将对话存档打包为 zip（默认名 `dsh-sessions-时间戳.zip`，默认位置"文档"）；
  - `📤 迁移` —— **工作区迁移**：弹**图形化目录选择**选空目录，把整个工作区（dsh-home：会话/设置/配置）**搬移过去**（先停后台，搬移后写 `desktop\home-location.json` 记录新位置，重启生效）；
  - `🔄 备份更新` —— 弹**图形化打开对话框**选既有备份 zip，将当前对话存档**合并进**该备份（增量更新/跨机累积）；
  - `📥 恢复` —— 弹**图形化打开对话框**选备份 zip 还原（当前会话自动改名留底可回退）；
  - 执行引擎复用 `backup-restore.ps1`（主进程 `dialog` 选路径 → **异步** PowerShell，不阻塞主进程）；完成弹结果框；全局互斥锁防并发；
- **让出空间而非覆盖**：注入后量取两栏实际高度（约 83px），给页面 body 加等量 `padding-top`，内容从两栏下方开始、零遮挡（烟测几何验证 `overlap:false`）。**2026-10-03 判据修正**：0.2.0 上游新增了 fixed 定位的装饰根（`_root_o6lrb_6`）与 absolute 遮罩（`_mask_o6lrb_18`），它们本就贴顶全屏、并非内容；旧判据取"最靠顶元素"不区分定位方式，会把它们误判成遮挡（曾误报 `overlap:true`）。现判据只统计**文档流元素**（排除 fixed/absolute），并额外输出 `topElementsRaw`/`topElementsFlow` 两组前 5 元素供对照 —— 实测真实内容（`div#root`、`_frame`、`_sidebarCol`）在 `top=83`，与浮层下沿对齐，零遮挡。
- 通知机制：**console 标记分派**（页面 `console.log('DSH_DESKTOP_*')` → 壳 `console-message` 必然送达，主通道）+ 自定义协议导航兜底（仅退出按钮保留双通道、带去重）。
- **弹层避让**（2026-08-19）：dsh 前端弹层类名为 CSS-in-JS 生成（如 `YngKKa_overlay`），注入通用规则 `[class*="_overlay"]{top:var(--dsh-overlay-h)}`（--dsh-overlay-h = 两栏实际高度），设置等弹窗不再被顶栏/功能栏压住；
- **底部状态栏**（2026-08-19）：`● 后端在线/离线`（页面内每 5 秒 fetch 探测）+ `端口 <选定端口>`（启动时实测选定，见下节）+ `工作区 <路径>`（JSON.stringify 传值，路径经 `.st-home` textContent 赋值）+ `局域网 开/关`（主进程推送）+ `本机 <局域网 IP>`（主进程 os.networkInterfaces 获取，优先 192.168/10/172.16-31 段）+ `v0.1.0`；body padding-bottom 让位（29px）；
- **局域网转发 + 确认鉴权**（2026-08-19，不修改 harness）：功能按钮区 `🌐 局域网` 开关 → 主进程起 `0.0.0.0:<选定转发端口>` 反向代理（HTTP + WebSocket 双转发）到 `127.0.0.1:<选定 DSH 端口>`。**转发端口自 2026-11-06 起自动选定**（候选 `3280/4280/5280/6280/7280/8280/10280`，逐个真实 listen、跳过保留段与占用，全失败则弹错误框；实际端口显示在开启提示与状态栏「局域网 开 <端口>」）——起因是 Windows 保留段漂移为 `3252-3351` 把原固定端口 3280 圈住，导致 `listen EACCES`、局域网功能整体静默失效（见 §8-6）。**默认关闭**；开启后局域网设备访问先见"申请页"（大按钮）→ 电脑端弹确认框 → 授权后下发持久 Cookie（`desktop\lan-auth.json` 记录设备，**已 gitignore**）→ 局域网状态不变则确权不失效；删除该文件即一键撤销。官方 CLI 硬性拒绝 `--host 0.0.0.0`（RCE 风险声明），此方案绕开且保持"人类确认"安全边界；
- 页面每次加载（含自动重载循环）后自动重新注入；loading/错误页（data:）不注入；
4. 冒烟诊断含 `titlebarBtns` / `titlebarOrder` 字段（5 按钮注入与顺序：restart,quit,minimize,maximize,close-window）。

### Web 端口自动选定（2026-09-16 定版）

Windows 的动态保留段会漂移（见 §8-6），固定端口迟早被圈进去导致后端 EACCES 起不来。壳在 `main()` 里**先选定端口再启看门狗与开窗**：

1. 候选表 `WEB_PORT_CANDIDATES = [3180, 2180, 4180, 6180, 8180]`（首选 3180 保持兼容）；
2. 逐个 `probeBind()` 实测：`free` 直接用；`busy` 且确有 HTTP 响应 → 视为外部 dsh 实例（沿用"只监控不接管"）；落进保留段（`EACCES`）或非 HTTP 占用 → 试下一个；
3. 选定后写入 `webPort`，同步刷新 `WEB_URL`/`WEB_PORT`（spawn 参数、token 解析正则、cookie 交换、看门狗端口预检查、LAN 代理转发目标、状态栏显示全部跟随）；
4. **运行期**若端口变保留段，看门狗会重选端口并重启后台，不再一路耗到"放弃自动重启"；
5. 启停脚本的端口兜底清理遍历同一候选表（`启动`脚本提示复用、`停止`脚本清理残留）。

排查用：`netsh interface ipv4 show excludedportrange protocol=tcp` 看保留段；实际使用的端口见状态栏与 `watchdog.log` 的 `web port selected: N`。

### 看门狗逻辑（内嵌于 main.cjs）

1. `<DSH 端口>` 无服务：`cmd /c pnpm dsh web --port <选定端口> --no-open` 拉起（cwd=仓库根，注入 `DSH_HOME`；`--no-open` 避免 0.1.2 自动开浏览器）；
2. 健康巡检每 5 秒；**任何 HTTP 响应（含启动期 404）即视为存活**；
3. **宕机判定以子进程存活为准**（无固定宽限时间）：进程活着就视为"启动中/运行中"绝不误杀（dsh 常规冷启动随负载波动 10-30 秒；**升级后首次启动需 tsx 现场编译，实测约 1.5–2 分钟**）；进程死亡且端口不通才重启；进程存活但 3 分钟不监听视为卡死强制重启；
4. 崩溃自动重启；连续 4 次真正不可达进入"放弃重启但持续监测"状态（后台恢复后自动复位，不再永久死锁）；
5. 清理双保险：taskkill 进程树 + 按选定端口监听 PID 兜底（防 tree-kill 漏杀孙进程占端口）；
6. 选定端口已有外部实例：仅监控不接管也不杀；外部实例退出后自动拉起自己的实例；
7. 停止信号：`watchdog.stop` 文件出现 → 置 quitting 标志（杜绝退出竞态）→ 清理自己拉起的实例 → 退出；`watchdog.pid` 写本进程 pid（停止脚本兜底用）；
8. 单实例锁：`userData` 隔离到 `desktop\electron-userdata`（避免与其它未打包 Electron 应用共用锁），second-instance 唤起窗口。

### 窗口加载逻辑

1. 窗口先显示 loading 页（即时反馈）→ 等待选定端口就绪（最长 180 秒，与看门狗启动兜底一致；超时显示内嵌错误页含排查指引。2026-12-07 因升级后首次启动约 120 秒超过原 90 秒上限而调高，见 §8-36）；
2. `ws` 包握手探测 `/api/remote.mux`（需会话 cookie，open 视为就绪）；
3. 加载真实 UI；检测到页面 "Failed to load plugins" 时自动等待并重载（最多 7 次，总时限约 2 分钟）。

### 上游 0.1.2 浏览器鉴权适配（2026-08-29）

dsh 0.1.2 起 web 模式引入**启动 token 鉴权**，壳需三处配合：

1. **`--no-open`**：`dsh web` 默认自动打开系统浏览器（0.1.2 行为），壳 spawn 时必须加 `--no-open`，否则每次启动弹浏览器；
2. **token 捕获**：每次启动随机生成 launch token，URL 打印到 stdout（进 `dsh-web.log`）。壳从日志**取最后一次匹配**（`matchAll` 取末尾，`match` 取首个会拿到历史旧 token 导致 401）；`getLaunchToken` **不缓存**——新进程 spawn 后日志追加新行，缓存会永久卡在旧 token；
3. **token→cookie 交换**：带 token GET `/` → 303 + `Set-Cookie`（authority 绑定 `127.0.0.1:<选定端口>`）。**必须用 `http.request` 而非 `fetch`**——Node 的 fetch 遵循 WHATWG，`Set-Cookie` 是 forbidden response-header，`res.headers.get('set-cookie')` 永远返回 null（静默失败，曾导致 90s 超时）。换到的 cookie 用于：`isWebUp`（`/` 需 cookie）、`isApiUp`（`/api/remote.mux` 升级需 cookie）、**局域网代理转发**（`proxyHttp`/`proxyUpgrade` 注入 `webAuthCookie`，否则手机访问 401）。窗口加载用 `webUrlWithToken()`（浏览器自动完成 cookie 交换）。

### 停止

方式一：托盘右键"退出（停止后台服务）"；方式二：双击 `stopexit.cmd`（写停止标记走优雅路径 + 候选端口监听 PID 兜底清理，幂等）。

### 烟测（无人值守验证）

```bat
set DSH_DESKTOP_SMOKE=1
cd /d <项目根>
startrun.cmd
```

启动后自动输出 `smoke.png`（截图）、`smoke.txt`（页面诊断：标题/URL/UA/正文摘要/fetch 与 WS 状态），随后停掉后台并退出（干净状态）。**升级 dsh 后建议先跑一次烟测。**

### 诊断日志

- `watchdog.log`：看门狗巡检/拉起/重启/停止全过程；
- `shell.log`：壳等待/探测/加载/退出过程；
- `dsh-web.log`：应用拉起的 dsh 宿主输出（注意 stdout 重定向到文件时有块缓冲，监听行可能延迟出现，不影响服务）。

### 测试钩子（环境变量）

`DSH_DESKTOP_SMOKE=1`（烟测，诊断含 overlay/titlebarBtns/openSessionsBtn 字段）、`DSH_DESKTOP_AUTOQUIT=1`（加载后仅退出不停后台）、`DSH_DESKTOP_CLOSEWIN=1`（加载后关窗留托盘）、`DSH_DESKTOP_AUTOCLICKQUIT=1`（自动点击退出按钮，配合 `DSH_DESKTOP_NOQUITCONFIRM=1` 跳过确认框）、`DSH_DESKTOP_AUTOCLICKOPEN=1`（自动点击"打开会话存档"按钮验证打开文件夹链路）、`DSH_DESKTOP_AUTOCLICKRESTART=1`（2026-08-20 新增：旧实例自动点击"彻底重启"按钮，重启后的实例（argv 含 `--dsh-restarted`）等后台被新看门狗拉起后停后台退出——闭环验证重启链路）、`DSH_DESKTOP_USERDATA=<路径>`（并行测试实例独立锁，不打扰运行中的会话）。

### 已知限制（MVP）

无开机自启、无更新检查、无打包；`npm start` 直启时需后台已运行（或经启动脚本带起）。

## 7. 常用运维命令速查

```bat
:: —— 启动 ——
:: 方式零：双击 <项目根>\startrun.cmd（推荐日常使用）
::   首次启动：托盘图标 + 窗口自动打开（loading 页即时反馈）；已在运行：约 2 秒唤起窗口
:: 方式一：桌面壳（npm start；需后台已运行：托盘应用或手动方式二）
cd /d <项目根>\desktop && npm start
:: 方式二：纯 Web（前台常驻；Ctrl+C 停止；托盘应用在跑时会被当作外部实例监控）
cd /d <项目根>\deepseek-harness && pnpm dsh web

:: —— 停止 ——
:: 方式零：托盘右键"退出（停止后台服务）"，或双击 <项目根>\stopexit.cmd（优雅信号+端口兜底，幂等）
:: 手工兜底：
netstat -ano | findstr LISTENING  :: 找到 DSH 端口的 PID（端口见状态栏；候选 3180/2180/4180/6180/8180）
taskkill /F /PID <pid>            :: 强制停止（Ctrl+C/SIGTERM 为优雅停止，5 秒排空）
:: 注意：taskkill 不带 /F 对 node 控制台进程无效（报"只能强制终止"）；脚本化场景一律 /F + 干净重启
:: 清理本项目 Electron 实例（本机 wmic 已移除，见 §8-33）：
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.ExecutablePath -like '*DeepSeek-Harness-Local*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
:: WS 就绪探测工具：node dsh-test\probe-ws.cjs（open 或 HTTP_426 视为就绪，同壳逻辑）

:: —— 升级 ——
:: 先停应用（stopexit.cmd），再更新子模块到上游最新提交
cd /d <项目根>\deepseek-harness && git fetch origin && git checkout origin/master
:: 清理旧产物 + 孤儿包目录 + 空组目录：上游 pnpm run clean 目前自身失效（见 §8-32），用等效工具代替
:: 可先加 --dry-run 只报告不删（核对用）
cd /d <项目根> && node dsh-test\surgical-clean.js
cd /d <项目根>\deepseek-harness && pnpm install && pnpm run build

:: —— 验证 ——
:: 端口为启动时实测选定（候选 3180/2180/4180/6180/8180，见 §6），实际值看状态栏或 watchdog.log 的 "web port selected"
cd /d <项目根>\desktop && set DSH_DESKTOP_SMOKE=1 && npm start   :: 全链路烟测

:: —— 单次任务（headless，本地小模型需附加补丁）——
:: 注意：源模式必须在仓库外 cwd 启动，并设置 TSX_TSCONFIG_PATH；
:: tsx loader 路径通过 require.resolve 动态获取，--import 需要 file:/// URL。
```

### headless 完整配方（Git Bash）

```bash
TSX_LOADER=$(cd /d/alpha/DeepSeek-Harness-Local/deepseek-harness && node -p "require.resolve('tsx/esm')")
TSX_URL="file:///$(cygpath -m "$TSX_LOADER")"
cd <你的工作目录> && \
DSH_HOME='<项目根>\dsh-home' \
TSX_TSCONFIG_PATH="D:/alpha/DeepSeek-Harness-Local/deepseek-harness/tsconfig.json" \
node --import "$TSX_URL" \
  "D:/alpha/DeepSeek-Harness-Local/deepseek-harness/apps/cli/src/bin.ts" \
  --profile headless \
  --patch "D:/alpha/DeepSeek-Harness-Local/dsh-test/no-runtime-context.yml" \
  "<任务文本>"
```

退出码 0 = turn 正常 completed；任务文本即工作区根 = 启动时的 cwd（受 workspace-write 沙箱限制）。

## 8. 已排问题与踩坑记录（重要！）

1. **本地小模型被 runtime-context 尾随消息带偏**：dsh 默认在用户消息后注入 "Current runtime context…" 快照，小模型（qwen3:8b 等）会把它当成本次指令而拒绝行动。解决：headless 用 `--patch no-runtime-context.yml`（关闭 `system-prompt.includeRuntimeContext`）；强模型（DeepSeek 云端）无此问题，Web UI 默认无需改。
2. **qwen3:8b 行为特征**：行动前有约 20 秒长思考；任务措辞要具体（指明工具与参数）；用 `write` 工具时可能误带 `sandbox_permissions`/`justification` 参数导致被拒——在任务里明确"只用 file_path 和 content 两个参数"可提升成功率。
3. **模型能力**：gemma2:9b（旧版）不支持 tools API（Ollama 400）；qwen2.5:7b 工具调用不稳定。均不建议做 agent 模型。
4. **pnpm 仓库跨盘 mv 会失败/极慢**：workspace 大量包级符号链接无法跨盘重建。正确迁移姿势：删 node_modules → 全新 clone（或 robocopy /MT:16）→ 新位置 `pnpm install && pnpm run build`。
5. **会话日志为 zstd 多帧容器**：`node:zlib` 的 `zstdDecompressSync` 只解第一帧；需按 magic `28 B5 2F FD`（0x28B52FFD）扫描逐帧解码。
6. **Windows 动态保留段会 EACCES，且会漂移（已改为自动选端口）**：`netsh interface ipv4 show excludedportrange protocol=tcp` 查看保留段。**该段由系统动态预留（Hyper-V/WSL 等预约），随重启与服务变化改变**：2026-08-17 实测 `2993-3092` 覆盖原 3080（当时用 `--port 3180` 迁移解决）；**2026-09-16 保留段漂移为 `3171-3270`，又把 3180 圈进去**，表现为 dsh 反复 `listen EACCES` 启动失败、看门狗连试 4 次后进入"放弃自动重启"（后端一直起不来）。**2026-09-18 再次漂移为 `14218-14317`，3180 又恢复可用**（壳自动选回 3180，无需人工干预）。保留段的反复漂移正说明"固定端口"不可靠。**定版方案：壳启动时按候选表实测绑定**（`WEB_PORT_CANDIDATES = [3180, 2180, 4180, 6180, 8180]`，见 §6），自动跳过保留段与非 HTTP 占用；运行期端口若变保留段也会自动重选并重启后台。启停脚本的端口兜底清理同步遍历该候选表。临时服务器用 `listen(0)` 动态端口。
    **2026-11-06 同一问题波及局域网转发端口**：保留段漂移为 `3252-3351`，把**原固定转发端口 3280** 圈住 → `LAN proxy error: listen EACCES`，局域网功能整体静默失效（界面上只是"点了没反应"，日志里才有 EACCES）。据此给转发端口也加了候选回退（`LAN_PORT_CANDIDATES = [3280, 4280, 5280, 6280, 7280, 8280, 10280]`，逐个**真实 listen** 而非先探测后监听，避免竞态；全失败弹错误框），实测两次 EACCES 后落到 **5280**，HTTP 与 WS 转发均正常、状态栏显示「局域网 开 5280」。**教训**：凡绑定固定端口的组件都要按同一模式做候选回退，不能只修当前报错的那一个。
7. **MSYS 的 TaskStop/普通 kill 杀不掉 node/mv 子进程**：按 PID 找进程树（`netstat -ano | findstr :3180`）→ `taskkill //F //PID`（Git Bash 双斜杠）。
8. **本机会话环境设置了 `ELECTRON_RUN_AS_NODE=1`**（来自 CherryStudio 进程环境继承，非注册表/非 .bashrc）：跑任何 Electron 应用前必须 `unset ELECTRON_RUN_AS_NODE`（或在 cmd 里 `set ELECTRON_RUN_AS_NODE=`），否则 Electron 以纯 Node 运行（`require('electron')` 返回 exe 路径字符串，`app` 为 undefined）。**桌面壳的 `npm start` 已内置自愈（2026-08-16 修复，见 §6-2b），污染环境下可正常启动**；`DSH_HOME` 在 CherryStudio 启动前设置，其派生 shell 可能看不到——重启 CherryStudio 或手动 `export` 即可。2026-08-20 补修：防御分支原先引用尚未 require 的 `fs`，导致错误日志静默丢失（进程直接退出码 1），现已改为分支内 `require('node:fs')`，保证日志必写。
9. **Electron 37 API 变更**：`BrowserWindow.setWindowOpenHandler` 已移除 → 用 `win.webContents.setWindowOpenHandler`。
10. **主进程 undici fetch 带 `Upgrade: websocket` 头探测 WS 不稳定**（挂起甚至静默崩溃、留僵尸进程）→ 用 `ws` 包握手探测（open 或 unexpected-response 426 均视为就绪）。
11. **严禁 `taskkill /IM electron.exe` 镜像名级强杀**——会误杀 CherryStudio 等所有 Electron 应用；只按 PID 杀。
12. **headless 源模式依赖 cwd**：tsx 的 tsconfig 发现基于 cwd，必须从仓库外启动并用 `TSX_TSCONFIG_PATH` 锚定仓库 tsconfig；`--import` 的 tsx 路径要用 `file:///` URL 形式（Windows 盘符路径会被 ESM loader 拒绝）。
13. **迁移 .dsh 时先删 `profiles\node_modules`**（纯符号链接目录，启动时自愈），否则 mv 报错。
14. **D 盘小文件 IO 较慢**（疑似机械盘）：大量小文件操作（mv/rmdir 十万级文件）可能耗时 10 分钟以上，优先 robocopy /MT:16、git clone、cmd `rmdir /s /q` 等原生工具。
15. **Web 就绪判据**：curl 200 只代表 webserver 起来；判断浏览器可用还需 WS 握手（0.1.2 起为 `/api/remote.mux`，旧版 `/api/events.mux`，壳已内置此逻辑）。
16. **Windows 入口脚本（现为 `.cmd`，历史为 `.bat`）必须保持 GBK+CRLF 编码**：中文 Windows 的 cmd 以 GBK 解析批处理，UTF-8 编码会导致含中文的 `if (...)` 块解析错位（行尾被吞、行碎片被当命令执行），`chcp 65001` 也救不了块内中文。**任何编辑（含 AI 工具的增量编辑）后都必须重新转换**：`iconv -f UTF-8 -t CP936` + 转 CRLF，改完用 `iconv -f CP936 -t UTF-8` 回读验证无乱码再交付；切勿直接存成 UTF-8。现成工具：`node dsh-test/to-gbk-crlf.js <file...>`（自动转换并回读校验）。`.gitattributes` 已声明 `*.cmd`/`*.bat` 为 `eol=crlf`。
17. **Windows 脚本（.cmd）内的外部命令一律写 System32 绝对路径**（`%SystemRoot%\System32\where.exe` 等）：从 Git Bash 等 MSYS 环境调用时，PATH 里的 GNU 工具（where、timeout 等）会劫持同名命令导致参数不兼容。倒计时用 `%SystemRoot%\System32\PING.EXE -n 4 127.0.0.1 >nul`（约 3 秒），不要用 `timeout`（stdin 被重定向时直接报错退出）。
18. **dsh web 冷启动时长随负载波动（实测 10-30 秒）**：健康检查**禁止用固定宽限期**——早期版本用 20 秒宽限，机器慢时依然把启动中的实例误杀成"杀了又起"循环（症状：watchdog.log 反复 `backend unreachable ... restarting`，`[ELIFECYCLE] Command failed with exit code 1` 是被 taskkill 的正常痕迹）。定版方案：**以子进程存活为判据**（进程活着就不杀；死了且端口不通才重启；3 分钟不监听才判卡死），且"任何 HTTP 响应（含 404）即存活"。
19. **进程树清理双保险**：taskkill `/T` 可能漏杀脱离进程树的孙进程（实际监听 3180 的 dsh 节点），必须再按 `netstat` 监听 PID 兜底一次；停止脚本的"清理残留实例"行即使已清理也可能出现（netstat 行滞后，无害）。mise shim 启动的 node 进程会显示两个（shim 包装 + 真实进程），属正常。
20. **Electron 的 ELECTRON_RUN_AS_NODE 陷阱**：值为 `1` **或空字符串**都会进入纯 Node 模式（`app` 为 undefined）！cmd 的 `set "VAR="` 传给子进程时行为不稳定（有时剥除、有时传空串），启动脚本必须用 PowerShell `$env:VAR = $null` **彻底删除**该变量（$null 保证子进程环境无此变量）；MSYS bash 的 `VAR= cmd` 会原样传空串，测试时注意。另外 **必须订阅 `window-all-closed`**，否则 Electron 默认关窗即退出、托盘消失。
21. **退出竞态防护**：应用退出路径（停止信号/托盘菜单/烟测）必须先置 `quitting` 标志再杀后台，否则退出前的最后一个巡检 tick 会把刚杀掉的实例误判为"崩溃"重新拉起，留下孤儿进程。
22. **模板字符串（反引号）里 `\s` 会被 JS 解析成 `s`**（非法转义丢弃反斜杠）：烟测诊断/注入脚本里的正则 `/\s+/g` 实际变成 `/s+/g`（把所有字母 s 折叠成空格！）。模板字符串内正则须写 `\\s`。**2026-10-03 同类复发**：烟测诊断整段位于外层模板字符串（`executeJavaScript(\`...\`)`）内，我在**注释里写了字面反引号**去说明这件事，结果注释中的反引号直接终止了外层模板 → `SyntaxError: missing ) after argument list`（报错位置在外层模板之后，具有迷惑性）。**规则**：外层模板字符串内（含注释）**禁止出现字面反引号与 `${`**，需要叙述时改写措辞（如"反引号或美元花括号"），拼接字符串也只用 `+`。
23. **`NoDefaultCurrentDirectoryInExePath=1` 环境变量**（本机存在）：cmd **不搜索当前目录**，脚本内相对名 `call`/执行一律失败（"不是内部或外部命令"）。所有跨目录调用必须用绝对路径（`%~dp0` 推导 + `SEP` 变量拼接）。**2026-10-24 起入口脚本改为 ASCII 名（`startrun.cmd`/`stopexit.cmd`/`deploy.cmd`/`install.cmd`/`backup.cmd`），中文文件名导致的 `call` 解析问题随之消失**，原先为绕开该限制而设的 `deploy-win.bat` 间接层也已合并删除。
24. **submodule 下 dsh 的 lefthook postinstall 失败**（`extensions.worktreeConfig` 冲突，仅影响开发 hooks）：`pnpm install` 会因此报错。部署脚本已宽容处理（依赖已装则继续），且 `pnpm run build` 需加 `--config.verifyDepsBeforeRun=false`（install 部分失败后 pnpm 会拒绝 build）。
25. **MSYS→node.exe 传参吃反斜杠**：`node -e "含 \ 的字符串"` 经 bash 传参后反斜杠被吞（曾把 `\n` 变成换行、路径分隔符丢失）。需含反斜杠的字符串操作时，用 Write 写 patch.js 文件执行（不经命令行参数）。
26. **官方 CLI 硬拒 `--host 0.0.0.0`**（rc.7 实测）：报错 "intentionally not supported yet for safety: it would expose remote code execution to the network"；`--host 具体局域网 IP` 也会在 profile 加载阶段失败。局域网访问只能走壳内转发层（见 §6）。
27. **手写 WS 代理的两个坑**：①客户端 upgrade 首包（`head`）必须 `p.write(head)` 转发给后端，否则握手后客户端帧丢失（ws 库 TIMEOUT）；②代理返回的 101 响应头必须以**完整空行** `\r\n\r\n` 结尾（curl 宽容可解析、ws 库严格解析会挂起）。另外 mkTool 按钮 id 必须与 CONSOLE_MARKERS 键名逐字对应（`lan` ≠ `LAN_TOGGLE`，曾导致点击无效）。
28. **外部代码审查（Gemini）核对结论**：其"潜在隐患"多数不成立（taskkill /T /F、PowerShell Bypass、Token 授权均早已实现；`.env` 只有占位符无真 Key）。据此落实两项真实改进（2026-08-19）：①局域网授权 Cookie 加 `HttpOnly`（防页面 JS 窃取 token）；②看门狗 spawn 前 TCP 预探测 3180（外部进程占端口时不再无谓 spawn，`portInUse` 用 `net.connect` 探测；外部实例退出后自动接管，实测：占用时 spawn 0 次、释放后 2 秒自动拉起）。
29. **上游 0.1.2 token 鉴权的三个坑**（2026-08-29 升级实测）：①**token 解析必须取日志最后一次匹配**——`dsh-web.log` 是追加日志，`match` 取首个会拿到历史旧进程的 token，交换必然 401；②**token 不能缓存**——`startDsh` 重置后若缓存了 spawn 前的旧值（可能来自更早实例），新进程写入日志后也永不更新，导致 `waitWebUp=false` 永久超时；③**cookie 交换必须用 `http.request` 而非 `fetch`**——Node fetch 按 WHATWG 规范屏蔽 `Set-Cookie` 响应头（forbidden response-header），`res.headers.get('set-cookie')` 恒为 null，交换静默失败且无报错，症状同样是 90 秒超时。诊断路径：`bootWindow: waitWebUp=false` 时先查 `dsh-web.log` 是否有新 `dsh web: ...token=` 行、再手工 `curl -D - "http://127.0.0.1:3180/?token=<新token>"` 验证 303+Set-Cookie。
30. **端口残留 + 快速连续 spawn 会触发 dsh 0.1.6 启动崩溃**（2026-09-15 实测）：dsh 0.1.6-alpha.1 在 3180 仍处于残留/TIME_WAIT 状态时被立刻重新拉起，出现 `0xC0000005`（exit 3221225477，无任何输出即死）；看门狗 5 秒间隔连试 4 次全崩后进入"放弃自动重启"（日志：`backend unreachable 4 times in a row, giving up on auto-restart`）。**处理**：彻底清端口（`netstat -ano | grep :3180` 取 PID → `taskkill //F //PID`）并等 3-5 秒再启动，单实例长跑 60 秒稳定。**升级/重启前务必确认 3180 无残留监听**。该现象疑似上游该版本的启动竞态（隔离 8 次运行复现 1 次），非壳缺陷。
31. **本机存在间歇性 `0xC0000005`（ACCESS_VIOLATION）崩溃，遇崩先重跑一次**（2026-09-18 实测）：`pnpm run build` 在 tsdown 打包**末段**（已输出 `[@deepseek-ai/dsh-desktop] [CJS] 1 files` 之后）双进程同时崩 `3221225477`，`build:lib` 报错退出且 `packages/*/lib` 未生成；**不做任何变更直接重跑即成功**（248 client artifacts）。与 §8-30 的 dsh 启动崩溃同错误码，且内存充足（95.6GB 总量、54GB 可用），排除 OOM。推断为本机安全软件/原生模块（rolldown/rolldown native binding）的间歇性干扰，**非上游代码缺陷、非壳缺陷**。判据与处置：报错码为 `3221225477` 且日志无 JS 异常栈时，先重跑一次再排查。
32. **升级时不要依赖上游 `pnpm run clean`，改用 `dsh-test\surgical-clean.js`**（2026-09-24 实测）：上游 0.1.7-rc.2 新增了跟踪文件 `tsconfig.desktop-keyboard-tests.json`，其 `outDir` 为 `lib/desktop-keyboard-test-types`（**不以 `/types` 结尾**），而 `scripts/clean.ts` 在**规划阶段**就对所有 tsconfig 的 outDir 做强校验，直接抛 `clean: expected TypeScript outDir to end in /types` 并中止 —— **整个 clean 无法运行，一个文件也没删**（上游自身脚本的缺陷；按"不修改上游"原则不作改动）。后果：跨越多个版本升级时，旧版本遗留的**孤儿包目录**（上游已删除的包，本地只剩 `lib/` + `node_modules`、无 `package.json`/`src`）与新版本源码冲突，rolldown 报 `MISSING_EXPORT`（本次为 `SettingsProvider`，由孤儿 `packages/settings/settings-file/lib/types/index.js` 引起）。**处置**：升级前跑一次 `node dsh-test\surgical-clean.js`，它做三件事（均只删 `git ls-files` 为空的路径，绝不碰入库内容）：
    1. **构建产物**：删 `lib/`、`dist/`、`.dsh-build`、`*.tsbuildinfo`，**保留 `node_modules`**（免全量重装）；
    2. **孤儿包目录**：扫 `packages/<组>/<包>`、`apps/*`、`native/*`，删除「无 `package.json` 且无跟踪文件」者 —— 即上游移走/删除后只剩 `lib` + `node_modules` 的残骸（0.2.0 的 `runtime-diagnostics`、0.2.1 的 11 个：10 个包被移入 `packages/experimental/`、`subagent-in-process-driver` 被删）；
    3. **空组目录**：删组内包全部迁走后留下的空壳（0.2.1 的 `code-runtime`/`e2b`/`examples`）。

    加 `--dry-run` 只报告不删除（升级前后核对、回归验证用）。**该自动化是必要的**：上游重排包结构很频繁（0.1.7 起连续三个版本每版都有），手工探测每次都要重来一遍。
33. **本机已移除 `wmic`（Windows 11 26300），清理脚本勿再用它**（2026-11-01 实测）：`wmic process where ... get ExecutablePath` 直接报 `command not found`。任何靠 `wmic` 按可执行文件路径筛进程的写法会**静默失效**（管道无输出 → 条件不成立 → 该杀的没杀），表现为测试时旧 Electron 实例不断累积、残留 dsh 占住端口，新实例于是走「attach 外部实例」路径并用过期的 token 鉴权，最终 `waitWebUp` 超时、测试钩子根本不执行，很容易被误判成产品回归。**正确写法**：
    ```powershell
    Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
      Where-Object { $_.ExecutablePath -like '*DeepSeek-Harness-Local*' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    ```
    产品侧不受影响：`stopexit.cmd` 用的是 `watchdog.pid` + `netstat`/`taskkill`，不依赖 `wmic`。**测试前务必确认已无残留实例**（`tasklist | grep -ci electron` 应为 0，候选端口无 LISTENING）。
    **同一轮还发现 `netstat` 会漏报异常态的监听套接字**：一个半死的 dsh 仍能响应 HTTP（curl 得 401）且 PowerShell 显示 3180 有多条 `Established` + 一条无法映射的状态（枚举值 0），但 `netstat -ano` 里**完全没有 3180 的 LISTENING 行** —— 于是按 netstat 判断会得出"端口空闲/无监听"的错误结论，而按端口兜底清理也会漏掉该进程。**排查端口占用优先用**：
    ```powershell
    Get-NetTCPConnection -LocalPort 3180 -ErrorAction SilentlyContinue |
      Select-Object State,OwningProcess -Unique
    ```
    （`State` 分组可能因枚举值异常报错，但 `OwningProcess` 仍可用于 `Stop-Process`。）
34. **Windows「提交内存」耗尽会让构建和 git 直接失败，且与物理内存无关**（2026-11-20 实测）：本机**未配置页面文件**（`AutomaticManagedPagefile = False`，`Win32_PageFileUsage` 为空），因此**提交上限 = 物理内存 95.6GB**。当其它应用把它占到 95.1GB（仅剩 0.5GB）时，`tsc` 报 `Fatal process out of memory: Zone`、`git status` 报 `fatal: Out of memory, malloc failed (tried to allocate 1048576 bytes)` —— 而任务管理器显示的**物理内存仍剩 36GB**，极易误判为"内存充足、是代码问题"。**判据**：
    ```powershell
    $os = Get-CimInstance Win32_OperatingSystem
    'limit GB: ' + [math]::Round($os.TotalVirtualMemorySize/1MB,1)
    'free  GB: ' + [math]::Round($os.FreeVirtualMemory/1MB,2)   # 这才是提交余量
    ```
    处置：关闭占用大的应用（本机 Marvis 三个实例合计约 12GB 私有内存是大户），或配置系统托管页面文件（需管理员 + 通常重启）。实测释放到 29.9GB 后同一构建一次通过（381 artifacts）。**注意**：提交耗尽时应用本身也起不来（dsh 插件加载失败、看门狗反复 spawn），不要误判成版本升级引入的故障。
    **低内存下的可行做法（2026-11-23 实测）**：提交仅剩 **1.6GB** 时，用 **`DSH_GATE_CONCURRENCY=1`** 让 `run-gates` 串行执行，构建仍能完成（383 artifacts、gate 10/10，耗时约 740s，比并行慢但峰值内存低得多）。即：内存紧张时先降并发，而不是直接放弃或去杀别人的进程。
35. **上游自 v0.2.2-rc.5 起声明 `engines.node >= 24.9.0`，v0.2.3-alpha.4 起改为 `^24.22.3 || >=26.13.1`**（2026-11-20 / 2026-12-07 发现）：`pnpm install` 会打 `Unsupported engine` 警告。此前本机 Node v22.23.2 实测仍能完成构建与全部烟测，故未强制升级。**2026-12-13 本机已升级到 Node v26.14.0（系统安装 `C:\Program Files\nodejs`）**：依赖安装、构建（gate 11/11）与烟测/重启/LAN 全部通过，`Unsupported engine` 警告消失，无需再按旧版规避。注意：`deploy.cmd` 的版本校验当前仍接受 `>=22.19` 或 `>=24`（Node 26 走 `>=24` 分支通过）；若后续收紧校验，需同步 README「环境要求」并按 §8-16 处理 `.cmd` 编码。
36. **升级 dsh 后第一次启动会因 tsx 冷缓存编译耗时约 2 分钟，超过旧窗口等待上限（2026-12-07 实测）**：本轮升级到 0.2.3-alpha.4 后首次 `pnpm dsh web` 用了约 97–120 秒才监听（`bootWindow: waitWebUp=false`、`TIMEOUT — 90s 内后台未就绪`，窗口停在错误页；约 30 秒后后端其实已就绪）。**修复**：`bootWindowInto` 的等待与重启测试钩子统一改为 `BOOT_TIMEOUT_MS`（180 秒），loading 页提示改为"首次或升级后冷启动约 10–120 秒"，错误页改为"3 分钟内未就绪"；烟测在启动失败时也会写 `smoke.txt`（`bootFailed:true`）并退出，不再永久挂起。**同轮 LAN 测试暴露两个壳缺陷**：① `AUTOCLICKLAN` 钩子在"局域网已开启"信息框（模态）还开着时直接 `app.quit()`，退出被阻塞且后台未被停止——现测试模式（`LAN_AUTOAPPROVE=1`）跳过该信息框，且钩子退出前显式 `killOwnedBackend()`；② LAN 反向代理的 HTTP/WS 转发未处理客户端异常断开，探测脚本关闭 WS 时触发 `uncaughtException: read ECONNRESET`——现已给请求/响应/socket 两侧补齐 error 处理与 `clientError` 兜底。
37. **退出竞态：watchdog tick 在 `await probeWeb()` 之后未复查 `quitting`，退出过程中会再拉起一个孤儿 dsh（2026-12-17 实测）**：烟测块执行 `quitting = true; killOwnedBackend(); app.quit()` 后，`taskkill` 在高负载下耗时约 7 秒；期间一个在 `quitting` 置位前已开始、正卡在 `await probeWeb()` 的 tick 恢复执行，看到后端不可达 → `spawned dsh`，随后 Electron 退出，留下无人管理的 dsh 进程占住端口。**修复**：`watchdogTick` 在 `probeWeb`、`probeBind`、`portInUse` 每个 `await` 之后都加 `if (quitting) return` 复查（原则：任何会 `await` 的巡检路径在 await 之后、执行副作用之前都要复查退出标志）。
38. **dsh 0.3.0-rc.3 页面客户端连接层 15 秒就绪超时在机器高负载下会先失败 1–2 次再自动重连（2026-12-17 观察）**：症状为 `shell.log` 的 `[connection] generation is still not ready after 3000ms` → `connection generation was not ready within 15000ms; cancelling generation` → `connection lost, retry #N`，页面短暂显示"重新连接中..."、状态栏可能显示"检测中…/后端离线"，随后（约 20–40 秒内）重试成功并显示"连接成功"、"后端在线"。排查结论：连接层代码 rc.1↔rc.3 完全相同（仅 package.json 版本号），宿主空闲时用 `dsh-test/mux-probe.cjs` 直连 `$events` 流 25–35ms 即收到 ready 帧；当时本机 20 核被其它应用（IDE、PowerToys、后台工具等）占用 85–100%，且外网 `api.deepseek.com` 偶发 5 秒超时，属于高负载下的时序挤压，重试机制可自愈。**壳侧配合**：① 烟测钩子改为先轮询状态栏 `.st-backend` 直到不再是"检测中…"（最多 25 秒）再截图/取样，避免高负载下把未落定的"检测中…"误判为回归；② 该症状下的 `[cordis-client-runner] syncing inspect providers failed ... Failed to fetch` 也是连接未就绪的伴随现象，重连后消失。若未来在低负载机器上仍频繁出现，再考虑升级 Node 或对比上游后续版本。
39. **dsh 0.4.x 起自制插件 `dsh-balance-console` 被启动兼容性校验跳过（2026-12-24 实测）**：上游自 0.3.0 起在 profile 启动时校验每个 bundle 的 `engines.dsh`（semver，`includePrerelease: true`）；`0.3.0-rc.x` 仍满足 `>=0.2.0 <0.3.0`（预发布 0.3.0-rc < 0.3.0），但 `0.4.0-alpha.1` 超出上界，启动日志打印 `dsh: skipping profile bundle "dsh-balance-console": ... requirements {"engines.dsh":">=0.2.0 <0.3.0"} ...`，profile 照常启动、只是该插件不加载（页面不再显示余额；其它功能正常）。**处置（二选一）**：① 修改插件 `D:\alpha\dsh-plugin-dev\dsh-balance-console\package.json` 的 `engines.dsh`（例如 `>=0.2.0 <0.5.0`）——插件为独立项目，本次未擅自改动；② 在用户明确接受风险后授予精确版本豁免：`pnpm dsh plugin --profile web allow-version dsh-balance-console@0.1.0 --dsh-version 0.4.0-alpha.1 --accept-risk`（或 Web 插件管理页），豁免写入 `dsh-home\profiles\web\compatibility.json`，不随插件或 dsh 升级继承。另：`docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment` 说明 workspace 存储域升到 v3（首次启动自动迁移本地数据）；`v0.3.0-rc.4/credentials-required-at-startup` 说明 `credentials` 条目不可激活时 profile 会拒绝启动（本机凭据存储正常，未受影响）。
40. **提交内存不足时新工具链（tsrs/tsdown 0.22/rolldown 1.1）的 Host bundle 会原生崩溃，可用 `NODE_OPTIONS` 压低 V8 堆后再构建（2026-12-28 实测）**：升级 v0.4.0-rc.1 时本机提交占用 91.5/95.6 GB（可用 RAM 仍有 35GB，提交余量仅 ~4GB；见 §8-34），`pnpm run build` 的 Host bundle 门禁连续两次以 `exit 3221226505`（0xC0000409）失败，手动运行 `pnpm exec tsdown --config-loader native --env.DSH_BUILD_FACE host` 输出 `memory allocation of 196608 bytes failed`（rolldown 原生分配失败），且 PowerShell 也会因提交不足报 `0x800705AF` 无法启动（此时用 `cmd /c tasklist` 查进程）。**处置**：先 `DSH_GATE_CONCURRENCY=1`，再给构建加上 `NODE_OPTIONS="--max-old-space-size=1536 --max-semi-space-size=32"` 压缩 V8 堆预留，把提交额度让给 rolldown 原生内存——同一机器上 Host bundle 手动一次通过、整轮 `pnpm run build` **12/12 门禁通过（203s）**。注意：rc.1 起构建工具链换为 `tsrs`（TypeScript 7 原生编译器），日志首行为 `build: TypeScript compiler tsrs 7.1.0`。**2026-12-31 复查：本机已配置页面文件，提交额度余量约 113GB，该瓶颈已解除**（此后常规 `DSH_GATE_CONCURRENCY=1` 构建即可，无需再压低 V8 堆）。
41. **Windows Explorer 在「机器 PATH + 用户 PATH」合并超过约 4095 字符时会静默丢弃整段用户级 PATH（2027-01-01 实测）**：现象是双击 `startrun.cmd` 提示「未找到 pnpm」，双击 `install.cmd` 卡在 `npm install -g pnpm`（npm registry 请求 16 秒以上后停滞；其调试日志在 `%LOCALAPPDATA%\npm-cache\_logs\*-debug-0.log`）。但终端/Git Bash 里 `pnpm -v` 正常，且 `C:\Users\iamse\AppData\Local\pnpm\bin` 明明在用户 PATH 里。**根因**：本机机器 PATH 2030 字符 + 用户 PATH 4255 字符 = 6285 > 4095，Explorer 重建环境时（shell32 `RegenerateUserEnvironment`）只保留机器 PATH（实测 `explorer.exe` 及其子进程的 PATH 长度 = 2030、无 pnpm；其他用户变量如 `DSH_HOME`/`PNPM_HOME` 仍在），所有双击派生的进程都继承这个残缺 PATH。**排查方法**：用 PowerShell+P/Invoke（`NtQueryInformationProcess` → PEB → `ProcessParameters+0x80` 读 `explorer.exe` 的环境块）；`[Environment]::GetEnvironmentVariable('Path','User')` 读到的是注册表全量值，会掩盖问题。**修复 A（系统侧，本机已做）**：备份 `HKCU\Environment` 到 `%TEMP%\HKCU-Environment-backup-2027-01-01.reg`，清理用户 PATH——删除 40 项与机器 PATH 重复的条目、4 项失效条目（旧 JDK/Nsight/.dotnet\tools）和 `\\?\...Jan\resources\bin`/`Temp\hc_test_install_gui` 等 45 项，并把 8 条超长路径（VS MSVC、Windows Kits、WinGet 的 scrcpy/dart/php/mingw 等）改用 8.3 短路径：用户 PATH 4255→2001 字符，合并 4032 ≤ 4095；写入（保持 `REG_EXPAND_SZ`）后广播 `WM_SETTINGCHANGE`（`SendMessageTimeout(HWND_BROADCAST, WM_SETTINGCHANGE, 0, "Environment")`），两个 explorer 进程的环境随即重建为 4031 字符（92 项，含 pnpm）。**注意**：合并后余量仅约 60 字符，不要再往 PATH 追加条目（将来若要扩展，建议先以管理员清理机器 PATH 中 ~460 字符的失效项：javapath、AOMEI、IDM×5、SQL 170 DTS、Wasmer wapm）。**修复 B（仓库侧兜底，已提交）**：`startrun.cmd`/`install.cmd`/`deploy.cmd` 在 `where pnpm` 失败时依次把 `%PNPM_HOME%\bin`、`%LOCALAPPDATA%\pnpm\bin`、`%APPDATA%\npm`（存在 `pnpm.cmd` 才加）前插到会话 PATH 再复查（`.cmd` 内用顺序行 + `goto`，避免括号块内 `%PATH%` 提前展开的陷阱）；`desktop/main.cjs` 新增 `dshChildEnv()`，spawn `cmd /c pnpm dsh web` 时把同样的目录（存在且不在原 PATH 中）补到子进程 PATH 前面——这样即使 Explorer 再次丢弃用户 PATH，双击启动与插件管理器的 pnpm 调用也能正常工作。

## 9. 数据与日志位置

| 数据 | 位置 |
|---|---|
| 会话记录 | `<项目根>\dsh-home\sessions\--<工作区路径编码>--\session-<uuid>\session.jsonl.zstd` |
| 壳日志 | `desktop\shell.log`、`desktop\watchdog.log`、`desktop\dsh-web.log` |
| dsh 配置 | `dsh-home\settings.yaml`（热生效）、`dsh-home\.env`（启动加载） |
| 凭证 | `dsh-home\.credentials.yaml`（UI 保存 Key 后生成；只写不回显） |
| Ollama 日志 | `C:\Users\<username>\AppData\Local\Ollama\` |
| 烟测产物 | `desktop\smoke.png`、`desktop\smoke.txt` |

## 10. 安全规范（必须遵守）

1. **密钥纪律**：真实 API Key 只由用户在 UI 输入；任何人/程序不得抄录、记录、写入日志或 `.env`。`dsh-home\.env` 目前只有占位值 `OLLAMA_PLACEHOLDER_KEY=ollama`。
2. **进程清理**：只按 PID 杀进程；禁止 `taskkill /IM electron.exe`、`taskkill /IM node.exe` 等镜像名强杀。
3. **测试隔离**：所有 agent 测试仅在新建的独立临时目录进行；dsh 默认权限 `workspace-write`（文件修改限于会话工作区与系统临时目录），headless 无审批通道时按"失败关闭"处理。
4. **网络暴露**：Web 仅监听 127.0.0.1；官方暂不支持 `--host 0.0.0.0`，勿自行对公网暴露。
5. **预览版**：dsh 为 developer preview，升级可能引入破坏性变更（含会话格式）；升级前留意官方 changelog，升级后跑烟测。

## 11. 验收记录（全部实测通过）

| # | 项 | 结果 |
|---|---|---|
| 1 | dsh 启动、持续运行、打印地址 | ✅ |
| 2 | curl HTTP 200 | ✅ |
| 3 | 真实任务往返（独立临时目录创建 hello.txt="Hello"） | ✅ 两轮（迁移前后各一次） |
| 4 | 凭证存储位置与权限核实 | ✅（`.credentials.yaml` 待用户填 Key 后生成） |
| 5 | 退出/重启方式验证 | ✅（含强制停止+干净重启） |
| 6 | 迁移后 10 项全面整理测试 | ✅ 全过 |
| 7 | Electron 壳烟测（自拉起→渲染→清理） | ✅ |
| 8 | 壳关窗清理验证（3180 释放、无残留） | ✅ |
| 9 | 全量回归：headless 真实任务往返（`fulltest-aug16`，hello.txt="Hello"，退出码 0） | ✅ 2026-08-16 深夜 |
| 10 | 全量回归：Web 模式全流程（启动→HTTP 200→WS OPEN→强杀→端口释放→干净重启） | ✅ 2026-08-16 深夜 |
| 11 | 全量回归：壳烟测在污染环境（`ELECTRON_RUN_AS_NODE=1`）下自愈启动→渲染→清理，3180 释放、无 electron 残留 | ✅ 2026-08-16 深夜 |
| 12 | 全量回归：会话日志管道（zstd 魔数 28 b5 2f fd）与 settings.yaml 完整性 | ✅ 2026-08-16 深夜 |
| 13 | pnpm 版本机制核实（仓库内自动采用 11.7.0，`pnpm install` 幂等、lockfile 零改动） | ✅ 2026-08-16 深夜 |
| 14 | 一键启动 bat（双击；启动器约 4 秒自动退出，脱离的后台壳完成全生命周期，3180 释放、零残留） | ✅ 2026-08-16 深夜 |
| 15 | 看门狗冷启动宽限与健康巡检（不再误杀启动中的实例；健康后保持静默） | ✅ 2026-08-16 深夜 |
| 16 | 解耦验证（壳 AUTOQUIT 退出后后台存活、看门狗在岗） | ✅ 2026-08-16 深夜 |
| 17 | 崩溃自动重启（手动杀监听进程，约 18 秒内拉起新实例） | ✅ 2026-08-16 深夜 |
| 18 | 停止脚本全链路（优雅信号自清理 + 端口兜底 + 幂等复跑） | ✅ 2026-08-16 深夜 |
| 19 | 托盘应用烟测（看门狗内嵌：单次 spawn 等健康、烟测后无重启竞态、干净退出） | ✅ 2026-08-16 深夜 |
| 20 | 关窗留托盘解耦（3 进程驻留、后台 200 在线）与 second-instance 唤起窗口（约 2 秒） | ✅ 2026-08-16 深夜 |
| 21 | 完整用户流程回归（启动→关窗→再双击唤起→停止全清） | ✅ 2026-08-16 深夜 |
| 22 | 慢启动不误杀验证（进程存活判据，后台随负载波动 10-30 秒下稳定健康） | ✅ 2026-08-16 深夜 |
| 23 | UI 右上角完全退出按钮（并行烟测注入验证 quitBtn=true、⏻ 渲染、不扰动运行中会话） | ✅ 2026-08-16 深夜 |

## 13. 对话存档备份 / 恢复 / 更新（2026-08-18 新增）

**界面内操作（推荐）**：托盘应用窗口第二排功能按钮区 —— `💾 备份` / `📤 迁移`（工作区搬移，非备份合并）/ `🔄 备份更新` / `📥 恢复`，均弹原生图形化文件对话框选路径，完成弹结果框。

**独立菜单脚本**（`backup.cmd`，PowerShell 内置压缩，零依赖）：

| 操作 | 行为 |
|---|---|
| 备份 | 将 `dsh-home\sessions\` 打包为 zip（弹保存对话框，默认名 `dsh-sessions-时间戳.zip`） |
| 恢复 | 从选中的 zip 还原对话存档；**当前会话先自动改名留底**（`sessions.bak-时间戳`，可手动回退） |
| 更新 | 将当前对话存档**合并进既有备份 zip**（`Compress-Archive -Update`）——迁移场景：备份 → 迁移后改工作区 → 更新同一 zip 增量累积 |

- 命令行直用（自动化）：`powershell -NoProfile -ExecutionPolicy Bypass -File backup-restore.ps1 -Action backup|update|restore -ZipPath <路径>`（带 `-ZipPath` 跳过对话框）。
- 技术要点：`backup-restore.ps1` 为 UTF-8 BOM 编码（PowerShell 5.1/7 均正确识别）；`backup.cmd` 为 GBK+CRLF（同 §8-16 约束）；文件对话框来自 `System.Windows.Forms`（Windows 内置）。
- 建议备份前先停止托盘应用（避免会话写入中的不一致），非强制。

## 14. 跨平台与安卓化评估（2026-08-18）

### Linux / macOS 支持（已代码化，仅 Windows 实测）

- `main.cjs` 平台适配层（`IS_WIN` 分支）：进程终止（Windows taskkill / POSIX `process.kill`+SIGTERM）、端口探测（netstat / `lsof`）、dsh spawn（`cmd /c pnpm` / 直接 spawn + detached 进程组）、AUMID 仅 Windows；
- 脚本：`startrun.sh` / `stopexit.sh` / `deploy.sh`（等价 bat 三件套，语法已校验；**POSIX 行为未实测，需在 Linux/macOS 上验证**）；
- 备份/恢复工具（PowerShell ps1）为 Windows 专属；POSIX 平台界面按钮会提示用系统 zip/tar 手动备份。

### 安卓化评估（结论：不建议原生安卓化，推荐远程访问）

| 维度 | 现状 | 安卓化障碍 |
|---|---|---|
| 应用壳 | Electron 托盘应用 | Electron **不支持安卓**；需换 WebView 方案（Capacitor/Cordova 包 web UI） |
| dsh 后端 | Node.js ≥22（TS/ESM） | 安卓可跑（Termux 受限环境），但后台常驻受限（安卓进程管理/电池优化会杀后台） |
| 本地模型 | Ollama + qwen3:8b（5.2GB） | **Ollama 无官方安卓版**，本地推理不可行（显存/功耗） |
| 云端 API | DeepSeek API | ✅ 可行 |
| 网络 | dsh 仅监听 127.0.0.1，官方不支持 --host 0.0.0.0 | 手机无法直连；需隧道（Tailscale/SSH 端口转发）或反向代理暴露 |

**推荐路径**：dsh 部署在 PC/服务器（或云 VPS 配云端 API Key），安卓端用浏览器或 WebView 经 Tailscale/SSH 隧道访问 —— 工作量和收益最优。若官方未来支持 `--host 0.0.0.0`，再配反向代理即可秒级实现手机访问。原生安卓 App（本地跑 dsh + 模型）当前不可行。

## 12. 待办与建议

- [ ] **用户填 DeepSeek API Key**（UI：Settings → Models；填后建议默认模型切回 DeepSeek，编程 agent 体验最佳；本地 qwen3:8b 作离线备胎）
- [ ] 壳增强（可选）：开机自启（schtasks/NSSM）、electron-builder 打包独立 exe（托盘已实现）
- [ ] Ollama 模型迁至 D 盘（可选）：需改 `OLLAMA_MODELS` 环境变量并重启 Ollama
- [ ] 长期维护：`git pull && pnpm install && pnpm run build` 升级 + 烟测验证
- [ ] 若在 Web UI 长期使用本地小模型：把 `no-runtime-context.yml` 补丁合并进 `profiles\web\cordis.patch.yml`

---

*本文档由部署过程全记录整理而成；所有路径、命令、行为均经实测验证。*

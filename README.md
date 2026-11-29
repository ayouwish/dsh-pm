# dsh-pm

DeepSeek Harness 插件：把 `pm` 的 roadmap / 任务看板接进 DSH。

它不是重写 pm，而是**适配器**：状态仍然在 roadmap git 仓库里，读写仍然由 `pm.py` 完成；
插件把 pm 暴露成 DSH 的三样东西：

| 能力 | 内容 |
|---|---|
| **agent tools** | `pm_projects` / `pm_queue` / `pm_next` / `pm_task` / `pm_report` / `pm_dispatch` / `pm_sync` / `pm_build` / `pm_list` |
| **web 页面** | `GET /plugins/pm/`（项目总览）、`/plugins/pm/p/<project>`（项目看板）、`/plugins/pm/health` |
| **system prompt** | 一段说明，告诉每个会话如何领任务 / 上报 |

好处：DSH 会话直接调工具（不用 shell 记命令）；看板复用 DSH 自己的端口和登录态，
不需要再起一个 `pm serve`；领取任务时插件自动把 `exec.agent.id` 作为会话 id 传给 pm，
所以 `pm_next` 领取后 `pm_report` 能自动定位。

---

## 安装（桌面版）

桌面版的 `desktop` profile 由 Electron 应用**独占管理**，`dsh plugin` CLI 不能改它
（会报 `profile "desktop" is managed exclusively by the Electron application`）。
正确方式是走应用内的插件管理器：

1. 打开 DSH，侧边栏进入 **「插件」**；
2. 点 **「添加插件」** → 选 **「安装第三方插件」**；
3. 输入本地绝对路径 `F:/code/dsh-workspace/dsh-pm`（也支持包名 / Git 地址 / tgz）；
4. 安装完成后点 **「启用」**，重启一次 DSH（client 半侧要重新加载）；
5. 打开 **插件 → dsh-pm → 配置**，填服务器地址和 token，保存即可（见下）。

> 为什么不能直接改 profile 的 `package.json`：桌面版在启动/退出时会校验并接管这个文件，
> 手工改动可能被覆盖；插件管理器会同时处理依赖、bundle 注册和 pnpm 安装。
> 只有 `web` / `headless` 这类由 CLI 启动的非桌面 profile 才能用
> `dsh plugin --profile <name> add <path>`。

> WSL / Linux CLI profile 的安装步骤见 [INSTALL.md](INSTALL.md)。

## 在 DSH 里配置（推荐）

重启后在 **插件 → dsh-pm** 这一行会多出 **配置** 控件，点开就是连接表单：

- **服务器地址**：如 `http://127.0.0.1:8787` 或 `https://pm.example.com`；
- **Token**：和 `pm serve --token` 一致；留空表示保持已保存的值；
- **测试连接**：直接请求 `/api/meta`，显示项目数；
- **保存**：写入 `~/.pm/client.json`（和 `pm connect` 同一份文件）。

插件每次工具调用都会重新读取 `~/.pm/client.json`，所以**保存后立即生效，不需要再改
`cordis.patch.yml`，也不需要重启**。`pm connect <url> --token <token>` 写的也是这份文件。

优先级：`~/.pm/client.json`（配置页 / pm connect） > `cordis.patch.yml` 的 `config.server` > `PM_URL`；
token 同理。

## 远程 pm 服务（推荐，跨机器）

插件支持两种模式：**远程**（连独立 pm 服务，跨机器共享）和**本地**（直接调本机 pm.py）。

服务端（云服务器 / 常开机器）：

```bash
pm.py --roadmap /srv/my-roadmap serve --host 0.0.0.0 --port 8787 --token <secret>
# 建议 systemd + nginx HTTPS，见 pm 的 GUIDE.md §3.5
```

> `/srv/my-roadmap` 为空（或只有 `.git`）时，`serve` 会自动初始化
> `hub.json` + `projects/<name>/`；非空目录会拒绝，避免误建。

客户端（每台 DSH 机器）二选一：**插件页配置**（推荐，见上）或 `cordis.patch.yml`：

```yaml
- id: pm
  name: dsh-pm
  config:
    server: https://pm.example.com
    tokenEnv: PM_TOKEN     # 从环境变量读 token；也可直接写 token: xxx
```

改 `cordis.patch.yml` 需要重启；用插件页配置则保存即生效。插件工具全部走 HTTP（`/api/claim`、`/api/report`、`/api/bind`、
`/api/queue`、`/api/sync`、`/api/build`），`/plugins/pm/` 会 302 到 pm 服务自己的面板——
不再依赖 DSH 的端口。

会话绑定也由服务端保存（`/api/bind`，按 session id），所以同一会话换机器/重连后仍然绑定同一个项目。

## 配置

`~/.dsh/profiles/desktop/cordis.patch.yml`：

远程（推荐）：

```yaml
- id: pm
  name: dsh-pm
  config:
    server: https://pm.example.com
    tokenEnv: PM_TOKEN
```

本地（离线 / 单机）：

```yaml
- id: pm
  name: dsh-pm
  config:
    roadmap: /path/to/my-roadmap
    pm: /path/to/pm/pm.py
    python: python3
```

优先级：`config.server` > `PM_URL`；配了 server 就走远程，否则走本地。
本地模式没配 roadmap 时回退 `PM_ROADMAP` → `~/.pm/client.json`。

## 工具

| 工具 | 作用 |
|---|---|
| `pm_projects` | 列出 roadmap 里的项目 |
| `pm_queue` | 查看派工队列 |
| `pm_next` | 领任务：队列优先，其次最高优先级可开工 |
| `pm_task` | 领指定任务（`F-1:ios` 或 `english-coach/F-1:ios`），返回任务简报 |
| `pm_report` | 上报状态 / revision / 备注（自动带会话 id） |
| `pm_dispatch` | 派工进队列 |
| `pm_bind` | 把当前会话绑定到项目/泳道（服务端保存） |
| `pm_asset_upload` | 上传本地文件到 Asset Store |
| `pm_asset_list` | 列出资产（可按 feature） |
| `pm_asset_url` | 获取资产 URL |
| `pm_ask` | 对任务发起反馈（可阻塞） |
| `pm_feedback_list` | 查看反馈收件箱 |
| `pm_reply` | 回复反馈 |
| `pm_close` | 关闭反馈 |
| `pm_sync` | pull → build → commit → push |
| `pm_build` | 重新生成面板 |
| `pm_list` | 终端矩阵（需求 × 泳道 × revision） |

会话里可以直接说"领任务"、"做 F-1 的 iOS"、"上报完成"——插件注入的 system prompt
会让 agent 优先调用这些工具，而不是 shell 命令。

## 页面

- 远程模式：`/plugins/pm/` 302 到 `server` 的项目总览，看板由 pm 服务提供；
- 本地模式：`/plugins/pm/`、`/plugins/pm/p/<project>` 由插件即时构建；
- `/plugins/pm/health`：`{ok, mode, server | roadmap}`。

## 开发 / 自测

```bash
# 本地模式
PM_PYTHON=/path/to/python node test/mock.mjs
# 远程模式（先起一个 pm serve）
PM_TEST_SERVER=http://127.0.0.1:8813 PM_TEST_TOKEN=tok node test/mock.mjs
```

`test/mock.mjs` 用最小 cordis ctx stub 挂载插件，验证：10 个工具注册、health、
远程 bind/next/report 与 302，或本地的总览/看板路由。

## 限制与后续

- 远程模式：客户端不需要 Python/roadmap，只需要能访问 pm 服务 + token；
- 本地模式：插件通过 `spawnSync` 调 `pm.py`，机器上需要有 Python；
- 本地模式子进程输出走临时文件而不是 pipe（DSH 沙箱禁止命名管道，文件方式跨平台一致）；
- 远程模式绑定存在服务端，本地模式绑定存在客户端 `~/.pm`；
- 看板每次请求都会 `pm build`（约 0.3s），后续可加缓存；
- 目前是 host 插件；侧边栏原生 UI 可以用 `dsh.client` 入口做（phase 2）；
- 非桌面 profile（`web` / `headless`）才可以用 `dsh plugin --profile <name> add <path>`；
  桌面版 profile 必须用应用内插件管理器。

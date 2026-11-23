# dsh-pm 安装

`dsh-pm` 是一个独立 DSH 插件包，不依赖 iteration-hub 仓库一起安装。
它只连 pm 服务（NAS），本机不需要 Python、不需要 roadmap 仓库。

## 分发形式

| 形式 | 适合 |
|---|---|
| 本地目录 | 开发、内网分发 |
| `dsh-pm-0.1.4.tgz` | 拷贝到 WSL / 另一台机器，不依赖 git |
| npm 包名 | 发布后所有机器一条命令 |
| Git 地址 | GitHub 仓库 / release |

插件包本身包含：

```
package.json        # dsh.bundle.patch + dsh.client
cordis.patch.yml    # 插入 id: pm
lib/index.js        # Host：工具 + HTTP 路由
lib/client.js       # Client：插件页配置表单
```

## A. DSH Desktop（Windows / macOS）

桌面版的 `desktop` profile 由 Electron 应用独占管理，不能用 `dsh plugin` CLI。

1. 打开 DSH → **插件** → **添加插件** → **安装第三方插件**；
2. 填：
   - 本地目录：`F:/code/dsh-workspace/dsh-pm`
   - 或 tgz：`F:/code/dsh-workspace/dsh-pm/dist/dsh-pm-0.1.4.tgz`
   - 或 Git 地址 / npm 包名；
3. 安装 → 启用 → **重启一次 DSH**（加载 client 半侧）；
4. 插件 → `dsh-pm` → **配置**：
   - 服务器：`http://192.168.50.104:8787`
   - Token：你的 `PM_TOKEN`
   - 测试连接 → 保存。

保存后写 `~/.pm/client.json`，工具下一次调用立即生效，不需要再重启。

## B. WSL / Linux（CLI profile）

WSL 里需要先有 `dsh` CLI：

```bash
dsh --version
```

没有的话，按 DSH 官方 npm 安装方式安装（例如 `npm install -g @deepseek-ai/dsh`），
或者直接用 Windows 桌面版的插件管理器。

### B1. 复制插件到 WSL

从 Windows 盘：

```bash
cp -r /mnt/f/code/dsh-workspace/dsh-pm ~/dsh-pm
```

或者用 tgz：

```bash
cp /mnt/f/code/dsh-workspace/dsh-pm/dist/dsh-pm-0.1.4.tgz ~/
```

### B2. 安装到 web profile

```bash
# 本地目录
dsh plugin --profile web add ~/dsh-pm

# 或 tgz
dsh plugin --profile web add ~/dsh-pm-0.1.4.tgz
```

`web` profile 第一次使用会自动初始化。安装后启动：

```bash
dsh web
```

打开它输出的地址（注意不要和 pm 服务的 8787 端口冲突）。
如果要用固定端口，先看 `dsh web --help`。

### B3. 配置

在 DSH 页面：**插件 → dsh-pm → 配置**：

- 服务器：`http://192.168.50.104:8787`
- Token：`PM_TOKEN`
- 测试连接 → 保存

WSL 里 `127.0.0.1` 是 WSL 自己，不是 Windows/NAS，所以必须写 NAS 的局域网 IP。

### B4. 验证

新会话里：

```text
pm_projects
pm_bind english-coach
```

能看到项目就说明插件和 pm 服务都通了。

## C. 更新插件

- 本地目录：改完代码后在 **插件** 里禁用/启用，或重启 DSH；
- tgz：重新 `npm pack` 后重新安装；
- 发布 npm 后：插件管理器点 **更新**。

## 常见问题

**`profile "desktop" is managed exclusively by the Electron application`**
→ 桌面版必须用 GUI 插件管理器；`dsh plugin` 只能管理 `web`/`headless` 等 CLI profile。

**插件列表里没有「配置」**
→ client 半侧没加载：确认安装后重启过 DSH；或卸载后重新安装。

**`pm_projects` 报 fetch failed / 401**
→ 服务器地址是否 `http://<NAS-IP>:8787`，token 是否一致，NAS 防火墙是否放行。

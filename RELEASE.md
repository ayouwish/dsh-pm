# dsh-pm 发布说明

## 当前发布件

- 版本：`0.1.6`
- 包：`dist/dsh-pm-0.1.6.tgz`
- 内容：Host 工具 + Client 配置页 + `cordis.patch.yml`

## GitHub 发布（推荐先做）

在 GitHub 创建一个**空仓库** `ayouwish/dsh-pm`（不要勾 README），然后：

```bash
cd F:/code/dsh-workspace/dsh-pm
git remote add origin git@github.com:ayouwish/dsh-pm.git
git push -u origin main
git push --tags
```

到 GitHub Releases 新建 `v0.1.6`，把 `dist/dsh-pm-0.1.6.tgz` 作为附件上传。
插件安装时可以直接填：

- Git 地址：`git@github.com:ayouwish/dsh-pm.git`
- 或 release 里的 tgz

## npm 发布

`dsh-pm` 这个包名在 npm 上已被占用（当前是 `0.0.1`），不能直接发布。
可用的 scope 名是 `@ayouwish/dsh-pm`。

如果要用 npm，需要先把以下位置从 `dsh-pm` 改成 `@ayouwish/dsh-pm`：

- `package.json` 的 `name`
- `cordis.patch.yml` 的 `name`
- `lib/client.js` 的模块 id、`plugins.row.config` key、`plugins.bundle.config` key
- README/INSTALL 中的包名

然后：

```bash
npm login --registry=https://registry.npmjs.org
npm publish --access public
```

发布后插件管理器填 `@ayouwish/dsh-pm` 即可安装。

## 验证

```bash
tar -tzf dist/dsh-pm-0.1.6.tgz
node --check lib/index.js
node --check lib/client.js
```

# 私人日记社区插件

`@momeis/local-diary` 是 AuraBot 的独立社区插件，适用于 AuraBot `2.0.0-beta.56` 及以上、插件 API 3。它不会替换内置「私人日记」，也不会自动读取或迁移内置版的日记。

## 使用

启用插件，在宿主的「插件配置」里保存**平台、机器人 ID、主人 ID**。每份配置绑定一组账号；主人必须是该机器人的 AuraBot 主人（权限 5）。然后可以在面板点击「现在写一篇」，或在该主人私聊使用 `私人日记` 命令。也可设为每天定时写入，默认本机时间 23:30，次日 07:00–09:00 可补写。

- 默认只取该主人私聊的部分消息，跳过已遗忘的记录。配置「取样群聊 ID」才会加入指定群聊的摘录。
- 生成时，摘录会提交给**该机器人在 AuraBot 中配置的模型**；如果接的是云模型，摘录会发送给模型服务。生成的 Markdown 存在本机；自定义绝对路径后可选择另存一份到插件数据目录。面板状态会显示实际保存文件夹。
- 可在管理面板回看，或在配置的主人私聊中让工具查询；也可关闭私聊中的近期摘要。社区版不读取内置的心情、已看时间线，也不向内置记忆库写入。

## 构建与验证

在 AuraBot 仓库根目录执行（Node.js 22.18+；依赖和锁文件由仓库根目录管理）：

```sh
pnpm install --frozen-lockfile
pnpm -C community-plugins/local-diary run check
pnpm -C community-plugins/local-diary test
pnpm -C community-plugins/local-diary run dry-run local-diary-market
```

集成测试用临时目录和模拟模型，通过 AuraBot 本机市场真实安装 ZIP，再测试面板、路由与权限；它不会读现有聊天数据。`dry-run` 只生成本地产物，不发布：

- `dist/momeis-local-diary-v1.2.3.zip`：根目录含 `package.json`、`lib/index.js`（ESM）、`dist/panel.js`、本说明及许可证；不含日记和聊天数据。
- `dist/local-market/`：供本机市场测试的索引与 ZIP 镜像。
- `dist/release-preview/`：预览仓库根目录的 `.aurabot/versions.json` 版本条目，以及市场登记所用的 `registry.jsonl` 单行。

想在自己的 AuraBot 实例里试装时，用单独的数据目录启动测试实例，将 `dist/local-market/` 内的 `market.json` 和 `artifacts/` 复制到 `<AURABOT_DATA_DIR>.market-local`（在数据目录名后追加 `.market-local`，不是放在其内部）。然后在「模块市场」切换到「本机开发市场」，搜索 `momeis/local-diary`，安装并启用。避免覆盖已有本机市场索引。

## 上架

包名作用域 `@momeis` 必须与 GitHub 仓库所有者一致。把源码与 `.github/workflows/release-local-diary.yml` 推送至 `momeis/dsh-aurabot-qq`；确保默认分支包含该工作流，再在发行分支（例如 `local-diary-market`）手动运行 **Release AuraBot community Local Diary**。工作流发布并校验 ZIP 后，将 `.aurabot/versions.json` 更新到该发行分支。不要用 dry-run 的预览文件覆盖已有版本清单。

确认 Release 资产和分支清单均公开可访问后，将工作流摘要输出的 JSON 字符串追加到 [AuraBot 社区市场登记表](https://github.com/aureth-labs/dsh-aurabot-qq-market-dev/blob/main/data/registry/registry.jsonl)，提交 PR。合并并等待重新索引后，在 AuraBot 市场搜索「私人日记」或 `momeis/local-diary`。

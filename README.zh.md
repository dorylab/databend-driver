# ![Databend logo](assets/icon.png) Databend

[English](README.md) · [日本語](README.ja.md) · [Español](README.es.md)

Databend 是适用于 Dory 0.41.3 及更新版本的纯驱动插件。连接后直接进入 Dory 的 SQL 控制台，用资源管理器查看库表、列和数据。用户在权限范围内可执行 SQL、导出保留的结果、新建表导入、追加数据和重命名表。追加按批提交，中断后请先核对已写入的行数。

自建实例通常使用 HTTP 端口 8000。Databend Cloud 使用租户的 HTTPS 地址、SQL 用户、密码和计算仓库。数据库与角色可选。自定义 CA、客户端证书和 SSH 跳板机在 Dory 的连接设置中配置。每条 SQL 使用独立会话。查询可能唤醒暂停的计算仓库。写操作返回结果未知时请先检查数据库。

已在自建 Databend v1.2.881 上验证。SQL HTTP 服务必须在 `format_null_as_str=0` 时将 SQL NULL 编码为 JSON null。v1.2.250 会把空值和文本 `NULL` 编码为相同的字符串，连接检查会提示升级服务。

使用 Node.js 24，运行 npm ci、npm test 和 npm run package:local，在 Dory 的应用中心选择本地安装包。 [README](README.md)

## Databend Studio

支持纯内置视图的 Dory 开发版可使用 [Studio 插件](studio/README.md)。打开连接后直接进入原生 Explorer，侧栏提供 Explorer 和 SQL Console。进入 studio 目录执行 npm ci 和 npm run package:local，在应用中心安装 dist/local 中的包。流式查询、批量导入、重命名和托管网络设置仍需使用上面的纯驱动版。

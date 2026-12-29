# Databend Studio 0.4.0 本地验收

本次使用 Node.js 24、Dory App Kit 1.2.0 和支持 0.45.0 协议的开发版，在 macOS ARM64 和 Linux ARM64、x64 容器中验收。驱动单独版仍使用原有协议和构建流程。

- 驱动单独版 17 项测试通过，Studio 常规 15 项测试通过。CI 在打包前执行这两组测试，包含元数据、聚合、跨会话续页、快照变化、截断、非法参数、只读 SQL、取消和写入失联。两个依赖专用数据库的 Studio 用例默认跳过。
- App Kit 浏览器预览使用合成 HTTP 数据。通过 Chromium 检查英中日西四种语言的连接信息、浅色和深色主题、Stage 文件预览以及 Time Travel 快照对比。
- 本机使用 Databend Query 1.2.895 内嵌引擎和临时回环 HTTP 适配器。数据库执行实际 SQL、分组与 FUSE 快照读。以 2,880 行订单核对 12 个月的收入及 120 行明细的三页结果，检查 UInt64、Decimal、NULL 和字段顺序。另在独立测试数据库用 6,120 行检查过滤、汇总、截断、视图、写入后旧游标失效与刷新。
- 对本地和目录两种身份分别解包，按 0.3.4 → 0.4.0 → 0.3.4 顺序使用同一临时数据库，核对原生 SQL、Explorer 方法、已声明能力与工作区导航。
- 独立自托管 Databend Server 1.2.881 的 HTTP 验收在 macOS ARM64、Linux ARM64 和 Linux x64（跨架构容器）各通过 17 项测试。包含 6,120 行聚合、数据变更后拒绝旧游标、Stage 上传、CSV、NDJSON、Parquet 导入、Time Travel 对比与恢复。未使用 Databend Cloud 账号。

## 0.3.4 验收记录

使用支持 `driver.httpEndpoint` 的 Dory 开发版（宿主协议 0.42.2）。在 Dory 仓库运行 `node --import tsx scripts/acceptance/databend-desktop.mjs ../databend-studio/studio/dist --transport`，通过临时 SSH 服务和要求双向 TLS 的本地端点验证连接测试、创建、重新打开、原生 Explorer、SQL Console 和编辑。宿主另行检查了错误主机指纹、证书信任和主机名不匹配。

插件测试覆盖宿主网络接口在查询、历史快照和 Stage 上传中的使用。临时自托管 Databend 的导入和恢复测试使用本机 HTTP。未连接 Databend Cloud。

## 0.3.3 验收记录

发布版要求 Dory 0.42.1 或更高版本。桌面端使用示例订单检查新增、删除、修改和字段高亮。隔离自托管数据库验证了唯一键、组合键、空值与重复键、分页及高精度小数。Linux ARM64 宿主验证了只读会话下的快照对比。

## 0.3.0 基线验收

本次使用 Dory 0.42.0 工作区（基线 `75bd3838`）与 Studio 仓库（基线 `2a782c0`）的本地改动。Node.js 24，App API v2。真实数据库为隔离容器内的 Databend Query v1.2.881，SQL 角色为 `account_admin`。只读和撤权通过 Dory 组织权限模拟，未将其计为 Databend 原生低权限角色验收。

## 环境矩阵

| Dory                  | Databend | 结果   | 验证范围                                                                                      |
| --------------------- | -------- | ------ | --------------------------------------------------------------------------------------------- |
| Desktop · macOS ARM64 | 自托管   | 通过   | 隔离 Electron 配置、安装、连接测试与编辑、Overview、上传、导入、恢复、Explorer 和 SQL Console |
| Web · Linux ARM64     | 自托管   | 通过   | 生产镜像、PostgreSQL、平台管理员分配远程源、Chromium、上传、导入、恢复、只读拒绝与撤权        |
| Desktop               | Cloud    | 未验证 | 未提供专用租户、仓库和测试凭据                                                                |
| Web                   | Cloud    | 未验证 | 未验证云端网络、权限、仓库唤醒与上传接口                                                      |

两个 UI 流程均以含 360,000 条数据的 CSV 覆盖超过 4 MiB 消息上限的分块上传。通过 Stage 页建表、导入，确认服务端返回的加载行数，再通过 Time Travel 页恢复到新表。原生视图单独验证实际查询和浏览结果。

## 用例与证据

- 宿主协议、运行时、SDK、App Kit 共 90 个测试。覆盖未授权方法、普通页面禁止任意 SQL、超时仅取消对应请求、版本与本地包安装。Dory Web 与 App Host 类型检查通过。
- 根驱动 15 个测试。Studio 8 个测试（启用专用测试库）。三种格式分别执行新建和追加。CSV 额外检查自定义格式、表头、重复导入和文件历史。驱动重新核对文件与目标字段。失联写入只提交一次，错误状态保留查询 ID。取消、偏移错误、令牌失效及会话关闭使用模拟网络测试。
- 恢复历史数据后逐行核对，原表仍为 4 行，历史副本为 2 行。重复目标名失败。另以本地包在新数据库恢复 4 行，核对实际行数与快照一致。
- 用 App Kit 模拟数据检查取消上传后重新上传、导入确认、切换快照、行数与压缩字节差值、恢复确认、中英日西语言以及浅色和深色主题。
- macOS 与 Linux 各自通过 App Manager 分别测试本地和目录身份，按 0.2.2 → 0.3.0 → 重启 → 回退至 0.2.2 顺序使用相同连接描述和远程配置重新读取数据库。默认路由随版本从 Explorer 切换为 Overview，再回到 Explorer。未迁移用户的真实配置或密钥库。
- 0.41.0 和 0.41.3 的协议均能解析目录条目。新包最低宿主为 0.42.0，旧版缺少 SQL 方法权限检查，不能安装。已核对四个归档的 SHA-256、目录记录和校验文件。测试签名仅用于隔离的验收环境，未发布或生产签名。

## 复查步骤

插件命令和运行限制见 [README](README.md)。Dory 仓库从根目录运行以下命令。

    yarn workspace @getdory/app-protocol test
    yarn workspace @dory/app-host test
    yarn workspace @getdory/app-sdk test
    yarn workspace @getdory/app-kit test
    yarn workspace @dory/app-host typecheck
    yarn workspace web run typecheck
    yarn workspace dory compile
    node --import tsx scripts/acceptance/databend-desktop.mjs ../databend-studio/studio/dist --fixture

真实 Desktop 测试去掉 `--fixture` 并使用本地回环地址。真实 Web 测试用 `scripts/acceptance/app-web-smoke.mjs` 和 `scripts/acceptance/databend-web-host.mjs`，按脚本顶部说明配置镜像、测试包和容器可访问的 SQL 地址。仅在可销毁数据库设置 `DORY_TEST_STUDIO_WRITES=1`。它会保留上传文件、导入表和历史副本，便于核查。

## 尚需验证

Cloud、外部对象存储 Stage、非 ARM64 平台、真实数据库角色组合，以及网关长时间中断后的远端残留文件均需另行实测。恢复功能只写入新表，原表保持不变。

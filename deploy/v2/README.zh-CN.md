# MCPHub v2 部署与验收

这份指南部署本仓库的 v2 架构：**3 个应用容器 + 1 个数据库容器**。所有命令均在仓库根目录执行。使用本仓库源码构建，不能用上游 `samanhappy/mcphub` 镜像替代。

同一份代码和配置可以复现网关、执行隔离、Relay、缓存和日志机制。新安装不会自动带上我们的 MCP 包、账号、授权、历史日志或已预热的缓存；这些需要导入或恢复。上游可用性、账号权限和模型行为仍会影响测评结果。

## 1. 容器及调用链

| Compose 服务 | 职责 | 宿主机端口 |
| --- | --- | --- |
| `hub` | 网页、鉴权、路由、共享调度、日志；执行公共空间 STDIO MCP；托管 Relay 子进程 | 3003；Relay 3985 |
| `atlas-worker` | 执行 Atlas 空间的常驻 STDIO MCP；包、依赖、缓存与其他空间分开 | 不发布，Hub 在 Docker 网络内连接 |
| `toolathlon-worker` | 执行 Toolathlon 空间的常驻 STDIO MCP | 不发布，Hub 在 Docker 网络内连接 |
| `db` | PostgreSQL：配置、用户、分组、加密凭据和账号租约等 | 不发布 |

```text
客户端 → Hub:3003 → 公共空间 MCP（Hub 内） → 上游
                 → Atlas / Toolathlon 执行容器内的 MCP → 上游
                 → 已注册的任务回调 → 测评端启动的任务 MCP → 上游

支持 Relay 的请求 → Hub 容器内 Relay:3985 → IP 池 → 上游
```

任务容器仍由测评集或平台启动，不能把“任务连接”理解成 Hub 自动创建容器。工作容器按空间隔离，不是每个 MCP 一个容器；同一空间的不同版本通过独立进程和包目录运行。HTTP/远程 MCP 使用远程连接。

## 2. 准备代码和配置

需要 Linux Docker Engine、支持 Compose 的 Docker CLI、Git。部署用户应能运行 Docker。构建会联网下载基础镜像及依赖；无需先安装 Atlas、Toolathlon 或宿主机 Node.js。

```bash
git clone https://github.com/lilgong/mcphub.git
cd mcphub
# 如需复现特定版本，在此 checkout 对方提供的提交或发布标签。
git rev-parse HEAD
```

以下复制命令**仅用于新安装**。已有部署保留原 `.env`，不可覆盖。

```bash
umask 077
cp deploy/v2/.env.example .env
chmod 600 .env
```

编辑根目录 `.env`：

| 配置 | 怎么填 |
| --- | --- |
| `ADMIN_PASSWORD` | 首次创建 `admin` 用户的密码；已有管理员时修改此项不会重置其密码 |
| `JWT_SECRET` | 固定随机值，更新部署时保留；可以用 `openssl rand -hex 32` 生成 |
| `POSTGRES_PASSWORD` | 另生成一个随机十六进制密码；`DB_URL` 引用它，不要改 `db` 这个内部主机名 |
| `MCPHUB_V2_BIND` / `MCPHUB_V2_PORT` | 示例监听所有网卡的 3003；也可填本机网卡地址。3000 是容器内部端口 |
| `MCP_RELAY_URL` | 改成所有工作机器及任务容器都能访问的 `http://部署机器内网IP:3985`，不能填它们各自的 `127.0.0.1` |
| `MCP_RELAY_TOKEN` | 另生成一个随机值；客户端用相同 Token 访问 Relay。网页保存/重置后，以持久化的 Token 为准 |
| `IPWO_PROXY_*` | IP 池供应商提供的代理主机、端口、用户名、密码。轮换 IP 模式使用供应商生成的轮换用户名，不加粘性会话参数 |

`JWT_SECRET`、数据库密码、Relay Token 和工作容器 Token 各自独立，不能共用一个值。无需把每个 MCP 的上游 Key 都写进 `.env`；它们在导入后通过网页配置。

## 3. 构建并启动

先直接构建镜像，再生成工作容器配置。这样 Compose 首次校验必填的工作容器 Token 时，它们已经存在。生成脚本在镜像内运行，宿主机不需要安装 Node.js 或 pnpm。

```bash
docker build -t mcphub-v2:latest .
mkdir -p data
docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
  -v "$PWD/.env:/app/.env" \
  -v "$PWD/data:/app/data" \
  mcphub-v2:latest deploy/v2/prepare-workers.mjs

docker compose -p mcphub-v2 -f compose.yaml config --quiet
docker compose -p mcphub-v2 -f compose.yaml up -d --no-build
docker compose -p mcphub-v2 -f compose.yaml ps
```

脚本在根 `.env` 中补齐两个工作容器 Token、`MCPHUB_WORKERS` 等字段，并创建持久化目录；重复执行保留现有 Token。不要把完整 `docker compose config` 的输出发给别人，其中可能包含凭据；上面的 `--quiet` 只校验。

打开 `http://部署机器地址:3003`，使用 `admin` 和配置的密码登录。确认服务器防火墙允许客户端访问 3003；跨机器使用 Relay 时也需要允许相应工作机器访问 3985。工作容器端口和数据库端口无需对外发布。

## 4. 启动 Relay 和缓存

管理员进入网页的 Relay 设置，保存可访问的 Relay 地址及 Token，再点击启动。Relay 在 Hub 内启动，不依赖 Atlas 仓库。**Hub 重建或重启后需要再次从网页启动 Relay，它不会自动启动。**

本部署关闭全局 MCP/API IP 次数上限；登录等管理接口仍有各自的保护。每个 MCP 的调用调度及 Relay 的上游规则独立生效。新导入 MCP 的 Key、调用限速、超时和 Relay 开关也要逐项确认。

`relay-limits.example.json` 是本部署采用的 Relay 频率/并发参考配置。与代码默认值的主要差别是 arXiv 不额外限制间隔或并发；这不代表上游取消限流。需要复现此配置时，在 **Relay 停止期间**执行：

```bash
mkdir -p data/v2-container/runtime/relay
cp deploy/v2/relay-limits.example.json data/v2-container/runtime/relay/limits.json
# 然后回网页启动 Relay。
```

已有部署先确认是否要替换自己的规则；不要在 Relay 运行时覆盖它。也可以在网页逐项调整。网页修改会保存到持久化目录，不会回写仓库里的示例。

示例环境开启 OSM/Overpass 30 天缓存和 arXiv 查询 24 小时缓存。缓存保存在宿主机的 `data/v2-container/runtime/relay/`，新安装为空；不会随包导入自动得到历史缓存。错误不作为成功缓存保存。OSM 缓存只复用符合缓存匹配条件的成功响应，不改变工具 schema。缓存预热属于独立的可选操作，不是启动 Hub 的必要步骤。

环境中的 85/45 秒是 Relay 未被更具体配置覆盖时的后备期限，不是所有 MCP 的固定超时。Relay 按类别的期限、请求携带的预算，以及 MCP/测评客户端自己的超时共同作用；复现实验时也要对齐这些配置，不能只比 `.env`。

## 5. 导入 MCP、账号和调用权限

1. 在对应空间导入配套 `.mcpb` 或服务器定义。需要同样工具行为时，使用同一批包及版本；不要随意换成市场同名包。独立包可带自己的依赖，Hub 镜像不预装我们所有已注册的 MCP。
2. 公共空间的 STDIO 服务运行在 Hub；Atlas、Toolathlon 空间的 STDIO 服务按已生成的路由进入对应工作容器。
3. 单连接在服务器编辑页填写 Key。多账号/多版本的连接分别配置账号；需要任务启动凭据的服务按包声明在凭据页填写。OAuth 刷新与回填依赖配套测评适配器，不是所有 MCP 都由 Hub 自动刷新。
4. 在用户与分组中给调用组选择服务器、账号和工作区权限，生成调用 Key。**调用组 Key、上游 Key、Relay Token、工作容器 Token 是不同用途。**
5. 客户端通过 MCP SDK 访问 `/mcp/atlas/逻辑名`、`/mcp/toolathlon/逻辑名`，公共空间使用 `/mcp/逻辑名`。多账号使用 `X-MCPHub-Target: account-a` 等裸账号标识；任务回调需由配套适配器注册和续租，不能只填写一个目标头就完成隔离。

MCP 端点需要标准 MCP 初始化和工具调用协议，不能当作 Brave 等上游 REST API 使用。HTTP 转发型服务使用其 `/http/服务名/...` 路由及调用组 Key。

Toolathlon 接入还有一个独立前提：配套运行器、平台调度器领取账号时必须发送 `githubTaskLeases: true`，并实际支持 GitHub 任务租约。启用 GitHub 共享账号池时，旧调度器会收到 HTTP 422；这不是“账号忙”。我们在平台 `app/services/toolathlon_accounts.py` 中补了该参数，相关平台代码不属于这个 Hub 仓库，需要部署方同步更新。不要通过取消 Hub 检查来兼容旧运行器。

### 为新的空间部署执行容器

导入时填写新的空间名，只是在该命名空间保存包与服务器配置，不会创建 Docker 容器。Atlas 和 Toolathlon 的执行容器已在根 Compose 文件中预先定义，`prepare-workers.mjs` 也只生成这两个空间的路由。下面用 `benchmark-c` 演示添加第三个空间；它增加一个应用容器，不增加数据库。

**包先由 Hub 接收，再由工作容器执行：**

```text
宿主机：data/v2-container/runtime/uploads/mcpb/catalogs/benchmark-c/
  ↔ Hub：/app/data/uploads/mcpb/catalogs/benchmark-c/
  ↔ 新工作容器：/app/packages/（只读挂载）

新工作容器：/app/data/releases/（复制后的独立运行包）
  ↔ 宿主机：data/v2-container/workers/benchmark-c/releases/
```

服务器配置存储在 PostgreSQL。即使没有工作容器，已上传的包仍会保存在 Hub 挂载的宿主机目录，配置也可能已保存；但在当前 `MCPHUB_REQUIRE_WORKERS=true` 的部署中，启动该空间的常驻 STDIO MCP 时会因为未配置路由或容器不可达而失败。补齐执行配置后，在网页重载该 MCP，不必因为缺少容器就重新上传包。

1. 准备目录和额外 Compose 文件：

   ```bash
   mkdir -p data/v2-container/workers/benchmark-c \
     data/v2-container/runtime/uploads/mcpb/catalogs/benchmark-c \
     data/v2-container/runtime/usage/catalogs/benchmark-c
   cp deploy/v2/compose.extra-space.example.yaml compose.extra.yaml
   ```

   [额外 Compose 示例](compose.extra-space.example.yaml)定义工作进程、三个挂载和独立网络，并让 Hub 加入该网络。它不发布工作容器端口、不挂载 Docker socket、不向工作容器传入整个 `.env`。采用其他空间名时，统一替换示例中的 `benchmark-c` 和 Token 变量名；空间名使用小写字母开头的字母、数字、下划线或连字符，最多 48 字符。

2. 用 `openssl rand -hex 32` 生成新的控制 Token，在根 `.env` 增加：

   ```dotenv
   MCPHUB_BENCHMARK_C_WORKER_TOKEN=替换为生成的随机值
   ```

   同时编辑现有的 **同一条** `MCPHUB_WORKERS` JSON，在保留 Atlas、Toolathlon 和其他现有条目的前提下，添加以下成员：

   ```json
   "benchmark-c": {
     "catalog": "benchmark-c",
     "url": "ws://benchmark-c-worker:3100/stdio",
     "token": "替换为上述完全相同的随机值"
   }
   ```

   这是 JSON 对象中的一个成员，不是整份 `.env`，不要直接覆盖原来的对象，也不要在 `.env` 写第二个同名 `MCPHUB_WORKERS`。Token 在工作进程与 Hub 路由中必须一致；它不是模型调用组 Key。该路由将这个空间的 STDIO MCP 交给新容器，公共空间仍在 Hub 执行。

3. 在空闲维护窗口校验并启动，始终同时指定这两份 Compose 文件：

   ```bash
   docker compose -p mcphub-v2 -f compose.yaml -f compose.extra.yaml config --quiet
   docker compose -p mcphub-v2 -f compose.yaml -f compose.extra.yaml up -d --no-build
   docker compose -p mcphub-v2 -f compose.yaml -f compose.extra.yaml ps
   ```

   Hub 的 `.env` 路由需要重新创建容器才能加载。随后回网页启动 Relay，在 `benchmark-c` 空间导入或重载 MCP，核对执行位置和工具列表，并做一次只读调用。以后更新、停止和启动这套部署也保留两个 `-f` 参数；只用根文件会遗漏额外工作容器的部署配置。

同一空间确有系统依赖冲突时，可以按同样方式增加另一个执行容器，使用独立运行目录和 Token，再在 `MCPHUB_WORKERS` 中通过 `servers` 或 `targets` 精确分配服务器或账号。每个工作进程的 `catalog` 仍是该空间名。精确分配优先于空间默认路由，同一优先级不能同时匹配多个工作进程；这属于显式部署配置，Hub 不会自动探测冲突或创建容器。

## 6. 数据存在哪

| 宿主机目录 | 内容 |
| --- | --- |
| `.env` | 数据库、Hub、工作容器及 Relay 部署配置 |
| `data/v2-container/postgres` | PostgreSQL 数据，包括配置和加密凭据 |
| `data/v2-container/runtime` | 映射到 Hub 的 `/app/data`，包含上传包、凭据加密密钥及以下日志/缓存 |
| `data/v2-container/runtime/audit` | 工具调用审计 |
| `data/v2-container/runtime/usage` | 支持调用记录的 MCP wrapper 日志 |
| `data/v2-container/runtime/usage-statistics` | 调用统计索引/汇总，包括按上游 Key 的统计 |
| `data/v2-container/runtime/relay` | Relay 日志、规则、SQLite 缓存 |
| `data/v2-container/workers/atlas`、`workers/toolathlon` | 各工作容器包版本目录、依赖及运行缓存 |

加密密钥默认位于 `runtime/mcp_settings.json.credentials.key`，必须与数据库一起备份；如果使用 `MCPHUB_CREDENTIAL_ENCRYPTION_KEY` 则同时保存该环境配置。删除重建容器不会删除这些绑定目录，但丢失密钥后数据库里的凭据无法解密。PostgreSQL 不是所有调用日志的存储位置，迁移时不能只复制数据库。

## 7. 部署验收

```bash
docker compose -p mcphub-v2 -f compose.yaml ps
curl --fail http://127.0.0.1:3003/health
# Relay 启动后：
curl --fail http://127.0.0.1:3985/health
```

如果只绑定内网地址，把 curl 的 `127.0.0.1` 换成该地址。HTTP 200 不等于所有 MCP 都健康，检查响应中的 `status` 和连接计数。任务连接没有活动任务时不要求启动任务实例；空白新安装健康也不能证明包已导入。

交付前逐项确认：

- 3 个应用容器和数据库正常；服务管理页的执行位置正确，没有把两个空间的 STDIO 都放回 Hub。
- 每个所需 MCP 能列出工具；每套账号至少做一次允许的只读工具调用。多账号页面的列表计数不能替代实际的 `tools/list` 验证。
- 需要 Relay 的调用在 Relay 日志中可查；普通客户端能通过配置的地址访问，任务回调能从 Hub 到达测评机器。
- 网页调用日志有对应记录；需计费的请求记录正确的上游 Key 后缀，月统计可按 Key 和 MCP 查询。
- Toolathlon 领取空闲账号后返回选中的账号，不再把权限/协议错误显示成等待。使用不同账号并行时，不共用同一账号的任务状态。
- 记录 Git 提交和 `docker image inspect mcphub-v2:latest --format '{{.Id}}'` 的内容 ID；检查实际容器使用的 ID，而不是仅比较 `latest` 标签。

## 8. 更新、重启和迁移

先结束需要这些连接的测评并确认账号租约释放，再更新。不要在测评期间重建 Hub/工作容器。

```bash
git pull --ff-only
# 保留 .env 和 data，不重新复制示例、不旋转 Token。
docker compose -p mcphub-v2 -f compose.yaml build hub
docker compose -p mcphub-v2 -f compose.yaml up -d --no-build
docker compose -p mcphub-v2 -f compose.yaml ps
# 回网页启动 Relay，再按上面的验收步骤检查。
```

更新镜像时，Hub 与两个工作容器都使用 `.env` 指定的同一镜像。只修改 Hub/Relay 环境变量，可在空闲时执行 `docker compose -p mcphub-v2 -f compose.yaml up -d --no-deps --force-recreate hub`；仅 `restart` 不会加载新的环境变量。网页凭据修改通常不需要重建镜像，但已导出凭据的测评运行不一定热更新，要按该适配器的同步机制处理。

迁移一套已经配置好的服务，先结束任务、停止本 Compose 服务，再备份 `.env` 和完整 `data/v2-container`，保留文件权限，并记录代码提交和镜像。恢复时使用兼容版本，将这两部分恢复到新机器后再启动；更改对外 IP 时更新 Relay 地址和测评端 Hub 地址。不要复制仍在写入的 PostgreSQL 目录，也不要从另一套运行中的服务共用同一个数据库目录。

普通更新不要执行 `down -v`，也不要删除宿主机数据目录。部署目录、数据库备份、OAuth 文件和真实 Key 都不应提交到 Git 或随公开部署包分发。

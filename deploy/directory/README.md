# 企业目录部署与个人客户端接入

企业提供一个 HTTPS 地址，员工使用各自电脑上的 OpenMausBot。目录负责验证邮箱、同步成员和公开能力、转发协作请求。模型、Skill、MCP 和本地文件留在提供方。任务内容、结果与调用身份会经过目录，目录会保存会话、索引和涉及个人协作的请求记录。

每个工作区主动发起出站连接。个人电脑无需开放入站端口。需要长期在线的团队可以把自己的工作区部署在常开机器上。成员名单中的 `official` 仅用于标识官方来源。仅启动目录容器时，目录中还没有可执行的 Agent。

## 在客户端管理企业

首次部署按下文配置目录和 Docker 托管团队工作区。已有部署升级时请先备份。启用后台后，日常管理都在个人客户端完成，无需登录服务器、修改文件或重启 Docker。

1. 在侧栏底部点击 **登录企业账号**，使用企业管理员账号登录后点击 **企业管理**。若正在管理团队 Agent，先点击 **返回我的 Agent**。
2. 在 **成员管理 → 新建成员** 填写姓名、唯一邮箱、登录名和可选部门。需要管理全企业时勾选企业管理员。创建和重置密码时只显示一次新密码，请即时保存并安全交付。已有成员可编辑姓名、部门、企业管理权限，或停用和重新启用。停用和重置密码会撤销该成员的企业会话。请由另一位企业管理员为当前账号重置密码或调整自身权限。
3. 在 **常驻工作区 → 新建工作区** 填写名称、独立邮箱标识及说明，选择至少一位已启用成员担任管理员，按需设置官方标识和启动状态。邮箱用于固定身份，需与成员和其他工作区区分。官方标识只影响展示。等待状态从 **连接中** 变成 **运行中**。
4. 在 **编辑与分配管理员** 调整名单。保存工作区配置后，原管理会话失效，保留权限的人重新进入即可。停用成员前，先检查其负责的工作区是否还有其他可用管理员。
5. 只管理一个团队时，侧栏底部直接显示团队名称，例如 **管理小智**。管理多个团队时，打开 **管理团队 Agent** 选择目标。进入后即可配置 Agent、MCP、Skill 和公开能力。企业管理员负责成员和工作区名单，进入具体工作区也需列入该工作区管理员名单。日常调用已公开能力的成员无需管理权。
6. **停止** 会中断运行中的任务并保留工作区数据。停止后可 **归档工作区**，从活跃目录下线。需要重新使用时依次点击 **恢复工作区** 和 **启动**。

## 管理员首次部署

在安装了 Docker Compose 的服务器上，从仓库根目录执行以下命令。

```sh
cd deploy/directory
cp -n .env.example .env
cp -n members.example.json members.json
chmod 600 .env
```

1. 将 `.env` 中的 `OMB_PUBLIC_URL` 改为客户端能访问的 HTTPS 地址，例如 `https://agents.example.com`。仅同机联调可用 `http://127.0.0.1:8787`。
2. 将 `OMB_SIGNIN_SMTP_URL` 和 `OMB_SIGNIN_SMTP_FROM` 改为企业 SMTP 地址和发件人。用户名和密码中的特殊字符需做 URL 编码。
   仅使用账号密码时，删除两行 SMTP 配置，按下方步骤生成账号后再启动。
3. 在 `members.json` 中填写每个成员的唯一邮箱和姓名，可选 `department`、`employeeId`、`official`。示例邮箱仅用于测试。确保容器内的 node 用户能读取该文件。
4. 已有 HTTPS 网关时，转发至宿主机的 `127.0.0.1:8787`，保留 Origin 和 Cookie，关闭 SSE 响应缓冲，允许长连接和至少 125 秒的上游响应时间。网关和证书由部署方提供。
5. 如需语义检索，使用项目支持的 Node 版本在当前目录运行 `OMB_EMBEDDING_DIR="$PWD/model" node ../../scripts/install-directory-model.ts`，并在个人电脑的仓库根目录运行 `node scripts/install-directory-model.ts`。已有模型可在服务端 `.env` 指定 `OMB_EMBEDDING_DIR` 的绝对路径。两端使用相同的 BGE 模型后，目录同步能力向量，查询向量在本地计算。缺少模型时采用文本检索。

### 初始化首位企业管理员的登录账号

先在 `members.json` 中添加成员。从 `deploy/directory` 目录执行下列命令，为已有邮箱分配唯一登录名。

```sh
node ../../scripts/directory-account.ts members.json ada@example.com ada
```

命令只打印一次随机密码。请保护好名单文件并确保容器内的 node 用户可读。login 字段包含登录名、随机盐和 scrypt 摘要。已有账号可直接复用。

**使用企业管理后台请直接前往 [Docker 托管团队工作区](#docker-托管团队工作区)**，一次启动目录和托管服务。

### 仅启动目录的静态部署（可选）

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8787/api/health
docker compose logs --tail=30 directory
```

健康检查应返回 `{"service":"openmausbot-directory"}`。变更名单后执行 `docker compose up -d --force-recreate --wait` 重新加载成员并复核已有会话。日常升级用 `docker compose up -d --build --wait`。备份时保存成员名单、受保护的环境配置与 Compose 的 data 卷，保留该卷可在重启后继续使用已签发的会话。

## 个人电脑优先使用本机工作区

在仓库根目录用 Node.js 24 安装依赖、构建前端并启动。每台电脑只需一个客户端。

```sh
pnpm install --frozen-lockfile
pnpm exec vite build
export OMB_DIRECTORY_ORIGIN=https://agents.example.com
export OMB_LOCAL_WORKSPACE="$HOME/.openmausbot-workspaces/local"
export OMB_PORT=28610
node server/workspace-client.ts
```

打开[本机客户端](http://127.0.0.1:28610/)。同机测试可将 `OMB_DIRECTORY_ORIGIN` 改为实际目录地址，例如 `http://127.0.0.1:8787`。前端默认读取仓库的 `dist`，也可通过 `OMB_STATIC_DIR` 指定构建目录。

1. 默认 `desktop` 模式直接打开本机工作区。未登录即可使用本机 Agent、群组和对话。模型本身所需的网络与凭据由各模型决定。
2. 点击侧栏底部的 **登录企业账号**，输入账号和密码。登录后在 **探索与发现** 查看公开能力，点星标即可收藏。收藏的 Agent 出现在侧栏，任务由提供方执行。配置过目录的客户端会恢复已有企业连接。未指定目录地址时可先使用本机，或从企业协作设置走邮箱验证。
3. 普通成员可直接使用公开的 Agent。以下两步仅供团队管理员使用。点击侧栏的团队管理入口，确认显示 **正在管理 · 团队名称** 后再修改配置。同一浏览器的标签页一起切换，地址保持不变。
4. 通过 **新建或分享** 创建 Agent，选择服务器可用的模型。在服务器的 MCP 设置中添加并启用服务，为 Agent 选用该服务。在 Agent 的技能设置中添加并启用 Skill。打开 **能力与共享 → 公开发布**，扫描并选择要公开的工具、技能及能力说明后保存。命令、路径、凭据及网络地址均从服务器容器解析。
5. 点击 **返回我的 Agent** 即可让个人 Agent 查询刚发布的内容。关闭管理页面后，服务器继续运行。本机的 Agent、群组、收藏缓存和对话保存在本机。企业索引、收藏和对外分享设置按目录及成员身份区分，换账号后本机对话和 Agent 仍然可见。
6. 在 **企业账号** 中点击 **退出企业账号** 断开目录，保留本机工作区。企业登录用于协作与发现。多人共用一台电脑且希望各自保有私密记录时，请用下文的 `shared` 模式或独立系统账号。

## Docker 托管团队工作区

同一主机可以运行多个常驻工作区，所有工作区共用一个管理入口。每个工作区有独立数据目录、身份和执行进程。管理者能配置命令型 MCP，拥有服务器工作区管理权限。请只将彼此信任的工作区放在同一个容器里，独立信任范围请分别部署。成员的公开调用权与管理权分别配置。

### 启用企业管理后台

使用 Node.js 24，从仓库根目录构建。已有部署请沿用原有 Compose 项目名、目录地址、数据卷及工作区路径。

```sh
pnpm install --frozen-lockfile
pnpm exec vite build
node scripts/bundle-server.mjs
cd deploy/directory
umask 077
mkdir -p workspaces service-config
test -f service-config/client.json || printf '{}\n' > service-config/client.json
```

在上文创建的 `.env` 中设置以下参数。将示例管理员换成初始成员名单中已有账号的邮箱，可用英文逗号分隔多人。管理地址和目录地址分别由 HTTPS 网关转发到相应端口，保留原始 Host，支持长连接、WebSocket 和流式响应。同机可使用 `http://127.0.0.1:28630` 作为管理地址。

```dotenv
OMB_PUBLIC_URL=https://agents.example.com
OMB_SERVICE_PUBLIC_URL=https://manage.example.com
OMB_WORKSPACE_PORT=28630
OMB_ENTERPRISE_ADMINS=ada@example.com
OMB_SERVICE_CONFIG=./service-config
OMB_SERVICE_DATA=./workspaces
```

确保容器内 UID 1000 可读成员文件、配置目录和模型模板，可写工作区目录。新工作区从 `service-config/client.json` 复制模型模板，空模板可在进入管理后配置模型。已有工作区继续使用各自的 `config.json`。

默认运行镜像为 `node:24-bookworm-slim`。使用 DSH 时，将 `OMB_WORKSPACE_RUNTIME` 指向已安装 Linux 版 DSH 的基础镜像。配置 `customAcp` 实例，核对 CLI、文本模式和版本检测命令均指向容器内可执行路径，例如 `/usr/local/bin/dsh --version`。将启动脚本和凭据放在服务器只读挂载中，使用各工作区独立的主目录。ARM 主机使用 amd64 镜像时，在 Compose 覆盖文件中为 workspaces 指定 `platform: linux/amd64`。

```sh
docker compose -f compose.yaml -f workspaces.yaml up -d --build --wait
docker compose -f compose.yaml -f workspaces.yaml logs --tail=30 workspaces
```

随后启动或更新[个人客户端](#个人电脑优先使用本机工作区)，按[界面操作步骤](#在客户端管理企业)管理成员和工作区。服务器会自动同步启停状态，无需保持网页登录。也可直接打开管理地址，用工作区管理员自己的账号登录后选择工作区。

### 迁移与备份

- 首次启用时从挂载的 `members.json` 导入成员、账号、原有托管工作区及管理员，自动生成服务密钥。沿用旧工作区的邮箱和目录地址以匹配已有数据。迁移目录前先停旧进程，完整保留工作区内的 `company-account.json`、Agent 和消息数据库。
- 启用后以目录数据卷中的 `/data/enterprise.json` 为准。保留非空的 `OMB_ENTERPRISE_ADMINS` 以维持后台模式，该变量仅在首次导入时授予初始权限。后续密码和名单通过界面修改。旧静态部署可继续留空该变量并使用 `OMB_SERVICE_KEYS` 和旧脚本。
- 备份时保留 Compose 的 data 卷、初始成员文件、环境配置、模型及凭据和所有工作区目录。目录自动生成公开成员资料和 control 卷内的 `workspaces.json`。后者包含服务密钥，仅供托管服务只读挂载。备份和卷均应限制访问。

### 运行模式和旧版升级

| `OMB_WORKSPACE_MODE` | 用途 | 行为 |
|---|---|---|
| `desktop`（默认） | 个人电脑 | 固定使用 `OMB_LOCAL_WORKSPACE`，默认是 `OMB_WORKSPACES_DIR/local`。退出企业账号后继续运行 |
| `shared` | 共用电脑 | 延续旧个人模式，登录时按企业地址与邮箱选择独立工作区。切换时等待旧进程退出，有任务进行中会提示 |
| `service` | 常驻服务器 | 自动同步后台启用的工作区，静态模式读取密钥文件。兼容旧的 `OMB_SERVICE_ACCOUNTS` 逗号分隔名单，单用名单时需首次登录建立连接 |
| `lab` | 同机联调 | 并行恢复多个已绑定工作区，切走或退出浏览器后继续在线 |

从旧版升级先关闭旧进程并备份。已有个人数据时，明确将 `OMB_LOCAL_WORKSPACE` 指向之前含有 `bots.json` 和 `messages.db` 的个人目录，例如 `$HOME/.openmausbot-experience/workspaces/owner`。首次使用时按原绑定复制发布设置、私有能力和协作线程到 `collaboration` 子目录。每个运行实例使用独立的数据目录，同一份工作区只启动一次。使用 `shared` 或 `lab` 时将 `OMB_WORKSPACES_DIR` 指向相应工作区的共同父目录。

## 个人电脑使用邮箱验证码

使用原有个人工作区的单独启动命令进入邮箱绑定流程。

1. 打开个人工作区的 **左下角头像 → 设置 → 这个浏览器 → 企业协作**（桌面版选择“这个应用”），填入企业服务器地址和自己的企业邮箱。
2. 点击 **发送验证码**，输入邮件中的 8 位数字，点击 **登录并加入企业**。当前工作区绑定该地址和邮箱。更换使用者时使用独立的本地工作区。
3. 看到 **已连接** 后，打开 **探索与发现** 查看成员和可用能力。个人 Agent 可以自行发现并调用。新 Agent 在 **能力与共享 → 公开发布** 中选择开放的能力，私有 Agent 保持原有可见范围。
4. 客户端重启后自动恢复，网络中断后自动重连并重新上报已发布能力。电脑关机期间，其本地能力暂停服务。点击 **退出企业账号** 可停止协作并撤销在线会话，本机保留账号绑定、收藏和记录。离线退出时页面会提示服务端撤销尚未确认。

## 本机验收

本轮覆盖成员管理、双管理员授权与撤权、工作区启停和归档、本机使用、企业登录、远程管理、发布、发现、调用和重启。此前的三客户端邮箱验证记录也已保留。详见[本机 DSH 验收记录](../../docs/directory-docker-acceptance-zh.md)。

在仓库根目录可重复执行登录回归测试，测试使用独立临时数据和本机 SMTP 收件服务。

```sh
node_modules/.bin/vitest run --maxWorkers=1 server/enterprise-admin.test.ts server/workspace-login.e2e.test.ts server/workspace-account.e2e.test.ts src/components/WorkspaceAccountSettings.dom.test.ts
```

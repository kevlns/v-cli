<!-- Copyright © 2026 Vant <sl_kevln@163.com> -->

# Vant · V CLI

`@kevlns/v-cli`

## 简介

提供工具发现、插件路由、工程绑定、结构化能力执行和操作证据管理。

## 安装

Node.js 20 及以上；各工具的系统要求由插件清单和实际检测结果提供。

```sh
npm install -g @kevlns/v-cli
```

Unity 和 Figma 工具支持 Windows 与 macOS。通过工具发现入口查询本机安装版本、能力和配套指南。

## 基本用法

```sh
v-cli doctor
v-cli plugin list --json
v-cli agent index --json
v-cli agent docs
```

## 功能

### 两种执行入口

| 入口 | 职责 |
| --- | --- |
| v-cli art / unity / figma / ship / xlmerge | 插件子进程路由；参数和输出属于原工具 |
| v-cli capability list / describe / run | 结构化契约、绑定、前置条件、授权、证据和退出码 |

插件路由不会解析或改写插件输出；插件自己的 --help/--json 原样传入。五个官方插件均通过 capability 提供结构化调用、输入输出校验、资源互斥与执行记录。`v-cli capability coverage --json` 核对公开命令覆盖；具体契约以 `describe` 为准。

### 工程与结构化执行

```sh
v-cli project init --project .
v-cli project inspect --project . --json
v-cli capability list --json
v-cli capability describe unity.test-start --json
v-cli capability run unity.doctor --project . --json
v-cli capability run unity.test-start --project . --set mode=EditMode --json
```

project init 写入工程 `.vant/config/v-cli.json`，只保存 schemaVersion 和 provider bindings。已有配置只补缺失且有默认值的段，不覆盖已有值；显式 --binding 指向已有段时拒绝并提示 --reset。--reset 先备份再替换；--dry-run 不写配置或备份。art 图片通道需要显式 workspace/output/cache/projectId 绑定，不能猜当前图片工程 ID；视频通道以当前工程根目录保存独立配置与任务。

初始化也会按已安装工具的清单把完整技能（含 references、scripts）同步到 `$VANT_HOME/skills/managed`，默认位于 `~/.vant` 下。重复初始化复用内容一致的版本，`--dry-run` 只列出结果。用 `v-cli agent skills --json` 查看声明，用 `v-cli agent docs vant-spine-production` 读取美术工坊提供的 Spine 制作指南。

Vant 的角色、workflow 和项目组织属于 `.vant/config/project.json`，v-cli 不读取或写入。绑定路径限定工程内，拒绝穿越和链接越界；具体字段见 capability describe 的 provider.binding。

run 接受 --input JSON、--input-file FILE 和 --set k=v，按文件 → 内联 JSON → set 顺序合并，后者覆盖同名值。输入文件适合较大句柄或复杂结构，其路径以调用进程当前目录解析。目标由 --project 和绑定决定，不接受输入覆盖 projectPath。

默认每次调用记录到 `.vant/state/operations/<operationId>`，包含脱敏输入、事件、stdout/stderr 和结果。显式 --operation-id 必须唯一，不能覆盖；--no-persist 会失去原操作证据，不适合后续按句柄控制的生产启动。

### 生命周期与结果

| 字段 | 含义 |
| --- | --- |
| execution.status | 本次调用 succeeded/failed/cancelled/unknown |
| execution.lifecycle | 后端任务 accepted/running/completed/failed/cancelled/unknown |
| acceptance.status | 业务结论 passed/failed/not-run |
| handle | 原启动操作与真实后端身份，后续查询/取消/恢复按契约传入 |
| followUp | 尚需执行的查询或后续动作 |

退出码：0=验收 passed，1=执行或验收失败，2=未执行，3=已执行但未验收，4=已确认取消，5=结果未知。工具子进程 exit 0 不等于业务成功。异步 accepted 不是 completed；pending 时按 followUp 查询。

Unity 编译和测试触发返回真实 runId 句柄。跟踪同一次执行使用 unity.compile-query、unity.test-query、unity.test-cancel-run，把原结果 handle 放入输入文件：

```sh
v-cli capability describe unity.test-query --json
v-cli capability run unity.test-query --project . --input-file query.json --json
```

query.json 应包含完整的 handle 字段；不要手工伪造。每次查询使用新的 operationId。无参 compile-status/test-status 只是最近一次或当前状态观察，不能用来证明某个启动任务完成。unknown_run、缺少证据或身份失配不得回退最近任务。Unity runId 支持要求实际工具和工程适配包就绪；doctor 前置检查不可跳过。

### 美术工坊

先读取 `v-cli agent docs art`。美术工坊提供 `image`、`video` 和 `spine`。图片负责风格、生成编辑与定版，视频负责剧本、镜头、成片与精修，Spine 负责拆件、骨架和动作资源。v-cli 负责路由和执行证据。

图片使用 `v-cli art image ...` 与 `art.image-*` 能力，原有图片命令和 `art.*` 能力保留兼容。视频使用 `v-cli art video ...` 与 `art.video-*` 能力，请求内容通过工程内 JSON 文件传入；视频模型配置与数据分别归 `.vant/config/video.json`、`.vant/video`。写动作保留稳定操作身份和未知结果屏障，不能通过换通道或新 ID 重投相同未决请求。视频需要带该通道的 art-workshop 包及 Node.js 22.13 以上运行时。

```sh
v-cli art image config show
v-cli art image agent index
v-cli art image config validate
v-cli art video describe
v-cli art video media status
v-cli capability list --provider art --json
v-cli capability describe art.run-status --json
v-cli capability describe art.run-resume --json
```

原运行查询、取消、恢复通过 art.run-status/run-cancel/run-resume 传入原 handle。丢失启动回执用 art.run-recover 查唯一原登记；恢复不是重新生成。动态参考先分析，配置/引用变化重新预演；产品只有生成与定版两阶段。

远程图片使用 DashScope 或 OpenAI Images 协议，视觉分析使用独立连接。视频远程连接支持 MiniMax、火山方舟、百炼和 PackyAPI。使用 `v-cli art video settings get` 查看现有选择，按 `{id,modes}` 启用该模型支持的生成方式；`describe` 返回可用能力与参数。FFmpeg 与 ffprobe 由美术工坊检测及按需安装。认证由宿主从受控连接注入，详细能力见 art 的随包指南。

### 其他官方插件

| 命令 | 使用范围与边界 |
| --- | --- |
| unity | 精确 Editor 版本路由、CLI 校验、适配包安装和 Pipeline 调用；连接目标工程的运行中 Editor |
| figma | Figma 导出和 staging Prefab 工具；结构化 provider 仅离线 doctor/contract，不含联网导出或转换 |
| ship | 已构建游戏的 Steam/微信校验和开发渠道交付；不自动向玩家发布 |
| xlmerge | .xlsx/.xlsm Git 冲突三方裁决与写回；Agent 可用 prepare/apply，人工审阅可用 launch |

每个插件首调先读 agent docs，再 describe。不要将插件执行成功当作引擎运行、平台发布或美术产物已完成。

### Agent 文档与技能

```sh
v-cli agent skills --json
v-cli agent export --host codex --directory ./explicit-skill-root --dry-run
```

工具随包维护 skill，Vant 按 v-cli.plugin.json 的声明发现并加载。外部宿主使用显式 agent export，必须指定 host 和已存在的技能根目录。安装和运行不会探测或写入其他 Agent 的目录。

### 本地插件与 SDK

本地插件是可信本地代码，不是沙箱。最小模块示例：

```js
export default {
  name: "hello",
  description: "示例",
  apiVersion: 1,
  register(program, ctx) {
    program.action(() => ctx.log.result("hello"));
  }
};
```

保存为用户插件目录 hello.mjs 后可执行 v-cli hello。不能占用内置或官方保留命令名。插件清单契约见 [schema](schemas/v-cli-plugin.schema.json)。

```ts
import {
  createDefaultRegistry, createArtProvider, createFigmaProvider,
  createUnityProvider, runCapability, exitCodeForResult,
  CapabilityRegistry, NodeProcessExecutor, verifyExecutionHandle
} from "@kevlns/v-cli";
```

公开出口是 dist/sdk.mjs 与 dist/sdk.d.ts，对应 src/sdk.ts；核心不 import providers，默认装配在 src/default-registry.ts。传入完整 providers 集合会替换默认集合。资源声明不等于锁；SDK authorize 由组织层注入，未注入时报告 not-enforced。内核不自动重试生成或触发。

### 环境与开发

| 变量 | 用途 |
| --- | --- |
| VANT_HOME | 应用数据根，默认 ~/.vant |
| V_CLI_HOME | v-cli 独立主目录，优先于统一根 |
| V_CLI_PLUGIN_RESOLVE_FROM | 开发/测试解析官方包的根 |
| V_CLI_HOST_VERSION / V_CLI_PLUGIN_API / V_CLI_INVOKED_BY | 路由时注入宿主版本、契约和来源 |

前置 `v-cli --json CMD` 的 --json 由宿主消费；命令后的 --json 属于命令，官方插件原样转发。不能假设全局 JSON 开关会改写插件结果。

```sh
npm install
npm run generate:agents
npm run docs:check
npm run check
npm run test:package
```

skills/v-cli/references/project.md 从生成源和实际解析的插件清单生成。AGENTS.md 只约束本仓库开发。优先已安装依赖；完全无法解析时才使用 sibling 清单 bootstrap。发布前应以实际依赖检查，不把本地联接当作已发布版本。test:package 检查隔离安装、发现与真实路由，不证明 Unity、付费模型或平台端到端业务成功。

[架构规范](docs/registration-execution.md) · [身份矩阵](docs/execution-identities.md) · [协议解释](docs/provider-protocols.md) · [扩展与验证](docs/provider-development.md)

问题与缺陷可提交至 [GitHub Issues](https://github.com/kevlns/v-cli/issues)。

## 参考

### 开发与验证

```sh
npm ci
npm run check
npm run test:package
```

命令返回、结构校验、模拟测试与外部平台实际运行分别核验。发布版本和依赖以随包 `package.json` 为准。

### 文档

[Agent 调用规范](skills/v-cli/SKILL.md) · [文档规范](docs/documentation.md) · [执行身份与生命周期](docs/execution-identities.md) · [Provider 扩展与维护](docs/provider-development.md) · [Provider 协议解释](docs/provider-protocols.md) · [注册与执行架构](docs/registration-execution.md)

## 版权与许可

本工具采用 [LGPLv3 及 Vant 应用开发例外](LICENSE)。Copyright © 2026 Vant <sl_kevln@163.com>。Vant 为工具集品牌；Figma、Unity、Steam、微信及其组件归各自权利人所有，第三方组件适用各自许可。

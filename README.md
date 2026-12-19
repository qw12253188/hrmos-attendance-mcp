# HRMOS 勤怠 MCP

在自己的电脑上，通过支持本地 MCP 的 AI 客户端，或从命令行，读写本人 HRMOS 勤怠（原 IEYASU）的日次勤怠、项目日报和届出。**非官方、不是在线打卡网站。** 本项目通过 HTTPS 提交网页表单，不需要 Chrome、Playwright 或公司 API 密钥。自然语言由你的 AI 客户端理解；项目本身不调用大模型。

[AI 安装与操作指南](AGENTS.md) · [日本語クイックスタート](docs/ja.md) · [批量、例外与恢复](docs/workflow.md) · [示例计划](examples/split-day.json)

## 把仓库链接交给 AI

把本页地址和下面这句话交给能在你电脑上运行命令的 AI：

> 请根据这个仓库的 README 和 AGENTS.md，先审查源码与安装步骤，再在我电脑上独立安装，完成离线测试和 MCP 配置。个人信息由我自己在本机填写。先不要登录、写入勤怠或提交申请。安装后告诉我实际验证了哪些步骤。

普通网页聊天如果不能运行本机命令，只能提供指导。MCP 客户端需要支持本地 `stdio`；不使用 AI 也可以直接运行 CLI。

## 从零安装

建议 **Node.js 24 或 26（含 npm）**，另需 Git 或下载仓库 ZIP。依赖锁包含 Windows x64/ARM64 构建组件；维护环境是 macOS，其他操作系统需在目标机运行检查。无数据库、Docker、常驻服务器或系统定时任务。

1. 从 [Node.js 官网](https://nodejs.org/) 安装建议版本，重开终端，确认 `node --version`。如果下载了 ZIP，先解压并在含 `package.json` 的目录打开终端，跳过下方前两行。
2. 在新目录运行以下命令，把第一行的 `REPOSITORY_URL` 替换成仓库 Code 菜单里的 HTTPS 地址。Windows PowerShell 如果不允许运行 `npm.ps1`，把下文所有 `npm` 换成 `npm.cmd`，无须修改系统策略。

```sh
git clone REPOSITORY_URL hrmos-attendance-mcp
cd hrmos-attendance-mcp
npm ci
npm run check
npm run setup
```

`npm ci` 从锁文件安装依赖，会重建当前目录的 `node_modules`；不要从别的系统复制依赖。`check` 做类型检查、离线测试和构建。`setup` 只创建缺失的本机文件，**不会覆盖已有配置**。以上步骤不会提交 HRMOS 表单。

3. 仅用本地编辑器修改以下文件。账号密码不要发到聊天、截图或 GitHub。文件以明文存储，请限制本机访问权限。

| 本机文件 | 填什么 |
| --- | --- |
| `secrets/hrmos.local.json` | 本人的 `loginId` 和 `password`。不要使用别人的账号。 |
| `config/hrmos-profile.local.json` | 公司登录路径 `/公司标识/login`、取引先下拉文字、默认项目编号及名称、工作内容、出退勤和午休。`leaveProjectCodes` 填不计入实际工作的休假编号列表；不使用时设为 `[]`。所有 DEMO 值都要替换。 |

公司登录路径取自平时实际登录页的路径部分，不含域名。默认站点为 `https://p.ieyasu.co`。只支持相符的登录和表单结构；遇到单点登录、验证码、多因素认证或公司限制时请停止，按公司要求使用获准的方式。不要把真实公司配置写入示例文件。

4. 本机检查后生成 MCP 启动配置：

```sh
npm run doctor
npm run --silent mcp-config
```

`doctor` 只检查本机构建和配置，不验证账号权限。第二条命令根据本机路径生成 JSON，不含密码。将其中的服务合并到客户端现有配置，不要覆盖其他服务。如果客户端用其他配置格式，分别填入输出中的 `command` 和 `args`。重新加载后检查下表四个工具。移动目录或升级 Node 后重新生成。默认从项目目录读取配置，和 AI 启动时的工作目录无关。

## 使用顺序

| 工具 | 作用 |
| --- | --- |
| `hrmos_check_auth` | 用户同意联网后，检查个人登录；不填报。 |
| `hrmos_read_period` | 按日期范围看月表状态、休日和不完整记录。 |
| `hrmos_inspect_dates` | 只读指定日期，核对上下班、休息和多行日报。 |
| `hrmos_apply_plan` | 先预演，核对后再执行。省略 `dryRun` 时**只预演**；明确传 `false` 才真实提交。 |

例如：“先预览本周未填的工作日，周三最后一小时是社内会议。已有记录不要动。” 工具会把附加工作行从主项目工时中扣除，已配置的休假行不扣。请核对实际工作时间、项目和休息后再确认。

- 按东京日期处理。周末默认跳过，日期例外可指定周末；HRMOS 标记的休日不写普通勤怠或日报。默认不处理将来日期。
- 只有一条打卡、只有勤怠或只有日报时，普通成对填报默认跳过整天；`error` 模式拒绝冲突。明确修改才用 `overwrite`。覆盖日报会替换整组明细，先保留需要的行。
- 写入勤怠后先回读，再写日报并复核两者；申请核对新增记录，不等于审批通过。若有异常，停止本批剩余操作，不自动回滚或重试。详见[操作与故障处理](docs/workflow.md)。

## 适用范围

使用前确认公司允许。HRMOS [已公告](https://atdguide.hrmos.co/hc/ja/articles/65034403969305)自 2026 年 12 月 18 日起逐步加强对自动访问的限制。遇到拦截应停止，联系管理员或使用获准的官方方式。此工具不是[官方 REST API](https://ieyasu.co/docs/api)客户端，不规避访问限制。不同公司的项目列表、勤務区分、审批和表单会有差异；不保证所有环境通用。

高级配置参见 [.env.example](.env.example) 和 [表单映射示例](config/hrmos-contract.example.json)。环境变量需由启动进程传入，不会自动加载 `.env`。只在确有字段差异时设置 `config/hrmos-contract.local.json`。本仓库不提供任何真实账号、公司项目数据或定时任务。

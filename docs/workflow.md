# 填报、预演与核对

下面的日期、部门和项目都是示例。只在公司允许时操作本人真实记录。除安装、测试、doctor 和 mcp-config 外，查询和预演也可能需要登录。

## 命令行

在仓库根目录构建并配置后使用。Windows 下可用 `npm.cmd`。把示例复制到 `plans/` 下的个人文件，先换成真实日期、项目和内容，不要用演示值提交。

```sh
npm run dry-run -- 2025-04-07 2025-04-11
npm run verify-dates -- 2025-04 2025-04-08
npm run apply-plan -- plans/day.local.json --preview
```

确认预演无误且确实需要写入，才运行 `npm run apply-plan -- plans/day.local.json --apply`。命令行选项优先于 JSON。没有选项时按计划的 `dryRun`，缺省为预演。`npm run probe -- YYYY-MM` 是只读诊断，会在当前目录生成含真实数据的月度快照，不要上传。

## 常见计划

- [两段休息加会议](../examples/split-day.json)：09:00–21:15，休息 90 分钟，实际 645 分钟。会议 60 分钟，主项目自动算出 585 分钟。`breaks` 必须按顺序传完整列表；无休息传 `[]`。旧版单段 `breakStart` 和 `breakMinutes` 仍可用，不能与 `breaks` 同时传。
- 每周或每月填报：设定首尾日期，`excludeDates` 排除日期；对例外日使用 `overrides`。若只改个别日期，顶层设 `attendance: false` 和 `dailyReport: false`，在指定日期的例外项中显式提供两者。已有记录默认跳过。`overwrite` 会替换日报原有行，先读后改。
- 仅修改日报：`attendance: false`，显式给出每行 `workMinutes`。此时不从原有勤怠自动推算；先读实际工时。仅当用户明确要求申请时才用 `overrides[].applications`。休假日报不是申请，申请也不代表获批。申请查重仅依据可见列表，不覆盖所有历史页。
- 默认不填未来。不要把月表没有显示某日解释为可以写入。不同公司的勤務区分、半休和休假代码需要单独核实。

```json
{
  "startDate": "2025-04-07",
  "endDate": "2025-04-11",
  "dryRun": true,
  "excludeDates": ["2025-04-09"],
  "overrides": [
    { "date": "2025-04-08", "attendance": { "clockIn": "10:00", "clockOut": "19:00" } }
  ]
}
```

## 异常恢复

勤怠和日报为两次独立提交，没有跨表事务。`completed` 是已通过相应回读的步骤；`errors` 指出失败环节，`skipped` 是未做的操作。预演只生成计划，不验证实际写权限。项目不可用、回读不一致、服务异常或超时都可能导致部分写入。**不要盲目重试**。用 `hrmos_inspect_dates`、`verify-dates` 或正式页面核对，再确认是否只补缺失项。审批状态请查 HRMOS 申请列表。遇到限制请暂停，不尝试绕过。

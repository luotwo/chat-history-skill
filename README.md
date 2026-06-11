# chat-history — 让 Claude Code / Codex 读取自己的历史聊天记录

> 跨新会话无缝续命：列出会话、按时间查找、关键词搜索、局部读取。
>
> **v2.0 新增**：Token 用量统计 · 模型使用明细 · 工具调用分析 · Agent 子任务追踪 · 会话成本估算

## 版本

| 版本 | 目录 | 定位 |
|------|------|------|
| **标准版** | `/` (根目录) | 浏览器 — 列出、搜索、读取会话 |
| **增强版** | `/plus/` | 浏览器 + 数据分析面板 — Token/模型/工具/Agent 全维度分析 |

两个版本独立安装，可同时使用。增强版完全兼容标准版的所有功能。

## 安装

把压缩包拖到 Claude Code / Codex 窗口，说：

```
帮我安装这个 skills
```

或者指定路径：

```
安装 D:\downloads\chat-history-skill.zip 这个 skills
```

装好后**无需重启**，直接用自然语言。

## 标准版 — 使用

### 日常续命

```
"继续我上个会话的任务"
"看下我最近都聊了什么"
"把上个会话的结论总结一下"
```

### 按时间查找

```
"列出上周的会话"
"找一下 6 月 5 号前后的对话"
"看下本周三下午那次会话"
```

### 关键词搜索

```
"搜索关于数据库优化的话题"
"找找讨论过 PostgreSQL bug 的那次对话"
"之前聊过的 Redis 缓存方案在哪次会话里？"
```

### 局部读取

```
"看下上个会话最后 30 条消息"
"那个会话开头说了什么"
"只看我在上个会话里提的问题"
```

## 增强版 — 新增能力 (v2.0)

### Token 用量统计

```
"看下这个会话花了多少 token"
"逐轮查看 token 消耗"
"按模型分组统计 token 用量"
```

### 模型使用明细

```
"这个会话用了哪些模型"
"有没有意外用了贵的模型"
```

### 工具调用分析

```
"这个会话调了多少次工具"
"Bash 被调用了多少次"
"看下所有工具调用的参数详情"
```

### Agent 子任务追踪

```
"这个会话开了多少个子 Agent"
"子 Agent 分别消耗了多少 token"
```

### 成本估算

```
"列出最近一周的会话，按花费排序"
"看下这个月的总 token 成本"
"这个会话消耗了多少钱"
```

### 一键分析报告

```
"生成这个会话的完整分析报告"
```

## 命令参考

### 标准版

| 子命令 | 用途 |
|--------|------|
| `list` | 列出所有会话（按项目/时间/来源筛选） |
| `last` | 显示上一个（或上 N 个）会话 |
| `search` | 关键词搜索 — 默认搜索提问索引（快），`--content` 全文搜索 |
| `show` | 读取会话 — `--head` / `--tail` / `--range` / `--role` 局部读取 |

### 增强版

| 子命令 | 用途 |
|--------|------|
| `list --stats --sort tokens\|cost` | 列出会话，附带 Token/成本/模型/轮次概要 |
| `tokens [--per-turn] [--by-model]` | Token 用量详情 — 逐轮 / 按模型分组 |
| `models [--brief]` | 模型使用分布 |
| `tools [--detail] [--name X]` | 工具调用分析 — 次数/参数/过滤 |
| `agents [--cost]` | Agent 子任务追踪 |
| `report` | 一键完整分析报告（概要 + 模型 + token + 工具 + agent） |
| `show --tokens` | 读取会话，每条消息附带 token 标注 |

**双来源支持**: Claude Code (`~/.claude/projects/`) + Codex (`~/.codex/sessions/`)

## 增强版输出示例

```
$ chat_history_plus.js list --stats --limit 3

[claude] f71904bc-...  2026-06-10 → 2026-06-11  5679KB  提问 106 次
  项目: D:\BSC OPC Agent OS
  模型: deepseek-v4-pro  轮次: 1057  时长: 28h 59m
  tokens: 442.0M  in:1.2M out:750.3K cache_r:440.0M cache_w:0
  成本: ~$179.98

[claude] d490cd32-...  2026-06-11  351KB  提问 8 次
  项目: D:\BSC OPC Agent OS
  模型: deepseek-v4-pro  轮次: 89  时长: 40m 55s
  tokens: 13.4M  in:458.3K out:24.8K cache_r:12.9M cache_w:0
  成本: ~$6.57

─── 显示 3 / 1031 个会话 汇总 ───
总 tokens: 478.6M  总成本: ~$198.57  总轮次: 1432
```

## 原理

零依赖脚本（纯 Node.js 内置模块），读取本地落盘的 JSONL 聊天记录：

- **Claude Code** → `~/.claude/projects/<项目>/<session-id>.jsonl`
- **Codex** → `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`

不做任何网络请求，数据不出本机。

增强版额外解析 `assistant` 消息中的 `message.model`（模型名称）、`message.usage`（Token 明细），`tool_use` 块（工具调用），以及 `queue-operation` 中的 Agent 子任务信息。

## 兼容

- macOS / Linux / Windows
- Claude Code 全版本
- Codex 全版本
- Node.js 14+
<img width="1774" height="887" alt="589995399-cf0b5bc6-f5bf-4d9f-ac6a-c5e85cf09685" src="https://github.com/user-attachments/assets/0cf12119-49d6-4062-9454-4ed966a75633" />


## 许可

MIT

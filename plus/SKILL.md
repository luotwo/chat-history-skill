---
name: chat-history-plus
description: 增强版历史会话分析器。除基本会话浏览外，还提供 Token 用量统计、模型使用明细、工具调用分析、Agent 子任务追踪、会话成本估算。当用户提到"token用量"、"模型信息"、"花了多少token"、"会话统计"、"agent任务"、"工具调用"、"会话分析"、"成本"时使用。也兼容原 chat-history 的全部功能。
---

# chat-history-plus — 增强版历史会话分析器

在原 chat-history 的基础上，新增 **Token 用量统计、模型明细、工具调用分析、Agent 子任务追踪、会话成本估算**。

**统一入口**（零依赖，仅 Node.js 内置模块，跨平台）：

```bash
node {本技能目录}/scripts/chat_history_plus.js <子命令> [选项]
```

## 何时用哪个子命令

| 用户意图 | 命令 |
|---|---|
| 列出会话（含 token/模型/成本概要） | `chat_history_plus.js list [--cwd] [--stats]` |
| 查看某会话的 token 用量详情 | `chat_history_plus.js tokens <id前缀>` |
| 查看模型使用分布 | `chat_history_plus.js models <id前缀>` |
| 查看工具调用分析 | `chat_history_plus.js tools <id前缀>` |
| 查看 Agent 子任务追踪 | `chat_history_plus.js agents <id前缀>` |
| 查看会话完整分析报告 | `chat_history_plus.js report <id前缀>` |
| 读取会话内容（含 token 标注） | `chat_history_plus.js show <id前缀> [--tokens]` |
| 搜索历史会话 | `chat_history_plus.js search "关键词"` |
| 上一个会话 | `chat_history_plus.js last` |

## 子命令速查

### `list` — 列出会话（增强版）

```bash
# 基本列表（与原版相同）
chat_history_plus.js list --cwd --limit 10

# 增强列表：每行附带 token 用量和成本估算
chat_history_plus.js list --cwd --limit 10 --stats

# 仅显示某时间段的 token 消耗排行
chat_history_plus.js list --stats --since 2026-06-01 --sort tokens

# 按成本排序
chat_history_plus.js list --stats --sort cost
```

### `tokens` — Token 用量详情

```bash
# 查看某会话的完整 token 统计
chat_history_plus.js tokens 0ff7c0f9

# 逐轮查看 token 消耗
chat_history_plus.js tokens 0ff7c0f9 --per-turn

# 按模型分组汇总
chat_history_plus.js tokens 0ff7c0f9 --by-model
```

### `models` — 模型使用明细

```bash
# 查看某会话使用的所有模型及分布
chat_history_plus.js models 0ff7c0f9

# 仅列出模型名称（可 pipe 到其他命令）
chat_history_plus.js models 0ff7c0f9 --brief
```

### `tools` — 工具调用分析

```bash
# 查看某会话的工具调用统计
chat_history_plus.js tools 0ff7c0f9

# 显示每次工具调用的详情（含参数摘要）
chat_history_plus.js tools 0ff7c0f9 --detail

# 按工具名过滤
chat_history_plus.js tools 0ff7c0f9 --name Bash
```

### `agents` — Agent 子任务追踪

```bash
# 查看某会话中所有 Agent 子任务
chat_history_plus.js agents 0ff7c0f9

# 显示每个 Agent 的 token 用量和耗时
chat_history_plus.js agents 0ff7c0f9 --cost
```

### `report` — 完整分析报告

```bash
# 一键生成会话分析报告
chat_history_plus.js report 0ff7c0f9

# 报告含：概要、模型分布、token 用量、工具调用排行、Agent 任务
```

### `show` — 读取会话（增强版，支持 token 标注）

```bash
# 基本读取（与原版相同）
chat_history_plus.js show 0ff7c0f9 --tail 10

# 每条消息附带 token 用量标注
chat_history_plus.js show 0ff7c0f9 --tail 10 --tokens
```

### `search` / `last` — 搜索和上一个会话（与原版相同）

```bash
chat_history_plus.js search "读写分离" --content
chat_history_plus.js last --tail 30
```

## 输出字段说明

### Token 统计字段

| 字段 | 含义 |
|---|---|
| `input` | 输入 token 数（不含缓存） |
| `output` | 输出 token 数 |
| `cache_read` | 从缓存读取的 token 数 |
| `cache_write` | 写入缓存的 token 数 |
| `total` | 总 token 数 = input + output + cache_read + cache_write |
| `cost` | 估算成本（USD） |

### 模型信息字段

| 字段 | 含义 |
|---|---|
| `model` | 模型名称（如 `glm-5-turbo`, `claude-sonnet-4-6`） |
| `turns` | 该模型的对话轮次数 |
| `tokens` | 该模型的 token 消耗量 |
| `pct` | 占总 token 的百分比 |

### 工具分析字段

| 字段 | 含义 |
|---|---|
| `name` | 工具名称 |
| `calls` | 调用次数 |
| `first` | 首次调用时间 |
| `last` | 最后调用时间 |

## 使用建议

- **快速概览**：`list --stats` 一次看到所有会话的 token 用量和成本
- **深入分析**：`report <id>` 获取单个会话的完整分析报告
- **排查高消耗**：`tokens <id> --per-turn` 找出哪一轮消耗最多
- **成本控制**：`models <id>` 了解是否意外使用了更贵的模型

## 底层存储格式

与原 chat-history 相同（`~/.claude/projects/` 和 `~/.codex/sessions/`），额外解析：

- **assistant 消息**：`message.model`（模型名称）、`message.usage`（token 明细）
- **工具调用**：`message.content` 中 `type: "tool_use"` 的条目
- **Agent 子任务**：`type: "queue-operation"` 中 `operation: "enqueue"` 的条目，含 `<usage>` 块

## 与原 chat-history 的兼容性

所有原版子命令（`list`, `show`, `search`, `last`）和选项完全兼容。新增的 `--stats`, `--sort`, `--tokens`, `--per-turn`, `--by-model`, `--brief`, `--detail`, `--name`, `--cost` 选项在增强子命令中使用。

## 安装

```bash
cp -r chat_history_plus ~/.claude/skills/
```

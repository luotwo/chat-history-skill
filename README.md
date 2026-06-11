# chat-history — 让 Claude Code / Codex 读取自己的历史聊天记录

> 跨新会话无缝续命：列出会话、按时间查找、关键词搜索、局部读取。

## 为什么需要它？

Claude Code 和 Codex 每次新会话都是空白开局。上个会话聊了一半的任务、三天前那段关键的调试思路、上周产品讨论的结论——全沉在本地 JSONL 文件里。

**chat-history** 让 AI 能自己翻自己的聊天记录，一个自然语言指令就够了。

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

## 使用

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

## 能力

| 子命令 | 做什么 |
|--------|--------|
| `list` | 列出所有会话，支持按项目/时间范围/来源筛选 |
| `last` | 显示上一个（或上 N 个）会话 |
| `search` | 关键词搜索——默认搜提问索引（快），`--content` 全文搜索 |
| `show` | 读取指定会话，支持 `--head` / `--tail` / `--range` / `--role` 局部读取 |

**双来源支持**: Claude Code (`~/.claude/projects/`) + Codex (`~/.codex/sessions/`)

## 原理

零依赖脚本（纯 Node.js 内置模块），读取本地落盘的 JSONL 聊天记录：

- **Claude Code** → `~/.claude/projects/<项目>/<session-id>.jsonl`
- **Codex** → `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`

不做任何网络请求，数据不出本机。

## 兼容

- macOS / Linux / Windows
- Claude Code 全版本
- Codex 全版本
- Node.js 14+

## 许可

MIT

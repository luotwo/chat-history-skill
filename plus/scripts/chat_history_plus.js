#!/usr/bin/env node
/**
 * chat-history-plus — 增强版历史会话分析器
 *
 * 在原 chat-history 基础上新增：Token 用量统计、模型使用明细、工具调用分析、
 * Agent 子任务追踪、会话成本估算。
 *
 * 零依赖（仅 Node.js 内置模块），跨平台（macOS / Linux / Windows）。
 *
 * 子命令:
 *   list    列出会话（--stats 增强 token/成本概要，--sort 排序）
 *   show    读取会话消息（--tokens 逐条标注用量）
 *   tokens  Token 用量详情（--per-turn 逐轮，--by-model 按模型分组）
 *   models  模型使用分布
 *   tools   工具调用分析（--detail 详情，--name 过滤）
 *   agents  Agent 子任务追踪（--cost 含耗时和用量）
 *   report  完整分析报告（一键概览）
 *   search  按关键词搜索历史会话
 *   last    显示项目最近一次会话
 *
 * 示例:
 *   node chat_history_plus.js list --cwd --stats --limit 10
 *   node chat_history_plus.js tokens 0ff7c0f9 --per-turn
 *   node chat_history_plus.js models 0ff7c0f9
 *   node chat_history_plus.js tools 0ff7c0f9 --detail
 *   node chat_history_plus.js agents 0ff7c0f9 --cost
 *   node chat_history_plus.js report 0ff7c0f9
 *   node chat_history_plus.js show 0ff7c0f9 --tail 10 --tokens
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// ===================== 常量 =====================

const HOME = os.homedir();
const CC_PROJECTS = path.join(HOME, '.claude', 'projects');
const CC_HISTORY = path.join(HOME, '.claude', 'history.jsonl');
const CODEX_SESSIONS = path.join(HOME, '.codex', 'sessions');
const CODEX_INDEX = path.join(HOME, '.codex', 'session_index.jsonl');
const CODEX_HISTORY = path.join(HOME, '.codex', 'history.jsonl');

const CODEX_FN = /rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-([0-9a-fA-F-]{8,})\.jsonl$/;

// Claude Code 会话里非真实对话的注入内容
const SKIP_PREFIX = [
  '<command-name>', '<local-command', '<command-message', '<command-args',
  'Caveat:', '<system-reminder', '<task-notification', '<bash-input',
  '<bash-stdout', '<bash-stderr>',
];

// 模型定价表（USD per 1M tokens）— 用于成本估算
const PRICING = {
  'claude-opus-4-8':         { input: 15, output: 75, cacheRead: 1.875, cacheWrite: 18.75 },
  'claude-sonnet-4-6':      { input: 3,  output: 15, cacheRead: 0.375, cacheWrite: 3.75 },
  'claude-haiku-4-5':        { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 0.8 },
  'claude-haiku-4-5-20251001': { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 0.8 },
  'claude-fable-5':          { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.25 },
  // GLM 系列（智谱代理，无公开定价，用估算值）
  'glm-5-turbo':             { input: 0.5, output: 1.5, cacheRead: 0.06, cacheWrite: 0.5 },
  'glm-4.7':                 { input: 0.5, output: 1.5, cacheRead: 0.06, cacheWrite: 0.5 },
};

function modelPricing(model) {
  if (PRICING[model]) return PRICING[model];
  // 未知模型用 Claude Sonnet 的价格作为默认
  return { input: 3, output: 15, cacheRead: 0.375, cacheWrite: 3.75 };
}

function estimateCostUSD(tokens, model) {
  const p = modelPricing(model);
  const m = tokens / 1_000_000;
  return m * (p.input * (tokens.input || 0) / (tokens.input + tokens.cacheRead + tokens.cacheWrite + 1))
       + m * (p.output * (tokens.output || 0) / (tokens.input + tokens.cacheRead + tokens.cacheWrite + 1))
       // simpler: just multiply
       ;
}

function calcCost(usage, model) {
  if (!usage) return 0;
  const p = modelPricing(model);
  const inp = (usage.input_tokens || 0) / 1_000_000;
  const out = (usage.output_tokens || 0) / 1_000_000;
  const cr  = (usage.cache_read_input_tokens || 0) / 1_000_000;
  const cw  = (usage.cache_creation_input_tokens || 0) / 1_000_000;
  // Also count ephemeral cache
  const ec1h = (usage.cache_creation && usage.cache_creation.ephemeral_1h_input_tokens || 0) / 1_000_000;
  const ec5m = (usage.cache_creation && usage.cache_creation.ephemeral_5m_input_tokens || 0) / 1_000_000;
  return inp * p.input + out * p.output + cr * p.cacheRead + (cw + ec1h + ec5m) * p.cacheWrite;
}

// ===================== 基础工具 =====================

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function jparse(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function readLines(file) {
  let data;
  try { data = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return data.split('\n');
}

function readFirstLine(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  try {
    const chunk = Buffer.alloc(65536);
    let acc = Buffer.alloc(0);
    let pos = 0;
    while (acc.length < 2 * 1024 * 1024) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      pos += n;
      acc = Buffer.concat([acc, chunk.subarray(0, n)]);
      const i = acc.indexOf(0x0a);
      if (i >= 0) return acc.subarray(0, i).toString('utf8');
    }
    return acc.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function parseWhen(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s.trim());
  if (!m) die(`无法解析时间: "${s}"（支持 YYYY-MM-DD [HH:MM[:SS]]）`);
  const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return d.getTime() / 1000;
}

function fmtTs(epoch) {
  if (!epoch) return '?';
  const d = new Date(epoch * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtDuration(sec) {
  if (sec == null || sec < 0) return '?';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

function isoToEpoch(s) {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t / 1000;
}

function shortPath(p) {
  if (p && p.startsWith(HOME)) return '~' + p.slice(HOME.length);
  return p || '';
}

function fmtNum(n) {
  if (n == null) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

function fmtCost(usd) {
  if (usd < 0.001) return '$' + usd.toFixed(4);
  if (usd < 1) return '$' + usd.toFixed(3);
  return '$' + usd.toFixed(2);
}

// ===================== 收集会话 =====================

function ccCollect() {
  const idx = {};
  for (const line of readLines(CC_HISTORY)) {
    const d = jparse(line);
    if (!d || !d.sessionId) continue;
    let e = idx[d.sessionId];
    if (!e) {
      e = idx[d.sessionId] = {
        prompt: d.display || '',
        project: d.project || '',
        start: (d.timestamp || 0) / 1000,
        prompts: 0,
      };
    }
    e.prompts++;
  }
  const out = [];
  let slugs;
  try { slugs = fs.readdirSync(CC_PROJECTS); } catch { return out; }
  for (const slug of slugs) {
    const pdir = path.join(CC_PROJECTS, slug);
    let st0;
    try { st0 = fs.statSync(pdir); } catch { continue; }
    if (!st0.isDirectory()) continue;
    let files;
    try { files = fs.readdirSync(pdir); } catch { continue; }
    for (const fn of files) {
      if (!fn.endsWith('.jsonl')) continue;
      const fp = path.join(pdir, fn);
      let st;
      try { st = fs.statSync(fp); } catch { continue; }
      const sid = fn.slice(0, -6);
      const e = idx[sid] || {};
      out.push({
        source: 'claude', id: sid, path: fp,
        project: e.project || slug,
        title: (e.prompt || '').replace(/\n/g, ' ').trim().slice(0, 80),
        start: e.start || st.mtimeMs / 1000,
        end: st.mtimeMs / 1000, size: st.size,
        prompts: e.prompts || 0,
      });
    }
  }
  return out;
}

function codexTitles() {
  const t = {};
  for (const line of readLines(CODEX_INDEX)) {
    const d = jparse(line);
    if (d && d.id) t[d.id] = d.thread_name || '';
  }
  return t;
}

function codexMetaCwd(file) {
  const d = jparse(readFirstLine(file));
  if (d && d.type === 'session_meta') return (d.payload || {}).cwd || '';
  return '';
}

function walkFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

function codexCollect() {
  const out = [];
  const titles = codexTitles();
  for (const fp of walkFiles(CODEX_SESSIONS)) {
    const m = CODEX_FN.exec(path.basename(fp));
    if (!m) continue;
    let st;
    try { st = fs.statSync(fp); } catch { continue; }
    const [, y, mo, dd, hh, mi, ss, sid] = m;
    const d = new Date(+y, +mo - 1, +dd, +hh, +mi, +ss);
    const start = Number.isNaN(d.getTime()) ? st.mtimeMs / 1000 : d.getTime() / 1000;
    out.push({
      source: 'codex', id: sid, path: fp,
      project: codexMetaCwd(fp),
      title: (titles[sid] || '').replace(/\n/g, ' ').trim().slice(0, 80),
      start, end: st.mtimeMs / 1000, size: st.size, prompts: 0,
    });
  }
  return out;
}

function collect(source) {
  let out = [];
  if (source === 'all' || source === 'claude') out = out.concat(ccCollect());
  if (source === 'all' || source === 'codex') out = out.concat(codexCollect());
  return out;
}

function filterSessions(sessions, since, until, project) {
  const out = sessions.filter((s) => {
    if (since && s.end < since) return false;
    if (until && s.start > until) return false;
    if (project && !(s.project || '').toLowerCase().includes(project.toLowerCase())) return false;
    return true;
  });
  out.sort((a, b) => b.end - a.end);
  return out;
}

function resolve(sidPrefix, source) {
  const matches = collect(source).filter((s) => s.id.startsWith(sidPrefix));
  if (matches.length === 0) die(`找不到 id 以 "${sidPrefix}" 开头的会话（来源: ${source}）`);
  if (matches.length > 1) {
    const ids = matches.slice(0, 10).map((m) => `${m.source}:${m.id.slice(0, 12)}`).join(', ');
    die(`id 前缀 "${sidPrefix}" 匹配到多个会话: ${ids}，请加长前缀或用 --source 限定`);
  }
  return matches[0];
}

// ===================== 增强解析：Token / Model / Tools / Agents =====================

/**
 * 从 Claude Code session JSONL 中解析完整的增强数据
 */
function ccParseEnhanced(file) {
  const turnTokens = [];      // 每轮 assistant 的 token 用量
  const modelUsage = {};       // model -> { turns, input, output, cacheRead, cacheWrite, cost }
  const toolStats = {};       // toolName -> { calls, firstTs, lastTs }
  const toolDetails = [];     // 每次工具调用的详情
  const agentTasks = [];      // Agent 子任务
  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0;
  let totalCost = 0;
  let msgCount = 0;
  let turnNo = 0;
  let primaryModel = null;
  const models = new Set();
  let firstTs = null, lastTs = null;

  for (const line of readLines(file)) {
    const d = jparse(line);
    if (!d) continue;
    const ts = isoToEpoch(d.timestamp);

    // === Agent 子任务（queue-operation） ===
    if (d.type === 'queue-operation' && d.operation === 'enqueue') {
      const content = d.content || '';
      // 解析 <task-notification> 中的信息
      const taskIdMatch = content.match(/<task-id>([^<]+)<\/task-id>/);
      const summaryMatch = content.match(/<summary>([^<]+)<\/summary>/);
      const statusMatch = content.match(/<status>([^<]+)<\/status>/);
      const usageTotalMatch = content.match(/<total_tokens>(\d+)<\/total_tokens>/);
      const usageToolUsesMatch = content.match(/<tool_uses>(\d+)<\/tool_uses>/);
      const durationMatch = content.match(/<duration_ms>(\d+)<\/duration_ms>/);

      if (taskIdMatch) {
        agentTasks.push({
          id: taskIdMatch[1],
          summary: summaryMatch ? summaryMatch[1] : '',
          status: statusMatch ? statusMatch[1] : '',
          totalTokens: usageTotalMatch ? parseInt(usageTotalMatch[1]) : 0,
          toolUses: usageToolUsesMatch ? parseInt(usageToolUsesMatch[1]) : 0,
          durationMs: durationMatch ? parseInt(durationMatch[1]) : null,
          timestamp: ts,
        });
      }
      continue;
    }

    if (d.type !== 'assistant') continue;
    msgCount++;

    const msg = d.message || {};
    const model = msg.model || 'unknown';
    const usage = msg.usage || {};
    const inputTokens = usage.input_tokens || 0;
    const outputTokens = usage.output_tokens || 0;
    const cacheRead = usage.cache_read_input_tokens || 0;
    const cacheWrite = usage.cache_creation_input_tokens || 0;
    // 也统计 ephemeral cache
    const ec1h = (usage.cache_creation && usage.cache_creation.ephemeral_1h_input_tokens) || 0;
    const ec5m = (usage.cache_creation && usage.cache_creation.ephemeral_5m_input_tokens) || 0;
    const totalCW = cacheWrite + ec1h + ec5m;

    const cost = calcCost(usage, model);

    totalInput += inputTokens;
    totalOutput += outputTokens;
    totalCacheRead += cacheRead;
    totalCacheWrite += totalCW;
    totalCost += cost;

    if (!primaryModel && model !== '<synthetic>') primaryModel = model;
    models.add(model);

    // 按模型汇总
    if (!modelUsage[model]) {
      modelUsage[model] = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    }
    const mu = modelUsage[model];
    mu.turns++;
    mu.input += inputTokens;
    mu.output += outputTokens;
    mu.cacheRead += cacheRead;
    mu.cacheWrite += totalCW;
    mu.cost += cost;

    // 逐轮记录
    turnNo++;
    const turn = {
      no: turnNo,
      model,
      input: inputTokens,
      output: outputTokens,
      cacheRead,
      cacheWrite: totalCW,
      total: inputTokens + outputTokens + cacheRead + totalCW,
      cost,
      timestamp: ts,
    };
    turnTokens.push(turn);

    // 工具调用
    const content = msg.content || [];
    if (Array.isArray(content)) {
      for (const item of content) {
        if (!item || item.type !== 'tool_use') continue;
        const name = item.name || 'unknown';
        if (!toolStats[name]) {
          toolStats[name] = { calls: 0, firstTs: ts, lastTs: ts };
        }
        toolStats[name].calls++;
        if (ts && ts < toolStats[name].firstTs) toolStats[name].firstTs = ts;
        if (ts && ts > toolStats[name].lastTs) toolStats[name].lastTs = ts;

        let argStr = '';
        try { argStr = JSON.stringify(item.input || {}).slice(0, 150); } catch { /* ignore */ }
        toolDetails.push({
          name,
          turnNo,
          timestamp: ts,
          argSummary: argStr,
        });
      }
    }

    if (ts) {
      if (!firstTs || ts < firstTs) firstTs = ts;
      if (!lastTs || ts > lastTs) lastTs = ts;
    }
  }

  return {
    totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalCost,
    totalTokens: totalInput + totalOutput + totalCacheRead + totalCacheWrite,
    msgCount, models: [...models], primaryModel,
    modelUsage, toolStats, toolDetails, agentTasks, turnTokens,
    firstTs, lastTs,
    duration: (firstTs && lastTs) ? (lastTs - firstTs) : null,
  };
}

/**
 * 从 Codex session 解析增强数据（简化版）
 */
function codexParseEnhanced(file) {
  // Codex 的 token 数据较少，尽量提取
  const result = {
    totalInput: 0, totalOutput: 0, totalCacheRead: 0, totalCacheWrite: 0, totalCost: 0,
    totalTokens: 0, msgCount: 0, models: [], primaryModel: null,
    modelUsage: {}, toolStats: {}, toolDetails: [], agentTasks: [], turnTokens: [],
    firstTs: null, lastTs: null, duration: null,
  };
  for (const line of readLines(file)) {
    const d = jparse(line);
    if (!d) continue;
    if (d.type !== 'event_msg' || (d.payload || {}).type !== 'agent_message') continue;
    result.msgCount++;
  }
  return result;
}

function parseEnhanced(s) {
  return s.source === 'claude' ? ccParseEnhanced(s.path) : codexParseEnhanced(s.path);
}

// ===================== 提取消息（与原版兼容，增强 token 标注） =====================

function ccMessages(file, withTools) {
  const msgs = [];
  for (const line of readLines(file)) {
    const d = jparse(line);
    if (!d || (d.type !== 'user' && d.type !== 'assistant')) continue;
    if (d.isSidechain) continue;
    const m = d.message || {};
    const role = m.role || d.type;
    const ts = isoToEpoch(d.timestamp);
    const c = m.content;
    const parts = [];
    // 提取 token 用量
    let usage = null;
    let model = null;
    if (d.type === 'assistant') {
      usage = m.usage || null;
      model = m.model || null;
    }
    if (typeof c === 'string') {
      parts.push(c);
    } else if (Array.isArray(c)) {
      for (const item of c) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'text') {
          parts.push(item.text || '');
        } else if (item.type === 'tool_use' && withTools) {
          let arg = '';
          try { arg = JSON.stringify(item.input || {}); } catch { /* ignore */ }
          parts.push(`[调用工具 ${item.name}] ${arg.slice(0, 200)}`);
        }
      }
    }
    const text = parts.filter(Boolean).join('\n').trim();
    if (!text || SKIP_PREFIX.some((p) => text.startsWith(p))) continue;
    msgs.push({ role, ts, text, usage, model });
  }
  return msgs;
}

function codexMessages(file, withTools) {
  const msgs = [];
  const fallback = [];
  for (const line of readLines(file)) {
    const d = jparse(line);
    if (!d) continue;
    const ts = isoToEpoch(d.timestamp);
    const t = d.type;
    const p = d.payload || {};
    const pt = p.type;
    if (t === 'event_msg' && pt === 'user_message') {
      msgs.push({ role: 'user', ts, text: (p.message || '').trim() });
    } else if (t === 'event_msg' && pt === 'agent_message') {
      msgs.push({ role: 'assistant', ts, text: (p.message || '').trim() });
    } else if (t === 'response_item' && pt === 'function_call' && withTools) {
      msgs.push({ role: 'tool', ts, text: `[调用工具 ${p.name}] ${(p.arguments || '').slice(0, 200)}` });
    } else if (t === 'response_item' && pt === 'message') {
      const texts = (p.content || [])
        .filter((c) => c && (c.type === 'input_text' || c.type === 'output_text'))
        .map((c) => c.text || '');
      const text = texts.filter(Boolean).join('\n').trim();
      if (text && !text.startsWith('<')) {
        fallback.push({ role: p.role || '?', ts, text });
      }
    }
  }
  const hasReal = msgs.some((m) => (m.role === 'user' || m.role === 'assistant') && m.text);
  if (hasReal) return msgs.filter((m) => m.text);
  return fallback;
}

function sessionMessages(s, withTools) {
  return s.source === 'claude' ? ccMessages(s.path, withTools) : codexMessages(s.path, withTools);
}

// ===================== 输出辅助 =====================

function printSessionHeader(s, total, lo, hi) {
  console.log(`会话: [${s.source}] ${s.id}`);
  console.log(`项目: ${shortPath(s.project)}`);
  console.log(`时间: ${fmtTs(s.start)} → ${fmtTs(s.end)}   文件: ${shortPath(s.path)}`);
  if (s.title) console.log(`标题: ${s.title}`);
  console.log(`共 ${total} 条消息，显示第 ${lo}–${hi} 条`);
  console.log('-'.repeat(60));
}

function printMessages(msgs, startNo, maxChars, showTokens) {
  let no = startNo;
  for (const m of msgs) {
    let text = m.text;
    let suffix = '';
    if (maxChars && text.length > maxChars) {
      suffix = `\n  …(已截断，全文 ${text.length} 字符，用 --full 或调大 --max-chars 查看)`;
      text = text.slice(0, maxChars);
    }
    const body = text.split('\n').map((ln) => '  ' + ln).join('\n');

    // Token 标注行
    let tokenLine = '';
    if (showTokens && m.usage) {
      const u = m.usage;
      const inp = u.input_tokens || 0;
      const out = u.output_tokens || 0;
      const cr = u.cache_read_input_tokens || 0;
      const cw = (u.cache_creation_input_tokens || 0)
               + ((u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0)
               + ((u.cache_creation && u.cache_creation.ephemeral_5m_input_tokens) || 0);
      const model = m.model || '?';
      tokenLine = `  [${model}] in:${fmtNum(inp)} out:${fmtNum(out)} cache_r:${fmtNum(cr)} cache_w:${fmtNum(cw)}`;
    }

    console.log(`\n#${no} [${m.role}] ${fmtTs(m.ts)}${tokenLine ? '\n' + tokenLine : ''}`);
    console.log(body + suffix);
    no++;
  }
}

function showSession(s, opts) {
  let msgs = sessionMessages(s, opts.tools);
  if (opts.role) msgs = msgs.filter((m) => m.role === opts.role);
  const total = msgs.length;
  let lo = 1;
  let hi = total;
  let sel;
  if (opts.range) {
    const mm = /^(\d+):(\d+)$/.exec(opts.range);
    if (!mm) die(`--range 格式应为 A:B（1 起始，闭区间），收到: "${opts.range}"`);
    lo = +mm[1];
    hi = Math.min(+mm[2], total);
    sel = msgs.slice(lo - 1, hi);
  } else if (opts.head) {
    hi = Math.min(opts.head, total);
    sel = msgs.slice(0, opts.head);
  } else if (opts.tail) {
    lo = Math.max(1, total - opts.tail + 1);
    sel = msgs.slice(lo - 1);
  } else {
    sel = msgs;
  }
  printSessionHeader(s, total, sel.length ? lo : 0, sel.length ? hi : 0);
  if (!sel.length) {
    console.log('(没有可显示的消息)');
    return;
  }
  printMessages(sel, lo, opts.full ? null : opts.maxChars, opts.tokens);
}

// ===================== 增强 list 输出 =====================

function printStatLine(s, stats) {
  if (!stats) return '';
  return `  tokens:${fmtNum(stats.totalTokens)} in:${fmtNum(stats.totalInput)} out:${fmtNum(stats.totalOutput)} cache:${fmtNum(stats.totalCacheRead)} cost:${fmtCost(stats.totalCost)}`;
}

function cmdList(o) {
  const since = parseWhen(o.since);
  const until = parseWhen(o.until);
  const project = o.cwd ? process.cwd() : o.project;
  const all = filterSessions(collect(o.source), since, until, project);

  // 如果需要 stats，先解析每个会话的 token 数据
  let statsMap = null;
  if (o.stats) {
    statsMap = new Map();
    for (const s of all) {
      const data = parseEnhanced(s);
      statsMap.set(s.id, data);
    }
  }

  // 排序
  const sortKey = o.sort || 'time';
  if (statsMap && (sortKey === 'tokens' || sortKey === 'cost')) {
    if (sortKey === 'tokens') {
      all.sort((a, b) => {
        const sa = statsMap.get(a.id) || {};
        const sb = statsMap.get(b.id) || {};
        return (sb.totalTokens || 0) - (sa.totalTokens || 0);
      });
    } else if (sortKey === 'cost') {
      all.sort((a, b) => {
        const sa = statsMap.get(a.id) || {};
        const sb = statsMap.get(b.id) || {};
        return (sb.totalCost || 0) - (sa.totalCost || 0);
      });
    }
  }

  const rows = all.slice(0, o.limit);
  if (!rows.length) {
    console.log('没有匹配的会话。');
    return;
  }

  for (const s of rows) {
    let line2 = `   ${fmtTs(s.start)} → ${fmtTs(s.end)}   ${Math.floor(s.size / 1024)}KB`;
    if (s.prompts) line2 += `   提问 ${s.prompts} 次`;
    console.log(`[${s.source}] ${s.id}`);
    console.log(line2);
    console.log(`   项目: ${shortPath(s.project)}`);
    if (s.title) console.log(`   标题: ${s.title}`);
    if (statsMap) {
      const stats = statsMap.get(s.id);
      if (stats) {
        const dur = stats.duration ? fmtDuration(stats.duration) : '?';
        console.log(`   模型: ${stats.primaryModel || '?'}  轮次: ${stats.msgCount}  时长: ${dur}`);
        console.log(`   tokens: ${fmtNum(stats.totalTokens)}  in:${fmtNum(stats.totalInput)} out:${fmtNum(stats.totalOutput)} cache_r:${fmtNum(stats.totalCacheRead)} cache_w:${fmtNum(stats.totalCacheWrite)}`);
        console.log(`   成本: ~${fmtCost(stats.totalCost)}`);
        if (stats.models.length > 1) {
          console.log(`   使用模型: ${stats.models.join(', ')}`);
        }
      }
    }
    console.log('');
  }

  // 汇总统计
  if (statsMap && rows.length > 0) {
    let grandTokens = 0, grandCost = 0, grandMsgs = 0;
    for (const s of rows) {
      const st = statsMap.get(s.id);
      if (st) {
        grandTokens += st.totalTokens;
        grandCost += st.totalCost;
        grandMsgs += st.msgCount;
      }
    }
    console.log(`─── 显示 ${rows.length} / ${all.length} 个会话 汇总 ───`);
    console.log(`总 tokens: ${fmtNum(grandTokens)}  总成本: ~${fmtCost(grandCost)}  总轮次: ${grandMsgs}`);
  } else {
    console.log(`共 ${all.length} 个会话，已显示 ${rows.length} 个。用 \`show <id前缀>\` 查看内容。`);
  }
}

// ===================== cmdShow（增强 --tokens） =====================

function cmdShow(o) {
  const s = resolve(o.session, o.source);
  showSession(s, o);
}

// ===================== cmdTokens — Token 用量详情 =====================

function cmdTokens(o) {
  const s = resolve(o.session, o.source);
  const data = parseEnhanced(s);

  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  Token 用量详情                                              ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log(`会话: [${s.source}] ${s.id}`);
  console.log(`标题: ${s.title || '(无)'}`);
  if (data.duration) console.log(`时长: ${fmtDuration(data.duration)}`);
  console.log('');

  // 总览
  console.log('── 总览 ──');
  const pctIn = data.totalTokens ? Math.round(data.totalInput / data.totalTokens * 100) : 0;
  const pctOut = data.totalTokens ? Math.round(data.totalOutput / data.totalTokens * 100) : 0;
  const pctCR = data.totalTokens ? Math.round(data.totalCacheRead / data.totalTokens * 100) : 0;
  const pctCW = data.totalTokens ? Math.round(data.totalCacheWrite / data.totalTokens * 100) : 0;
  console.log(`  输入 tokens:     ${String(data.totalInput).padStart(10)}  (${pctIn}%)`);
  console.log(`  输出 tokens:     ${String(data.totalOutput).padStart(10)}  (${pctOut}%)`);
  console.log(`  缓存读取 tokens: ${String(data.totalCacheRead).padStart(10)}  (${pctCR}%)`);
  console.log(`  缓存写入 tokens: ${String(data.totalCacheWrite).padStart(10)}  (${pctCW}%)`);
  console.log(`  ─────────────────────────────`);
  console.log(`  总 tokens:       ${String(data.totalTokens).padStart(10)}`);
  console.log(`  估算成本:       ~${fmtCost(data.totalCost)}`);
  console.log('');

  if (o.perTurn) {
    // 逐轮 token 消耗
    console.log('── 逐轮消耗 ──');
    console.log('  # | 模型              | 输入      | 输出     | 缓存读    | 缓存写  | 合计       | 成本');
    console.log('  --|-------------------|-----------|----------|-----------|---------|------------|--------');
    for (const t of data.turnTokens) {
      console.log(`  ${String(t.no).padStart(2)} | ${(t.model || '?').padEnd(17).slice(0, 17)} | ${String(t.input).padStart(9)} | ${String(t.output).padStart(8)} | ${String(t.cacheRead).padStart(9)} | ${String(t.cacheWrite).padStart(7)} | ${String(t.total).padStart(10)} | ${fmtCost(t.cost)}`);
    }
    console.log('');
  }

  if (o.byModel) {
    // 按模型分组
    console.log('── 按模型分组 ──');
    for (const [model, mu] of Object.entries(data.modelUsage)) {
      const pct = data.totalTokens ? Math.round((mu.input + mu.output + mu.cacheRead + mu.cacheWrite) / data.totalTokens * 100) : 0;
      console.log(`  ${model}`);
      console.log(`    轮次: ${mu.turns}  tokens: ${fmtNum(mu.input + mu.output + mu.cacheRead + mu.cacheWrite)} (${pct}%)  成本: ${fmtCost(mu.cost)}`);
      console.log(`    in: ${fmtNum(mu.input)}  out: ${fmtNum(mu.output)}  cache_r: ${fmtNum(mu.cacheRead)}  cache_w: ${fmtNum(mu.cacheWrite)}`);
    }
    console.log('');
  }
}

// ===================== cmdModels — 模型使用明细 =====================

function cmdModels(o) {
  const s = resolve(o.session, o.source);
  const data = parseEnhanced(s);

  if (o.brief) {
    // 简洁模式：仅列出模型名称
    for (const model of data.models) {
      console.log(model);
    }
    return;
  }

  console.log('── 模型使用明细 ──');
  console.log(`会话: [${s.source}] ${s.id}`);
  console.log(`标题: ${s.title || '(无)'}`);
  console.log('');

  if (!Object.keys(data.modelUsage).length) {
    console.log('  (未检测到模型信息)');
    return;
  }

  console.log('  模型                  | 轮次  | tokens    | 占比   | 成本');
  console.log('  ----------------------|-------|-----------|--------|--------');

  const sortedModels = Object.entries(data.modelUsage).sort((a, b) => b[1].turns - a[1].turns);
  for (const [model, mu] of sortedModels) {
    const tokens = mu.input + mu.output + mu.cacheRead + mu.cacheWrite;
    const pct = data.totalTokens ? Math.round(tokens / data.totalTokens * 100) : 0;
    const bar = '█'.repeat(Math.round(pct / 5)) + '░'.repeat(Math.max(0, 20 - Math.round(pct / 5)));
    console.log(`  ${model.padEnd(22).slice(0, 22)} | ${String(mu.turns).padStart(5)} | ${String(fmtNum(tokens)).padStart(9)} | ${bar} ${String(pct).padStart(3)}% | ${fmtCost(mu.cost)}`);
  }
  console.log('');
  console.log(`  总计: ${data.msgCount} 轮  ${fmtNum(data.totalTokens)} tokens  ~${fmtCost(data.totalCost)}`);
}

// ===================== cmdTools — 工具调用分析 =====================

function cmdTools(o) {
  const s = resolve(o.session, o.source);
  const data = parseEnhanced(s);

  console.log('── 工具调用分析 ──');
  console.log(`会话: [${s.source}] ${s.id}`);
  console.log(`标题: ${s.title || '(无)'}`);
  console.log('');

  if (!Object.keys(data.toolStats).length) {
    console.log('  (未检测到工具调用)');
    return;
  }

  // 按调用次数排序
  const sortedTools = Object.entries(data.toolStats).sort((a, b) => b[1].calls - a[1].calls);

  // 汇总表
  console.log('  工具名                | 调用次数 | 首次使用         | 最近使用');
  console.log('  ----------------------|---------|-----------------|-----------------');
  for (const [name, ts] of sortedTools) {
    console.log(`  ${name.padEnd(22).slice(0, 22)} | ${String(ts.calls).padStart(7)} | ${fmtTs(ts.firstTs)} | ${fmtTs(ts.lastTs)}`);
  }
  const totalCalls = sortedTools.reduce((acc, [, ts]) => acc + ts.calls, 0);
  console.log('');
  console.log(`  共 ${sortedTools.length} 种工具，${totalCalls} 次调用`);
  console.log('');

  // 详情模式
  if (o.detail) {
    const filtered = o.name ? data.toolDetails.filter((d) => d.name === o.name) : data.toolDetails;
    if (!filtered.length) {
      console.log(`  (没有匹配的工具调用${o.name ? ' (name: ' + o.name + ')' : ''})`);
      return;
    }
    console.log('  ── 调用详情 ──');
    for (const d of filtered) {
      console.log(`  #${String(d.turnNo).padStart(2)} [${fmtTs(d.timestamp)}] ${d.name}`);
      if (d.argSummary) console.log(`      args: ${d.argSummary}`);
    }
  }
}

// ===================== cmdAgents — Agent 子任务追踪 =====================

function cmdAgents(o) {
  const s = resolve(o.session, o.source);
  const data = parseEnhanced(s);

  console.log('── Agent 子任务追踪 ──');
  console.log(`会话: [${s.source}] ${s.id}`);
  console.log(`标题: ${s.title || '(无)'}`);
  console.log('');

  if (!data.agentTasks.length) {
    console.log('  (未检测到 Agent 子任务)');
    return;
  }

  for (let i = 0; i < data.agentTasks.length; i++) {
    const t = data.agentTasks[i];
    console.log(`  Agent #${i + 1}  ${t.summary}`);
    console.log(`    ID: ${t.id}`);
    console.log(`    状态: ${t.status}`);
    console.log(`    时间: ${fmtTs(t.timestamp)}`);
    if (o.cost) {
      if (t.totalTokens) console.log(`    tokens: ${fmtNum(t.totalTokens)}`);
      if (t.toolUses) console.log(`    工具调用: ${t.toolUses} 次`);
      if (t.durationMs) console.log(`    耗时: ${fmtDuration(t.durationMs / 1000)}`);
    }
    console.log('');
  }

  // 汇总
  const completedTasks = data.agentTasks.filter((t) => t.status === 'completed');
  const totalAgentTokens = data.agentTasks.reduce((acc, t) => acc + t.totalTokens, 0);
  const totalAgentToolUses = data.agentTasks.reduce((acc, t) => acc + t.toolUses, 0);
  console.log(`  共 ${data.agentTasks.length} 个 Agent 任务，${completedTasks.length} 个已完成`);
  if (totalAgentTokens) console.log(`  Agent 总 tokens: ${fmtNum(totalAgentTokens)}  总工具调用: ${totalAgentToolUses}`);
}

// ===================== cmdReport — 完整分析报告 =====================

function cmdReport(o) {
  const s = resolve(o.session, o.source);
  const data = parseEnhanced(s);

  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║                    会话分析报告                              ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');

  // 基本信息
  console.log('── 基本信息 ──');
  console.log(`  会话 ID:  ${s.id}`);
  console.log(`  来源:     [${s.source}]`);
  console.log(`  项目:     ${shortPath(s.project)}`);
  console.log(`  标题:     ${s.title || '(无)'}`);
  console.log(`  时间:     ${fmtTs(s.start)} → ${fmtTs(s.end)}`);
  if (data.duration) console.log(`  时长:     ${fmtDuration(data.duration)}`);
  console.log(`  文件大小: ${Math.floor(s.size / 1024)}KB`);
  if (s.prompts) console.log(`  提问次数: ${s.prompts}`);
  console.log('');

  // Token 总览
  console.log('── Token 总览 ──');
  const total = data.totalTokens || 1;
  const pctIn = Math.round(data.totalInput / total * 100);
  const pctOut = Math.round(data.totalOutput / total * 100);
  const pctCR = Math.round(data.totalCacheRead / total * 100);
  const pctCW = Math.round(data.totalCacheWrite / total * 100);

  const barIn = '█'.repeat(Math.round(pctIn / 5)) + '░';
  const barOut = '█'.repeat(Math.round(pctOut / 5)) + '░';
  const barCR = '█'.repeat(Math.round(pctCR / 5)) + '░';
  const barCW = '█'.repeat(Math.round(pctCW / 5)) + '░';

  console.log(`  输入:     ${String(data.totalInput).padStart(10)}  ${barIn} ${pctIn}%`);
  console.log(`  输出:     ${String(data.totalOutput).padStart(10)}  ${barOut} ${pctOut}%`);
  console.log(`  缓存读:   ${String(data.totalCacheRead).padStart(10)}  ${barCR} ${pctCR}%`);
  console.log(`  缓存写:   ${String(data.totalCacheWrite).padStart(10)}  ${barCW} ${pctCW}%`);
  console.log(`  ────────────────────────────────`);
  console.log(`  合计:     ${String(data.totalTokens).padStart(10)}`);
  console.log(`  估算成本: ~${fmtCost(data.totalCost)}`);
  console.log('');

  // 模型分布
  if (Object.keys(data.modelUsage).length) {
    console.log('── 模型分布 ──');
    const sorted = Object.entries(data.modelUsage).sort((a, b) => b[1].turns - a[1].turns);
    for (const [model, mu] of sorted) {
      const t = mu.input + mu.output + mu.cacheRead + mu.cacheWrite;
      const pct = total ? Math.round(t / total * 100) : 0;
      const bar = '█'.repeat(Math.max(1, Math.round(pct / 5))) + '░'.repeat(Math.max(0, 20 - Math.round(pct / 5)));
      console.log(`  ${model.padEnd(22).slice(0, 22)} ${String(mu.turns).padStart(3)}轮  ${String(fmtNum(t)).padStart(9)}  ${bar} ${pct}%`);
    }
    console.log('');
  }

  // 工具调用排行
  if (Object.keys(data.toolStats).length) {
    console.log('── 工具调用排行 ──');
    const sorted = Object.entries(data.toolStats).sort((a, b) => b[1].calls - a[1].calls);
    const maxCalls = sorted[0] ? sorted[0][1].calls : 1;
    for (const [name, ts] of sorted) {
      const barLen = Math.max(1, Math.round(ts.calls / maxCalls * 30));
      const bar = '█'.repeat(barLen) + '░'.repeat(Math.max(0, 30 - barLen));
      console.log(`  ${name.padEnd(22).slice(0, 22)} ${String(ts.calls).padStart(4)}次  ${bar}`);
    }
    const totalCalls = sorted.reduce((acc, [, ts]) => acc + ts.calls, 0);
    console.log(`  合计: ${sorted.length} 种工具, ${totalCalls} 次调用`);
    console.log('');
  }

  // Agent 子任务
  if (data.agentTasks.length) {
    console.log('── Agent 子任务 ──');
    const completed = data.agentTasks.filter((t) => t.status === 'completed');
    for (let i = 0; i < data.agentTasks.length; i++) {
      const t = data.agentTasks[i];
      const statusIcon = t.status === 'completed' ? '✓' : t.status === 'running' ? '●' : '✗';
      console.log(`  ${statusIcon} #${i + 1} ${t.summary}`);
      if (t.totalTokens || t.durationMs) {
        const parts = [];
        if (t.totalTokens) parts.push(`${fmtNum(t.totalTokens)} tokens`);
        if (t.toolUses) parts.push(`${t.toolUses} tools`);
        if (t.durationMs) parts.push(fmtDuration(t.durationMs / 1000));
        if (parts.length) console.log(`        ${parts.join(' | ')}`);
      }
    }
    console.log('');
  }

  // Top 5 高消耗轮次
  if (data.turnTokens.length > 0) {
    console.log('── Top 5 高消耗轮次 ──');
    const top5 = [...data.turnTokens].sort((a, b) => b.total - a.total).slice(0, 5);
    for (const t of top5) {
      console.log(`  #${String(t.no).padStart(2)} | ${(t.model || '?').padEnd(17).slice(0, 17)} | total: ${String(fmtNum(t.total)).padStart(9)} | cost: ${fmtCost(t.cost)} | ${fmtTs(t.timestamp)}`);
    }
    console.log('');
  }

  // 缓存效率
  if (data.totalTokens > 0) {
    console.log('── 缓存效率 ──');
    const cacheHitRate = data.totalInput > 0
      ? Math.round(data.totalCacheRead / (data.totalInput + data.totalCacheRead) * 100)
      : 0;
    console.log(`  缓存命中率: ${cacheHitRate}%（缓存读 ${fmtNum(data.totalCacheRead)} / 总输入 ${fmtNum(data.totalInput + data.totalCacheRead)}）`);
    const savingPct = data.totalCost > 0
      ? Math.round((1 - data.totalCost / (data.totalCost + data.totalCacheRead / 1_000_000 * modelPricing(data.primaryModel).input)) * 100)
      : 0;
    if (data.totalCacheRead > 0) {
      console.log(`  缓存节省: ~${fmtCost(data.totalCacheRead / 1_000_000 * modelPricing(data.primaryModel).input - data.totalCacheRead / 1_000_000 * modelPricing(data.primaryModel).cacheRead)}（vs 无缓存）`);
    }
    console.log('');
  }

  console.log('══════════════════════════════════════════════════════════════');
}

// ===================== cmdSearch（与原版相同） =====================

function cmdSearch(o) {
  const kw = o.keyword.toLowerCase();
  const since = parseWhen(o.since);
  const until = parseWhen(o.until);
  const hits = new Map();

  const add = (source, sid, ts, proj, text) => {
    const key = `${source}:${sid}`;
    let h = hits.get(key);
    if (!h) {
      h = { source, sid, ts: ts || 0, project: proj || '', excerpts: [] };
      hits.set(key, h);
    }
    h.ts = Math.max(h.ts, ts || 0);
    if (proj && !h.project) h.project = proj;
    if (h.excerpts.length < 2) {
      const pos = text.toLowerCase().indexOf(kw);
      const a = Math.max(0, pos - 40);
      h.excerpts.push(text.slice(a, pos + kw.length + 60).replace(/\n/g, ' '));
    }
  };

  if (o.content) {
    const sessions = filterSessions(collect(o.source), since, until, o.project);
    for (const s of sessions) {
      for (const m of sessionMessages(s, false)) {
        if (m.text.toLowerCase().includes(kw)) {
          add(s.source, s.id, m.ts || s.end, s.project, m.text);
        }
      }
    }
  } else {
    if (o.source === 'all' || o.source === 'claude') {
      for (const line of readLines(CC_HISTORY)) {
        const d = jparse(line);
        if (!d) continue;
        const text = d.display || '';
        if (text.toLowerCase().includes(kw)) {
          add('claude', d.sessionId || '?', (d.timestamp || 0) / 1000, d.project, text);
        }
      }
    }
    if (o.source === 'all' || o.source === 'codex') {
      for (const line of readLines(CODEX_HISTORY)) {
        const d = jparse(line);
        if (!d) continue;
        const text = d.text || '';
        if (text.toLowerCase().includes(kw)) {
          add('codex', d.session_id || '?', d.ts, '', text);
        }
      }
    }
    for (const [key, h] of [...hits]) {
      if (since && h.ts < since) { hits.delete(key); continue; }
      if (until && h.ts > until) { hits.delete(key); continue; }
      if (o.project && !h.project.toLowerCase().includes(o.project.toLowerCase())) hits.delete(key);
    }
  }

  const rows = [...hits.values()].sort((a, b) => b.ts - a.ts).slice(0, o.limit);
  if (!rows.length) {
    console.log(`没有找到包含 "${o.keyword}" 的会话。` +
      (o.content ? '' : '（默认只搜用户提问索引，加 --content 可全文搜索）'));
    return;
  }
  for (const h of rows) {
    console.log(`[${h.source}] ${h.sid}   ${fmtTs(h.ts)}   ${shortPath(h.project)}`);
    for (const ex of h.excerpts) console.log(`   …${ex}…`);
    console.log('');
  }
  console.log(`共命中 ${hits.size} 个会话，已显示 ${rows.length} 个。用 \`show <id前缀>\` 查看内容。`);
}

// ===================== cmdLast（与原版相同） =====================

function cmdLast(o) {
  const project = o.project || process.cwd();
  const rows = filterSessions(collect(o.source), null, null, project);
  if (!rows.length) die(`项目 "${project}" 下没有找到任何会话。`);
  const now = Date.now() / 1000;
  let candidates = rows.filter((s) => now - s.end > o.grace);
  if (!candidates.length) candidates = rows;
  const n = Math.min(o.n, candidates.length);
  showSession(candidates[n - 1], o);
}

// ===================== 参数解析 =====================

const USAGE = `用法: node chat_history_plus.js <子命令> [选项]

子命令:
  list    列出会话（--stats 增强 token/成本，--sort tokens|cost|time 排序）
          --source all|claude|codex  --project <子串>  --cwd
          --since <时间>  --until <时间>  --limit <N=20>
          --stats  --sort <tokens|cost|time>

  show    读取某个会话（--tokens 逐条标注用量）
          <id前缀>  --head N | --tail N | --range A:B  --role user|assistant
          --max-chars <N=800>  --full  --tools  --tokens  --source ...

  tokens  Token 用量详情
          <id前缀>  --per-turn（逐轮）  --by-model（按模型）  --source ...

  models  模型使用分布
          <id前缀>  --brief（仅列名）  --source ...

  tools   工具调用分析
          <id前缀>  --detail（详情）  --name <工具名>  --source ...

  agents  Agent 子任务追踪
          <id前缀>  --cost（含耗时和用量）  --source ...

  report  完整分析报告（一键概览）
          <id前缀>  --source ...

  search  按关键词搜索会话
          <关键词>  --content（全文搜索）  --project <子串>
          --since/--until  --limit <N=20>  --source ...

  last    显示项目最近一次会话
          --project <子串，默认当前目录>  -n <倒数第n个=1>  --tail <N=20>
          --role  --max-chars  --full  --tools  --tokens  --grace <秒=120>  --source ...

时间格式: YYYY-MM-DD 或 "YYYY-MM-DD HH:MM[:SS]"`;

const SPECS = {
  list: {
    vals: ['source', 'project', 'since', 'until', 'limit', 'sort'],
    bools: ['cwd', 'stats'],
    ints: ['limit'],
    pos: [],
    defaults: { source: 'all', limit: 20, sort: 'time' },
    fn: cmdList,
  },
  show: {
    vals: ['source', 'head', 'tail', 'range', 'role', 'max-chars'],
    bools: ['full', 'tools', 'tokens'],
    ints: ['head', 'tail', 'max-chars'],
    pos: ['session'],
    defaults: { source: 'all', 'max-chars': 800 },
    fn: cmdShow,
  },
  tokens: {
    vals: ['source'],
    bools: ['per-turn', 'by-model'],
    ints: [],
    pos: ['session'],
    defaults: { source: 'all' },
    fn: cmdTokens,
  },
  models: {
    vals: ['source'],
    bools: ['brief'],
    ints: [],
    pos: ['session'],
    defaults: { source: 'all' },
    fn: cmdModels,
  },
  tools: {
    vals: ['source', 'name'],
    bools: ['detail'],
    ints: [],
    pos: ['session'],
    defaults: { source: 'all' },
    fn: cmdTools,
  },
  agents: {
    vals: ['source'],
    bools: ['cost'],
    ints: [],
    pos: ['session'],
    defaults: { source: 'all' },
    fn: cmdAgents,
  },
  report: {
    vals: ['source'],
    bools: [],
    ints: [],
    pos: ['session'],
    defaults: { source: 'all' },
    fn: cmdReport,
  },
  search: {
    vals: ['source', 'project', 'since', 'until', 'limit'],
    bools: ['content'],
    ints: ['limit'],
    pos: ['keyword'],
    defaults: { source: 'all', limit: 20 },
    fn: cmdSearch,
  },
  last: {
    vals: ['source', 'project', 'n', 'tail', 'role', 'max-chars', 'grace'],
    bools: ['full', 'tools', 'tokens'],
    ints: ['n', 'tail', 'max-chars', 'grace'],
    pos: [],
    defaults: { source: 'all', n: 1, tail: 20, 'max-chars': 800, grace: 120 },
    fn: cmdLast,
  },
};

function parseArgv(argv, spec, cmd) {
  const o = { ...spec.defaults };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (a.startsWith('-') && a !== '-') {
      let name = a.replace(/^--?/, '');
      let val = null;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        val = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      if (spec.bools.includes(name)) {
        o[name] = true;
      } else if (spec.vals.includes(name)) {
        if (val === null) {
          val = argv[++i];
          if (val === undefined) die(`选项 --${name} 缺少值`);
        }
        o[name] = val;
      } else {
        die(`未知选项: ${a}（子命令 ${cmd}）\n\n${USAGE}`);
      }
    } else {
      positionals.push(a);
    }
  }
  for (let j = 0; j < spec.pos.length; j++) {
    if (positionals[j] === undefined) die(`缺少参数 <${spec.pos[j]}>（子命令 ${cmd}）\n\n${USAGE}`);
    o[spec.pos[j]] = positionals[j];
  }
  if (positionals.length > spec.pos.length) {
    die(`多余的参数: ${positionals.slice(spec.pos.length).join(' ')}`);
  }
  for (const k of spec.ints) {
    if (o[k] !== undefined && o[k] !== null) {
      const v = parseInt(o[k], 10);
      if (Number.isNaN(v)) die(`选项 --${k} 需要整数，收到: "${o[k]}"`);
      o[k] = v;
    }
  }
  if (o.source && !['all', 'claude', 'codex'].includes(o.source)) {
    die(`--source 只能是 all|claude|codex，收到: "${o.source}"`);
  }
  if (o.role && !['user', 'assistant'].includes(o.role)) {
    die(`--role 只能是 user|assistant，收到: "${o.role}"`);
  }
  if (o.sort && !['tokens', 'cost', 'time'].includes(o.sort)) {
    die(`--sort 只能是 tokens|cost|time，收到: "${o.sort}"`);
  }
  o.maxChars = o['max-chars'];
  return o;
}

// ===================== 主入口 =====================

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    process.exit(cmd ? 0 : 1);
  }
  const spec = SPECS[cmd];
  if (!spec) die(`未知子命令: ${cmd}\n\n${USAGE}`);
  const o = parseArgv(argv.slice(1), spec, cmd);
  spec.fn(o);
}

main();

import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';

import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import json from 'highlight.js/lib/languages/json';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import diff from 'highlight.js/lib/languages/diff';
import ini from 'highlight.js/lib/languages/ini';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import http from 'highlight.js/lib/languages/http';
import swift from 'highlight.js/lib/languages/swift';
import php from 'highlight.js/lib/languages/php';

import { toLocalAssetUrl } from './bridge.js';

// 注册常用语言（控制打包体积）
const LANG_MAP = {
  javascript, js: javascript, jsx: javascript,
  typescript, ts: typescript, tsx: typescript,
  python, py: python,
  c, h: c,
  cpp, cxx: cpp, cc: cpp, hpp: cpp,
  csharp, cs: csharp,
  java,
  kotlin, kt: kotlin,
  go, golang: go,
  rust, rs: rust,
  bash, sh: bash, shell: bash, zsh: bash,
  powershell, ps1: powershell, pwsh: powershell,
  json,
  xml, html: xml, svg: xml, vue: xml,
  css, scss: css, less: css,
  sql,
  yaml, yml: yaml,
  markdown, md: markdown,
  diff, patch: diff,
  ini, toml: ini, conf: ini,
  dockerfile, docker: dockerfile,
  http,
  swift,
  php,
};

for (const [name, def] of Object.entries(LANG_MAP)) {
  hljs.registerLanguage(name, def);
}

// 懒加载脚本/样式工具
const loadedScripts = new Map();
const loadedStyles = new Set();

function loadScriptOnce(src) {
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loadedScripts.delete(src);
      reject(new Error('加载模块失败: ' + src));
    };
    document.head.appendChild(s);
  });
  loadedScripts.set(src, p);
  return p;
}

function loadStyleOnce(href) {
  if (loadedStyles.has(href)) return;
  loadedStyles.add(href);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

export async function ensureKatex() {
  if (window.katex) return window.katex;
  loadStyleOnce('vendor/katex/katex.min.css');
  await loadScriptOnce('vendor/katex/katex.min.js');
  return window.katex;
}

let mermaidThemeInitialized = null;
export async function ensureMermaid(isDark) {
  if (!window.mermaid) {
    await loadScriptOnce('vendor/mermaid/mermaid.min.js');
  }
  const theme = isDark ? 'dark' : 'default';
  if (mermaidThemeInitialized !== theme) {
    window.mermaid.initialize({
      startOnLoad: false,
      theme,
      securityLevel: 'strict',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
    });
    mermaidThemeInitialized = theme;
  }
  return window.mermaid;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 在 Markdown 解析前提取数学公式占位符，避免被 marked 破坏（严格跳过围栏代码块与行内代码）
function extractMathPlaceholders(md) {
  const mathItems = [];
  let result = '';
  let i = 0;
  const len = md.length;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let atLineStart = true;

  while (i < len) {
    // 处理围栏代码块 ``` 或 ~~~
    if (atLineStart) {
      let j = i;
      while (j < len && md[j] === ' ' && j - i < 3) j++;
      const ch = md[j];
      if (ch === '`' || ch === '~') {
        let k = j;
        while (k < len && md[k] === ch) k++;
        const count = k - j;
        if (count >= 3) {
          if (!inFence) {
            inFence = true;
            fenceChar = ch;
            fenceLen = count;
          } else if (ch === fenceChar && count >= fenceLen) {
            // 仅当该行后面全是空白才闭合
            let m = k;
            while (m < len && md[m] === ' ') m++;
            if (m >= len || md[m] === '\n' || md[m] === '\r') {
              inFence = false;
            }
          }
          // 原样抄完这一整行
          const nl = md.indexOf('\n', i);
          if (nl === -1) {
            result += md.slice(i);
            break;
          }
          result += md.slice(i, nl + 1);
          i = nl + 1;
          atLineStart = true;
          continue;
        }
      }
    }

    if (inFence) {
      const ch = md[i];
      result += ch;
      atLineStart = (ch === '\n');
      i++;
      continue;
    }

    // 跳过行内代码 `...`
    if (md[i] === '`') {
      let k = i;
      while (k < len && md[k] === '`') k++;
      const tickCount = k - i;
      const closer = '`'.repeat(tickCount);
      const end = md.indexOf(closer, k);
      if (end !== -1) {
        const segment = md.slice(i, end + tickCount);
        result += segment;
        atLineStart = segment.endsWith('\n');
        i = end + tickCount;
        continue;
      }
    }

    // 跳过转义 \$
    if (md[i] === '\\' && i + 1 < len && md[i + 1] === '$') {
      result += '\\$';
      i += 2;
      atLineStart = false;
      continue;
    }

    // 块级公式 $$...$$
    if (md[i] === '$' && i + 1 < len && md[i + 1] === '$') {
      const end = md.indexOf('$$', i + 2);
      if (end !== -1) {
        const expr = md.slice(i + 2, end).trim();
        if (expr.length > 0) {
          const idx = mathItems.length;
          mathItems.push({ display: true, expr });
          result += `\n<div class="math-placeholder" data-math-idx="${idx}" data-display="1" data-raw-math="${encodeURIComponent(expr)}" contenteditable="false"></div>\n`;
          i = end + 2;
          atLineStart = false;
          continue;
        }
      }
    }

    // 行内公式 $...$（不跨空行，开头结尾不为空格，避免把价格 $100 ... $200 误判）
    if (md[i] === '$' && (i === 0 || md[i - 1] !== '\\')) {
      const next = md[i + 1];
      if (next && next !== ' ' && next !== '\t' && next !== '\n' && next !== '\r' && next !== '$') {
        let j = i + 1;
        let found = -1;
        while (j < len) {
          if (md[j] === '\n' && md[j + 1] === '\n') break;
          if (md[j] === '\\') {
            j += 2;
            continue;
          }
          if (md[j] === '$') {
            const prev = md[j - 1];
            const after = md[j + 1];
            if (prev !== ' ' && prev !== '\t' && prev !== '\n' && (!after || !/[0-9]/.test(after))) {
              found = j;
              break;
            }
          }
          j++;
        }
        if (found !== -1) {
          const expr = md.slice(i + 1, found).trim();
          // 排除纯数字金额如 $100$
          if (expr.length > 0 && !/^\d+([.,]\d+)?$/.test(expr)) {
            const idx = mathItems.length;
            mathItems.push({ display: false, expr });
            result += `<span class="math-placeholder" data-math-idx="${idx}" data-display="0" data-raw-math="${encodeURIComponent(expr)}" contenteditable="false"></span>`;
            i = found + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    const ch = md[i];
    result += ch;
    atLineStart = (ch === '\n');
    i++;
  }

  return { text: result, mathItems };
}

// 渲染 Markdown 字符串并返回 { html, toc, hasMath, mathItems, hasMermaid }
export function parseMarkdown(source, docDir) {
  const { text: preprocessed, mathItems } = extractMathPlaceholders(source || '');
  const toc = [];
  let headingCounter = 0;
  let taskCounter = 0;
  let hasMermaid = false;

  const instance = new Marked({
    gfm: true,
    breaks: false,
  });

  const renderer = new instance.Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const innerHtml = this.parser.parseInline(tokens);
    const plainText = innerHtml.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const id = 'dxl-h-' + (headingCounter++);
    toc.push({ id, level: depth, text: plainText || '未命名标题' });
    return `<h${depth} id="${id}" class="md-heading">${innerHtml}</h${depth}>\n`;
  };

  renderer.code = function ({ text, lang }) {
    const rawLang = (lang || '').trim().split(/\s+/)[0].toLowerCase();
    if (rawLang === 'mermaid') {
      hasMermaid = true;
      const encoded = encodeURIComponent(text);
      return `<div class="mermaid-wrap" contenteditable="false"><div class="mermaid-block" data-mermaid="${encoded}"><div class="mermaid-loading">正在渲染流程图…</div></div></div>\n`;
    }

    let highlighted;
    let displayLang = rawLang || 'text';
    if (rawLang && hljs.getLanguage(rawLang)) {
      try {
        highlighted = hljs.highlight(text, { language: rawLang, ignoreIllegals: true }).value;
      } catch (_) {
        highlighted = escapeHtml(text);
      }
    } else {
      highlighted = escapeHtml(text);
    }

    return `<div class="code-block">
      <div class="code-header" contenteditable="false">
        <span class="code-lang">${escapeHtml(displayLang)}</span>
        <button type="button" class="code-copy-btn" data-copy-code="1" title="复制代码">复制</button>
      </div>
      <pre><code class="hljs language-${escapeHtml(displayLang)}">${highlighted}</code></pre>
    </div>\n`;
  };

  renderer.table = function (token) {
    // 复用默认表格结构但外包横向滚动容器
    let header = '';
    let cell = '';
    for (let j = 0; j < token.header.length; j++) {
      cell += this.tablecell(token.header[j]);
    }
    header += this.tablerow({ text: cell });

    let body = '';
    for (let j = 0; j < token.rows.length; j++) {
      const row = token.rows[j];
      cell = '';
      for (let k = 0; k < row.length; k++) {
        cell += this.tablecell(row[k]);
      }
      body += this.tablerow({ text: cell });
    }
    if (body) body = `<tbody>${body}</tbody>`;
    return `<div class="table-wrap"><table><thead>${header}</thead>${body}</table></div>\n`;
  };

  renderer.image = function ({ href, title, text }) {
    const resolved = toLocalAssetUrl(docDir, href || '');
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    const altAttr = escapeHtml(text || '');
    return `<img src="${escapeHtml(resolved)}" alt="${altAttr}"${titleAttr} data-raw-src="${escapeHtml(href || '')}" referrerpolicy="no-referrer" loading="lazy" />`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const inner = this.parser.parseInline(tokens);
    const rawHref = href || '';
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${escapeHtml(rawHref)}"${titleAttr} data-md-link="1">${inner}</a>`;
  };

  renderer.checkbox = function ({ checked }) {
    const idx = taskCounter++;
    return `<input type="checkbox" class="task-checkbox" data-task-index="${idx}"${checked ? ' checked' : ''} /> `;
  };

  instance.use({ renderer });

  const rawHtml = instance.parse(preprocessed);

  const cleanHtml = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['data-task-index', 'data-copy-code', 'data-mermaid', 'data-math-idx', 'data-display', 'data-raw-math', 'data-raw-src', 'data-md-link', 'loading', 'contenteditable', 'referrerpolicy'],
    ADD_TAGS: ['input'],
  });

  // 同步重写 Markdown 中直接手写的原生 HTML <img src="...">（如 Typora 导出的带宽度图片）
  const parserDoc = new DOMParser().parseFromString(`<div>${cleanHtml}</div>`, 'text/html');
  const root = parserDoc.body.firstElementChild;
  if (root) {
    for (const img of root.querySelectorAll('img')) {
      const existingRaw = img.getAttribute('data-raw-src');
      const srcAttr = img.getAttribute('src') || '';
      if (!existingRaw && srcAttr) {
        img.setAttribute('data-raw-src', srcAttr);
        const resolved = toLocalAssetUrl(docDir, srcAttr);
        if (resolved) img.setAttribute('src', resolved);
      }
      if (!img.getAttribute('referrerpolicy')) {
        img.setAttribute('referrerpolicy', 'no-referrer');
      }
    }
  }

  return {
    html: root ? root.innerHTML : cleanHtml,
    toc,
    mathItems,
    hasMath: mathItems.length > 0,
    hasMermaid,
  };
}

// 将文档中的第 taskIndex 个任务复选框切换选中态并回写源码
export function toggleTaskInMarkdown(source, taskIndex, checked) {
  const lines = source.split(/\r?\n/);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let currentIdx = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const m = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/);
    if (m) {
      if (currentIdx === taskIndex) {
        lines[i] = m[1] + (checked ? 'x' : ' ') + m[3];
        return lines.join(eol);
      }
      currentIdx++;
    }
  }
  return source;
}

// 渲染挂载后的懒加载增强（KaTeX 与 Mermaid）
let mermaidRenderSeq = 1;
export async function enhanceRenderedDom(container, { mathItems, hasMath, hasMermaid, isDark }) {
  if (hasMath && mathItems.length > 0) {
    try {
      const katex = await ensureKatex();
      const nodes = container.querySelectorAll('.math-placeholder');
      for (const el of nodes) {
        const idx = Number(el.getAttribute('data-math-idx'));
        const item = mathItems[idx];
        if (!item) continue;
        try {
          el.innerHTML = katex.renderToString(item.expr, {
            displayMode: item.display,
            throwOnError: false,
            strict: false,
          });
          el.classList.add(item.display ? 'math-block' : 'math-inline');
        } catch (err) {
          el.textContent = item.expr;
          el.classList.add('math-error');
        }
      }
    } catch (err) {
      console.error('KaTeX load error:', err);
    }
  }

  if (hasMermaid) {
    try {
      const mermaid = await ensureMermaid(isDark);
      const blocks = container.querySelectorAll('.mermaid-block');
      for (const block of blocks) {
        const code = decodeURIComponent(block.getAttribute('data-mermaid') || '');
        const id = 'dxl-mmd-' + (mermaidRenderSeq++);
        try {
          const { svg } = await mermaid.render(id, code);
          block.innerHTML = svg;
          block.classList.add('mermaid-rendered');
        } catch (err) {
          block.innerHTML = `<pre class="mermaid-error">Mermaid 渲染失败：${escapeHtml(err.message || err)}\n\n${escapeHtml(code)}</pre>`;
        }
      }
    } catch (err) {
      console.error('Mermaid load error:', err);
    }
  }
}

// 统计字数、行数与预计阅读时间
export function computeStats(text) {
  const src = text || '';
  const lines = src.length === 0 ? 0 : src.split(/\r?\n/).length;
  // 去掉代码块围栏和 Markdown 标记粗略统计可读字数
  const cleaned = src
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[^\n]*\n?|```/g, ''))
    .replace(/[#>*`_~\-\[\]()!|]/g, ' ');
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
  const latinWords = (cleaned.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  const totalWords = cjkCount + latinWords;
  const chars = src.length;
  // 中文约 350 字/分钟，英文约 220 词/分钟
  const minutes = totalWords === 0 ? 0 : Math.max(1, Math.ceil(cjkCount / 350 + latinWords / 220));
  return { totalWords, cjkCount, latinWords, chars, lines, minutes };
}

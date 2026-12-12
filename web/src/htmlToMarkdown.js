// 轻量级 DOM -> 标准 GFM Markdown 无损序列化器
// 严格保护数学公式、Mermaid 流程图、代码块、表格与本地相对路径图片

function normalizeText(str) {
  return (str || '').replace(/\u00a0/g, ' ');
}

function getFenceForCode(code) {
  let maxTicks = 2;
  const matches = code.match(/`{3,}/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxTicks) maxTicks = m.length;
    }
  }
  return '`'.repeat(maxTicks + 1);
}

function wrapInlineCode(text) {
  const s = text || '';
  if (!s.includes('`')) return '`' + s + '`';
  let maxTicks = 1;
  const matches = s.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxTicks) maxTicks = m.length;
    }
  }
  const fence = '`'.repeat(maxTicks + 1);
  const needsSpace = s.startsWith('`') || s.endsWith('`');
  return fence + (needsSpace ? ' ' + s + ' ' : s) + fence;
}

function serializeInline(node) {
  if (!node) return '';

  if (node.nodeType === Node.TEXT_NODE) {
    return normalizeText(node.nodeValue);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node;
  const tag = el.tagName.toUpperCase();

  // 忽略界面装饰元素
  if (el.classList.contains('code-copy-btn') || el.classList.contains('code-header')) {
    return '';
  }

  // 搜索高亮标记还原为纯文本
  if (tag === 'MARK' && el.classList.contains('search-hit')) {
    return serializeChildrenInline(el);
  }

  // 行内数学公式无损还原
  if (el.classList.contains('math-placeholder') && el.getAttribute('data-display') !== '1') {
    const raw = el.getAttribute('data-raw-math');
    if (raw != null) return '$' + decodeURIComponent(raw) + '$';
    return el.textContent || '';
  }

  if (tag === 'BR') return '  \n';

  if (tag === 'IMG') {
    const alt = (el.getAttribute('alt') || '').replace(/\]/g, '\\]');
    const rawSrc = el.getAttribute('data-raw-src') || el.getAttribute('src') || '';
    const title = el.getAttribute('title');
    return title ? `![${alt}](${rawSrc} "${title}")` : `![${alt}](${rawSrc})`;
  }

  if (tag === 'CODE') {
    return wrapInlineCode(normalizeText(el.textContent));
  }

  if (tag === 'STRONG' || tag === 'B') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    return wrapStylePreserveSpace(inner, '**');
  }

  if (tag === 'EM' || tag === 'I') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    return wrapStylePreserveSpace(inner, '*');
  }

  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    return wrapStylePreserveSpace(inner, '~~');
  }

  if (tag === 'A') {
    const inner = serializeChildrenInline(el);
    const href = el.getAttribute('href') || '';
    const title = el.getAttribute('title');
    if (!href) return inner;
    return title ? `[${inner}](${href} "${title}")` : `[${inner}](${href})`;
  }

  // 复选框由列表项逻辑统一处理，不作为普通行内内容输出
  if (tag === 'INPUT' && el.type === 'checkbox') {
    return '';
  }

  return serializeChildrenInline(el);
}

function wrapStylePreserveSpace(str, marker) {
  const m = str.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!m || !m[2]) return str;
  return m[1] + marker + m[2] + marker + m[3];
}

function serializeChildrenInline(el) {
  let out = '';
  for (const child of el.childNodes) {
    out += serializeInline(child);
  }
  return out;
}

function serializeTable(tableEl) {
  const rows = Array.from(tableEl.querySelectorAll('tr'));
  if (rows.length === 0) return '';

  const matrix = rows.map((tr) => {
    const cells = Array.from(tr.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
    return cells.map((cell) =>
      serializeChildrenInline(cell)
        .replace(/\r?\n/g, ' ')
        .replace(/\|/g, '\\|')
        .trim()
    );
  });

  const colCount = Math.max(...matrix.map((r) => r.length), 1);
  const padRow = (r) => {
    const arr = r.slice();
    while (arr.length < colCount) arr.push('');
    return '| ' + arr.join(' | ') + ' |';
  };

  const lines = [];
  lines.push(padRow(matrix[0]));
  lines.push('| ' + Array(colCount).fill('---').join(' | ') + ' |');
  for (let i = 1; i < matrix.length; i++) {
    lines.push(padRow(matrix[i]));
  }
  return lines.join('\n');
}

function serializeList(listEl, indentLevel = 0) {
  const isOrdered = listEl.tagName.toUpperCase() === 'OL';
  const startNum = isOrdered ? Number(listEl.getAttribute('start') || 1) : 1;
  const indent = '  '.repeat(indentLevel);
  const lines = [];
  let itemIdx = 0;

  for (const child of listEl.children) {
    if (child.tagName.toUpperCase() !== 'LI') continue;

    const checkbox = child.querySelector(':scope > input.task-checkbox, :scope > p > input.task-checkbox');
    let marker;
    if (checkbox) {
      marker = checkbox.checked ? '- [x] ' : '- [ ] ';
    } else if (isOrdered) {
      marker = `${startNum + itemIdx}. `;
    } else {
      marker = '- ';
    }
    itemIdx++;

    const inlineParts = [];
    const nestedBlocks = [];

    for (const node of child.childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = node.tagName.toUpperCase();
        if (tag === 'UL' || tag === 'OL') {
          nestedBlocks.push(serializeList(node, indentLevel + 1));
          continue;
        }
        if (tag === 'P') {
          inlineParts.push(serializeChildrenInline(node).trim());
          continue;
        }
      }
      inlineParts.push(serializeInline(node));
    }

    const mainText = inlineParts.join('').replace(/\n+$/, '').trim();
    lines.push(indent + marker + mainText);
    for (const nb of nestedBlocks) {
      if (nb) lines.push(nb);
    }
  }

  return lines.join('\n');
}

function serializeBlock(node) {
  if (!node) return '';

  if (node.nodeType === Node.TEXT_NODE) {
    const txt = normalizeText(node.nodeValue).trim();
    return txt;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node;
  const tag = el.tagName.toUpperCase();

  // Mermaid 流程图无损还原
  if (el.classList.contains('mermaid-wrap')) {
    const blk = el.querySelector('.mermaid-block');
    const code = blk ? decodeURIComponent(blk.getAttribute('data-mermaid') || '') : '';
    return '```mermaid\n' + code.replace(/\n$/, '') + '\n```';
  }

  // 块级数学公式无损还原
  if (el.classList.contains('math-placeholder') && el.getAttribute('data-display') === '1') {
    const raw = el.getAttribute('data-raw-math');
    const expr = raw != null ? decodeURIComponent(raw) : (el.textContent || '');
    return '$$\n' + expr.trim() + '\n$$';
  }

  // 代码块（外包容器或裸 pre）
  if (el.classList.contains('code-block')) {
    const langEl = el.querySelector('.code-lang');
    const codeEl = el.querySelector('pre code') || el.querySelector('pre');
    let lang = (langEl?.textContent || '').trim().toLowerCase();
    if (lang === 'text') lang = '';
    const code = normalizeText(codeEl?.textContent || '').replace(/\n$/, '');
    const fence = getFenceForCode(code);
    return `${fence}${lang}\n${code}\n${fence}`;
  }

  if (tag === 'PRE') {
    const codeEl = el.querySelector('code') || el;
    const code = normalizeText(codeEl.textContent || '').replace(/\n$/, '');
    const fence = getFenceForCode(code);
    return `${fence}\n${code}\n${fence}`;
  }

  // 表格容器
  if (el.classList.contains('table-wrap')) {
    const table = el.querySelector('table');
    return table ? serializeTable(table) : '';
  }
  if (tag === 'TABLE') {
    return serializeTable(el);
  }

  // 标题 H1~H6
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = serializeChildrenInline(el).replace(/\r?\n/g, ' ').trim();
    if (!text) return '';
    return '#'.repeat(level) + ' ' + text;
  }

  if (tag === 'HR') {
    return '---';
  }

  if (tag === 'BLOCKQUOTE') {
    const inner = serializeBlocks(el);
    if (!inner) return '';
    return inner
      .split('\n')
      .map((line) => (line ? '> ' + line : '>'))
      .join('\n');
  }

  if (tag === 'UL' || tag === 'OL') {
    return serializeList(el, 0);
  }

  if (tag === 'P' || tag === 'DIV') {
    // 若 div 内部包含嵌套块元素（如 contenteditable 回车生成的结构）则递归按块拆解
    const hasBlockChild = Array.from(el.children).some((c) => {
      const t = c.tagName.toUpperCase();
      return (
        ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR'].includes(t) ||
        c.classList.contains('code-block') ||
        c.classList.contains('table-wrap') ||
        c.classList.contains('mermaid-wrap') ||
        (c.classList.contains('math-placeholder') && c.getAttribute('data-display') === '1')
      );
    });
    if (hasBlockChild) {
      return serializeBlocks(el);
    }
    const line = serializeChildrenInline(el).replace(/\n+$/, '').trim();
    return line;
  }

  return serializeChildrenInline(el).trim();
}

function serializeBlocks(container) {
  const blocks = [];
  let inlineBuf = '';

  const flushInline = () => {
    const trimmed = inlineBuf.trim();
    if (trimmed) blocks.push(trimmed);
    inlineBuf = '';
  };

  for (const child of container.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      inlineBuf += normalizeText(child.nodeValue);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const tag = child.tagName.toUpperCase();
    const isBlock =
      ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR'].includes(tag) ||
      child.classList.contains('code-block') ||
      child.classList.contains('table-wrap') ||
      child.classList.contains('mermaid-wrap') ||
      (child.classList.contains('math-placeholder') && child.getAttribute('data-display') === '1');

    if (isBlock) {
      flushInline();
      const res = serializeBlock(child);
      if (res) blocks.push(res);
    } else {
      inlineBuf += serializeInline(child);
    }
  }
  flushInline();
  return blocks.join('\n\n');
}

export function domToMarkdown(articleEl) {
  if (!articleEl) return '';
  const md = serializeBlocks(articleEl);
  return md ? md + '\n' : '';
}

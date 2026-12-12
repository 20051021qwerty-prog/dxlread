import { invoke } from './bridge.js';

let htmlToImagePromise = null;
function ensureHtmlToImage() {
  if (window.DxlHtmlToImage) return Promise.resolve(window.DxlHtmlToImage);
  if (!htmlToImagePromise) {
    htmlToImagePromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/html-to-image.min.js';
      s.async = true;
      s.onload = () => resolve(window.DxlHtmlToImage);
      s.onerror = () => {
        htmlToImagePromise = null;
        reject(new Error('加载长图导出组件失败'));
      };
      document.head.appendChild(s);
    });
  }
  return htmlToImagePromise;
}

function stripExtension(name) {
  return (name || 'document').replace(/\.(md|markdown|txt)$/i, '');
}

async function imageToDataUrl(img) {
  try {
    const res = await fetch(img.src);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch (_) {
    return null;
  }
}

export async function exportToPdf(docName) {
  const defaultName = stripExtension(docName) + '.pdf';
  return await invoke('exportPdf', { defaultName });
}

export async function exportToHtml(articleEl, docName, themeName) {
  const clone = articleEl.cloneNode(true);
  // 去掉复制按钮与搜索高亮标记
  clone.querySelectorAll('.code-copy-btn').forEach((b) => b.remove());
  clone.querySelectorAll('mark.search-hit').forEach((m) => {
    m.replaceWith(document.createTextNode(m.textContent || ''));
  });

  // 本地图片内嵌为 data URL，实现真正的单文件独立 HTML
  const imgs = Array.from(clone.querySelectorAll('img'));
  await Promise.all(
    imgs.map(async (img) => {
      if (img.src && img.src.startsWith('https://localfile.dxlread.local/')) {
        const dataUrl = await imageToDataUrl(img);
        if (dataUrl) img.setAttribute('src', dataUrl);
      }
    })
  );

  // 收集样式表内容（主样式 + 若加载了 KaTeX 则附带）
  let inlineCss = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules || []);
      inlineCss += rules.map((r) => r.cssText).join('\n') + '\n';
    } catch (_) {}
  }

  const title = stripExtension(docName);
  const safeTitle = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

  const artStyle = getComputedStyle(articleEl);
  const expFontSize = artStyle.fontSize || '16px';
  const expLineHeight = artStyle.lineHeight || '1.75';
  const expPageWidth = artStyle.maxWidth && artStyle.maxWidth !== 'none' ? artStyle.maxWidth : '820px';

  const htmlDoc = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${themeName || 'light'}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
${inlineCss}
    body { margin: 0; padding: 32px 20px; overflow: auto; height: auto; }
    .export-shell { max-width: ${expPageWidth}; margin: 0 auto; --doc-font-size: ${expFontSize}; --doc-line-height: ${expLineHeight}; --page-width: ${expPageWidth}; }
    .code-block, .table-wrap, .mermaid-wrap { content-visibility: visible !important; }
  </style>
</head>
<body>
  <main class="export-shell">
    <article class="markdown-body">${clone.innerHTML}</article>
  </main>
</body>
</html>`;

  return await invoke('saveExportFile', {
    defaultName: title + '.html',
    filterName: 'HTML 网页文件',
    filterExt: '.html',
    content: htmlDoc,
    isBase64: false,
  });
}

export async function exportToLongImage(articleEl, docName) {
  const lib = await ensureHtmlToImage();
  const cs = getComputedStyle(document.documentElement);
  const bg = cs.getPropertyValue('--bg-surface').trim() || '#ffffff';

  // 构建离屏渲染舞台，确保定宽、完整高度、无滚动裁切
  const stage = document.createElement('div');
  stage.style.position = 'fixed';
  stage.style.left = '-99999px';
  stage.style.top = '0';
  stage.style.width = '820px';
  stage.style.padding = '40px 48px';
  stage.style.boxSizing = 'border-box';
  stage.style.background = bg;
  stage.style.color = cs.getPropertyValue('--text-primary').trim() || '#1f2328';
  stage.style.zIndex = '-1';

  const clone = articleEl.cloneNode(true);
  clone.style.maxWidth = 'none';
  clone.style.margin = '0';
  clone.querySelectorAll('.code-copy-btn').forEach((b) => b.remove());
  clone.querySelectorAll('mark.search-hit').forEach((m) => {
    m.replaceWith(document.createTextNode(m.textContent || ''));
  });
  // 确保离屏大块与懒加载图片全部立即可见
  clone.querySelectorAll('.code-block, .table-wrap, .mermaid-wrap').forEach((el) => {
    el.style.contentVisibility = 'visible';
  });
  clone.querySelectorAll('img').forEach((img) => {
    img.loading = 'eager';
  });

  stage.appendChild(clone);
  document.body.appendChild(stage);

  try {
    // 等待图片就绪
    const imgs = Array.from(stage.querySelectorAll('img'));
    await Promise.all(
      imgs.map((img) => {
        if (img.complete) return Promise.resolve();
        return new Promise((res) => {
          img.onload = res;
          img.onerror = res;
        });
      })
    );

    const totalHeight = stage.scrollHeight;
    // 防超长 Canvas 爆内存：高于 12000px 自动降像素比到 1
    const pixelRatio = totalHeight > 12000 ? 1 : 2;
    if (totalHeight > 28000) {
      throw new Error('文档过长（超过 28000px），超出单张 PNG 上限，建议改用“导出 PDF”。');
    }

    const dataUrl = await lib.toPng(stage, {
      cacheBust: false,
      pixelRatio,
      backgroundColor: bg,
      width: 820,
      height: totalHeight,
    });
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');

    return await invoke('saveExportFile', {
      defaultName: stripExtension(docName) + '.png',
      filterName: 'PNG 长图',
      filterExt: '.png',
      content: base64,
      isBase64: true,
    });
  } finally {
    stage.remove();
  }
}

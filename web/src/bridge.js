// 统一原生桥接层：无缝兼容 Windows WebView2 与未来 Android WebView

const pendingRequests = new Map();
const eventListeners = new Map();
let reqSeq = 1;

function detectPlatform() {
  if (typeof window !== 'undefined') {
    if (window.chrome && window.chrome.webview) return 'windows';
    if (window.AndroidBridge && typeof window.AndroidBridge.postMessage === 'function') return 'android';
  }
  return 'browser';
}

export const platform = detectPlatform();

// 原生回调入口
window.__dxlread_onMessage = function (msg) {
  if (!msg || !msg.id) return;
  const entry = pendingRequests.get(msg.id);
  if (!entry) return;
  pendingRequests.delete(msg.id);
  if (msg.ok) {
    entry.resolve(msg.data);
  } else {
    entry.reject(new Error(msg.error || '原生操作失败'));
  }
};

window.__dxlread_onEvent = function (evt) {
  if (!evt || !evt.event) return;
  const handlers = eventListeners.get(evt.event);
  if (!handlers) return;
  for (const fn of handlers) {
    try {
      fn(evt.data);
    } catch (e) {
      console.error('Event handler error:', e);
    }
  }
};

// 兼容 WebView2 PostWebMessageAsJson 方式
if (platform === 'windows' && window.chrome.webview.addEventListener) {
  window.chrome.webview.addEventListener('message', (e) => {
    const msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    if (!msg) return;
    if (msg.type === 'event') {
      window.__dxlread_onEvent(msg);
    } else if (msg.id) {
      window.__dxlread_onMessage(msg);
    }
  });
}

export function onNativeEvent(eventName, handler) {
  if (!eventListeners.has(eventName)) {
    eventListeners.set(eventName, new Set());
  }
  eventListeners.get(eventName).add(handler);
  return () => eventListeners.get(eventName)?.delete(handler);
}

export function invoke(action, payload = {}) {
  if (platform === 'browser') {
    return browserFallback(action, payload);
  }

  const id = 'req_' + (reqSeq++) + '_' + Date.now();
  const message = JSON.stringify({ id, action, payload });

  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    try {
      if (platform === 'windows') {
        window.chrome.webview.postMessage(message);
      } else if (platform === 'android') {
        window.AndroidBridge.postMessage(message);
      }
    } catch (err) {
      pendingRequests.delete(id);
      reject(err);
    }
  });
}

// 解析本地相对路径为绝对路径
export function resolvePath(baseDir, rawSrc) {
  if (!rawSrc) return '';
  let src = rawSrc.trim();
  // 去掉包裹尖括号 <...>
  if (src.startsWith('<') && src.endsWith('>')) {
    src = src.slice(1, -1).trim();
  }
  // 已经是网络或内联资源
  if (/^(https?:|data:|blob:|mailto:|tel:|#)/i.test(src)) {
    return src;
  }
  // 剥离 URL 编码与查询串
  let cleanSrc = src.split(/[?#]/)[0];
  try {
    cleanSrc = decodeURIComponent(cleanSrc);
  } catch (_) {}

  // file:// 协议处理
  if (/^file:\/\//i.test(cleanSrc)) {
    cleanSrc = cleanSrc.replace(/^file:\/\/\/?/i, '');
    if (/^[a-zA-Z]:/.test(cleanSrc)) {
      return cleanSrc.replace(/\//g, '\\');
    }
    return '/' + cleanSrc;
  }

  // 已经是 Windows 绝对路径 (C:\... 或 C:/...) 或 UNC (\\...) 或 Unix 绝对路径
  if (/^[a-zA-Z]:[\\/]/.test(cleanSrc) || cleanSrc.startsWith('\\\\') || cleanSrc.startsWith('/')) {
    return cleanSrc;
  }

  if (!baseDir) return cleanSrc;

  // Android SAF content:// URI 相对路径解析
  if (/^content:\/\//i.test(cleanSrc)) {
    return cleanSrc;
  }
  if (/^content:\/\//i.test(baseDir)) {
    return '';
  }

  // 标准化拼接相对路径
  const isWin = /^[a-zA-Z]:/.test(baseDir) || baseDir.includes('\\');
  const sep = isWin ? '\\' : '/';
  const normalizedBase = baseDir.replace(/[\\/]+$/, '').replace(/[\\/]/g, '/');
  const parts = normalizedBase.split('/');
  const relParts = cleanSrc.replace(/[\\/]/g, '/').split('/');

  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length > 1) parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join(sep);
}

// 转为 WebView2/Android 拦截器可安全读取的虚拟 URL
export function toLocalAssetUrl(docDir, rawSrc) {
  if (!rawSrc) return '';
  let trimmed = rawSrc.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return trimmed;
  if (platform === 'browser') return trimmed;

  // Android SAF 目录 URI 下通过 dir + rel 交由原生 DocumentFile 解析
  if (platform === 'android' && docDir && /^content:\/\//i.test(docDir)) {
    let cleanRel = trimmed.split(/[?#]/)[0];
    try {
      cleanRel = decodeURIComponent(cleanRel);
    } catch (_) {}
    if (/^content:\/\//i.test(cleanRel)) {
      return 'https://localfile.dxlread.local/file?path=' + encodeURIComponent(cleanRel);
    }
    return (
      'https://localfile.dxlread.local/file?dir=' +
      encodeURIComponent(docDir) +
      '&rel=' +
      encodeURIComponent(cleanRel)
    );
  }

  // Android 单文件 content:// 打开且未拿到目录路径时，保留原始相对路径以便原生做兜底或友好提示
  if (platform === 'android' && !docDir && !trimmed.startsWith('/') && !/^file:\/\//i.test(trimmed)) {
    return 'https://localfile.dxlread.local/file?rel=' + encodeURIComponent(trimmed);
  }

  const abs = resolvePath(docDir, trimmed);
  if (!abs) return trimmed;
  return 'https://localfile.dxlread.local/file?path=' + encodeURIComponent(abs);
}

export function getDirName(filePath) {
  if (!filePath) return '';
  if (/^content:\/\//i.test(filePath)) {
    try {
      const decoded = decodeURIComponent(filePath);
      const colonIdx = decoded.lastIndexOf(':');
      if (colonIdx >= 0) {
        const tail = decoded.slice(colonIdx + 1);
        const slashIdx = tail.lastIndexOf('/');
        return slashIdx > 0 ? tail.slice(0, slashIdx) : '本地存储';
      }
    } catch (_) {}
    return '本地存储';
  }
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

export function getBaseName(filePath) {
  if (!filePath) return '未命名.md';
  if (/^content:\/\//i.test(filePath)) {
    try {
      const decoded = decodeURIComponent(filePath);
      const clean = decoded.split(/[?#]/)[0];
      const sepIdx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf(':'));
      if (sepIdx >= 0 && sepIdx < clean.length - 1) {
        return clean.slice(sepIdx + 1);
      }
    } catch (_) {}
    return '文档.md';
  }
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

// 浏览器回退模式（方便无原生壳时本地调试 UI）
async function browserFallback(action, payload) {
  switch (action) {
    case 'init': {
      let saved = {};
      try {
        saved = JSON.parse(localStorage.getItem('dxlread_config') || '{}');
      } catch (_) {}
      return {
        platform: 'browser',
        startupFiles: [],
        config: saved,
        fileAssociation: { registered: false, defaultMatch: false, exePath: '' },
      };
    }
    case 'saveConfig':
      try {
        localStorage.setItem('dxlread_config', JSON.stringify(payload.config || {}));
      } catch (_) {}
      return { ok: true };
    case 'exportPdf':
      window.print();
      return { savedPath: '' };
    case 'saveExportFile': {
      const blob = payload.isBase64
        ? base64ToBlob(payload.content, payload.filterExt === '.png' ? 'image/png' : 'application/octet-stream')
        : new Blob([payload.content], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = payload.defaultName || 'export';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { savedPath: payload.defaultName };
    }
    case 'setWindowTitle':
      document.title = payload.title || 'dxlread';
      return { ok: true };
    case 'openExternalUrl':
      window.open(payload.url, '_blank', 'noopener');
      return { ok: true };
    default:
      return null;
  }
}

function base64ToBlob(b64, mime) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

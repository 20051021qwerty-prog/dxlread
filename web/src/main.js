import { invoke, onNativeEvent, platform, getDirName, getBaseName, resolvePath } from './bridge.js';
import { parseMarkdown, toggleTaskInMarkdown, enhanceRenderedDom, computeStats } from './renderer.js';
import { domToMarkdown } from './htmlToMarkdown.js';
import { exportToPdf, exportToHtml, exportToLongImage } from './exporter.js';

// === 应用状态 ===
const state = {
  tabs: [],
  activeTabId: null,
  mode: 'read', // 'read' | 'split' | 'edit'
  sidebarOpen: window.innerWidth > 1024,
  activeSideTab: 'toc',
  currentFolderDir: '',
  folderFiles: [],
  config: {
    theme: 'system', // 'system' | 'light' | 'sepia' | 'dark'
    fontSize: 16,
    lineHeight: 1.75,
    pageWidth: 820,
    autoSave: true,
    recentFiles: [],
    scrollPositions: {},
  },
  search: {
    open: false,
    query: '',
    hits: [],
    index: -1,
  },
};

let tabSeq = 1;
let renderTimer = null;
let wysiwygSyncTimer = null;
let autoSaveTimer = null;
let saveConfigTimer = null;
let scrollSaveTimer = null;
let toastTimer = null;
let typoRafId = null;
let wheelDeltaAcc = 0;
let wheelRafId = null;
let currentRenderToken = 0;

// === DOM 引用 ===
const $ = (id) => document.getElementById(id);
const els = {
  btnSidebar: $('btn-sidebar'),
  btnOpenFile: $('btn-open-file'),
  btnNewFile: $('btn-new-file'),
  btnMobileTitle: $('btn-mobile-doc-title'),
  btnSave: $('btn-save'),
  btnSearch: $('btn-search'),
  btnExport: $('btn-export'),
  exportMenu: $('export-menu'),
  menuShareMd: $('menu-share-md'),
  btnSettings: $('btn-settings'),
  settingsPanel: $('settings-panel'),
  labelFontSize: $('label-font-size'),
  rangeFontSize: $('range-font-size'),
  valFontSize: $('val-font-size'),
  rangeLineHeight: $('range-line-height'),
  valLineHeight: $('val-line-height'),
  rangePageWidth: $('range-page-width'),
  valPageWidth: $('val-page-width'),
  chkAutosave: $('chk-autosave'),
  assocSection: $('settings-assoc-section'),
  assocStatus: $('assoc-status-text'),
  btnAssocRegister: $('btn-assoc-register'),
  btnAssocUnregister: $('btn-assoc-unregister'),
  btnOpenDefaultApps: $('btn-open-default-apps'),
  androidStorageSection: $('settings-android-storage-section'),
  androidStorageStatus: $('android-storage-status'),
  btnAndroidStorageGrant: $('btn-android-storage-grant'),
  androidUpdateSection: $('settings-android-update-section'),
  androidUpdateStatus: $('android-update-status'),
  androidUpdateProgressWrap: $('android-update-progress-wrap'),
  androidUpdateProgressBar: $('android-update-progress-bar'),
  btnAndroidCheckUpdate: $('btn-android-check-update'),
  btnAndroidInstallUpdate: $('btn-android-install-update'),
  tabbar: $('tabbar'),
  extChangeBar: $('external-change-bar'),
  btnReloadExternal: $('btn-reload-external'),
  btnDismissExternal: $('btn-dismiss-external'),
  updateBanner: $('update-banner'),
  updateBannerText: $('update-banner-text'),
  updateBannerProgressWrap: $('update-banner-progress-wrap'),
  updateBannerProgressBar: $('update-banner-progress-bar'),
  btnUpdateNow: $('btn-update-now'),
  btnUpdateLater: $('btn-update-later'),
  searchBar: $('search-bar'),
  searchInput: $('search-input'),
  searchCount: $('search-count'),
  btnSearchPrev: $('btn-search-prev'),
  btnSearchNext: $('btn-search-next'),
  btnSearchClose: $('btn-search-close'),
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebar-backdrop'),
  paneToc: $('pane-toc'),
  btnOpenFolder: $('btn-open-folder'),
  btnSidebarNewFile: $('btn-sidebar-new-file'),
  folderFileList: $('folder-file-list'),
  recentFileList: $('recent-file-list'),
  welcomeView: $('welcome-view'),
  welcomeOpenFile: $('welcome-open-file'),
  welcomeOpenFolder: $('welcome-open-folder'),
  welcomeNewFile: $('welcome-new-file'),
  welcomeTip: $('welcome-tip'),
  welcomeRecentWrap: $('welcome-recent-wrap'),
  welcomeRecentList: $('welcome-recent-list'),
  docView: $('doc-view'),
  formatToolbar: $('format-toolbar'),
  wysiwygToolbar: $('wysiwyg-toolbar'),
  editorTextarea: $('editor-textarea'),
  readerPane: $('reader-pane'),
  article: $('markdown-article'),
  statusPath: $('status-path'),
  statusSave: $('status-save'),
  statusWords: $('status-words'),
  statusReadtime: $('status-readtime'),
  statusMeta: $('status-meta'),
  mobileSheet: $('mobile-tabs-sheet'),
  mobileTabsList: $('mobile-tabs-list'),
  btnCloseSheet: $('btn-close-sheet'),
  lightbox: $('lightbox'),
  lightboxStage: $('lightbox-stage'),
  lightboxImg: $('lightbox-img'),
  lightboxZoomLabel: $('lightbox-zoom-label'),
  btnLightboxReset: $('btn-lightbox-reset'),
  btnLightboxClose: $('btn-lightbox-close'),
  toast: $('toast'),
};

// === 工具函数 ===
function showToast(msg, duration = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), duration);
}

function getActiveTab() {
  return state.tabs.find((t) => t.id === state.activeTabId) || null;
}

function isEffectiveDark() {
  if (state.config.theme === 'dark') return true;
  if (state.config.theme === 'light' || state.config.theme === 'sepia') return false;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function scheduleSaveConfig() {
  clearTimeout(saveConfigTimer);
  saveConfigTimer = setTimeout(() => {
    invoke('saveConfig', { config: state.config }).catch(() => {});
  }, 400);
}

// === 主题与排版应用（局部作用在 docView，避免整页全局重排） ===
function applyTypographyFast() {
  const s = els.docView.style;
  s.setProperty('--doc-font-size', state.config.fontSize + 'px');
  s.setProperty('--doc-line-height', String(state.config.lineHeight));
  s.setProperty('--page-width', state.config.pageWidth + 'px');

  els.rangeFontSize.value = String(state.config.fontSize);
  els.valFontSize.textContent = state.config.fontSize + 'px';
  els.rangeLineHeight.value = String(state.config.lineHeight);
  els.valLineHeight.textContent = Number(state.config.lineHeight).toFixed(2);
  els.rangePageWidth.value = String(state.config.pageWidth);
  els.valPageWidth.textContent = state.config.pageWidth + 'px';
}

function scheduleTypographyFrame() {
  if (typoRafId !== null) return;
  typoRafId = requestAnimationFrame(() => {
    typoRafId = null;
    applyTypographyFast();
  });
}

function applyAppearance(reRenderMermaid = false) {
  const effectiveTheme = state.config.theme === 'system'
    ? (isEffectiveDark() ? 'dark' : 'light')
    : state.config.theme;

  document.documentElement.setAttribute('data-theme', effectiveTheme);
  if (platform === 'android') {
    invoke('setSystemTheme', { theme: effectiveTheme }).catch(() => {});
  }
  applyTypographyFast();
  els.chkAutosave.checked = !!state.config.autoSave;

  document.querySelectorAll('.theme-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === state.config.theme);
  });

  if (reRenderMermaid && getActiveTab()) {
    if (state.mode === 'wysiwyg') flushWysiwygToTab();
    renderActiveDocument(false);
  }
}

// === 侧边栏控制 ===
function updateSidebarUi() {
  const isCompact = window.innerWidth <= 1024;
  els.sidebar.classList.toggle('collapsed', !state.sidebarOpen);
  els.btnSidebar.classList.toggle('active', state.sidebarOpen);
  els.sidebarBackdrop.classList.toggle('hidden', !(isCompact && state.sidebarOpen));
}

function setSidebarOpen(open) {
  state.sidebarOpen = open;
  updateSidebarUi();
}

function switchSideTab(name) {
  state.activeSideTab = name;
  document.querySelectorAll('.sidebar-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.side === name);
  });
  document.querySelectorAll('.side-pane').forEach((p) => {
    p.classList.toggle('active', p.id === 'pane-' + name);
  });
}

// === 所见即所得轻编辑 -> 同步回 Markdown 源码 ===
function flushWysiwygToTab() {
  clearTimeout(wysiwygSyncTimer);
  const tab = getActiveTab();
  if (!tab || state.mode !== 'wysiwyg') return;
  const md = domToMarkdown(els.article);
  if (md !== tab.content) {
    els.editorTextarea.value = md;
    onContentModified(md, false);
  }
}

// === 模式切换（阅读 / 轻编辑 / 分栏 / 源码） ===
function setMode(mode) {
  if (mode === 'split' && window.innerWidth <= 640) {
    mode = 'edit';
  }

  const prevMode = state.mode;
  if (prevMode === 'wysiwyg' && mode !== 'wysiwyg') {
    flushWysiwygToTab();
  }

  state.mode = mode;
  els.docView.classList.remove('mode-read', 'mode-wysiwyg', 'mode-split', 'mode-edit');
  els.docView.classList.add('mode-' + mode);

  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });

  const isWysiwyg = mode === 'wysiwyg';
  els.article.contentEditable = isWysiwyg ? 'true' : 'false';
  els.wysiwygToolbar.classList.toggle('hidden', !isWysiwyg);

  const tab = getActiveTab();
  els.btnSave.classList.toggle('hidden', !tab || (mode === 'read' && !tab.dirty));

  if (isWysiwyg && state.search.open) {
    closeSearchBar();
  }

  if (tab && (mode === 'edit' || mode === 'split')) {
    if (els.editorTextarea.value !== tab.content) {
      els.editorTextarea.value = tab.content;
    }
    if (mode === 'edit') {
      els.editorTextarea.focus();
    }
  }

  // 从编辑/分栏/源码切回阅读或轻编辑时刷新 DOM，从阅读直接切轻编辑时复用现有 DOM 避免闪烁
  if (tab) {
    if (mode === 'read' || mode === 'split') {
      renderActiveDocument(false);
    } else if (mode === 'wysiwyg' && (prevMode === 'edit' || prevMode === 'split' || !els.article.innerHTML)) {
      renderActiveDocument(false);
    }
  }
}

// === 最近记录管理 ===
function addRecentFile(filePath, fileName) {
  if (!filePath) return;
  const list = state.config.recentFiles || [];
  const filtered = list.filter((item) => item.path.toLowerCase() !== filePath.toLowerCase());
  filtered.unshift({ path: filePath, name: fileName || getBaseName(filePath), lastOpened: Date.now() });
  state.config.recentFiles = filtered.slice(0, 30);
  scheduleSaveConfig();
  renderRecentLists();
}

function renderRecentLists() {
  const list = state.config.recentFiles || [];
  const activePath = (getActiveTab()?.path || '').toLowerCase();

  if (list.length === 0) {
    els.recentFileList.innerHTML = '<div class="empty-hint">暂无最近阅读记录</div>';
    els.welcomeRecentWrap.classList.add('hidden');
    return;
  }

  const buildItems = (items, limit) => {
    const frag = document.createDocumentFragment();
    for (const item of items.slice(0, limit)) {
      const btn = document.createElement('button');
      btn.className = 'file-item' + (item.path.toLowerCase() === activePath ? ' active' : '');
      btn.title = item.path;
      const nameEl = document.createElement('div');
      nameEl.className = 'file-item-name';
      nameEl.textContent = item.name || getBaseName(item.path);
      const subEl = document.createElement('div');
      subEl.className = 'file-item-sub';
      subEl.textContent = getDirName(item.path) || item.path;
      btn.append(nameEl, subEl);
      btn.addEventListener('click', () => {
        openFileByPath(item.path);
        if (window.innerWidth <= 1024) setSidebarOpen(false);
      });
      frag.appendChild(btn);
    }
    return frag;
  };

  els.recentFileList.innerHTML = '';
  els.recentFileList.appendChild(buildItems(list, 30));

  els.welcomeRecentWrap.classList.remove('hidden');
  els.welcomeRecentList.innerHTML = '';
  els.welcomeRecentList.appendChild(buildItems(list, 6));
}

// === 同目录文件列表 ===
async function loadSiblingFiles(dir) {
  if (!dir) return;
  state.currentFolderDir = dir;
  try {
    const files = await invoke('listSiblingFiles', { dir });
    state.folderFiles = Array.isArray(files) ? files : [];
    renderFolderFileList();
  } catch (_) {}
}

function renderFolderFileList() {
  const files = state.folderFiles || [];
  const activePath = (getActiveTab()?.path || '').toLowerCase();

  if (files.length === 0) {
    els.folderFileList.innerHTML = '<div class="empty-hint">当前目录暂无 .md 文档</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const f of files) {
    const btn = document.createElement('button');
    btn.className = 'file-item' + (f.path.toLowerCase() === activePath ? ' active' : '');
    btn.title = f.path;
    const nameEl = document.createElement('div');
    nameEl.className = 'file-item-name';
    nameEl.textContent = f.name;
    const subEl = document.createElement('div');
    subEl.className = 'file-item-sub';
    subEl.textContent = `${formatBytes(f.size)} · ${formatTime(f.mtimeMs)}`;
    btn.append(nameEl, subEl);
    btn.addEventListener('click', () => {
      openFileByPath(f.path);
      if (window.innerWidth <= 1024) setSidebarOpen(false);
    });
    frag.appendChild(btn);
  }
  els.folderFileList.innerHTML = '';
  els.folderFileList.appendChild(frag);
}

// === 多标签页渲染 ===
function updateUnsavedFlag() {
  const hasUnsaved = state.tabs.some((t) => t.dirty);
  invoke('setUnsavedState', { hasUnsaved }).catch(() => {});
}

function renderTabs() {
  if (state.tabs.length === 0) {
    els.tabbar.classList.add('hidden');
    els.btnMobileTitle.textContent = 'dxlread';
    return;
  }

  els.tabbar.classList.remove('hidden');
  const frag = document.createDocumentFragment();

  for (const tab of state.tabs) {
    const item = document.createElement('div');
    item.className = 'tab-item' + (tab.id === state.activeTabId ? ' active' : '');
    item.title = tab.path || tab.name;

    if (tab.dirty) {
      const dot = document.createElement('span');
      dot.className = 'tab-dot';
      item.appendChild(dot);
    }

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.name;
    item.appendChild(title);

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = '✕';
    close.title = '关闭标签页';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    });
    item.appendChild(close);

    item.addEventListener('click', () => activateTab(tab.id));
    item.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    });

    frag.appendChild(item);
  }

  els.tabbar.innerHTML = '';
  els.tabbar.appendChild(frag);

  const active = getActiveTab();
  if (active) {
    els.btnMobileTitle.textContent = (active.dirty ? '● ' : '') + active.name;
  }
  updateUnsavedFlag();
}

function renderMobileTabsSheet() {
  els.mobileTabsList.innerHTML = '';
  for (const tab of state.tabs) {
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.alignItems = 'center';
    row.style.gap = '6px';

    const btn = document.createElement('button');
    btn.className = 'file-item' + (tab.id === state.activeTabId ? ' active' : '');
    btn.style.flex = '1';
    btn.innerHTML = `<div class="file-item-name">${tab.dirty ? '● ' : ''}${tab.name}</div><div class="file-item-sub">${tab.path || '新建未保存文档'}</div>`;
    btn.addEventListener('click', () => {
      activateTab(tab.id);
      els.mobileSheet.classList.add('hidden');
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'icon-btn-sm';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      closeTab(tab.id);
      if (state.tabs.length === 0) {
        els.mobileSheet.classList.add('hidden');
      } else {
        renderMobileTabsSheet();
      }
    });

    row.append(btn, closeBtn);
    els.mobileTabsList.appendChild(row);
  }
}

// === 打开 / 新建 / 切换 / 关闭标签 ===
async function openFileByPath(filePath) {
  if (!filePath) return;
  const existing = state.tabs.find((t) => t.path && t.path.toLowerCase() === filePath.toLowerCase());
  if (existing) {
    activateTab(existing.id);
    return;
  }

  try {
    const data = await invoke('readFile', { path: filePath });
    if (!data) return;
    const tab = {
      id: 'tab_' + (tabSeq++),
      path: data.path,
      name: data.name || getBaseName(data.path),
      // content:// 单文件打开时不能用展示用友好目录名充当真实路径
      dir: data.dir || (/^content:\/\//i.test(data.path || '') ? '' : getDirName(data.path)),
      content: data.content || '',
      savedContent: data.content || '',
      dirty: false,
      size: data.size || 0,
      mtimeMs: data.mtimeMs || 0,
      readonly: !!data.readonly,
      externalChanged: false,
      toc: [],
    };
    state.tabs.push(tab);
    addRecentFile(tab.path, tab.name);
    activateTab(tab.id, true);
    if (tab.dir) {
      loadSiblingFiles(tab.dir);
    }
  } catch (err) {
    showToast('打开文件失败：' + (err.message || err), 3500);
  }
}

function createNewDocument() {
  const idx = state.tabs.filter((t) => !t.path).length + 1;
  const tab = {
    id: 'tab_' + (tabSeq++),
    path: '',
    name: `未命名-${idx}.md`,
    dir: state.currentFolderDir || '',
    content: '# 新建文档\n\n',
    savedContent: '',
    dirty: true,
    size: 0,
    mtimeMs: Date.now(),
    readonly: false,
    externalChanged: false,
    toc: [],
  };
  state.tabs.push(tab);
  activateTab(tab.id);
  setMode(window.innerWidth > 900 ? 'split' : 'edit');
  els.editorTextarea.focus();
  els.editorTextarea.setSelectionRange(tab.content.length, tab.content.length);
}

function activateTab(tabId, restoreScroll = true) {
  // 切换前把轻编辑修改同步回原标签，并保存原标签滚动位置
  if (state.mode === 'wysiwyg') {
    flushWysiwygToTab();
  }
  const prev = getActiveTab();
  if (prev && prev.path) {
    state.config.scrollPositions[prev.path] = els.readerPane.scrollTop;
  }

  state.activeTabId = tabId;
  const tab = getActiveTab();

  if (!tab) {
    els.welcomeView.classList.remove('hidden');
    els.docView.classList.add('hidden');
    els.extChangeBar.classList.add('hidden');
    els.paneToc.innerHTML = '<div class="empty-hint">打开文档后自动提取标题大纲</div>';
    els.statusPath.textContent = '未打开文档';
    els.statusSave.textContent = '';
    els.statusWords.textContent = '';
    els.statusReadtime.textContent = '';
    els.statusMeta.textContent = '';
    invoke('setWindowTitle', { title: 'dxlread' }).catch(() => {});
    renderTabs();
    return;
  }

  els.welcomeView.classList.add('hidden');
  els.docView.classList.remove('hidden');
  els.editorTextarea.value = tab.content;
  els.extChangeBar.classList.toggle('hidden', !tab.externalChanged);
  els.btnSave.classList.toggle('hidden', state.mode === 'read' && !tab.dirty);

  invoke('setWindowTitle', { title: (tab.dirty ? '* ' : '') + tab.name + ' - dxlread' }).catch(() => {});

  renderTabs();
  renderFolderFileList();
  renderRecentLists();
  renderActiveDocument(restoreScroll);
  updateStatusBar();
}

function closeTab(tabId) {
  if (state.activeTabId === tabId && state.mode === 'wysiwyg') {
    flushWysiwygToTab();
  }
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const tab = state.tabs[idx];

  if (tab.dirty) {
    const ok = window.confirm(`“${tab.name}”有未保存的修改，确认不保存并关闭吗？`);
    if (!ok) return;
  }

  if (tab.path) {
    invoke('unwatchFile', { path: tab.path }).catch(() => {});
  }

  state.tabs.splice(idx, 1);

  if (state.activeTabId === tabId) {
    const next = state.tabs[idx] || state.tabs[idx - 1] || null;
    activateTab(next ? next.id : null);
  } else {
    renderTabs();
  }
}

// === 渲染正文与大纲 ===
async function renderActiveDocument(restoreScroll = false) {
  const tab = getActiveTab();
  if (!tab) return;

  const token = ++currentRenderToken;
  const parsed = parseMarkdown(tab.content, tab.dir);
  tab.toc = parsed.toc;

  els.article.innerHTML = parsed.html;
  renderToc(parsed.toc);

  // 若正在搜索则重新高亮
  if (state.search.open && state.search.query) {
    applySearchHighlights(state.search.query, false);
  }

  // 恢复上次阅读滚动位置
  if (restoreScroll) {
    const savedTop = (tab.path && state.config.scrollPositions[tab.path]) || 0;
    requestAnimationFrame(() => {
      els.readerPane.scrollTop = savedTop;
      updateActiveTocOnScroll();
    });
  }

  // 按需懒加载 KaTeX 与 Mermaid
  if (parsed.hasMath || parsed.hasMermaid) {
    await enhanceRenderedDom(els.article, {
      mathItems: parsed.mathItems,
      hasMath: parsed.hasMath,
      hasMermaid: parsed.hasMermaid,
      isDark: isEffectiveDark(),
    });
    if (token !== currentRenderToken) return;
    if (restoreScroll && tab.path && state.config.scrollPositions[tab.path]) {
      els.readerPane.scrollTop = state.config.scrollPositions[tab.path];
    }
  }
}

function renderToc(toc) {
  if (!toc || toc.length === 0) {
    els.paneToc.innerHTML = '<div class="empty-hint">当前文档无标题目录</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of toc) {
    const btn = document.createElement('button');
    btn.className = `toc-item toc-l${Math.min(6, item.level)}`;
    btn.dataset.targetId = item.id;
    btn.textContent = item.text;
    btn.title = item.text;
    btn.addEventListener('click', () => {
      if (state.mode === 'edit') setMode('read');
      const target = document.getElementById(item.id);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (window.innerWidth <= 1024) setSidebarOpen(false);
    });
    frag.appendChild(btn);
  }
  els.paneToc.innerHTML = '';
  els.paneToc.appendChild(frag);
}

function updateActiveTocOnScroll() {
  const headings = els.article.querySelectorAll('.md-heading');
  if (headings.length === 0) return;

  const containerTop = els.readerPane.getBoundingClientRect().top;
  let activeId = headings[0].id;
  for (const h of headings) {
    if (h.getBoundingClientRect().top - containerTop <= 48) {
      activeId = h.id;
    } else {
      break;
    }
  }

  els.paneToc.querySelectorAll('.toc-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.targetId === activeId);
  });
}

// === 状态栏统计 ===
function updateStatusBar() {
  const tab = getActiveTab();
  if (!tab) return;

  const stats = computeStats(tab.content);
  els.statusPath.textContent = tab.path || tab.name + '（未保存）';
  els.statusPath.title = tab.path ? `点击在资源管理器中定位：${tab.path}` : '尚未保存到磁盘';
  els.statusSave.textContent = tab.dirty ? '● 未保存' : (tab.readonly ? '只读' : '已保存');
  els.statusWords.textContent = `${stats.totalWords} 字 · ${stats.lines} 行`;
  els.statusReadtime.textContent = stats.minutes > 0 ? `预计 ${stats.minutes} 分钟` : '';
  els.statusMeta.textContent = tab.path
    ? `${formatBytes(tab.size)} · ${formatTime(tab.mtimeMs)}`
    : '';
}

// === 保存逻辑 ===
async function saveTab(tab, forceSaveAs = false) {
  if (!tab) return false;
  if (state.mode === 'wysiwyg' && getActiveTab()?.id === tab.id) {
    flushWysiwygToTab();
  }
  try {
    let res;
    if (!tab.path || forceSaveAs || tab.readonly) {
      res = await invoke('saveFileAsDialog', {
        defaultName: tab.name || 'document.md',
        content: tab.content,
      });
      if (!res || res.cancelled) return false;
      tab.path = res.path;
      tab.name = res.name || getBaseName(res.path);
      tab.dir = res.dir || getDirName(res.path);
      tab.readonly = false;
      addRecentFile(tab.path, tab.name);
      if (tab.dir) loadSiblingFiles(tab.dir);
    } else {
      res = await invoke('writeFile', {
        path: tab.path,
        content: tab.content,
      });
    }

    tab.savedContent = tab.content;
    tab.dirty = false;
    tab.externalChanged = false;
    if (res) {
      if (typeof res.size === 'number') tab.size = res.size;
      if (typeof res.mtimeMs === 'number') tab.mtimeMs = res.mtimeMs;
    }

    els.extChangeBar.classList.add('hidden');
    if (getActiveTab()?.id === tab.id) {
      invoke('setWindowTitle', { title: tab.name + ' - dxlread' }).catch(() => {});
      els.btnSave.classList.toggle('hidden', state.mode === 'read');
      updateStatusBar();
    }
    renderTabs();
    return true;
  } catch (err) {
    showToast('保存失败：' + (err.message || err), 3500);
    return false;
  }
}

function onContentModified(newContent, immediateRender = false) {
  const tab = getActiveTab();
  if (!tab) return;

  tab.content = newContent;
  tab.dirty = tab.content !== tab.savedContent;
  els.btnSave.classList.toggle('hidden', !tab.dirty && state.mode === 'read');
  invoke('setWindowTitle', { title: (tab.dirty ? '* ' : '') + tab.name + ' - dxlread' }).catch(() => {});
  renderTabs();
  updateStatusBar();

  if (immediateRender) {
    renderActiveDocument(false);
  } else if (state.mode === 'split') {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => renderActiveDocument(false), 180);
  }

  // 防抖自动保存（仅限已有磁盘路径且非只读）
  clearTimeout(autoSaveTimer);
  if (state.config.autoSave && tab.path && !tab.readonly && tab.dirty) {
    els.statusSave.textContent = '自动保存中…';
    autoSaveTimer = setTimeout(() => {
      if (tab.dirty && tab.path && !tab.readonly) {
        saveTab(tab, false);
      }
    }, 1400);
  }
}

// === 快捷格式工具栏操作 ===
function applyFormatAction(action) {
  const ta = els.editorTextarea;
  ta.focus();

  if (action === 'undo') {
    document.execCommand('undo');
    return;
  }
  if (action === 'redo') {
    document.execCommand('redo');
    return;
  }

  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const value = ta.value;
  const selected = value.slice(start, end);

  const replaceRange = (text, cursorStartOffset, cursorEndOffset) => {
    ta.setRangeText(text, start, end, 'select');
    if (typeof cursorStartOffset === 'number') {
      ta.setSelectionRange(start + cursorStartOffset, start + (cursorEndOffset ?? cursorStartOffset));
    }
    onContentModified(ta.value, false);
  };

  const prefixCurrentLine = (prefix) => {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const before = value.slice(0, lineStart);
    const after = value.slice(lineStart);
    ta.value = before + prefix + after;
    ta.setSelectionRange(start + prefix.length, end + prefix.length);
    onContentModified(ta.value, false);
  };

  switch (action) {
    case 'h1': prefixCurrentLine('# '); break;
    case 'h2': prefixCurrentLine('## '); break;
    case 'h3': prefixCurrentLine('### '); break;
    case 'bold': {
      const inner = selected || '加粗文字';
      replaceRange(`**${inner}**`, 2, 2 + inner.length);
      break;
    }
    case 'italic': {
      const inner = selected || '斜体文字';
      replaceRange(`*${inner}*`, 1, 1 + inner.length);
      break;
    }
    case 'strike': {
      const inner = selected || '删除线';
      replaceRange(`~~${inner}~~`, 2, 2 + inner.length);
      break;
    }
    case 'inlineCode': {
      const inner = selected || 'code';
      replaceRange(`\`${inner}\``, 1, 1 + inner.length);
      break;
    }
    case 'codeBlock': {
      const inner = selected || '// 代码内容';
      replaceRange(`\n\`\`\`\n${inner}\n\`\`\`\n`, 5, 5 + inner.length);
      break;
    }
    case 'quote': prefixCurrentLine('> '); break;
    case 'ul': prefixCurrentLine('- '); break;
    case 'task': prefixCurrentLine('- [ ] '); break;
    case 'link': {
      const inner = selected || '链接文字';
      replaceRange(`[${inner}](https://)`, inner.length + 3, inner.length + 11);
      break;
    }
    case 'table': {
      const tpl = '\n| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n';
      replaceRange(tpl, tpl.length, tpl.length);
      break;
    }
    case 'indent': {
      replaceRange('  ' + selected.replace(/\n/g, '\n  '), 2, 2 + selected.length);
      break;
    }
    case 'hr': {
      const tpl = '\n---\n';
      replaceRange(tpl, tpl.length, tpl.length);
      break;
    }
  }
}

// === 文档内搜索与高亮 ===
function clearSearchHighlights() {
  const marks = els.article.querySelectorAll('mark.search-hit');
  for (const m of marks) {
    const parent = m.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(m.textContent || ''), m);
    parent.normalize();
  }
  state.search.hits = [];
  state.search.index = -1;
}

function applySearchHighlights(query, jumpToFirst = true) {
  clearSearchHighlights();
  const q = (query || '').trim();
  state.search.query = q;

  if (!q) {
    els.searchCount.textContent = '0 / 0';
    return;
  }

  const lowerQ = q.toLowerCase();
  const walker = document.createTreeWalker(els.article, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest('.code-copy-btn, .katex, .mermaid-block, script, style')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) textNodes.push(n);

  const hits = [];
  for (const node of textNodes) {
    const text = node.nodeValue;
    const lowerText = text.toLowerCase();
    let pos = 0;
    let idx = lowerText.indexOf(lowerQ, pos);
    if (idx === -1) continue;

    const frag = document.createDocumentFragment();
    while (idx !== -1) {
      if (idx > pos) {
        frag.appendChild(document.createTextNode(text.slice(pos, idx)));
      }
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(idx, idx + q.length);
      frag.appendChild(mark);
      hits.push(mark);
      pos = idx + q.length;
      idx = lowerText.indexOf(lowerQ, pos);
    }
    if (pos < text.length) {
      frag.appendChild(document.createTextNode(text.slice(pos)));
    }
    node.parentNode.replaceChild(frag, node);
  }

  state.search.hits = hits;
  if (hits.length === 0) {
    state.search.index = -1;
    els.searchCount.textContent = '0 / 0';
    return;
  }

  state.search.index = 0;
  if (jumpToFirst) {
    focusSearchHit(0);
  } else {
    els.searchCount.textContent = `1 / ${hits.length}`;
  }
}

function focusSearchHit(index) {
  const hits = state.search.hits;
  if (hits.length === 0) {
    els.searchCount.textContent = '0 / 0';
    return;
  }
  const wrapped = ((index % hits.length) + hits.length) % hits.length;
  state.search.index = wrapped;

  hits.forEach((h, i) => h.classList.toggle('current', i === wrapped));
  hits[wrapped].scrollIntoView({ behavior: 'smooth', block: 'center' });
  els.searchCount.textContent = `${wrapped + 1} / ${hits.length}`;
}

function openSearchBar() {
  if (!getActiveTab()) return;
  if (state.mode === 'edit') setMode('read');
  state.search.open = true;
  els.searchBar.classList.remove('hidden');
  els.searchInput.focus();
  els.searchInput.select();
}

function closeSearchBar() {
  state.search.open = false;
  els.searchBar.classList.add('hidden');
  clearSearchHighlights();
}

// === 文件关联 UI 更新 ===
function renderAssocStatus(info) {
  if (platform !== 'windows') {
    els.assocSection.classList.add('hidden');
    return;
  }
  els.assocSection.classList.remove('hidden');
  if (!info) return;

  if (info.registered && info.defaultMatch) {
    els.assocStatus.textContent = '状态：已关联 .md / .markdown，双击即可直接用 dxlread 打开。';
    els.btnOpenDefaultApps.classList.add('hidden');
  } else if (info.registered) {
    els.assocStatus.textContent = '状态：已注册到“打开方式”。若系统锁定了其他默认程序，可在“默认应用”中指定 dxlread。';
    els.btnOpenDefaultApps.classList.remove('hidden');
  } else {
    els.assocStatus.textContent = '状态：尚未关联 .md 文件（点击一键注册，写入当前用户目录，无需管理员权限）。';
    els.btnOpenDefaultApps.classList.add('hidden');
  }
}

// === Android 全部文件访问权限状态更新 ===
function renderAndroidStorageStatus(info) {
  if (!els.androidStorageSection) return;
  if (platform !== 'android') {
    els.androidStorageSection.classList.add('hidden');
    return;
  }
  els.androidStorageSection.classList.remove('hidden');
  if (!info) return;

  if (info.granted) {
    els.androidStorageStatus.textContent = '状态：已授权全部文件访问，可直接加载同目录文档与相对路径本地图片。';
    els.btnAndroidStorageGrant.textContent = '前往权限设置';
  } else {
    els.androidStorageStatus.textContent = '状态：未开启（当前使用系统文件选择器）。开启后点开任意本地 .md 均可自动加载相对图片与同目录列表。';
    els.btnAndroidStorageGrant.textContent = '授予全部文件权限';
  }
}

// === Android 应用内自动更新管理 ===
const appUpdateState = {
  currentVersionCode: 1,
  currentVersionName: '1.0.0',
  latest: null,
  checking: false,
  downloading: false,
  dismissed: false,
};

function renderAndroidUpdateUi(messageOverride = '') {
  if (!els.androidUpdateSection) return;
  if (platform !== 'android') {
    els.androidUpdateSection.classList.add('hidden');
    return;
  }
  els.androidUpdateSection.classList.remove('hidden');

  const cur = `v${appUpdateState.currentVersionName} (Build ${appUpdateState.currentVersionCode})`;
  if (messageOverride) {
    els.androidUpdateStatus.textContent = messageOverride;
  } else if (appUpdateState.latest && appUpdateState.latest.hasUpdate) {
    const l = appUpdateState.latest;
    const noteText = l.notes ? ` · ${l.notes}` : '';
    els.androidUpdateStatus.textContent = `当前 ${cur} → 发现新版 v${l.latestVersionName} (Build ${l.latestVersionCode})${noteText}`;
  } else {
    els.androidUpdateStatus.textContent = `当前版本：${cur}`;
  }

  const canInstall = !!(appUpdateState.latest && appUpdateState.latest.hasUpdate && !appUpdateState.downloading);
  if (els.btnAndroidInstallUpdate) {
    els.btnAndroidInstallUpdate.classList.toggle('hidden', !canInstall);
  }
  if (els.btnAndroidCheckUpdate) {
    els.btnAndroidCheckUpdate.disabled = appUpdateState.checking || appUpdateState.downloading;
    els.btnAndroidCheckUpdate.textContent = appUpdateState.checking ? '检查中…' : '检查更新';
  }
}

function updateDownloadProgressUi(percent, text) {
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  if (els.updateBanner && !els.updateBanner.classList.contains('hidden')) {
    els.updateBannerText.textContent = text;
    els.updateBannerProgressWrap.classList.remove('hidden');
    els.updateBannerProgressBar.style.width = pct + '%';
  }
  if (els.androidUpdateProgressWrap) {
    els.androidUpdateProgressWrap.classList.remove('hidden');
    els.androidUpdateProgressBar.style.width = pct + '%';
  }
  renderAndroidUpdateUi(text);
}

async function checkForAndroidUpdate(silent = false) {
  if (platform !== 'android' || appUpdateState.checking || appUpdateState.downloading) return;
  appUpdateState.checking = true;
  if (!silent) renderAndroidUpdateUi('正在检查新版本…');
  try {
    const info = await invoke('checkAppUpdate', {});
    if (!info) return;
    appUpdateState.currentVersionCode = Number(info.currentVersionCode) || appUpdateState.currentVersionCode;
    appUpdateState.currentVersionName = info.currentVersionName || appUpdateState.currentVersionName;
    appUpdateState.latest = info;

    if (info.hasUpdate) {
      renderAndroidUpdateUi();
      if (!appUpdateState.dismissed || !silent) {
        const noteShort = info.notes ? `（${String(info.notes).slice(0, 36)}）` : '';
        els.updateBannerText.textContent = `发现新版本 v${info.latestVersionName}${noteShort}`;
        els.updateBannerProgressWrap.classList.add('hidden');
        els.btnUpdateNow.disabled = false;
        els.btnUpdateNow.textContent = '立即更新';
        els.updateBanner.classList.remove('hidden');
      }
      if (!silent) showToast(`发现新版本 v${info.latestVersionName}`, 2400);
    } else {
      renderAndroidUpdateUi(`当前已是最新版本：v${appUpdateState.currentVersionName} (Build ${appUpdateState.currentVersionCode})`);
      if (!silent) showToast('当前已是最新版本', 2000);
    }
  } catch (err) {
    if (!silent) {
      const msg = err?.message || String(err);
      renderAndroidUpdateUi('检查更新失败：' + msg);
      showToast('检查更新失败：' + msg, 3200);
    }
  } finally {
    appUpdateState.checking = false;
    if (els.btnAndroidCheckUpdate) {
      els.btnAndroidCheckUpdate.disabled = appUpdateState.downloading;
      els.btnAndroidCheckUpdate.textContent = '检查更新';
    }
  }
}

async function startAndroidUpdateDownload() {
  if (platform !== 'android' || appUpdateState.downloading) return;
  const apkUrl = appUpdateState.latest?.apkUrl || '';
  appUpdateState.downloading = true;
  els.updateBanner.classList.remove('hidden');
  els.btnUpdateNow.disabled = true;
  els.btnUpdateNow.textContent = '下载中…';
  updateDownloadProgressUi(0, '正在下载新版本安装包 0%…');
  closePopovers();

  try {
    const res = await invoke('downloadAndInstallUpdate', { apkUrl });
    if (res && res.launched === false) {
      showToast('请开启“允许安装未知应用”，开启后返回将自动继续安装', 4500);
    }
  } catch (err) {
    const msg = err?.message || String(err);
    els.btnUpdateNow.disabled = false;
    els.btnUpdateNow.textContent = '重试更新';
    els.updateBannerText.textContent = '下载失败：' + msg;
    renderAndroidUpdateUi('更新下载失败：' + msg);
    showToast('更新下载失败：' + msg, 3600);
  } finally {
    appUpdateState.downloading = false;
    if (els.btnAndroidCheckUpdate) els.btnAndroidCheckUpdate.disabled = false;
  }
}

// === 浮层关闭管理 ===
function closePopovers() {
  els.exportMenu.classList.add('hidden');
  els.settingsPanel.classList.add('hidden');
}

// === 事件绑定 ===
function bindEvents() {
  // 侧边栏
  els.btnSidebar.addEventListener('click', () => setSidebarOpen(!state.sidebarOpen));
  els.sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));
  document.querySelectorAll('.sidebar-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSideTab(btn.dataset.side));
  });

  // 打开文件 / 文件夹 / 新建
  const handleOpenFile = async () => {
    try {
      const files = await invoke('openFileDialog', {});
      if (Array.isArray(files)) {
        for (const p of files) await openFileByPath(p);
      }
    } catch (err) {
      showToast('打开失败：' + (err.message || err));
    }
  };

  const handleOpenFolder = async () => {
    try {
      const res = await invoke('openFolderDialog', {});
      if (!res || !res.dir) return;
      state.currentFolderDir = res.dir;
      state.folderFiles = res.files || [];
      renderFolderFileList();
      switchSideTab('folder');
      setSidebarOpen(true);
      if (state.folderFiles.length > 0 && !getActiveTab()) {
        await openFileByPath(state.folderFiles[0].path);
      } else if (state.folderFiles.length === 0) {
        showToast('该文件夹下没有找到 .md 文件');
      }
    } catch (err) {
      showToast('打开文件夹失败：' + (err.message || err));
    }
  };

  els.btnOpenFile.addEventListener('click', handleOpenFile);
  els.welcomeOpenFile.addEventListener('click', handleOpenFile);
  els.btnOpenFolder.addEventListener('click', handleOpenFolder);
  els.welcomeOpenFolder.addEventListener('click', handleOpenFolder);
  els.btnNewFile.addEventListener('click', createNewDocument);
  els.welcomeNewFile.addEventListener('click', createNewDocument);
  if (els.btnSidebarNewFile) {
    els.btnSidebarNewFile.addEventListener('click', () => {
      createNewDocument();
      if (window.innerWidth <= 1024) setSidebarOpen(false);
    });
  }

  // 移动端标题点击弹出已打开文档列表
  els.btnMobileTitle.addEventListener('click', () => {
    if (state.tabs.length === 0) return;
    renderMobileTabsSheet();
    els.mobileSheet.classList.remove('hidden');
  });
  els.btnCloseSheet.addEventListener('click', () => els.mobileSheet.classList.add('hidden'));
  els.mobileSheet.addEventListener('click', (e) => {
    if (e.target === els.mobileSheet) els.mobileSheet.classList.add('hidden');
  });

  // 视图模式切换
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!getActiveTab()) return;
      setMode(btn.dataset.mode);
    });
  });

  // 保存按钮
  els.btnSave.addEventListener('click', async () => {
    const tab = getActiveTab();
    if (!tab) return;
    const ok = await saveTab(tab, false);
    if (ok) showToast('已保存');
  });

  // 搜索
  els.btnSearch.addEventListener('click', () => {
    if (state.search.open) closeSearchBar();
    else openSearchBar();
  });
  els.searchInput.addEventListener('input', () => applySearchHighlights(els.searchInput.value, true));
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      focusSearchHit(state.search.index + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      closeSearchBar();
    }
  });
  els.btnSearchPrev.addEventListener('click', () => focusSearchHit(state.search.index - 1));
  els.btnSearchNext.addEventListener('click', () => focusSearchHit(state.search.index + 1));
  els.btnSearchClose.addEventListener('click', closeSearchBar);

  // 导出菜单
  els.btnExport.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasHidden = els.exportMenu.classList.contains('hidden');
    closePopovers();
    if (wasHidden) els.exportMenu.classList.remove('hidden');
  });

  // 导出前确保轻编辑内容已同步
  els.exportMenu.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-export]');
    if (!btn) return;
    closePopovers();
    const tab = getActiveTab();
    if (!tab) {
      showToast('请先打开一篇文档');
      return;
    }

    if (state.mode === 'wysiwyg') {
      flushWysiwygToTab();
    }
    // 确保阅读视图已经渲染最新内容
    if (state.mode === 'edit') {
      await renderActiveDocument(false);
    }

    const type = btn.dataset.export;
    try {
      if (type === 'pdf') {
        showToast('正在准备导出 PDF…', 1800);
        const res = await exportToPdf(tab.name);
        if (res && res.savedPath) showToast('PDF 已导出：' + res.savedPath, 3500);
        else if (res && res.dispatched) showToast('已打开系统打印，可选择“另存为 PDF”', 2600);
      } else if (type === 'html') {
        showToast('正在打包单文件 HTML…', 1800);
        const res = await exportToHtml(els.article, tab.name, document.documentElement.getAttribute('data-theme'));
        if (res && res.savedPath) showToast('HTML 已导出：' + res.savedPath, 3500);
      } else if (type === 'png') {
        showToast('正在生成高清长图，请稍候…', 3000);
        const res = await exportToLongImage(els.article, tab.name);
        if (res && res.savedPath) showToast('长图已导出：' + res.savedPath, 3500);
      } else if (type === 'share') {
        await invoke('shareDocument', {
          name: tab.name || 'document.md',
          content: tab.content || '',
          path: tab.path || '',
        });
      }
    } catch (err) {
      showToast('导出失败：' + (err.message || err), 4000);
    }
  });

  // 设置弹层
  els.btnSettings.addEventListener('click', async (e) => {
    e.stopPropagation();
    const wasHidden = els.settingsPanel.classList.contains('hidden');
    closePopovers();
    if (wasHidden) {
      els.settingsPanel.classList.remove('hidden');
      if (platform === 'windows') {
        invoke('getFileAssociation', {}).then(renderAssocStatus).catch(() => {});
      } else if (platform === 'android') {
        invoke('getStoragePermission', {}).then(renderAndroidStorageStatus).catch(() => {});
      }
    }
  });
  els.settingsPanel.addEventListener('click', (e) => e.stopPropagation());

  document.addEventListener('click', closePopovers);

  // 主题与排版调整
  document.querySelectorAll('.theme-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.config.theme = btn.dataset.themeChoice;
      applyAppearance(true);
      scheduleSaveConfig();
    });
  });

  els.rangeFontSize.addEventListener('input', () => {
    state.config.fontSize = Number(els.rangeFontSize.value);
    scheduleTypographyFrame();
  });
  els.rangeFontSize.addEventListener('change', () => scheduleSaveConfig());

  els.rangeLineHeight.addEventListener('input', () => {
    state.config.lineHeight = Number(els.rangeLineHeight.value);
    scheduleTypographyFrame();
  });
  els.rangeLineHeight.addEventListener('change', () => scheduleSaveConfig());

  els.rangePageWidth.addEventListener('input', () => {
    state.config.pageWidth = Number(els.rangePageWidth.value);
    scheduleTypographyFrame();
  });
  els.rangePageWidth.addEventListener('change', () => scheduleSaveConfig());

  // 拦截 Ctrl + 鼠标滚轮：替代 WebView2 笨重的整页缩放，极速无延迟调节正文字号
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    wheelDeltaAcc += e.deltaY < 0 ? 1 : -1;
    if (wheelRafId !== null) return;
    wheelRafId = requestAnimationFrame(() => {
      const step = wheelDeltaAcc;
      wheelDeltaAcc = 0;
      wheelRafId = null;
      if (step === 0) return;
      const next = Math.max(12, Math.min(32, state.config.fontSize + step));
      if (next !== state.config.fontSize) {
        state.config.fontSize = next;
        applyTypographyFast();
        scheduleSaveConfig();
        showToast(`字号：${next}px`, 900);
      }
    });
  }, { passive: false });

  els.chkAutosave.addEventListener('change', () => {
    state.config.autoSave = els.chkAutosave.checked;
    scheduleSaveConfig();
  });

  // Windows 文件关联按钮
  els.btnAssocRegister.addEventListener('click', async () => {
    try {
      const res = await invoke('setFileAssociation', { enable: true });
      renderAssocStatus(res);
      showToast(res?.message || '已关联 .md 文件');
    } catch (err) {
      showToast('关联失败：' + (err.message || err), 3500);
    }
  });

  els.btnAssocUnregister.addEventListener('click', async () => {
    try {
      const res = await invoke('setFileAssociation', { enable: false });
      renderAssocStatus(res);
      showToast(res?.message || '已取消关联');
    } catch (err) {
      showToast('取消关联失败：' + (err.message || err), 3500);
    }
  });

  els.btnOpenDefaultApps.addEventListener('click', () => {
    invoke('openDefaultAppsSettings', {}).catch(() => {});
  });

  if (els.btnAndroidStorageGrant) {
    els.btnAndroidStorageGrant.addEventListener('click', () => {
      invoke('requestStoragePermission', {}).catch((err) => {
        showToast('打开权限设置失败：' + (err.message || err), 3000);
      });
    });
  }

  if (els.btnAndroidCheckUpdate) {
    els.btnAndroidCheckUpdate.addEventListener('click', () => {
      checkForAndroidUpdate(false);
    });
  }
  if (els.btnAndroidInstallUpdate) {
    els.btnAndroidInstallUpdate.addEventListener('click', () => {
      startAndroidUpdateDownload();
    });
  }
  if (els.btnUpdateNow) {
    els.btnUpdateNow.addEventListener('click', () => {
      startAndroidUpdateDownload();
    });
  }
  if (els.btnUpdateLater) {
    els.btnUpdateLater.addEventListener('click', () => {
      appUpdateState.dismissed = true;
      els.updateBanner.classList.add('hidden');
    });
  }

  // 外部修改提醒按钮
  els.btnReloadExternal.addEventListener('click', async () => {
    const tab = getActiveTab();
    if (!tab || !tab.path) return;
    try {
      const scrollTop = els.readerPane.scrollTop;
      const data = await invoke('readFile', { path: tab.path });
      tab.content = data.content || '';
      tab.savedContent = tab.content;
      tab.dirty = false;
      tab.size = data.size || 0;
      tab.mtimeMs = data.mtimeMs || 0;
      tab.externalChanged = false;
      els.editorTextarea.value = tab.content;
      els.extChangeBar.classList.add('hidden');
      renderTabs();
      updateStatusBar();
      await renderActiveDocument(false);
      els.readerPane.scrollTop = scrollTop;
      showToast('已重新加载最新内容');
    } catch (err) {
      showToast('重新加载失败：' + (err.message || err));
    }
  });

  els.btnDismissExternal.addEventListener('click', () => {
    const tab = getActiveTab();
    if (tab) tab.externalChanged = false;
    els.extChangeBar.classList.add('hidden');
  });

  // 编辑器输入与 Tab 缩进
  els.editorTextarea.addEventListener('input', () => {
    onContentModified(els.editorTextarea.value, false);
  });

  els.editorTextarea.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      applyFormatAction('indent');
    }
  });

  els.formatToolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fmt]');
    if (!btn) return;
    applyFormatAction(btn.dataset.fmt);
  });

  // 所见即所得轻编辑快捷格式栏（mousedown 阻止失焦以保留选区）
  els.wysiwygToolbar.addEventListener('mousedown', (e) => {
    if (e.target.closest('[data-wfmt]')) {
      e.preventDefault();
    }
  });

  els.wysiwygToolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wfmt]');
    if (!btn || state.mode !== 'wysiwyg') return;
    const cmd = btn.dataset.wfmt;
    els.article.focus();

    switch (cmd) {
      case 'undo': document.execCommand('undo'); break;
      case 'redo': document.execCommand('redo'); break;
      case 'p': document.execCommand('formatBlock', false, 'P'); break;
      case 'h1': document.execCommand('formatBlock', false, 'H1'); break;
      case 'h2': document.execCommand('formatBlock', false, 'H2'); break;
      case 'h3': document.execCommand('formatBlock', false, 'H3'); break;
      case 'bold': document.execCommand('bold'); break;
      case 'italic': document.execCommand('italic'); break;
      case 'strike': document.execCommand('strikeThrough'); break;
      case 'quote': document.execCommand('formatBlock', false, 'BLOCKQUOTE'); break;
      case 'ul': document.execCommand('insertUnorderedList'); break;
      case 'ol': document.execCommand('insertOrderedList'); break;
      case 'hr': document.execCommand('insertHorizontalRule'); break;
      case 'inlineCode': {
        const sel = window.getSelection();
        const text = sel && sel.toString() ? sel.toString() : 'code';
        const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        document.execCommand('insertHTML', false, `<code>${safe}</code>`);
        break;
      }
      case 'task': {
        document.execCommand(
          'insertHTML',
          false,
          '<ul><li><input type="checkbox" class="task-checkbox" /> 待办事项</li></ul>'
        );
        break;
      }
    }
    scheduleWysiwygSync();
  });

  function scheduleWysiwygSync() {
    clearTimeout(wysiwygSyncTimer);
    wysiwygSyncTimer = setTimeout(() => {
      flushWysiwygToTab();
    }, 350);
  }

  // 轻编辑模式实时输入监听（不重绘 DOM，零闪烁、零光标跳动）
  els.article.addEventListener('input', () => {
    if (state.mode !== 'wysiwyg') return;
    scheduleWysiwygSync();
  });

  // 轻编辑粘贴默认转为纯文本，防止外部网页富文本污染 Markdown 结构
  els.article.addEventListener('paste', (e) => {
    if (state.mode !== 'wysiwyg') return;
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (text) {
      document.execCommand('insertText', false, text);
      scheduleWysiwygSync();
    }
  });

  // 阅读模式下双击文字直接进入“轻编辑”并将光标落到点击位置
  els.article.addEventListener('dblclick', (e) => {
    if (state.mode !== 'read') return;
    if (e.target.closest('img, a, input, button, .math-placeholder, .mermaid-wrap')) return;
    const x = e.clientX;
    const y = e.clientY;
    setMode('wysiwyg');
    els.article.focus();
    try {
      if (document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(x, y);
        if (range) {
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    } catch (_) {}
    showToast('已进入轻编辑模式，可直接增删修改', 1800);
  });

  // 阅读区事件委托（复制代码 / 任务复选框交互 / 链接拦截 / 图片灯箱）
  els.article.addEventListener('click', async (e) => {
    // 1. 复制代码按钮
    const copyBtn = e.target.closest('.code-copy-btn');
    if (copyBtn) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      try {
        await navigator.clipboard.writeText(code);
      } catch (_) {
        const tmp = document.createElement('textarea');
        tmp.value = code;
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        tmp.remove();
      }
      copyBtn.textContent = '已复制';
      setTimeout(() => { copyBtn.textContent = '复制'; }, 1400);
      return;
    }

    // 2. 任务列表复选框直接勾选回写
    const checkbox = e.target.closest('input.task-checkbox');
    if (checkbox) {
      const tab = getActiveTab();
      if (!tab) return;
      if (state.mode === 'wysiwyg') {
        scheduleWysiwygSync();
        return;
      }
      const idx = Number(checkbox.getAttribute('data-task-index'));
      const updated = toggleTaskInMarkdown(tab.content, idx, checkbox.checked);
      if (updated !== tab.content) {
        els.editorTextarea.value = updated;
        onContentModified(updated, false);
        showToast(checkbox.checked ? '已勾选任务项' : '已取消勾选', 1200);
      }
      return;
    }

    // 3. 链接点击处理（轻编辑模式下默认落光标修改文字，按住 Ctrl 点击才跳转）
    const link = e.target.closest('a[data-md-link]');
    if (link) {
      if (state.mode === 'wysiwyg' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const href = link.getAttribute('href') || '';
      if (href.startsWith('#')) {
        const target = document.getElementById(href.slice(1));
        if (target) target.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      if (/^(https?:|mailto:)/i.test(href)) {
        invoke('openExternalUrl', { url: href }).catch(() => {});
        return;
      }
      // 本地相对 .md 链接直接在新标签打开
      if (/\.(md|markdown)(#.*)?$/i.test(href)) {
        const tab = getActiveTab();
        const cleanHref = href.split('#')[0];
        const abs = resolvePath(tab?.dir || '', cleanHref);
        if (abs) openFileByPath(abs);
      }
      return;
    }

    // 4. 图片或 Mermaid 流程图点击放大灯箱（支持双指缩放与拖动；轻编辑模式下不弹灯箱方便选中）
    const img = e.target.closest('img');
    if (img && img.src && state.mode !== 'wysiwyg') {
      openLightbox(img.src);
      return;
    }

    const mermaidSvg = e.target.closest('.mermaid-block svg');
    if (mermaidSvg && state.mode !== 'wysiwyg') {
      try {
        const xml = new XMLSerializer().serializeToString(mermaidSvg);
        const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
        openLightbox(svgUrl);
      } catch (_) {}
    }
  });

  // 图片加载失败友好提示（捕获阶段，因 img error 不冒泡）
  els.article.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.errHandled === '1') return;
    img.dataset.errHandled = '1';
    const rawSrc = img.getAttribute('data-raw-src') || img.getAttribute('src') || '';
    const isRemote = /^https?:\/\//i.test(rawSrc);
    const card = document.createElement('div');
    card.className = 'img-error-card';
    const title = document.createElement('div');
    title.textContent = isRemote ? '网络图片加载失败' : '本地图片未能加载';
    const pathEl = document.createElement('div');
    pathEl.className = 'img-error-path';
    pathEl.textContent = rawSrc;
    card.append(title, pathEl);
    if (!isRemote && platform === 'android') {
      const hint = document.createElement('div');
      hint.className = 'img-error-hint';
      hint.textContent = '提示：请在右上角“设置”开启“全部文件权限”，或通过“打开文件夹”打开文档所在目录。';
      card.appendChild(hint);
    }
    img.replaceWith(card);
  }, true);

  // === 灯箱：双指焦点捏合缩放（1x–6x）+ 单指拖动平移 + 双击缩放复位 ===
  const lb = {
    scale: 1,
    x: 0,
    y: 0,
    mode: null, // 'drag' | 'pinch'
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    startDist: 0,
    startScale: 1,
    focalOffsetX: 0,
    focalOffsetY: 0,
    rafId: null,
    lastTapAt: 0,
  };

  function renderLightboxTransformNow() {
    lb.rafId = null;
    if (lb.scale <= 1.01) {
      lb.scale = 1;
      lb.x = 0;
      lb.y = 0;
    }
    els.lightboxImg.style.transform = `translate3d(${lb.x.toFixed(1)}px, ${lb.y.toFixed(1)}px, 0) scale(${lb.scale.toFixed(4)})`;
    if (els.lightboxZoomLabel) {
      els.lightboxZoomLabel.textContent = Math.round(lb.scale * 100) + '%';
    }
  }

  function renderLightboxTransform() {
    if (lb.rafId !== null) return;
    lb.rafId = requestAnimationFrame(renderLightboxTransformNow);
  }

  function resetLightboxTransform() {
    if (lb.rafId !== null) {
      cancelAnimationFrame(lb.rafId);
      lb.rafId = null;
    }
    lb.scale = 1;
    lb.x = 0;
    lb.y = 0;
    renderLightboxTransformNow();
  }

  function openLightbox(src) {
    els.lightboxImg.src = src;
    resetLightboxTransform();
    els.lightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    els.lightbox.classList.add('hidden');
    resetLightboxTransform();
  }

  function touchDistance(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  if (els.btnLightboxClose) els.btnLightboxClose.addEventListener('click', (e) => { e.stopPropagation(); closeLightbox(); });
  if (els.btnLightboxReset) els.btnLightboxReset.addEventListener('click', (e) => { e.stopPropagation(); resetLightboxTransform(); });

  // 桌面端滚轮缩放灯箱
  els.lightboxStage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    lb.scale = Math.max(1, Math.min(6, lb.scale * factor));
    renderLightboxTransform();
  }, { passive: false });

  els.lightboxStage.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    if (lb.scale > 1.1) {
      resetLightboxTransform();
    } else {
      lb.scale = 2.5;
      lb.x = 0;
      lb.y = 0;
      renderLightboxTransformNow();
    }
  });

  els.lightboxStage.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      lb.mode = 'pinch';
      lb.startDist = Math.max(10, touchDistance(e.touches[0], e.touches[1]));
      lb.startScale = lb.scale;
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const rect = els.lightboxStage.getBoundingClientRect();
      const stageCenterX = rect.left + rect.width / 2;
      const stageCenterY = rect.top + rect.height / 2;
      lb.startX = midX;
      lb.startY = midY;
      lb.originX = lb.x;
      lb.originY = lb.y;
      // 双指焦点相对图片中心的未缩放坐标，保证放大时焦点稳稳停在双指之间
      lb.focalOffsetX = (midX - stageCenterX - lb.x) / lb.scale;
      lb.focalOffsetY = (midY - stageCenterY - lb.y) / lb.scale;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lb.lastTapAt < 280) {
        e.preventDefault();
        lb.lastTapAt = 0;
        if (lb.scale > 1.1) resetLightboxTransform();
        else { lb.scale = 2.5; lb.x = 0; lb.y = 0; renderLightboxTransformNow(); }
        return;
      }
      lb.lastTapAt = now;
      if (lb.scale > 1.02) {
        lb.mode = 'drag';
        lb.startX = e.touches[0].clientX;
        lb.startY = e.touches[0].clientY;
        lb.originX = lb.x;
        lb.originY = lb.y;
      } else {
        lb.mode = null;
      }
    }
  }, { passive: false });

  els.lightboxStage.addEventListener('touchmove', (e) => {
    if (lb.mode === 'pinch' && e.touches.length === 2) {
      e.preventDefault();
      const dist = touchDistance(e.touches[0], e.touches[1]);
      const boosted = Math.pow(dist / lb.startDist, 1.35);
      const nextScale = Math.max(1, Math.min(6, lb.startScale * boosted));
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const rect = els.lightboxStage.getBoundingClientRect();
      const stageCenterX = rect.left + rect.width / 2;
      const stageCenterY = rect.top + rect.height / 2;
      lb.scale = nextScale;
      lb.x = midX - stageCenterX - lb.focalOffsetX * nextScale;
      lb.y = midY - stageCenterY - lb.focalOffsetY * nextScale;
      renderLightboxTransform();
    } else if (lb.mode === 'drag' && e.touches.length === 1 && lb.scale > 1.02) {
      e.preventDefault();
      lb.x = lb.originX + (e.touches[0].clientX - lb.startX);
      lb.y = lb.originY + (e.touches[0].clientY - lb.startY);
      renderLightboxTransform();
    }
  }, { passive: false });

  els.lightboxStage.addEventListener('touchend', (e) => {
    if (e.touches.length === 0) {
      lb.mode = null;
    } else if (e.touches.length === 1 && lb.scale > 1.02) {
      lb.mode = 'drag';
      lb.startX = e.touches[0].clientX;
      lb.startY = e.touches[0].clientY;
      lb.originX = lb.x;
      lb.originY = lb.y;
    }
  });

  // 桌面端鼠标点击空白背景关闭（未放大时）
  els.lightboxStage.addEventListener('click', (e) => {
    if (e.target === els.lightboxStage && lb.scale <= 1.02) {
      closeLightbox();
    }
  });

  // === 正文阅读区：双指捏合 GPU 60/120fps 跟手缩放 + 松手清晰重排 ===
  let pinchState = null;

  function applyPinchPreviewFrame() {
    if (!pinchState) return;
    pinchState.rafId = null;
    const visualScale = pinchState.currentFontSize / pinchState.startFontSize;
    els.article.style.transform = `scale(${visualScale.toFixed(4)})`;
    const rounded = Math.round(pinchState.currentFontSize);
    if (rounded !== pinchState.lastShownSize) {
      pinchState.lastShownSize = rounded;
      els.toast.textContent = `字号：${rounded}px`;
      els.toast.classList.remove('hidden');
      clearTimeout(toastTimer);
    }
  }

  function finishReaderPinch() {
    if (!pinchState) return;
    if (pinchState.rafId !== null) {
      cancelAnimationFrame(pinchState.rafId);
    }
    const startSize = pinchState.startFontSize;
    const finalSize = Math.round(Math.max(12, Math.min(36, pinchState.currentFontSize)));
    const prevScrollHeight = Math.max(1, els.readerPane.scrollHeight);
    const prevAnchorOffset = els.readerPane.scrollTop + pinchState.viewportAnchorY;
    const anchorRatio = prevAnchorOffset / prevScrollHeight;

    els.article.style.transform = '';
    els.article.style.transformOrigin = '';
    els.article.style.willChange = '';
    pinchState = null;

    if (finalSize !== startSize) {
      state.config.fontSize = finalSize;
      applyTypographyFast();
      // 按原阅读位置比例校准滚动条，避免字号重排后跳段
      requestAnimationFrame(() => {
        const nextHeight = els.readerPane.scrollHeight;
        els.readerPane.scrollTop = Math.max(0, Math.round(nextHeight * anchorRatio - prevAnchorOffset + els.readerPane.scrollTop));
      });
      scheduleSaveConfig();
      showToast(`字号：${finalSize}px`, 900);
    } else {
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 300);
    }
  }

  els.readerPane.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const paneRect = els.readerPane.getBoundingClientRect();
      const articleRect = els.article.getBoundingClientRect();
      const originY = Math.max(0, midY - articleRect.top);
      const startSize = state.config.fontSize || 16;

      els.article.style.transformOrigin = `50% ${originY.toFixed(1)}px`;
      els.article.style.willChange = 'transform';

      pinchState = {
        startDist: Math.max(16, touchDistance(e.touches[0], e.touches[1])),
        startFontSize: startSize,
        currentFontSize: startSize,
        lastShownSize: startSize,
        viewportAnchorY: Math.max(0, midY - paneRect.top),
        rafId: null,
      };
    } else if (pinchState) {
      finishReaderPinch();
    }
  }, { passive: false });

  els.readerPane.addEventListener('touchmove', (e) => {
    if (!pinchState || e.touches.length !== 2) return;
    e.preventDefault();
    const dist = touchDistance(e.touches[0], e.touches[1]);
    // 1.55 指数增益：手机小屏轻轻撑开/收拢即可迅速且平滑地调节字号
    const boostedRatio = Math.pow(dist / pinchState.startDist, 1.55);
    pinchState.currentFontSize = Math.max(12, Math.min(36, pinchState.startFontSize * boostedRatio));
    if (pinchState.rafId === null) {
      pinchState.rafId = requestAnimationFrame(applyPinchPreviewFrame);
    }
  }, { passive: false });

  els.readerPane.addEventListener('touchend', (e) => {
    if (pinchState && e.touches.length < 2) {
      finishReaderPinch();
    }
  });

  els.readerPane.addEventListener('touchcancel', () => {
    if (pinchState) finishReaderPinch();
  });

  // 滚动位置记忆 + TOC 跟随高亮
  els.readerPane.addEventListener('scroll', () => {
    updateActiveTocOnScroll();
    const tab = getActiveTab();
    if (!tab || !tab.path) return;
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => {
      state.config.scrollPositions[tab.path] = Math.round(els.readerPane.scrollTop);
      // 控制记录表大小，避免配置膨胀
      const keys = Object.keys(state.config.scrollPositions);
      if (keys.length > 200) {
        delete state.config.scrollPositions[keys[0]];
      }
      scheduleSaveConfig();
    }, 350);
  }, { passive: true });

  // 状态栏路径点击定位文件
  els.statusPath.addEventListener('click', () => {
    const tab = getActiveTab();
    if (!tab || !tab.path) return;
    if (platform === 'android') {
      showToast(tab.path, 2800);
      return;
    }
    invoke('revealInExplorer', { path: tab.path }).catch(() => {});
  });

  // 全局快捷键
  document.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault();
      const tab = getActiveTab();
      if (tab) saveTab(tab, e.shiftKey).then((ok) => ok && showToast('已保存'));
    } else if (ctrl && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      handleOpenFile();
    } else if (ctrl && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      createNewDocument();
    } else if (ctrl && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openSearchBar();
    } else if (ctrl && e.key.toLowerCase() === 'w') {
      const tab = getActiveTab();
      if (tab) {
        e.preventDefault();
        closeTab(tab.id);
      }
    } else if (ctrl && e.key.toLowerCase() === 'b' && document.activeElement !== els.editorTextarea && state.mode !== 'wysiwyg') {
      e.preventDefault();
      setSidebarOpen(!state.sidebarOpen);
    } else if (ctrl && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      const next = Math.min(32, state.config.fontSize + 1);
      if (next !== state.config.fontSize) {
        state.config.fontSize = next;
        applyTypographyFast();
        scheduleSaveConfig();
        showToast(`字号：${next}px`, 900);
      }
    } else if (ctrl && e.key === '-') {
      e.preventDefault();
      const next = Math.max(12, state.config.fontSize - 1);
      if (next !== state.config.fontSize) {
        state.config.fontSize = next;
        applyTypographyFast();
        scheduleSaveConfig();
        showToast(`字号：${next}px`, 900);
      }
    } else if (ctrl && e.key === '0') {
      e.preventDefault();
      state.config.fontSize = 16;
      applyTypographyFast();
      scheduleSaveConfig();
      showToast('字号已重置为 16px', 900);
    } else if (e.key === 'Escape') {
      if (!els.lightbox.classList.contains('hidden')) els.lightbox.classList.add('hidden');
      else if (state.search.open) closeSearchBar();
      else closePopovers();
    }
  });

  // 系统暗色主题跟随监听
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (state.config.theme === 'system') applyAppearance(true);
    });
  }

  // 窗口大小变化自动适配
  window.addEventListener('resize', () => {
    if (window.innerWidth <= 640 && state.mode === 'split') {
      setMode('edit');
    }
    updateSidebarUi();
  });

  // 监听原生推送事件
  onNativeEvent('open-files', async (data) => {
    const paths = (data && data.paths) || [];
    for (const p of paths) {
      await openFileByPath(p);
    }
    if (data && data.dir && paths.length === 0) {
      await loadSiblingFiles(data.dir);
      switchSideTab('folder');
      setSidebarOpen(true);
    }
  });

  onNativeEvent('file-changed', (data) => {
    if (!data || !data.path) return;
    const target = state.tabs.find((t) => t.path && t.path.toLowerCase() === data.path.toLowerCase());
    if (!target) return;
    target.externalChanged = true;
    if (getActiveTab()?.id === target.id) {
      els.extChangeBar.classList.remove('hidden');
    }
  });

  onNativeEvent('storage-permission-changed', async (data) => {
    renderAndroidStorageStatus(data);
    if (data && data.granted) {
      // 授予全部文件权限后，尝试把当前打开的 content:// 标签升级为真实路径并重新渲染图片
      for (const tab of state.tabs) {
        if (tab.path && /^content:\/\//i.test(tab.path)) {
          try {
            const refreshed = await invoke('readFile', { path: tab.path });
            if (refreshed && refreshed.path) {
              tab.path = refreshed.path;
              tab.dir = refreshed.dir || (/^content:\/\//i.test(refreshed.path) ? '' : getDirName(refreshed.path));
            }
          } catch (_) {}
        }
      }
      const active = getActiveTab();
      if (active) {
        if (active.dir) loadSiblingFiles(active.dir);
        renderTabs();
        updateStatusBar();
        renderActiveDocument(false);
      }
    }
  });

  onNativeEvent('app-update-progress', (data) => {
    if (!data) return;
    if (data.stage === 'downloading') {
      const pct = Number(data.percent);
      const sizeStr = data.totalBytes > 0
        ? `${formatBytes(data.downloadedBytes)} / ${formatBytes(data.totalBytes)}`
        : formatBytes(data.downloadedBytes || 0);
      const label = pct >= 0
        ? `正在下载更新 ${pct}%（${sizeStr}）`
        : `正在下载更新（${sizeStr}）`;
      updateDownloadProgressUi(pct >= 0 ? pct : 30, label);
    } else if (data.stage === 'installing') {
      updateDownloadProgressUi(100, '下载完成，正在调起系统安装…');
      els.btnUpdateNow.disabled = false;
      els.btnUpdateNow.textContent = '重新安装';
    } else if (data.stage === 'needPermission') {
      updateDownloadProgressUi(100, '请先开启“允许安装未知应用”权限，返回后自动安装');
      els.btnUpdateNow.disabled = false;
      els.btnUpdateNow.textContent = '继续安装';
    } else if (data.stage === 'error') {
      els.btnUpdateNow.disabled = false;
      els.btnUpdateNow.textContent = '重试更新';
      renderAndroidUpdateUi('更新下载失败：' + (data.message || '请检查网络'));
    }
  });

  // Android 软键盘高度同步（避免遮挡编辑器与快捷格式栏）
  if (window.visualViewport) {
    const syncViewportHeight = () => {
      const h = Math.round(window.visualViewport.height);
      if (h > 120) {
        document.documentElement.style.setProperty('--app-height', h + 'px');
      }
    };
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    window.visualViewport.addEventListener('scroll', syncViewportHeight);
    syncViewportHeight();
  }

  // 支持将 .md 文件或文件夹直接拖入窗口打开
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) return;

    if (platform === 'windows' && window.chrome?.webview?.postMessageWithAdditionalObjects) {
      try {
        window.chrome.webview.postMessageWithAdditionalObjects(
          JSON.stringify({ id: 'drop_' + Date.now(), action: 'dropFiles', payload: {} }),
          Array.from(files)
        );
      } catch (err) {
        console.error('Drop files failed:', err);
      }
    }
  });
}

// === Android 原生系统安全区与返回键回调 ===
window.__dxlread_setInsets = function (top, bottom, left, right) {
  const root = document.documentElement.style;
  root.setProperty('--android-inset-top', Math.max(0, Number(top) || 0) + 'px');
  root.setProperty('--android-inset-bottom', Math.max(0, Number(bottom) || 0) + 'px');
  root.setProperty('--android-inset-left', Math.max(0, Number(left) || 0) + 'px');
  root.setProperty('--android-inset-right', Math.max(0, Number(right) || 0) + 'px');
};

window.__dxlread_handleBack = function () {
  if (!els.lightbox.classList.contains('hidden')) {
    els.lightbox.classList.add('hidden');
    return true;
  }
  if (!els.exportMenu.classList.contains('hidden') || !els.settingsPanel.classList.contains('hidden')) {
    closePopovers();
    return true;
  }
  if (!els.mobileSheet.classList.contains('hidden')) {
    els.mobileSheet.classList.add('hidden');
    return true;
  }
  if (state.search.open) {
    closeSearchBar();
    return true;
  }
  if (window.innerWidth <= 1024 && state.sidebarOpen) {
    setSidebarOpen(false);
    return true;
  }
  return false;
};

// === 初始化 ===
async function bootstrap() {
  document.body.classList.add('platform-' + platform);
  if (platform === 'android') {
    if (els.menuShareMd) els.menuShareMd.classList.remove('hidden');
    if (els.labelFontSize) els.labelFontSize.textContent = '字号';
    if (els.welcomeTip) {
      els.welcomeTip.textContent = '可直接打开本地 Markdown 文件或文件夹，也可在文件管理器、微信或 QQ 中选择用 dxlread 打开 .md 文档。';
    }
    if (els.statusPath) els.statusPath.title = '点击查看完整路径';
  }

  bindEvents();
  updateSidebarUi();

  try {
    const initData = await invoke('init', {});
    if (initData && initData.config) {
      state.config = {
        ...state.config,
        ...initData.config,
        recentFiles: Array.isArray(initData.config.recentFiles) ? initData.config.recentFiles : [],
        scrollPositions: initData.config.scrollPositions || {},
      };
    }
    applyAppearance(false);
    renderRecentLists();
    renderAssocStatus(initData?.fileAssociation);
    if (platform === 'android') {
      renderAndroidStorageStatus(initData?.storagePermission);
      if (initData?.appVersion) {
        appUpdateState.currentVersionCode = Number(initData.appVersion.versionCode) || 1;
        appUpdateState.currentVersionName = initData.appVersion.versionName || '1.0.0';
      }
      renderAndroidUpdateUi();
      setTimeout(() => { checkForAndroidUpdate(true); }, 1500);
    }

    const startupFiles = (initData && initData.startupFiles) || [];
    if (startupFiles.length > 0) {
      for (const p of startupFiles) {
        await openFileByPath(p);
      }
    }
  } catch (err) {
    console.error('Init failed:', err);
    applyAppearance(false);
  }
}

bootstrap();

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DxlRead
{
    public class MainForm : Form
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly UTF8Encoding Utf8Strict = new UTF8Encoding(false, true);
        private static readonly DateTime UnixEpoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        private WebView2 webView;
        private readonly string[] startupArgs;
        private bool webReady = false;
        private bool hasUnsavedChanges = false;
        private readonly List<string> pendingExternalPaths = new List<string>();

        // 文件变更监听（按目录聚合，低内存占用）
        private readonly object watchLock = new object();
        private readonly HashSet<string> watchedFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, FileSystemWatcher> dirWatchers = new Dictionary<string, FileSystemWatcher>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, DateTime> selfWriteTimes = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, DateTime> lastNotifyTimes = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

        public MainForm(string[] args)
        {
            this.startupArgs = args != null ? args : new string[0];

            this.Text = "dxlread";
            this.Width = 1180;
            this.Height = 760;
            this.MinimumSize = new Size(360, 480);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(246, 247, 249);
            try
            {
                this.Icon = AppIcon.CreateWindowIcon();
            }
            catch
            {
            }

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.AllowExternalDrop = true;
            this.Controls.Add(webView);

            this.Load += MainForm_Load;
            this.FormClosing += MainForm_FormClosing;
        }

        private async void MainForm_Load(object sender, EventArgs e)
        {
            try
            {
                string userDataDir = Path.Combine(ConfigStore.GetPortableDataDir(), "webview2");
                Directory.CreateDirectory(userDataDir);

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await webView.EnsureCoreWebView2Async(env);

                CoreWebView2 core = webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.Settings.AreDevToolsEnabled = true;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.IsPinchZoomEnabled = false;

                // 映射本地前端目录到虚拟域名
                string appDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
                if (!Directory.Exists(appDir))
                {
                    MessageBox.Show(
                        "未找到前端资源目录：\n" + appDir,
                        "dxlread 启动失败",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    this.Close();
                    return;
                }

                core.SetVirtualHostNameToFolderMapping(
                    "app.dxlread.local",
                    appDir,
                    CoreWebView2HostResourceAccessKind.Allow);

                // 拦截本地图片安全映射请求
                core.AddWebResourceRequestedFilter(
                    "https://localfile.dxlread.local/*",
                    CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += Core_WebResourceRequested;

                core.NavigationStarting += Core_NavigationStarting;
                core.NewWindowRequested += Core_NewWindowRequested;
                core.WebMessageReceived += Core_WebMessageReceived;

                core.Navigate("https://app.dxlread.local/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "初始化 WebView2 内核失败：\n" + ex.Message + "\n\n请确认系统已安装 Microsoft Edge WebView2 Runtime。",
                    "dxlread",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                this.Close();
            }
        }

        private void MainForm_FormClosing(object sender, FormClosingEventArgs e)
        {
            if (hasUnsavedChanges)
            {
                DialogResult res = MessageBox.Show(
                    "当前仍有未保存的文档修改，确认直接退出吗？",
                    "dxlread",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (res != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }
            }

            DisposeAllWatchers();
        }

        // === 单实例接收外部双击/拖拽路径 ===
        public void ReceiveExternalPaths(string[] paths)
        {
            if (this.InvokeRequired)
            {
                this.BeginInvoke(new Action<string[]>(ReceiveExternalPaths), new object[] { paths });
                return;
            }

            if (this.WindowState == FormWindowState.Minimized)
            {
                this.WindowState = FormWindowState.Normal;
            }
            this.Activate();
            this.TopMost = true;
            this.TopMost = false;

            if (paths == null || paths.Length == 0) return;

            if (!webReady)
            {
                pendingExternalPaths.AddRange(paths);
                return;
            }

            DispatchOpenPaths(paths);
        }

        private void DispatchOpenPaths(IEnumerable<string> rawPaths)
        {
            List<string> files = new List<string>();
            string firstDir = null;

            foreach (string raw in rawPaths)
            {
                if (string.IsNullOrWhiteSpace(raw)) continue;
                string full;
                try
                {
                    full = Path.GetFullPath(raw.Trim().Trim('"'));
                }
                catch
                {
                    continue;
                }

                if (Directory.Exists(full))
                {
                    if (firstDir == null) firstDir = full;
                }
                else if (File.Exists(full))
                {
                    files.Add(full);
                }
            }

            if (files.Count == 0 && string.IsNullOrEmpty(firstDir)) return;

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["paths"] = files;
            if (!string.IsNullOrEmpty(firstDir))
            {
                payload["dir"] = firstDir;
            }
            SendEvent("open-files", payload);
        }

        // === 本地图片安全拦截器 ===
        private void Core_WebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            try
            {
                Uri uri = new Uri(e.Request.Uri);
                if (!string.Equals(uri.Host, "localfile.dxlread.local", StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }

                string filePath = GetQueryParam(uri.Query, "path");
                if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
                {
                    e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                    return;
                }

                string mime = GetAllowedImageMime(Path.GetExtension(filePath));
                if (mime == null)
                {
                    e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
                    return;
                }

                // 读入 MemoryStream 立刻关闭原文件句柄，绝不锁定本地图片文件
                byte[] bytes = File.ReadAllBytes(filePath);
                MemoryStream ms = new MemoryStream(bytes);
                string headers = "Content-Type: " + mime + "\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-cache";
                e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(ms, 200, "OK", headers);
            }
            catch
            {
                e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(null, 500, "Internal Error", "");
            }
        }

        private void Core_NavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            string uri = e.Uri ?? "";
            if (uri.StartsWith("https://app.dxlread.local/", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            // 拖放文件/文件夹触发 file:/// 导航时拦截并转为阅读器打开
            if (uri.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
                try
                {
                    string localPath = new Uri(uri).LocalPath;
                    DispatchOpenPaths(new string[] { localPath });
                }
                catch
                {
                }
                return;
            }

            if (uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
                OpenUrlExternal(uri);
            }
        }

        private void Core_NewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            if (!string.IsNullOrEmpty(e.Uri) &&
                (e.Uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                 e.Uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
            {
                OpenUrlExternal(e.Uri);
            }
        }

        // === 前后端统一消息分发 ===
        private async void Core_WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string rawJson = null;
            try
            {
                rawJson = e.TryGetWebMessageAsString();
            }
            catch
            {
                rawJson = e.WebMessageAsJson;
            }

            if (string.IsNullOrEmpty(rawJson)) return;

            JavaScriptSerializer serializer = ConfigStore.CreateSerializer();
            Dictionary<string, object> req;
            try
            {
                req = serializer.Deserialize<Dictionary<string, object>>(rawJson);
            }
            catch
            {
                return;
            }

            if (req == null) return;
            string reqId = GetString(req, "id");
            string action = GetString(req, "action");
            Dictionary<string, object> payload = req.ContainsKey("payload")
                ? (req["payload"] as Dictionary<string, object>)
                : new Dictionary<string, object>();
            if (payload == null) payload = new Dictionary<string, object>();

            // 处理前端拖拽的 AdditionalObjects（多文件/文件夹拖放）
            if (action == "dropFiles")
            {
                try
                {
                    List<string> dropped = new List<string>();
                    if (e.AdditionalObjects != null)
                    {
                        foreach (object obj in e.AdditionalObjects)
                        {
                            CoreWebView2File f = obj as CoreWebView2File;
                            if (f != null && !string.IsNullOrEmpty(f.Path))
                            {
                                dropped.Add(f.Path);
                            }
                        }
                    }
                    if (dropped.Count > 0)
                    {
                        DispatchOpenPaths(dropped);
                    }
                    SendResponse(reqId, true, new Dictionary<string, object>(), null);
                }
                catch (Exception ex)
                {
                    SendResponse(reqId, false, null, ex.Message);
                }
                return;
            }

            try
            {
                object data = await HandleActionAsync(action, payload);
                SendResponse(reqId, true, data, null);
            }
            catch (Exception ex)
            {
                SendResponse(reqId, false, null, ex.Message);
            }
        }

        private async Task<object> HandleActionAsync(string action, Dictionary<string, object> payload)
        {
            switch (action)
            {
                case "init":
                {
                    webReady = true;
                    List<string> startupFiles = new List<string>();
                    foreach (string arg in startupArgs)
                    {
                        if (!string.IsNullOrWhiteSpace(arg))
                        {
                            try
                            {
                                string full = Path.GetFullPath(arg.Trim().Trim('"'));
                                if (File.Exists(full)) startupFiles.Add(full);
                            }
                            catch
                            {
                            }
                        }
                    }
                    if (pendingExternalPaths.Count > 0)
                    {
                        foreach (string p in pendingExternalPaths)
                        {
                            if (File.Exists(p)) startupFiles.Add(p);
                        }
                        pendingExternalPaths.Clear();
                    }

                    Dictionary<string, object> res = new Dictionary<string, object>();
                    res["platform"] = "windows";
                    res["startupFiles"] = startupFiles;
                    res["config"] = ConfigStore.Load();
                    res["fileAssociation"] = FileAssociation.GetStatus();
                    return res;
                }

                case "openFileDialog":
                {
                    using (OpenFileDialog dlg = new OpenFileDialog())
                    {
                        dlg.Title = "打开 Markdown 文档";
                        dlg.Filter = "Markdown 文档 (*.md;*.markdown;*.mkd)|*.md;*.markdown;*.mkd|文本文件 (*.txt)|*.txt|所有文件 (*.*)|*.*";
                        dlg.Multiselect = true;
                        if (dlg.ShowDialog(this) == DialogResult.OK)
                        {
                            return dlg.FileNames;
                        }
                        return new string[0];
                    }
                }

                case "openFolderDialog":
                {
                    using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                    {
                        dlg.Description = "选择包含 Markdown 文档的文件夹";
                        dlg.ShowNewFolderButton = false;
                        if (dlg.ShowDialog(this) == DialogResult.OK && Directory.Exists(dlg.SelectedPath))
                        {
                            Dictionary<string, object> res = new Dictionary<string, object>();
                            res["dir"] = dlg.SelectedPath;
                            res["files"] = ListMarkdownFilesInDir(dlg.SelectedPath);
                            return res;
                        }
                        return null;
                    }
                }

                case "readFile":
                {
                    string path = GetString(payload, "path");
                    if (string.IsNullOrEmpty(path) || !File.Exists(path))
                    {
                        throw new FileNotFoundException("文件不存在：" + path);
                    }
                    string full = Path.GetFullPath(path);
                    string content = ReadTextSmartEncoding(full);
                    FileInfo fi = new FileInfo(full);
                    bool isReadOnly = (fi.Attributes & FileAttributes.ReadOnly) == FileAttributes.ReadOnly;

                    WatchFile(full);

                    Dictionary<string, object> res = new Dictionary<string, object>();
                    res["path"] = full;
                    res["name"] = fi.Name;
                    res["dir"] = fi.DirectoryName ?? "";
                    res["content"] = content;
                    res["size"] = fi.Length;
                    res["mtimeMs"] = ToUnixMs(fi.LastWriteTimeUtc);
                    res["readonly"] = isReadOnly;
                    return res;
                }

                case "writeFile":
                {
                    string path = GetString(payload, "path");
                    string content = GetString(payload, "content");
                    if (string.IsNullOrEmpty(path)) throw new ArgumentException("缺少文件路径");
                    string full = Path.GetFullPath(path);

                    MarkSelfWrite(full);
                    File.WriteAllText(full, content ?? "", Utf8NoBom);
                    FileInfo fi = new FileInfo(full);

                    Dictionary<string, object> res = new Dictionary<string, object>();
                    res["path"] = full;
                    res["size"] = fi.Length;
                    res["mtimeMs"] = ToUnixMs(fi.LastWriteTimeUtc);
                    return res;
                }

                case "saveFileAsDialog":
                {
                    string defaultName = GetString(payload, "defaultName");
                    string content = GetString(payload, "content");
                    using (SaveFileDialog dlg = new SaveFileDialog())
                    {
                        dlg.Title = "另存为 Markdown 文档";
                        dlg.Filter = "Markdown 文档 (*.md)|*.md|所有文件 (*.*)|*.*";
                        dlg.FileName = string.IsNullOrEmpty(defaultName) ? "document.md" : defaultName;
                        if (dlg.ShowDialog(this) != DialogResult.OK)
                        {
                            Dictionary<string, object> cancelled = new Dictionary<string, object>();
                            cancelled["cancelled"] = true;
                            return cancelled;
                        }
                        string full = Path.GetFullPath(dlg.FileName);
                        MarkSelfWrite(full);
                        File.WriteAllText(full, content ?? "", Utf8NoBom);
                        WatchFile(full);
                        FileInfo fi = new FileInfo(full);

                        Dictionary<string, object> res = new Dictionary<string, object>();
                        res["path"] = full;
                        res["name"] = fi.Name;
                        res["dir"] = fi.DirectoryName ?? "";
                        res["size"] = fi.Length;
                        res["mtimeMs"] = ToUnixMs(fi.LastWriteTimeUtc);
                        return res;
                    }
                }

                case "listSiblingFiles":
                {
                    string dir = GetString(payload, "dir");
                    if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir))
                    {
                        return new List<Dictionary<string, object>>();
                    }
                    return ListMarkdownFilesInDir(dir);
                }

                case "saveConfig":
                {
                    if (payload.ContainsKey("config"))
                    {
                        ConfigStore.Save(payload["config"]);
                    }
                    return new Dictionary<string, object>();
                }

                case "exportPdf":
                {
                    string defaultName = GetString(payload, "defaultName");
                    using (SaveFileDialog dlg = new SaveFileDialog())
                    {
                        dlg.Title = "导出为 PDF";
                        dlg.Filter = "PDF 文档 (*.pdf)|*.pdf";
                        dlg.FileName = string.IsNullOrEmpty(defaultName) ? "document.pdf" : defaultName;
                        if (dlg.ShowDialog(this) != DialogResult.OK)
                        {
                            Dictionary<string, object> cancelled = new Dictionary<string, object>();
                            cancelled["cancelled"] = true;
                            return cancelled;
                        }

                        CoreWebView2PrintSettings settings = webView.CoreWebView2.Environment.CreatePrintSettings();
                        settings.ShouldPrintBackgrounds = true;
                        settings.ShouldPrintHeaderAndFooter = false;
                        settings.ScaleFactor = 1.0;

                        bool ok = await webView.CoreWebView2.PrintToPdfAsync(dlg.FileName, settings);
                        if (!ok)
                        {
                            throw new Exception("PDF 生成失败，请重试。");
                        }

                        Dictionary<string, object> res = new Dictionary<string, object>();
                        res["savedPath"] = dlg.FileName;
                        return res;
                    }
                }

                case "saveExportFile":
                {
                    string defaultName = GetString(payload, "defaultName");
                    string filterName = GetString(payload, "filterName");
                    string filterExt = GetString(payload, "filterExt");
                    string content = GetString(payload, "content");
                    bool isBase64 = payload.ContainsKey("isBase64") && Convert.ToBoolean(payload["isBase64"]);

                    using (SaveFileDialog dlg = new SaveFileDialog())
                    {
                        dlg.Title = "导出文件";
                        string extPattern = string.IsNullOrEmpty(filterExt) ? "*.*" : ("*" + filterExt);
                        dlg.Filter = (string.IsNullOrEmpty(filterName) ? "导出文件" : filterName) + " (" + extPattern + ")|" + extPattern;
                        dlg.FileName = string.IsNullOrEmpty(defaultName) ? "export" : defaultName;
                        if (dlg.ShowDialog(this) != DialogResult.OK)
                        {
                            Dictionary<string, object> cancelled = new Dictionary<string, object>();
                            cancelled["cancelled"] = true;
                            return cancelled;
                        }

                        if (isBase64)
                        {
                            byte[] bytes = Convert.FromBase64String(content ?? "");
                            File.WriteAllBytes(dlg.FileName, bytes);
                        }
                        else
                        {
                            File.WriteAllText(dlg.FileName, content ?? "", Utf8NoBom);
                        }

                        Dictionary<string, object> res = new Dictionary<string, object>();
                        res["savedPath"] = dlg.FileName;
                        return res;
                    }
                }

                case "getFileAssociation":
                    return FileAssociation.GetStatus();

                case "setFileAssociation":
                {
                    bool enable = payload.ContainsKey("enable") && Convert.ToBoolean(payload["enable"]);
                    return enable ? FileAssociation.Register() : FileAssociation.Unregister();
                }

                case "openDefaultAppsSettings":
                    FileAssociation.OpenDefaultAppsSettings();
                    return new Dictionary<string, object>();

                case "openExternalUrl":
                {
                    string url = GetString(payload, "url");
                    if (!string.IsNullOrEmpty(url)) OpenUrlExternal(url);
                    return new Dictionary<string, object>();
                }

                case "revealInExplorer":
                {
                    string path = GetString(payload, "path");
                    if (!string.IsNullOrEmpty(path) && File.Exists(path))
                    {
                        Process.Start("explorer.exe", "/select,\"" + Path.GetFullPath(path) + "\"");
                    }
                    return new Dictionary<string, object>();
                }

                case "unwatchFile":
                {
                    string path = GetString(payload, "path");
                    if (!string.IsNullOrEmpty(path)) UnwatchFile(path);
                    return new Dictionary<string, object>();
                }

                case "setWindowTitle":
                {
                    string title = GetString(payload, "title");
                    this.Text = string.IsNullOrEmpty(title) ? "dxlread" : title;
                    return new Dictionary<string, object>();
                }

                case "setUnsavedState":
                {
                    hasUnsavedChanges = payload.ContainsKey("hasUnsaved") && Convert.ToBoolean(payload["hasUnsaved"]);
                    return new Dictionary<string, object>();
                }

                default:
                    throw new NotSupportedException("未知指令：" + action);
            }
        }

        // === 文件变更监听实现 ===
        private void WatchFile(string fullPath)
        {
            string dir = Path.GetDirectoryName(fullPath);
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;

            lock (watchLock)
            {
                watchedFiles.Add(fullPath);
                if (!dirWatchers.ContainsKey(dir))
                {
                    try
                    {
                        FileSystemWatcher w = new FileSystemWatcher(dir);
                        w.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.FileName;
                        w.IncludeSubdirectories = false;
                        w.Changed += OnWatchedFileChanged;
                        w.Renamed += OnWatchedFileRenamed;
                        w.EnableRaisingEvents = true;
                        dirWatchers[dir] = w;
                    }
                    catch
                    {
                    }
                }
            }
        }

        private void UnwatchFile(string fullPath)
        {
            lock (watchLock)
            {
                watchedFiles.Remove(fullPath);
            }
        }

        private void MarkSelfWrite(string fullPath)
        {
            lock (watchLock)
            {
                selfWriteTimes[fullPath] = DateTime.UtcNow;
            }
        }

        private void OnWatchedFileChanged(object sender, FileSystemEventArgs e)
        {
            HandleWatcherEvent(e.FullPath);
        }

        private void OnWatchedFileRenamed(object sender, RenamedEventArgs e)
        {
            HandleWatcherEvent(e.FullPath);
        }

        private void HandleWatcherEvent(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath)) return;

            lock (watchLock)
            {
                if (!watchedFiles.Contains(fullPath)) return;

                DateTime now = DateTime.UtcNow;
                DateTime lastSelf;
                if (selfWriteTimes.TryGetValue(fullPath, out lastSelf) && (now - lastSelf).TotalSeconds < 2.2)
                {
                    return;
                }

                DateTime lastNotified;
                if (lastNotifyTimes.TryGetValue(fullPath, out lastNotified) && (now - lastNotified).TotalMilliseconds < 400)
                {
                    return;
                }
                lastNotifyTimes[fullPath] = now;
            }

            try
            {
                this.BeginInvoke(new Action(delegate
                {
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["path"] = fullPath;
                    data["mtimeMs"] = ToUnixMs(DateTime.UtcNow);
                    SendEvent("file-changed", data);
                }));
            }
            catch
            {
            }
        }

        private void DisposeAllWatchers()
        {
            lock (watchLock)
            {
                foreach (FileSystemWatcher w in dirWatchers.Values)
                {
                    try { w.Dispose(); } catch { }
                }
                dirWatchers.Clear();
                watchedFiles.Clear();
            }
        }

        // === 辅助方法 ===
        private void SendResponse(string id, bool ok, object data, string error)
        {
            if (string.IsNullOrEmpty(id) || webView == null || webView.CoreWebView2 == null) return;
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["id"] = id;
            msg["ok"] = ok;
            if (ok) msg["data"] = data;
            else msg["error"] = error ?? "操作失败";

            string json = ConfigStore.CreateSerializer().Serialize(msg);
            webView.CoreWebView2.PostWebMessageAsJson(json);
        }

        private void SendEvent(string eventName, object data)
        {
            if (webView == null || webView.CoreWebView2 == null) return;
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "event";
            msg["event"] = eventName;
            msg["data"] = data;

            string json = ConfigStore.CreateSerializer().Serialize(msg);
            webView.CoreWebView2.PostWebMessageAsJson(json);
        }

        private static List<Dictionary<string, object>> ListMarkdownFilesInDir(string dir)
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            try
            {
                DirectoryInfo di = new DirectoryInfo(dir);
                FileInfo[] files = di.GetFiles();
                Array.Sort(files, delegate(FileInfo a, FileInfo b)
                {
                    return string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
                });

                for (int i = 0; i < files.Length; i++)
                {
                    FileInfo fi = files[i];
                    string ext = fi.Extension.ToLowerInvariant();
                    if (ext == ".md" || ext == ".markdown" || ext == ".mkd")
                    {
                        Dictionary<string, object> item = new Dictionary<string, object>();
                        item["path"] = fi.FullName;
                        item["name"] = fi.Name;
                        item["size"] = fi.Length;
                        item["mtimeMs"] = ToUnixMs(fi.LastWriteTimeUtc);
                        list.Add(item);
                    }
                }
            }
            catch
            {
            }
            return list;
        }

        private static string ReadTextSmartEncoding(string fullPath)
        {
            byte[] bytes = File.ReadAllBytes(fullPath);
            if (bytes.Length == 0) return "";

            // UTF-8 BOM
            if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            {
                return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
            }
            // UTF-16 LE / BE BOM
            if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            {
                return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
            }
            if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
            {
                return Encoding.BigEndianUnicode.GetString(bytes, 2, bytes.Length - 2);
            }

            // 先尝试严格 UTF-8，若非法字节则回退中文 GBK/GB18030
            try
            {
                return Utf8Strict.GetString(bytes);
            }
            catch
            {
                return Encoding.GetEncoding(936).GetString(bytes);
            }
        }

        private static string GetAllowedImageMime(string ext)
        {
            if (string.IsNullOrEmpty(ext)) return null;
            switch (ext.ToLowerInvariant())
            {
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".gif": return "image/gif";
                case ".webp": return "image/webp";
                case ".svg": return "image/svg+xml";
                case ".bmp": return "image/bmp";
                case ".ico": return "image/x-icon";
                case ".avif": return "image/avif";
                default: return null;
            }
        }

        private static string GetQueryParam(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return null;
            string q = query.StartsWith("?") ? query.Substring(1) : query;
            string[] pairs = q.Split('&');
            for (int i = 0; i < pairs.Length; i++)
            {
                int eq = pairs[i].IndexOf('=');
                if (eq <= 0) continue;
                string k = Uri.UnescapeDataString(pairs[i].Substring(0, eq));
                if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                {
                    return Uri.UnescapeDataString(pairs[i].Substring(eq + 1).Replace('+', ' '));
                }
            }
            return null;
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                return val.ToString();
            }
            return "";
        }

        private static long ToUnixMs(DateTime utc)
        {
            return (long)(utc - UnixEpoch).TotalMilliseconds;
        }

        private static void OpenUrlExternal(string url)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(url);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch
            {
            }
        }
    }
}

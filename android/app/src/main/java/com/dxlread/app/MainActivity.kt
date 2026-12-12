package com.dxlread.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.Settings
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var storageHelper: StorageHelper
    private lateinit var configRepo: ConfigRepository
    private lateinit var appUpdater: AppUpdater
    private lateinit var assetLoader: WebViewAssetLoader

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val netExecutor = Executors.newSingleThreadExecutor()

    private var webReady = false
    private var hasUnsavedChanges = false
    private var lastStoragePermissionGranted = false
    private val pendingStartupPaths = mutableListOf<String>()

    // 缓存最新安全区（CSS px）
    private var insetTopCss = 0f
    private var insetBottomCss = 0f
    private var insetLeftCss = 0f
    private var insetRightCss = 0f

    // 异步文件选择/保存对话框上下文
    private var pendingOpenFileReqId: String? = null
    private var pendingOpenFolderReqId: String? = null
    private var pendingSaveAsReqId: String? = null
    private var pendingSaveAsContent: String = ""
    private var pendingExportReqId: String? = null
    private var pendingExportContent: String = ""
    private var pendingExportIsBase64: Boolean = false

    private val openFileLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val reqId = pendingOpenFileReqId ?: return@registerForActivityResult
        pendingOpenFileReqId = null
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            sendResponse(reqId, true, JSONArray())
            return@registerForActivityResult
        }
        val intentData = result.data!!
        ioExecutor.execute {
            try {
                val paths = JSONArray()
                val clipData = intentData.clipData
                if (clipData != null && clipData.itemCount > 0) {
                    for (i in 0 until clipData.itemCount) {
                        val uri = clipData.getItemAt(i).uri ?: continue
                        storageHelper.takePersistablePermission(uri, allowWrite = true)
                        paths.put(storageHelper.normalizeOpenedUri(uri))
                    }
                } else {
                    val uri = intentData.data
                    if (uri != null) {
                        storageHelper.takePersistablePermission(uri, allowWrite = true)
                        paths.put(storageHelper.normalizeOpenedUri(uri))
                    }
                }
                sendResponse(reqId, true, paths)
            } catch (e: Exception) {
                sendResponse(reqId, false, null, e.message ?: "读取选中文件失败")
            }
        }
    }

    private val openFolderLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val reqId = pendingOpenFolderReqId ?: return@registerForActivityResult
        pendingOpenFolderReqId = null
        val treeUri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        if (treeUri == null) {
            sendResponse(reqId, true, null)
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val normalizedDir = storageHelper.normalizeOpenedTreeUri(treeUri)
                val files = storageHelper.listMarkdownFilesInDir(normalizedDir)
                val res = JSONObject().apply {
                    put("dir", normalizedDir)
                    put("files", files)
                }
                sendResponse(reqId, true, res)
            } catch (e: Exception) {
                sendResponse(reqId, false, null, e.message ?: "打开文件夹失败")
            }
        }
    }

    private val saveAsLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val reqId = pendingSaveAsReqId ?: return@registerForActivityResult
        val content = pendingSaveAsContent
        pendingSaveAsReqId = null
        pendingSaveAsContent = ""

        val targetUri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        if (targetUri == null) {
            sendResponse(reqId, true, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                storageHelper.takePersistablePermission(targetUri, allowWrite = true)
                val normalized = storageHelper.normalizeOpenedUri(targetUri)
                val writeRes = storageHelper.writeFile(normalized, content)
                val displayName = if (normalized.startsWith("content://", ignoreCase = true)) {
                    storageHelper.queryDisplayName(targetUri)
                } else {
                    java.io.File(normalized).name
                }
                val dir = if (normalized.startsWith("content://", ignoreCase = true)) {
                    ""
                } else {
                    java.io.File(normalized).parent ?: ""
                }
                val res = JSONObject().apply {
                    put("path", normalized)
                    put("name", displayName)
                    put("dir", dir)
                    put("size", writeRes.optLong("size", 0L))
                    put("mtimeMs", writeRes.optLong("mtimeMs", System.currentTimeMillis()))
                }
                sendResponse(reqId, true, res)
            } catch (e: Exception) {
                sendResponse(reqId, false, null, e.message ?: "另存为失败")
            }
        }
    }

    private val saveExportLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val reqId = pendingExportReqId ?: return@registerForActivityResult
        val content = pendingExportContent
        val isBase64 = pendingExportIsBase64
        pendingExportReqId = null
        pendingExportContent = ""
        pendingExportIsBase64 = false

        val targetUri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        if (targetUri == null) {
            sendResponse(reqId, true, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val bytes = if (isBase64) {
                    Base64.decode(content, Base64.DEFAULT)
                } else {
                    content.toByteArray(Charsets.UTF_8)
                }
                val os = contentResolver.openOutputStream(targetUri, "wt")
                    ?: contentResolver.openOutputStream(targetUri, "w")
                    ?: throw IllegalStateException("无法写入导出目标文件")
                os.use { it.write(bytes) }
                val name = storageHelper.queryDisplayName(targetUri)
                sendResponse(reqId, true, JSONObject().put("savedPath", name))
            } catch (e: Exception) {
                sendResponse(reqId, false, null, e.message ?: "导出文件失败")
            }
        }
    }

    private val legacyStoragePermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        notifyStoragePermissionChanged()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        storageHelper = StorageHelper(this)
        configRepo = ConfigRepository(this)
        appUpdater = AppUpdater(this)
        lastStoragePermissionGranted = storageHelper.hasAllFilesAccess()

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val root = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#F6F7F9"))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            overScrollMode = WebView.OVER_SCROLL_NEVER
        }
        root.addView(webView)
        setContentView(root)

        setupInsetsListener(root)
        setupWebView()
        setupBackNavigation()

        collectIncomingIntent(intent)
        webView.loadUrl("https://appassets.androidplatform.net/assets/app/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        collectIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        val nowGranted = storageHelper.hasAllFilesAccess()
        if (nowGranted != lastStoragePermissionGranted) {
            lastStoragePermissionGranted = nowGranted
            notifyStoragePermissionChanged()
        }
        if (appUpdater.resumePendingInstallIfPermitted(this)) {
            emitEvent(
                "app-update-progress",
                JSONObject().put("stage", "installing").put("percent", 100)
            )
        }
    }

    override fun onDestroy() {
        ioExecutor.shutdownNow()
        netExecutor.shutdownNow()
        webView.apply {
            stopLoading()
            removeJavascriptInterface("AndroidBridge")
            destroy()
        }
        super.onDestroy()
    }

    private fun setupInsetsListener(rootView: FrameLayout) {
        ViewCompat.setOnApplyWindowInsetsListener(rootView) { _, windowInsets ->
            val sysBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)

            insetTopCss = sysBars.top / density
            // 软键盘弹起时底部安全区归零，避免在键盘上方留出多余导航条空白
            insetBottomCss = if (imeVisible) 0f else (sysBars.bottom / density)
            insetLeftCss = sysBars.left / density
            insetRightCss = sysBars.right / density

            pushInsetsToWeb()
            windowInsets
        }
        ViewCompat.requestApplyInsets(rootView)
    }

    private fun pushInsetsToWeb() {
        val js = String.format(
            java.util.Locale.US,
            "window.__dxlread_setInsets && window.__dxlread_setInsets(%.2f, %.2f, %.2f, %.2f);",
            insetTopCss,
            insetBottomCss,
            insetLeftCss,
            insetRightCss
        )
        webView.post { webView.evaluateJavascript(js, null) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            textZoom = 100
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        webView.addJavascriptInterface(AndroidJsBridge(), "AndroidBridge")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.host.equals("localfile.dxlread.local", ignoreCase = true)) {
                    return storageHelper.openLocalAssetResponse(uri)
                }
                return assetLoader.shouldInterceptRequest(uri)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url ?: return false
                val host = uri.host ?: ""
                if (host.equals("appassets.androidplatform.net", ignoreCase = true)) {
                    return false
                }
                openExternalUrl(uri.toString())
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pushInsetsToWeb()
            }
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!webReady) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){ return window.__dxlread_handleBack ? !!window.__dxlread_handleBack() : false; })()"
                ) { raw ->
                    val handled = raw?.trim()?.equals("true", ignoreCase = true) == true
                    if (handled) return@evaluateJavascript
                    if (hasUnsavedChanges) {
                        AlertDialog.Builder(this@MainActivity)
                            .setTitle("未保存的修改")
                            .setMessage("当前仍有未保存的文档修改，确定要退出吗？")
                            .setPositiveButton("直接退出") { _, _ -> finish() }
                            .setNegativeButton("取消", null)
                            .show()
                    } else {
                        finish()
                    }
                }
            }
        })
    }

    private fun collectIncomingIntent(intent: Intent?) {
        if (intent == null) return
        val uris = mutableListOf<Uri>()
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                intent.data?.let { uris.add(it) }
            }
            Intent.ACTION_SEND -> {
                getUriParcelableExtra(intent, Intent.EXTRA_STREAM)?.let { uris.add(it) }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                getUriParcelableListExtra(intent, Intent.EXTRA_STREAM)?.let { uris.addAll(it) }
            }
        }
        if (uris.isEmpty()) return

        ioExecutor.execute {
            val resolved = uris.mapNotNull { uri ->
                try {
                    storageHelper.resolveIncomingIntentUri(uri)
                } catch (_: Exception) {
                    null
                }
            }
            if (resolved.isEmpty()) return@execute

            runOnUiThread {
                if (webReady) {
                    val data = JSONObject().put("paths", JSONArray(resolved))
                    emitEvent("open-files", data)
                } else {
                    pendingStartupPaths.addAll(resolved)
                }
            }
        }
    }

    private fun getUriParcelableExtra(intent: Intent, key: String): Uri? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(key, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(key)
        }
    }

    private fun getUriParcelableListExtra(intent: Intent, key: String): ArrayList<Uri>? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableArrayListExtra(key, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableArrayListExtra(key)
        }
    }

    inner class AndroidJsBridge {
        @JavascriptInterface
        fun postMessage(rawJson: String) {
            val req = BridgeProtocol.parseRequest(rawJson) ?: return
            handleBridgeRequest(req)
        }
    }

    private fun handleBridgeRequest(req: BridgeRequest) {
        when (req.action) {
            "init" -> {
                ioExecutor.execute {
                    val config = configRepo.load()
                    val storagePerm = storageHelper.getStoragePermissionJson()
                    runOnUiThread {
                        webReady = true
                        val startup = JSONArray(pendingStartupPaths)
                        pendingStartupPaths.clear()
                        val res = JSONObject().apply {
                            put("platform", "android")
                            put("startupFiles", startup)
                            put("config", config)
                            put("storagePermission", storagePerm)
                            put("appVersion", appUpdater.getCurrentVersionJson())
                            put("fileAssociation", JSONObject().apply {
                                put("registered", true)
                                put("defaultMatch", true)
                                put("exePath", "")
                            })
                        }
                        sendResponse(req.id, true, res)
                        pushInsetsToWeb()
                    }
                }
            }

            "openFileDialog" -> {
                runOnUiThread {
                    pendingOpenFileReqId?.let { sendResponse(it, true, JSONArray()) }
                    pendingOpenFileReqId = req.id
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(
                            Intent.EXTRA_MIME_TYPES,
                            arrayOf("text/markdown", "text/x-markdown", "text/plain", "application/octet-stream")
                        )
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        addFlags(
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        )
                    }
                    try {
                        openFileLauncher.launch(intent)
                    } catch (e: Exception) {
                        pendingOpenFileReqId = null
                        sendResponse(req.id, false, null, e.message ?: "无法打开文件选择器")
                    }
                }
            }

            "openFolderDialog" -> {
                runOnUiThread {
                    pendingOpenFolderReqId?.let { sendResponse(it, true, null) }
                    pendingOpenFolderReqId = req.id
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                        addFlags(
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                                Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
                        )
                    }
                    try {
                        openFolderLauncher.launch(intent)
                    } catch (e: Exception) {
                        pendingOpenFolderReqId = null
                        sendResponse(req.id, false, null, e.message ?: "无法打开文件夹选择器")
                    }
                }
            }

            "readFile" -> {
                val path = req.payload.optString("path", "")
                ioExecutor.execute {
                    try {
                        val data = storageHelper.readFile(path)
                        sendResponse(req.id, true, data)
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "读取文件失败")
                    }
                }
            }

            "writeFile" -> {
                val path = req.payload.optString("path", "")
                val content = req.payload.optString("content", "")
                ioExecutor.execute {
                    try {
                        val data = storageHelper.writeFile(path, content)
                        sendResponse(req.id, true, data)
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "保存文件失败")
                    }
                }
            }

            "saveFileAsDialog" -> {
                val defaultName = req.payload.optString("defaultName", "document.md")
                    .ifBlank { "document.md" }
                val content = req.payload.optString("content", "")
                runOnUiThread {
                    pendingSaveAsReqId?.let {
                        sendResponse(it, true, JSONObject().put("cancelled", true))
                    }
                    pendingSaveAsReqId = req.id
                    pendingSaveAsContent = content
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "text/markdown"
                        putExtra(Intent.EXTRA_TITLE, defaultName)
                    }
                    try {
                        saveAsLauncher.launch(intent)
                    } catch (e: Exception) {
                        pendingSaveAsReqId = null
                        pendingSaveAsContent = ""
                        sendResponse(req.id, false, null, e.message ?: "无法打开保存对话框")
                    }
                }
            }

            "listSiblingFiles" -> {
                val dir = req.payload.optString("dir", "")
                ioExecutor.execute {
                    try {
                        val files = storageHelper.listMarkdownFilesInDir(dir)
                        sendResponse(req.id, true, files)
                    } catch (_: Exception) {
                        sendResponse(req.id, true, JSONArray())
                    }
                }
            }

            "saveConfig" -> {
                val cfg = req.payload.optJSONObject("config")
                ioExecutor.execute {
                    if (cfg != null) configRepo.save(cfg)
                    sendResponse(req.id, true, JSONObject())
                }
            }

            "exportPdf" -> {
                val defaultName = req.payload.optString("defaultName", "document.pdf")
                    .ifBlank { "document.pdf" }
                runOnUiThread {
                    try {
                        val printManager = getSystemService(Context.PRINT_SERVICE) as PrintManager
                        val jobName = defaultName.removeSuffix(".pdf").ifBlank { "dxlread" }
                        val adapter = webView.createPrintDocumentAdapter(jobName)
                        val attrs = PrintAttributes.Builder()
                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                            .build()
                        printManager.print(jobName, adapter, attrs)
                        sendResponse(
                            req.id,
                            true,
                            JSONObject().put("dispatched", true).put("savedPath", "")
                        )
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "无法调起系统打印")
                    }
                }
            }

            "saveExportFile" -> {
                val defaultName = req.payload.optString("defaultName", "export")
                    .ifBlank { "export" }
                val filterExt = req.payload.optString("filterExt", "")
                val content = req.payload.optString("content", "")
                val isBase64 = req.payload.optBoolean("isBase64", false)
                val mime = when (filterExt.lowercase()) {
                    ".html", ".htm" -> "text/html"
                    ".png" -> "image/png"
                    ".pdf" -> "application/pdf"
                    else -> "application/octet-stream"
                }
                runOnUiThread {
                    pendingExportReqId?.let {
                        sendResponse(it, true, JSONObject().put("cancelled", true))
                    }
                    pendingExportReqId = req.id
                    pendingExportContent = content
                    pendingExportIsBase64 = isBase64
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = mime
                        putExtra(Intent.EXTRA_TITLE, defaultName)
                    }
                    try {
                        saveExportLauncher.launch(intent)
                    } catch (e: Exception) {
                        pendingExportReqId = null
                        pendingExportContent = ""
                        pendingExportIsBase64 = false
                        sendResponse(req.id, false, null, e.message ?: "无法打开导出对话框")
                    }
                }
            }

            "shareDocument" -> {
                val name = req.payload.optString("name", "document.md")
                val content = req.payload.optString("content", "")
                ioExecutor.execute {
                    try {
                        val file = storageHelper.writeSharedDocumentToCache(name, content)
                        val shareUri = FileProvider.getUriForFile(
                            this,
                            "${packageName}.fileprovider",
                            file
                        )
                        runOnUiThread {
                            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/markdown"
                                putExtra(Intent.EXTRA_STREAM, shareUri)
                                putExtra(Intent.EXTRA_SUBJECT, name)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            startActivity(Intent.createChooser(shareIntent, "分享 Markdown 文档"))
                            sendResponse(req.id, true, JSONObject())
                        }
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "分享失败")
                    }
                }
            }

            "getAppVersion" -> {
                sendResponse(req.id, true, appUpdater.getCurrentVersionJson())
            }

            "checkAppUpdate" -> {
                netExecutor.execute {
                    try {
                        val info = appUpdater.checkForUpdate()
                        sendResponse(req.id, true, info)
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "检查更新失败")
                    }
                }
            }

            "downloadAndInstallUpdate" -> {
                val apkUrl = req.payload.optString("apkUrl", "")
                netExecutor.execute {
                    try {
                        val apkFile = appUpdater.downloadApk(apkUrl) { percent, downloaded, total ->
                            emitEvent(
                                "app-update-progress",
                                JSONObject().apply {
                                    put("stage", "downloading")
                                    put("percent", percent)
                                    put("downloadedBytes", downloaded)
                                    put("totalBytes", total)
                                }
                            )
                        }
                        runOnUiThread {
                            try {
                                val launched = appUpdater.triggerInstall(this, apkFile)
                                emitEvent(
                                    "app-update-progress",
                                    JSONObject().apply {
                                        put("stage", if (launched) "installing" else "needPermission")
                                        put("percent", 100)
                                    }
                                )
                                sendResponse(
                                    req.id,
                                    true,
                                    JSONObject().put("launched", launched)
                                )
                            } catch (e: Exception) {
                                sendResponse(req.id, false, null, e.message ?: "无法调起安装程序")
                            }
                        }
                    } catch (e: Exception) {
                        emitEvent(
                            "app-update-progress",
                            JSONObject().apply {
                                put("stage", "error")
                                put("message", e.message ?: "下载失败")
                            }
                        )
                        sendResponse(req.id, false, null, e.message ?: "下载安装包失败")
                    }
                }
            }

            "getStoragePermission" -> {
                sendResponse(req.id, true, storageHelper.getStoragePermissionJson())
            }

            "requestStoragePermission" -> {
                runOnUiThread {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                                data = Uri.parse("package:$packageName")
                            }
                            try {
                                startActivity(intent)
                            } catch (_: Exception) {
                                startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
                            }
                        } else {
                            legacyStoragePermLauncher.launch(
                                arrayOf(
                                    Manifest.permission.READ_EXTERNAL_STORAGE,
                                    Manifest.permission.WRITE_EXTERNAL_STORAGE
                                )
                            )
                        }
                        sendResponse(req.id, true, storageHelper.getStoragePermissionJson())
                    } catch (e: Exception) {
                        sendResponse(req.id, false, null, e.message ?: "无法打开系统权限设置")
                    }
                }
            }

            "setSystemTheme" -> {
                val theme = req.payload.optString("theme", "light")
                runOnUiThread {
                    applySystemBarTheme(theme)
                    sendResponse(req.id, true, JSONObject())
                }
            }

            "openExternalUrl" -> {
                val url = req.payload.optString("url", "")
                runOnUiThread {
                    if (url.isNotBlank()) openExternalUrl(url)
                    sendResponse(req.id, true, JSONObject())
                }
            }

            "setWindowTitle" -> {
                val title = req.payload.optString("title", "dxlread")
                runOnUiThread {
                    setTitle(title.ifBlank { "dxlread" })
                    sendResponse(req.id, true, JSONObject())
                }
            }

            "setUnsavedState" -> {
                hasUnsavedChanges = req.payload.optBoolean("hasUnsaved", false)
                sendResponse(req.id, true, JSONObject())
            }

            "unwatchFile", "revealInExplorer", "getFileAssociation",
            "setFileAssociation", "openDefaultAppsSettings" -> {
                sendResponse(req.id, true, JSONObject())
            }

            else -> {
                sendResponse(req.id, false, null, "Android 端暂不支持指令：${req.action}")
            }
        }
    }

    private fun applySystemBarTheme(theme: String) {
        val isDark = theme.equals("dark", ignoreCase = true)
        val bgColor = when (theme.lowercase()) {
            "dark" -> Color.parseColor("#11141A")
            "sepia" -> Color.parseColor("#EFE8D8")
            else -> Color.parseColor("#F6F7F9")
        }
        window.decorView.setBackgroundColor(bgColor)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    private fun openExternalUrl(url: String) {
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            startActivity(intent)
        } catch (_: Exception) {
        }
    }

    private fun notifyStoragePermissionChanged() {
        if (!webReady) return
        emitEvent("storage-permission-changed", storageHelper.getStoragePermissionJson())
    }

    private fun sendResponse(id: String, ok: Boolean, data: Any? = null, error: String? = null) {
        val js = BridgeProtocol.buildResponseJs(id, ok, data, error)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun emitEvent(eventName: String, data: Any?) {
        val js = BridgeProtocol.buildEventJs(eventName, data)
        webView.post { webView.evaluateJavascript(js, null) }
    }
}

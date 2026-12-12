package com.dxlread.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.WebResourceResponse
import androidx.core.content.ContextCompat
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.util.concurrent.ConcurrentHashMap

class StorageHelper(private val context: Context) {
    private val prefs = context.getSharedPreferences("dxlread_saf_trees", Context.MODE_PRIVATE)
    // 记录 SAF 文档 URI 与其所属目录树 URI 的映射，便于同目录浏览和相对图片加载
    private val docToTreeMap = ConcurrentHashMap<String, String>()

    fun hasAllFilesAccess(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED
        }
    }

    fun getStoragePermissionJson(): JSONObject {
        return JSONObject().apply {
            put("granted", hasAllFilesAccess())
            put("sdkInt", Build.VERSION.SDK_INT)
        }
    }

    fun takePersistablePermission(uri: Uri, allowWrite: Boolean = true) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or
            if (allowWrite) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0
        try {
            context.contentResolver.takePersistableUriPermission(uri, flags)
        } catch (_: Exception) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
            } catch (_: Exception) {
                // 部分外部临时 URI（如聊天软件分享）不支持持久化权限，忽略即可
            }
        }
    }

    fun registerTreeUri(treeUri: Uri) {
        takePersistablePermission(treeUri, allowWrite = true)
        val existing = prefs.getStringSet("trees", emptySet())?.toMutableSet() ?: mutableSetOf()
        existing.add(treeUri.toString())
        prefs.edit().putStringSet("trees", existing).apply()
    }

    /**
     * 若当前具备全部文件访问权限，尝试将外部存储的 SAF/file URI 解析为真实文件系统路径，
     * 以便原生支持同目录列表、相对路径图片加载与原地保存。
     */
    fun normalizeOpenedUri(uri: Uri): String {
        if (uri.scheme.equals("file", ignoreCase = true)) {
            return uri.path ?: uri.toString()
        }
        if (hasAllFilesAccess()) {
            val realPath = tryResolveRealPath(uri)
            if (!realPath.isNullOrEmpty()) {
                val f = File(realPath)
                if (f.exists() && f.canRead()) {
                    return f.absolutePath
                }
            }
        }
        return uri.toString()
    }

    fun normalizeOpenedTreeUri(treeUri: Uri): String {
        registerTreeUri(treeUri)
        if (hasAllFilesAccess()) {
            val realDir = tryResolveRealTreePath(treeUri)
            if (!realDir.isNullOrEmpty()) {
                val f = File(realDir)
                if (f.exists() && f.isDirectory && f.canRead()) {
                    return f.absolutePath
                }
            }
        }
        return treeUri.toString()
    }

    fun readFile(pathOrUri: String): JSONObject {
        if (pathOrUri.isBlank()) throw IllegalArgumentException("缺少文件路径")

        if (isContentUri(pathOrUri)) {
            val uri = Uri.parse(pathOrUri)
            val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw FileNotFoundException("无法读取文件：$pathOrUri")
            val content = decodeTextSmart(bytes)
            val meta = queryContentMeta(uri)
            val parentDir = findTreeDirForDoc(pathOrUri)
            return JSONObject().apply {
                put("path", pathOrUri)
                put("name", meta.name)
                put("dir", parentDir)
                put("content", content)
                put("size", if (meta.size >= 0) meta.size else bytes.size.toLong())
                put("mtimeMs", meta.mtimeMs)
                put("readonly", false)
            }
        }

        val file = File(pathOrUri)
        if (!file.exists() || !file.isFile) {
            throw FileNotFoundException("文件不存在：$pathOrUri")
        }
        val bytes = file.readBytes()
        val content = decodeTextSmart(bytes)
        return JSONObject().apply {
            put("path", file.absolutePath)
            put("name", file.name)
            put("dir", file.parent ?: "")
            put("content", content)
            put("size", file.length())
            put("mtimeMs", file.lastModified())
            put("readonly", !file.canWrite())
        }
    }

    fun writeFile(pathOrUri: String, content: String): JSONObject {
        if (pathOrUri.isBlank()) throw IllegalArgumentException("缺少文件路径")
        val bytes = content.toByteArray(Charsets.UTF_8)

        if (isContentUri(pathOrUri)) {
            val uri = Uri.parse(pathOrUri)
            val os = try {
                context.contentResolver.openOutputStream(uri, "wt")
                    ?: context.contentResolver.openOutputStream(uri, "w")
            } catch (se: SecurityException) {
                throw SecurityException("当前文件为只读权限，请使用“另存为”保存到本地目录。")
            } ?: throw IllegalStateException("无法写入该文件，请尝试另存为。")

            os.use { it.write(bytes) }
            val meta = queryContentMeta(uri)
            return JSONObject().apply {
                put("path", pathOrUri)
                put("size", if (meta.size >= 0) meta.size else bytes.size.toLong())
                put("mtimeMs", if (meta.mtimeMs > 0) meta.mtimeMs else System.currentTimeMillis())
            }
        }

        val file = File(pathOrUri)
        file.parentFile?.mkdirs()
        file.writeBytes(bytes)
        return JSONObject().apply {
            put("path", file.absolutePath)
            put("size", file.length())
            put("mtimeMs", file.lastModified())
        }
    }

    fun listMarkdownFilesInDir(dirPathOrUri: String): JSONArray {
        val result = JSONArray()
        if (dirPathOrUri.isBlank()) return result

        if (isContentUri(dirPathOrUri)) {
            val treeUri = Uri.parse(dirPathOrUri)
            val treeDoc = DocumentFile.fromTreeUri(context, treeUri) ?: return result
            val items = treeDoc.listFiles()
                .filter { it.isFile && isMarkdownFileName(it.name) }
                .sortedBy { (it.name ?: "").lowercase() }

            for (doc in items) {
                val docUriStr = doc.uri.toString()
                docToTreeMap[docUriStr] = dirPathOrUri
                result.put(JSONObject().apply {
                    put("path", docUriStr)
                    put("name", doc.name ?: "未命名.md")
                    put("size", doc.length())
                    put("mtimeMs", doc.lastModified())
                })
            }
            return result
        }

        val dir = File(dirPathOrUri)
        if (!dir.exists() || !dir.isDirectory) return result
        val files = dir.listFiles()
            ?.filter { it.isFile && isMarkdownFileName(it.name) }
            ?.sortedBy { it.name.lowercase() }
            ?: return result

        for (f in files) {
            result.put(JSONObject().apply {
                put("path", f.absolutePath)
                put("name", f.name)
                put("size", f.length())
                put("mtimeMs", f.lastModified())
            })
        }
        return result
    }

    /**
     * 拦截 WebView 中的 https://localfile.dxlread.local/file 请求，
     * 同时支持真实路径 (?path=...) 与 SAF 目录相对路径 (?dir=...&rel=...)
     */
    fun openLocalAssetResponse(requestUri: Uri): WebResourceResponse {
        val corsHeaders = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to "no-store"
        )
        try {
            val rawPath = requestUri.getQueryParameter("path")
            val rawDir = requestUri.getQueryParameter("dir")
            val rawRel = requestUri.getQueryParameter("rel")

            if (!rawPath.isNullOrBlank()) {
                if (isContentUri(rawPath)) {
                    val targetUri = Uri.parse(rawPath)
                    val stream = context.contentResolver.openInputStream(targetUri)
                    if (stream != null) {
                        val mime = context.contentResolver.getType(targetUri)
                            ?: guessMimeByName(rawPath)
                        return WebResourceResponse(mime, null, 200, "OK", corsHeaders, stream)
                    }
                } else {
                    val file = File(rawPath)
                    if (file.exists() && file.isFile && file.canRead()) {
                        val mime = guessMimeByName(file.name)
                        return WebResourceResponse(
                            mime,
                            null,
                            200,
                            "OK",
                            corsHeaders,
                            FileInputStream(file)
                        )
                    }
                }
            } else if (!rawDir.isNullOrBlank() && !rawRel.isNullOrBlank()) {
                val streamAndMime = openRelativeInSafTree(rawDir, rawRel)
                if (streamAndMime != null) {
                    return WebResourceResponse(
                        streamAndMime.second,
                        null,
                        200,
                        "OK",
                        corsHeaders,
                        streamAndMime.first
                    )
                }
            }
        } catch (_: Exception) {
            // 返回 404，避免阻断页面其他渲染
        }
        return WebResourceResponse(
            "text/plain",
            "utf-8",
            404,
            "Not Found",
            corsHeaders,
            ByteArrayInputStream(ByteArray(0))
        )
    }

    /**
     * 针对从微信/QQ 等第三方临时分享来的只读 content:// URI，若外部 App 关闭后临时权限失效，
     * 可复制到缓存目录读取，保障查看稳定；若本身可持久化读取则直接返回原 URI。
     */
    fun resolveIncomingIntentUri(uri: Uri): String {
        val normalized = normalizeOpenedUri(uri)
        if (!isContentUri(normalized)) {
            return normalized
        }
        takePersistablePermission(uri, allowWrite = true)
        return normalized
    }

    fun writeSharedDocumentToCache(name: String, content: String): File {
        val sharedDir = File(context.cacheDir, "shared")
        sharedDir.mkdirs()
        val safeName = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "document.md" }
        val finalName = if (safeName.endsWith(".md", ignoreCase = true) ||
            safeName.endsWith(".markdown", ignoreCase = true)
        ) safeName else "$safeName.md"
        val outFile = File(sharedDir, finalName)
        outFile.writeText(content, Charsets.UTF_8)
        return outFile
    }

    fun queryDisplayName(uri: Uri): String {
        return queryContentMeta(uri).name
    }

    private fun openRelativeInSafTree(treeUriStr: String, rawRel: String): Pair<InputStream, String>? {
        val treeUri = Uri.parse(treeUriStr)
        var current = DocumentFile.fromTreeUri(context, treeUri) ?: return null
        val cleaned = rawRel
            .replace('\\', '/')
            .split('/')
            .filter { it.isNotEmpty() && it != "." }

        for (segment in cleaned) {
            if (segment == "..") {
                current = current.parentFile ?: return null
            } else {
                current = current.findFile(segment) ?: return null
            }
        }
        if (!current.isFile) return null
        val stream = context.contentResolver.openInputStream(current.uri) ?: return null
        val mime = context.contentResolver.getType(current.uri)
            ?: guessMimeByName(current.name ?: rawRel)
        return Pair(stream, mime)
    }

    private fun findTreeDirForDoc(docUriStr: String): String {
        docToTreeMap[docUriStr]?.let { return it }
        // 若此前已授权过包含该文档的 SAF 目录树，尝试匹配
        val savedTrees = prefs.getStringSet("trees", emptySet()) ?: emptySet()
        for (treeStr in savedTrees) {
            try {
                val treeUri = Uri.parse(treeStr)
                val treeId = DocumentsContract.getTreeDocumentId(treeUri)
                val decodedDoc = URLDecoder.decode(docUriStr, "UTF-8")
                if (decodedDoc.contains(treeId)) {
                    docToTreeMap[docUriStr] = treeStr
                    return treeStr
                }
            } catch (_: Exception) {
            }
        }
        return ""
    }

    private fun tryResolveRealPath(uri: Uri): String? {
        return try {
            if ("com.android.externalstorage.documents" == uri.authority) {
                val docId = DocumentsContract.getDocumentId(uri)
                resolveExternalStorageDocId(docId)
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun tryResolveRealTreePath(treeUri: Uri): String? {
        return try {
            if ("com.android.externalstorage.documents" == treeUri.authority) {
                val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
                resolveExternalStorageDocId(treeDocId)
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveExternalStorageDocId(docId: String): String? {
        val parts = docId.split(":", limit = 2)
        if (parts.isEmpty()) return null
        val type = parts[0]
        val rel = if (parts.size > 1) parts[1] else ""
        return if (type.equals("primary", ignoreCase = true)) {
            val base = Environment.getExternalStorageDirectory().absolutePath
            if (rel.isEmpty()) base else "$base/$rel"
        } else {
            val candidate = File("/storage/$type", rel)
            if (candidate.exists()) candidate.absolutePath else null
        }
    }

    private data class ContentMeta(val name: String, val size: Long, val mtimeMs: Long)

    private fun queryContentMeta(uri: Uri): ContentMeta {
        var name = "未命名.md"
        var size = -1L
        var mtimeMs = 0L
        try {
            val projection = arrayOf(
                OpenableColumns.DISPLAY_NAME,
                OpenableColumns.SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
            )
            context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        name = cursor.getString(nameIdx)
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx)
                    }
                    val timeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
                    if (timeIdx >= 0 && !cursor.isNull(timeIdx)) {
                        mtimeMs = cursor.getLong(timeIdx)
                    }
                }
            }
        } catch (_: Exception) {
            // 部分第三方 Provider 不支持 COLUMN_LAST_MODIFIED，降级只查 OpenableColumns
            try {
                context.contentResolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                    null,
                    null,
                    null
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                    }
                }
            } catch (_: Exception) {
            }
        }
        return ContentMeta(name, size, mtimeMs)
    }

    private fun decodeTextSmart(bytes: ByteArray): String {
        if (bytes.isEmpty()) return ""
        if (bytes.size >= 3 &&
            bytes[0] == 0xEF.toByte() &&
            bytes[1] == 0xBB.toByte() &&
            bytes[2] == 0xBF.toByte()
        ) {
            return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
        }
        return try {
            val decoder = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: Exception) {
            try {
                String(bytes, Charset.forName("GB18030"))
            } catch (_: Exception) {
                String(bytes, Charsets.UTF_8)
            }
        }
    }

    private fun isContentUri(value: String): Boolean {
        return value.startsWith("content://", ignoreCase = true)
    }

    private fun isMarkdownFileName(name: String?): Boolean {
        if (name.isNullOrBlank()) return false
        val lower = name.lowercase()
        return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mkd")
    }

    private fun guessMimeByName(name: String): String {
        val clean = name.substringBefore('?').substringBefore('#').lowercase()
        return when {
            clean.endsWith(".png") -> "image/png"
            clean.endsWith(".jpg") || clean.endsWith(".jpeg") -> "image/jpeg"
            clean.endsWith(".gif") -> "image/gif"
            clean.endsWith(".webp") -> "image/webp"
            clean.endsWith(".svg") -> "image/svg+xml"
            clean.endsWith(".bmp") -> "image/bmp"
            clean.endsWith(".ico") -> "image/x-icon"
            clean.endsWith(".avif") -> "image/avif"
            clean.endsWith(".pdf") -> "application/pdf"
            else -> "application/octet-stream"
        }
    }
}

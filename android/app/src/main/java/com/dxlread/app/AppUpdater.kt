package com.dxlread.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

class AppUpdater(private val context: Context) {

    companion object {
        private const val REPO = "20051021qwerty-prog/dxlread"
        private const val VERSION_MANIFEST_URL =
            "https://github.com/$REPO/releases/download/latest/version.json"
        private const val DEFAULT_APK_URL =
            "https://github.com/$REPO/releases/download/latest/dxlread-android-release.apk"
        private const val MAX_REDIRECTS = 6
    }

    private val downloading = AtomicBoolean(false)

    @Volatile
    private var pendingInstallApk: File? = null

    fun getCurrentVersionJson(): JSONObject {
        val (code, name) = getCurrentVersion()
        return JSONObject().apply {
            put("versionCode", code)
            put("versionName", name)
        }
    }

    fun getCurrentVersion(): Pair<Long, String> {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, 0)
            }
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val name = info.versionName ?: "1.0.0"
            Pair(code, name)
        } catch (_: Exception) {
            Pair(1L, "1.0.0")
        }
    }

    fun checkForUpdate(): JSONObject {
        val (currentCode, currentName) = getCurrentVersion()
        val manifestUrl = "$VERSION_MANIFEST_URL?t=${System.currentTimeMillis()}"
        val conn = openFollowingRedirects(manifestUrl, connectTimeoutMs = 12000, readTimeoutMs = 12000)
        try {
            val status = conn.responseCode
            if (status != HttpURLConnection.HTTP_OK) {
                throw IllegalStateException("检查更新失败（HTTP $status）")
            }
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(body)
            val latestCode = json.optLong("versionCode", 0L)
            val latestName = json.optString("versionName", "").ifBlank { "1.0.0" }
            val apkUrl = json.optString("apkUrl", "").ifBlank { DEFAULT_APK_URL }
            val notes = json.optString("notes", "")
            val publishedAt = json.optString("publishedAt", "")
            val commit = json.optString("commit", "")
            val hasUpdate = latestCode > currentCode

            return JSONObject().apply {
                put("hasUpdate", hasUpdate)
                put("currentVersionCode", currentCode)
                put("currentVersionName", currentName)
                put("latestVersionCode", latestCode)
                put("latestVersionName", latestName)
                put("apkUrl", apkUrl)
                put("notes", notes)
                put("publishedAt", publishedAt)
                put("commit", commit)
            }
        } finally {
            conn.disconnect()
        }
    }

    fun downloadApk(
        apkUrl: String,
        onProgress: (percent: Int, downloaded: Long, total: Long) -> Unit
    ): File {
        if (!downloading.compareAndSet(false, true)) {
            throw IllegalStateException("更新包正在下载中，请稍候")
        }
        try {
            val targetUrl = apkUrl.ifBlank { DEFAULT_APK_URL }
            val updatesDir = File(context.cacheDir, "updates")
            updatesDir.mkdirs()
            val partFile = File(updatesDir, "dxlread-update.apk.part")
            val apkFile = File(updatesDir, "dxlread-update.apk")
            if (partFile.exists()) partFile.delete()

            val conn = openFollowingRedirects(targetUrl, connectTimeoutMs = 15000, readTimeoutMs = 30000)
            try {
                val status = conn.responseCode
                if (status != HttpURLConnection.HTTP_OK) {
                    throw IllegalStateException("下载安装包失败（HTTP $status）")
                }
                val totalBytes = conn.contentLengthLong
                var downloaded = 0L
                var lastEmitTime = 0L
                var lastEmitPct = -1

                onProgress(0, 0L, totalBytes)
                conn.inputStream.use { input ->
                    FileOutputStream(partFile).use { output ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            output.write(buf, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            val pct = if (totalBytes > 0) {
                                ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 99)
                            } else {
                                -1
                            }
                            if (now - lastEmitTime >= 200 || (pct >= 0 && pct - lastEmitPct >= 2)) {
                                lastEmitTime = now
                                lastEmitPct = pct
                                onProgress(pct, downloaded, totalBytes)
                            }
                        }
                        output.flush()
                    }
                }
                if (downloaded < 1024) {
                    partFile.delete()
                    throw IllegalStateException("下载的安装包不完整，请重试")
                }
                // 校验 APK/ZIP 文件头魔数 "PK"
                val header = ByteArray(2)
                partFile.inputStream().use { it.read(header) }
                if (header[0] != 'P'.code.toByte() || header[1] != 'K'.code.toByte()) {
                    partFile.delete()
                    throw IllegalStateException("下载的文件不是有效的 APK 安装包")
                }
                if (apkFile.exists()) apkFile.delete()
                if (!partFile.renameTo(apkFile)) {
                    partFile.copyTo(apkFile, overwrite = true)
                    partFile.delete()
                }
                onProgress(100, downloaded, if (totalBytes > 0) totalBytes else downloaded)
                return apkFile
            } finally {
                conn.disconnect()
            }
        } finally {
            downloading.set(false)
        }
    }

    /**
     * 调起系统安装器；若尚未授予“安装未知应用”权限，则先引导至权限设置页并在返回后自动安装。
     * 返回 true 表示已直接调起安装器，false 表示已跳转授权页等待用户开启权限。
     */
    fun triggerInstall(activity: Activity, apkFile: File): Boolean {
        if (!activity.packageManager.canRequestPackageInstalls()) {
            pendingInstallApk = apkFile
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${activity.packageName}")
            }
            activity.startActivity(intent)
            return false
        }
        pendingInstallApk = null
        launchSystemInstaller(activity, apkFile)
        return true
    }

    fun resumePendingInstallIfPermitted(activity: Activity): Boolean {
        val file = pendingInstallApk ?: return false
        if (!file.exists()) {
            pendingInstallApk = null
            return false
        }
        if (activity.packageManager.canRequestPackageInstalls()) {
            pendingInstallApk = null
            launchSystemInstaller(activity, file)
            return true
        }
        return false
    }

    private fun launchSystemInstaller(activity: Activity, apkFile: File) {
        val apkUri = FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.fileprovider",
            apkFile
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(installIntent)
    }

    private fun openFollowingRedirects(
        rawUrl: String,
        connectTimeoutMs: Int,
        readTimeoutMs: Int
    ): HttpURLConnection {
        var currentUrl = rawUrl
        for (hop in 0..MAX_REDIRECTS) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                setRequestProperty("User-Agent", "dxlread-android")
                setRequestProperty("Cache-Control", "no-cache")
            }
            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 || code == 308
            ) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) {
                    throw IllegalStateException("更新重定向地址为空")
                }
                currentUrl = URL(URL(currentUrl), location).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("更新地址重定向次数过多")
    }
}

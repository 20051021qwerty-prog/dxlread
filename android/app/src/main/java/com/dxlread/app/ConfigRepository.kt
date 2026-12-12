package com.dxlread.app

import android.content.Context
import org.json.JSONObject
import java.io.File

class ConfigRepository(context: Context) {
    private val configFile = File(context.filesDir, "config.json")
    private val lock = Any()

    fun load(): JSONObject {
        synchronized(lock) {
            return try {
                if (!configFile.exists()) {
                    JSONObject()
                } else {
                    val text = configFile.readText(Charsets.UTF_8)
                    if (text.isBlank()) JSONObject() else JSONObject(text)
                }
            } catch (_: Exception) {
                JSONObject()
            }
        }
    }

    fun save(config: JSONObject) {
        synchronized(lock) {
            try {
                val tmp = File(configFile.parentFile, "config.json.tmp")
                tmp.writeText(config.toString(), Charsets.UTF_8)
                if (!tmp.renameTo(configFile)) {
                    configFile.writeText(config.toString(), Charsets.UTF_8)
                    tmp.delete()
                }
            } catch (_: Exception) {
                // 静默忽略写入异常
            }
        }
    }
}

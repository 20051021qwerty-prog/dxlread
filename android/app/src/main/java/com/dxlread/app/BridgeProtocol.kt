package com.dxlread.app

import org.json.JSONArray
import org.json.JSONObject

data class BridgeRequest(
    val id: String,
    val action: String,
    val payload: JSONObject
)

object BridgeProtocol {
    fun parseRequest(rawJson: String): BridgeRequest? {
        return try {
            val obj = JSONObject(rawJson)
            val id = obj.optString("id", "")
            val action = obj.optString("action", "")
            val payload = obj.optJSONObject("payload") ?: JSONObject()
            if (id.isEmpty() || action.isEmpty()) null else BridgeRequest(id, action, payload)
        } catch (_: Exception) {
            null
        }
    }

    fun buildResponseJs(id: String, ok: Boolean, data: Any? = null, error: String? = null): String {
        val obj = JSONObject()
        obj.put("id", id)
        obj.put("ok", ok)
        if (ok) {
            obj.put("data", wrapJsonValue(data))
        } else {
            obj.put("error", error ?: "原生操作失败")
        }
        return "window.__dxlread_onMessage && window.__dxlread_onMessage(${obj});"
    }

    fun buildEventJs(eventName: String, data: Any?): String {
        val obj = JSONObject()
        obj.put("type", "event")
        obj.put("event", eventName)
        obj.put("data", wrapJsonValue(data))
        return "window.__dxlread_onEvent && window.__dxlread_onEvent(${obj});"
    }

    private fun wrapJsonValue(value: Any?): Any {
        return when (value) {
            null -> JSONObject.NULL
            is JSONObject, is JSONArray, is String, is Number, is Boolean -> value
            is Map<*, *> -> {
                val obj = JSONObject()
                for ((k, v) in value) {
                    if (k != null) obj.put(k.toString(), wrapJsonValue(v))
                }
                obj
            }
            is Collection<*> -> {
                val arr = JSONArray()
                for (item in value) arr.put(wrapJsonValue(item))
                arr
            }
            else -> value.toString()
        }
    }
}

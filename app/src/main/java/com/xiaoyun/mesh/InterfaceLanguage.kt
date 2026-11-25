package com.xiaoyun.mesh

import android.content.Context
import java.util.Locale

internal object InterfaceLanguage {
    private const val PREFERENCES = "interface-settings"
    private const val KEY = "language"

    fun locale(context: Context): Locale = context.resources.configuration.locales[0] ?: Locale.getDefault()
    fun get(context: Context): String = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        .getString(KEY, "").orEmpty()

    fun set(context: Context, value: String) {
        if (value == "en" || value == "zh-CN") {
            context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putString(KEY, value).apply()
        }
    }

    fun text(context: Context, chinese: String, english: String): String {
        val useChinese = when (get(context)) {
            "zh-CN" -> true
            "en" -> false
            else -> locale(context).country == "CN"
        }
        return if (useChinese) chinese else english
    }
}

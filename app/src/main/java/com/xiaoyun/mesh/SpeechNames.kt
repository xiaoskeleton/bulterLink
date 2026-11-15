package com.xiaoyun.mesh

import android.content.res.AssetManager
import org.json.JSONObject

internal class SpeechNames(private val assets: AssetManager) {
    private val readings by lazy {
        runCatching {
            assets.open("speech-name-readings.json").bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
        }.getOrElse { JSONObject() }
    }

    private fun sound(text: String): String {
        if (!han.matches(text)) return ""
        val syllables = text.map { readings.optString(it.toString()) }
        return if (syllables.all { it.isNotEmpty() }) syllables.joinToString(" ") else ""
    }

    fun corrector(names: List<String>, wakeKeyword: String, aliasesByName: List<Pair<String,List<String>>> = emptyList()): (String) -> String {
        val exact = names.filter { han.matches(it) }.toSet()
        val bySound = exact.groupBy(::sound).filterKeys { it.isNotEmpty() }.mapValues { it.value.singleOrNull() }
        val knownAliases=aliasesByName.filter{(name,_)->name in exact}.flatMap{(name,aliases)->
            aliases.filter{han.matches(it)&&it.length==name.length&&it !in exact}.map{it to name}
        }.groupBy({it.first},{it.second}).mapValues{it.value.distinct().singleOrNull()}
        val lengths = exact.map { it.length }.distinct().sortedDescending()
        return { raw ->
            val text = if (wakeKeyword != "小云") raw else wakeAliases.replace(raw) { match ->
                val first = match.groups[1] != null
                val at = match.range.first
                if (match.value !in exact && (first || at>0 && clause.matches(raw[at-1].toString()))) wakeKeyword else match.value
            }
            val corrected = if (lengths.isEmpty() || text.isEmpty()) text else buildString {
                var i = 0
                while (i < text.length) {
                    val prefix = text.substring((i - maxOf(8, wakeKeyword.length)).coerceAtLeast(0), i)
                    val explicit = beforePerson.containsMatchIn(prefix)
                    val atClause = i == 0 || clause.matches(text[i - 1].toString()) ||
                        (wakeKeyword.isNotEmpty() && prefix.endsWith(wakeKeyword))
                    if (explicit || atClause) {
                        val words = lengths.filter { it <= text.length - i }.map { text.substring(i, i + it) }
                        val existing = words.firstOrNull { it in exact }
                        if (existing != null) {
                            append(existing)
                            i += existing.length
                            continue
                        }
                        val replacement = words.firstNotNullOfOrNull { word ->
                            val tail=text.substring(i+word.length)
                            val personContext=explicit||afterPerson.containsMatchIn(tail)
                            val isolated=atClause&&tail.all{clause.matches(it.toString())}
                            val alias=if(personContext||isolated)knownAliases[word] else null
                            val name=alias?:if(personContext)bySound[sound(word)] else null
                            name?.let{it to word.length}
                        }
                        if (replacement != null) {
                            append(replacement.first)
                            i += replacement.second
                            continue
                        }
                    }
                    append(text[i++])
                }
            }
            // Keep the wake detector's literal matches at their original positions.
            if (corrected != text && wakeKeyword.isNotEmpty() &&
                corrected.split(wakeKeyword).map { it.length } != text.split(wakeKeyword).map { it.length }) text
            else corrected
        }
    }

    private companion object {
        val wakeAliases = Regex("^(小芸|小昀|小雲|晓云|晓芸|晓昀|曉雲)(?=$|[，,。！？!?：:\\s]|请|帮我|告诉我)|(小芸|小昀|小雲|晓云|晓芸|晓昀|曉雲)(?=[，,。！？!?\\s]*$)")
        val han = Regex("[\u3400-\u9fff]{2,6}")
        val clause = Regex("[，,。！？!?；;：:\\s]")
        val beforePerson = Regex("(?:我是|我叫|这是|请问|告诉|提醒|通知|问问|帮我找|帮我叫|帮我问|找一下|叫一下|查一下|给|找|问|叫)$")
        val afterPerson = Regex("^(?:今天|昨天|明天|现在|刚才|最近|什么时候|几点|怎么|在哪|在家|在不在|有没有|是不是|说了|说过|回家|到家|出门|起床|睡觉|回来|放在|把|的(?:房间|资料|照片|声纹|提醒|任务))")
    }
}

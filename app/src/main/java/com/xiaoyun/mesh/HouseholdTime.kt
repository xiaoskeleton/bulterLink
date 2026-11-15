package com.xiaoyun.mesh
import java.time.*
import java.time.format.*
/** Android's Instant parser differs across releases; accept ordinary ISO offset timestamps explicitly. */
object HouseholdTime{
 private val wire=DateTimeFormatterBuilder().appendInstant(3).toFormatter()
 fun instant(raw:String):Instant{val s=raw.trim().replace(Regex("([+-]\\d{2})(\\d{2})$"),"$1:$2");return try{OffsetDateTime.parse(s,DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant()}catch(_:Exception){try{Instant.parse(s)}catch(_:Exception){throw IllegalArgumentException("时间需ISO8601，例如2026-11-10T12:00:00+08:00或2026-11-10T04:00:00Z")}}}
 fun utc(raw:String)=wire.format(instant(raw))
}

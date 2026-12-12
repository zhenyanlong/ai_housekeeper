package com.aihousekeeper.android

/** Only these two identifiers can cross the bridge. Colors are always native values. */
internal enum class AppTheme(
    val key: String,
    val primary: Int,
    val background: Int,
    val text: Int,
    val subtle: Int,
    val muted: Int,
    val systemBars: Int
) {
    GREEN("green", 0xFF185E54.toInt(), 0xFFF5F9F8.toInt(), 0xFF16483F.toInt(),
        0xFFE0EFEA.toInt(), 0xFF57726B.toInt(), 0xFF11443C.toInt()),
    BLUE("blue", 0xFF175BBB.toInt(), 0xFFF3F8FF.toInt(), 0xFF152F50.toInt(),
        0xFFE4EFFF.toInt(), 0xFF47627F.toInt(), 0xFF175BBB.toInt());

    companion object {
        fun parse(value: String?): AppTheme? = entries.firstOrNull { it.key == value }
    }
}

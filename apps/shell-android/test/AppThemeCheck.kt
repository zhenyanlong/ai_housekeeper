package com.aihousekeeper.android

fun main() {
    val invalid = listOf(null, "", "Green", "blue ", "#175BBB", "yellow", "green\n")
    invalid.forEach { check(AppTheme.parse(it) == null) }
    check(AppTheme.parse("green") === AppTheme.GREEN)
    check(AppTheme.parse("blue") === AppTheme.BLUE)
    check(AppTheme.BLUE.primary == 0xFF175BBB.toInt())
    check(AppTheme.BLUE.background == 0xFFF3F8FF.toInt())
    check(AppTheme.BLUE.text == 0xFF152F50.toInt())
    check(AppTheme.BLUE.systemBars == AppTheme.BLUE.primary)
    check(AppTheme.GREEN.systemBars == 0xFF11443C.toInt())
    println((invalid.size + 7).toString() + " native theme checks passed")
}

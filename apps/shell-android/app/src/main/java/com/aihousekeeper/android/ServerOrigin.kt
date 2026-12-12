package com.aihousekeeper.android

import java.net.URI
import java.util.Locale

/** All bridge pages, redirects and subresources must share the configured HTTPS origin. */
internal object ServerOrigin {
    private val numericLabel = Regex("(?:0x[0-9a-f]*|[0-9]+)")
    private val decimalOctet = Regex("0|[1-9][0-9]{0,2}")
    private val ipv6Literal = Regex("[0-9A-Fa-f:]+")

    /** Match the compressed IPv6 serialization used by the WebView. No DNS lookups. */
    private fun ipv6(raw: String): String? {
        if (!ipv6Literal.matches(raw)) return null
        val halves = raw.split("::")
        val groups = halves.map { side ->
            if (side.isEmpty()) emptyList() else side.split(':').map { field ->
                if (field.length !in 1..4) return null
                field.toInt(16).toString(16)
            }
        }
        val count = groups.sumOf { it.size }
        if (halves.size > 2 || (halves.size == 1 && count != 8) || (halves.size == 2 && count >= 8)) return null
        val parts = if (halves.size == 1) groups.first() else groups.first() + List(8-count) { "0" } + groups.last()
        if (parts.all { it == "0" }) return null
        var start = -1
        var longest = 1
        var run = 0
        parts.forEachIndexed { index, part ->
            run = if (part == "0") run + 1 else 0
            if (run > longest) { start = index - run + 1; longest = run }
        }
        val canonical = if (start < 0) parts.joinToString(":") else
            parts.take(start).joinToString(":") + "::" + parts.drop(start + longest).joinToString(":")
        return "[$canonical]"
    }

    fun parse(value: String, rootOnly: Boolean = true): String? {
        // Only a human-entered address may omit the scheme. Never upgrade page navigations.
        val input = if (rootOnly) value.trim() else value
        if (input.length > 4096 || input.any { it <= ' ' || it == '\\' }) return null
        val address = if (rootOnly && !input.contains("://")) {
            val host = input.removeSuffix("/")
            if (host.count { it == ':' } > 1 && ipv6Literal.matches(host)) "https://[$host]" else "https://" + input
        } else input
        val url = runCatching { URI(address).parseServerAuthority() }.getOrNull() ?: return null
        val host = url.host?.lowercase(Locale.ROOT) ?: return null
        if (url.scheme?.lowercase(Locale.ROOT) != "https" || url.rawUserInfo != null ||
            url.rawAuthority.endsWith(":") || host.endsWith(".") || host.contains('%') || host.length > 253) return null
        val canonical = if (host.startsWith("[")) {
            ipv6(host.drop(1).dropLast(1)) ?: return null
        } else {
            if (host == "0.0.0.0" || host == "255.255.255.255" || (host != "localhost" && !host.contains('.'))) return null
            val labels = host.split('.')
            if (labels.any { it.length !in 1..63 }) return null
            if (numericLabel.matches(labels.last()) && (labels.size != 4 ||
                labels.any { !decimalOctet.matches(it) || it.toInt() > 255 })) return null
            host
        }
        if (rootOnly && (url.rawPath !in listOf("", "/") || url.rawQuery != null || url.rawFragment != null)) return null
        if (url.port != -1 && url.port !in 1..65535) return null
        if (url.port != -1 && url.rawAuthority.substringAfterLast(':') != url.port.toString()) return null
        val port = if (url.port == -1 || url.port == 443) "" else ":" + url.port
        return "https://" + canonical + port
    }
}

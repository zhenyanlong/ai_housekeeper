package com.aihousekeeper.android

fun main() {
    check(ServerOrigin.parse("https://HOME.example.com:443/") == "https://home.example.com")
    check(ServerOrigin.parse("https://192.0.2.1:9443") == "https://192.0.2.1:9443")
    check(ServerOrigin.parse("  192.0.2.1:9443/ ") == "https://192.0.2.1:9443")
    check(ServerOrigin.parse("192.0.2.1") == "https://192.0.2.1")
    check(ServerOrigin.parse("HOME.example.com:443") == "https://home.example.com")
    check(ServerOrigin.parse("HOME.example.com:8443") == "https://home.example.com:8443")
    check(ServerOrigin.parse("home.example.com/", false) == null)
    check(ServerOrigin.parse("http://home.example.com/", false) == null)
    check(ServerOrigin.parse("2001:0db8::1") == "https://[2001:db8::1]")
    check(ServerOrigin.parse("[2001:db8::1]:8443") == "https://[2001:db8::1]:8443")
    check(ServerOrigin.parse("https://[2001:DB8:0:0:0:0:0:1]:443/api", false) == "https://[2001:db8::1]")
    check(ServerOrigin.parse("https://[::1]:8443/") == "https://[::1]:8443")
    check(ServerOrigin.parse("https://home.example.com/api/me?a=b", false) == "https://home.example.com")
    val invalid = listOf("", "https:", "http://home.example.com", "file:///tmp/x", "https://user@home.example.com",
        "user@home.example.com", "home.example.com:65536", "home.example.com:0", "home.example.com:0443",
        "home.example.com/path", "home.example.com#bad", "//home.example.com", "home.example.com?foo",
        "192.0.2.999", "192.0.02.1", "0xc0000201", "3221225985", "192.1", "a".repeat(64) + ".example.com",
        "0.0.0.0", "255.255.255.255", "not-a-host", "[::]", "::", "[2001:db8:::1]", "[2001:db8::1]:65536",
        "https://home.example.com:65536", "https://home.example.com:0", "https://home.example.com/path",
        "https://home.example.com?foo", "https://home.example.com#x", "https://a\\b", "https://a b")
    invalid.forEach {
        check(ServerOrigin.parse(it) == null)
    }
    check(ServerOrigin.parse("https://home.example.com.other.test/", false) != "https://home.example.com")
    println((invalid.size + 14).toString() + " server origin checks passed")
}

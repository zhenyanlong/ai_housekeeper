package com.aihousekeeper.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("configuration", MODE_PRIVATE) }
    private var browser: WebView? = null
    private var permissionHint: TextView? = null
    private var bridge: HousekeeperBridge? = null
    private var afterPermission: String? = null
    private fun storedTheme() = AppTheme.parse(prefs.getString("theme", null))

    private fun applyColors(colors: AppTheme) {
        window.statusBarColor = colors.systemBars
        window.navigationBarColor = colors.systemBars
        window.decorView.setBackgroundColor(colors.background)
        browser?.setBackgroundColor(colors.background)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        applyColors(storedTheme() ?: AppTheme.GREEN)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        Reminders.restore(this)
        val origin = ServerOrigin.parse(prefs.getString("server", null).orEmpty())
        if (origin == null) configure() else open(origin)
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    private fun configure(error: String = "") {
        close()
        val colors = storedTheme() ?: AppTheme.GREEN
        applyColors(colors)
        fun rounded(fill: Int, radius: Int) = GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radius).toFloat()
        }
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(22), dp(20), dp(22), dp(20))
            background = rounded(Color.WHITE, 24)
        }
        fun text(value: String, size: Float = 15f): TextView {
            val label = TextView(this).apply {
                this.text = value
                textSize = size
                setTextColor(if (size < 15f) colors.muted else colors.text)
                setPadding(0, dp(10), 0, dp(12))
            }
            panel.addView(label)
            return label
        }
        fun button(label: String, primary: Boolean = false, handler: (View) -> Unit) {
            panel.addView(Button(this).apply {
                text = label
                isAllCaps = false
                minHeight = dp(52)
                backgroundTintList = ColorStateList.valueOf(if (primary) colors.primary else colors.subtle)
                setTextColor(if (primary) Color.WHITE else colors.primary)
                setOnClickListener(handler)
            })
        }
        text(applicationInfo.loadLabel(packageManager).toString(), 30f).setTypeface(null, Typeface.BOLD)
        text("设置这台手机连接的家庭服务器。填写可信的 IP 或域名，可带端口。应用会使用 HTTPS，证书必须有效。")
        val current = prefs.getString("server", null)
        val field = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            hint = "192.0.2.1:8443 或 home.example.com"
            textSize = 16f
            setTextColor(colors.text)
            setHintTextColor(colors.muted)
            background = rounded(colors.background, 12).apply { setStroke(dp(1), colors.subtle) }
            setPadding(dp(12), dp(14), dp(12), dp(14))
            setText(current.orEmpty())
        }
        panel.addView(field)
        if (error.isNotEmpty()) text(error).setTextColor(Color.rgb(164, 49, 23))
        button("连接家庭服务器", primary = true) { button ->
            val origin = ServerOrigin.parse(field.text.toString().trim())
            if (origin == null) {
                field.error = "请填写有效的 IP 或域名，不含路径、参数或账号。仅支持 HTTPS。"
            } else if (origin != current) {
                val warning = if (current == null) "" else "\n\n切换后将清除本机的旧登录信息和本地提醒。"
                AlertDialog.Builder(this)
                    .setTitle(if (current == null) "信任这台家庭服务器？" else "切换家庭服务器？")
                    .setMessage(origin + "\n\n这台服务器将提供应用页面并接收登录信息。请向户主核实完整地址。" + warning)
                    .setNegativeButton("取消", null)
                    .setPositiveButton("确认连接") { _, _ ->
                        button.isEnabled = false
                        if (current == null) open(origin) else switchServer(origin)
                    }.show().apply {
                        getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(colors.primary)
                        getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(colors.muted)
                    }
            } else open(origin)
        }
        if (current != null) button("返回当前服务器") { open(current) }
        permissionHint = text("")
        button("通知权限") {
            if (Build.VERSION.SDK_INT >= 33 && !Reminders.enabled(this) && !prefs.getBoolean("asked", false)) {
                requestNotifications()
            } else startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        }
        if (Build.VERSION.SDK_INT >= 31) {
            button("精确闹钟权限") {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + packageName))
                if (intent.resolveActivity(packageManager) != null) startActivity(intent)
            }
        }
        text("在首页按返回键可重新设置。未授权精确闹钟时，系统可能延后提醒。", 13f)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(16), dp(28), dp(16), dp(28))
            setBackgroundColor(colors.background)
            addView(panel, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        }
        setContentView(ScrollView(this).apply { isFillViewport = true; addView(layout) })
        updatePermissionHint()
    }

    private fun switchServer(origin: String) {
        runCatching {
            check(Reminders.clear(this))
            WebStorage.getInstance().deleteAllData()
            val cookies = CookieManager.getInstance()
            cookies.removeAllCookies {
                if (isFinishing || isDestroyed) return@removeAllCookies
                cookies.flush()
                if (cookies.hasCookies()) configure("未能清理旧登录信息，请重试。") else open(origin)
            }
        }.onFailure { configure("旧登录信息或提醒清理失败，请重试。") }
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !prefs.getBoolean("asked", false)) {
            prefs.edit().putBoolean("asked", true).apply()
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 1) return
        val origin = afterPermission
        afterPermission = null
        if (origin != null) open(origin) else updatePermissionHint()
    }

    private fun updatePermissionHint() {
        permissionHint?.text = "系统通知 " + (if (Reminders.enabled(this)) "已开启" else "未开启") +
            "    精确闹钟 " + (if (Reminders.exact(this)) "已开启" else "未开启")
    }

    override fun onResume() {
        super.onResume()
        updatePermissionHint()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(origin: String) {
        prefs.edit().putString("server", origin).apply()
        // Wait for the first permission decision so the Web app sees the actual capability.
        if (Build.VERSION.SDK_INT >= 33 && !prefs.getBoolean("asked", false) && !Reminders.enabled(this)) {
            afterPermission = origin
            requestNotifications()
            return
        }
        permissionHint = null
        val page = WebView(this)
        page.setBackgroundColor((storedTheme() ?: AppTheme.GREEN).background)
        val endpoint = HousekeeperBridge()
        bridge = endpoint
        browser = page
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false)
        page.addJavascriptInterface(endpoint, "HousekeeperBridge")
        page.webViewClient = object : WebViewClient() {
            private fun trusted(url: String) = ServerOrigin.parse(url, false) == origin
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !request.isForMainFrame || !trusted(request.url.toString())

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (trusted(request.url.toString())) return null
                return WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), null)
            }

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (!trusted(url)) {
                    endpoint.active = false
                    view.stopLoading()
                    view.post { if (page === browser) configure("已阻止跳转到其他服务器。") }
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) view.post {
                    if (page === browser) configure("无法安全连接。请检查网络、服务器地址和 HTTPS 证书。")
                }
            }
        }
        setContentView(page)
        page.loadUrl(origin + "/")
    }

    inner class HousekeeperBridge {
        @Volatile var active = true
        private fun respond(block: () -> JSONObject): String {
            if (!active) return """{"ok":false}"""
            return runCatching { block().toString() }.getOrElse { """{"ok":false}""" }
        }

        @JavascriptInterface fun getPlatformInfo() = respond {
            JSONObject().put("platform", "android").put("shellVersion", "0.3.3")
                .put("webBundleVersion", "0.3.3").put("supportsNativeReminder", Reminders.enabled(this@MainActivity))
                .put("supportsOtaHotUpdate", true).put("exact", Reminders.exact(this@MainActivity))
        }
        @JavascriptInterface fun getTheme() = respond {
            JSONObject().put("theme", storedTheme()?.key.orEmpty())
        }
        @JavascriptInterface fun setTheme(value: String?) = respond {
            val colors = AppTheme.parse(value) ?: return@respond JSONObject().put("ok", false)
            val saved = storedTheme() == colors || prefs.edit().putString("theme", colors.key).commit()
            if (saved) runOnUiThread {
                if (active && bridge === this && !isFinishing && !isDestroyed) applyColors(colors)
            }
            JSONObject().put("ok", saved)
        }
        @JavascriptInterface fun showNotification(title: String, body: String) = respond {
            JSONObject().put("ok", Reminders.notify(this@MainActivity, title, body))
        }
        @JavascriptInterface fun scheduleLocalReminder(payloadJson: String) = respond {
            Reminders.schedule(this@MainActivity, payloadJson)
        }
        @JavascriptInterface fun cancelLocalReminder(id: String) = respond {
            JSONObject().put("ok", Reminders.cancel(this@MainActivity, id))
        }
        @JavascriptInterface fun clearReminders() = respond {
            JSONObject().put("ok", Reminders.clear(this@MainActivity))
        }
        @JavascriptInterface fun changeServer() = respond {
            // A page may request the native editor. It cannot supply the next origin.
            runOnUiThread {
                if (active && bridge === this && !isFinishing && !isDestroyed) configure()
            }
            JSONObject().put("ok", true)
        }
    }

    override fun onBackPressed() {
        val page = browser
        if (page == null) finish()
        else if (page.canGoBack()) page.goBack()
        else configure()
    }

    private fun close() {
        bridge?.active = false
        bridge = null
        val page = browser ?: return
        browser = null
        page.removeJavascriptInterface("HousekeeperBridge")
        page.stopLoading()
        (page.parent as? android.view.ViewGroup)?.removeView(page)
        page.destroy()
    }

    override fun onDestroy() {
        close()
        super.onDestroy()
    }
}

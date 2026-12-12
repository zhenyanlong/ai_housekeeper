package com.aihousekeeper.android

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.time.OffsetDateTime

private const val ACTION = "com.aihousekeeper.android.REMIND"
private const val CHANNEL = "household"
private const val CAPACITY = 250
private val idPattern = Regex("[a-zA-Z0-9_-]{1,100}")

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION) {
            val id = intent.data?.lastPathSegment ?: return
            Reminders.fire(context, id)
        } else {
            Reminders.restore(context)
        }
    }
}

internal object Reminders {
    private fun appName(context: Context) = context.applicationInfo.loadLabel(context.packageManager).toString()
    private fun storage(context: Context) = context.getSharedPreferences("reminders", Context.MODE_PRIVATE)
    private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private fun alarms(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    fun exact(context: Context) = Build.VERSION.SDK_INT < 31 || alarms(context).canScheduleExactAlarms()

    fun enabled(context: Context): Boolean {
        val manager = manager(context)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, appName(context) + " · 家庭提醒", NotificationManager.IMPORTANCE_HIGH))
        return manager.areNotificationsEnabled() && manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE &&
            (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    }

    @Synchronized
    fun notify(context: Context, title: String, body: String, tag: String = "live"): Boolean {
        if (!enabled(context)) return false
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title.ifBlank { appName(context) }.take(100))
            .setContentText(body.take(500))
            .setStyle(Notification.BigTextStyle().bigText(body.take(500)))
            .setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .build()
        manager(context).notify(tag, 1, notification)
        return true
    }

    private fun operation(context: Context, id: String): PendingIntent {
        val intent = Intent(context, ReminderReceiver::class.java)
            .setAction(ACTION).setData(Uri.parse("housekeeper://reminder/" + id))
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    private fun install(context: Context, id: String, at: Long): Boolean {
        val manager = alarms(context)
        val operation = operation(context, id)
        if (exact(context)) {
            try {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, operation)
                return true
            } catch (_: SecurityException) {
                // Permission may have been revoked since the last check.
            }
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, operation)
        return false
    }

    @Synchronized
    fun schedule(context: Context, raw: String): JSONObject {
        require(raw.length <= 8192 && enabled(context))
        val payload = JSONObject(raw)
        val id = payload.getString("id")
        val at = OffsetDateTime.parse(payload.getString("triggerAtIso")).toInstant().toEpochMilli()
        val prefs = storage(context)
        require(idPattern.matches(id) && at > System.currentTimeMillis())
        require(prefs.contains(id) || prefs.all.size < CAPACITY)
        val saved = JSONObject().put("at", at)
            .put("title", payload.getString("title").take(100))
            .put("body", payload.getString("body").take(500))
        if (prefs.contains(id)) fire(context, id)
        val precise = install(context, id, at)
        if (!prefs.edit().putString(id, saved.toString()).commit()) {
            alarms(context).cancel(operation(context, id))
            return JSONObject().put("ok", false)
        }
        return JSONObject().put("ok", true).put("nativeId", id).put("exact", precise)
    }

    @Synchronized
    fun cancel(context: Context, id: String): Boolean {
        if (!idPattern.matches(id)) return false
        alarms(context).cancel(operation(context, id))
        // A due item leaves the web queue before an inexact alarm necessarily fires.
        // Preserve already posted notifications until the user sees them or signs out.
        fire(context, id)
        return storage(context).edit().remove(id).commit()
    }

    @Synchronized
    fun clear(context: Context): Boolean {
        val prefs = storage(context)
        prefs.all.keys.forEach { alarms(context).cancel(operation(context, it)) }
        manager(context).cancelAll()
        return prefs.edit().clear().commit()
    }

    @Synchronized
    fun fire(context: Context, id: String) {
        val prefs = storage(context)
        val raw = prefs.getString(id, null) ?: return
        runCatching {
            val data = JSONObject(raw)
            // Ignore stale broadcasts after replacing a reminder.
            val lateness = System.currentTimeMillis() - data.getLong("at")
            if (lateness < 0) return
            prefs.edit().remove(id).apply()
            if (lateness < 24L * 3600 * 1000) notify(context, data.getString("title"), data.getString("body"), id)
        }
    }

    @Synchronized
    fun restore(context: Context) {
        val prefs = storage(context)
        prefs.all.forEach { (id, raw) ->
            runCatching {
                val at = JSONObject(raw as String).getLong("at")
                if (at > System.currentTimeMillis()) install(context, id, at) else fire(context, id)
            }
        }
    }
}

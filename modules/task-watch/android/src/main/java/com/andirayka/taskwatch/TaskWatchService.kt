package com.andirayka.taskwatch

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Watches one task the user started. It asks the server for the status every two seconds and
 * stops as soon as there is nothing left to wait for. This is polling, not a push: it ends
 * with the app process, and nothing restarts it.
 */
class TaskWatchService : Service() {
  companion object {
    const val EXTRA_URL = "statusUrl"
    const val ONGOING_ID = 1
    const val ALERT_ID = 2
    private const val PROGRESS_CHANNEL = "progress"
    private const val ALERT_CHANNEL = "approval"
    private const val POLL_MS = 2000L
  }

  @Volatile private var watcher: Thread? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val url = intent?.getStringExtra(EXTRA_URL)
    if (url == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    createChannels()
    val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    ServiceCompat.startForeground(this, ONGOING_ID, ongoing("Working…"), type)
    watcher = thread(start = false) { watch(url, startId) }.also { it.start() }
    return START_NOT_STICKY
  }

  /** Android 15 and later: a dataSync service gets 6 hours a day, then must stop. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    watcher = null
  }

  private fun watch(url: String, startId: Int) {
    var shown = "Working…"
    // A newer start replaces `watcher`, and this thread ends.
    while (watcher === Thread.currentThread()) {
      val status = fetch(url)
      if (watcher !== Thread.currentThread()) return
      val state = status?.optString("state")
      var text = "Can't reach the server. Retrying…"
      when (state) {
        null -> {}
        "running" -> text = "Working…"
        "awaiting_approval" -> {
          text = "Waiting for your approval"
          if (!appIsOnScreen()) {
            // The alert carries no details of the action: it may show on a locked screen.
            alert("Approval needed", "Open the app to review the action.", status.optLong("expiresInMs"))
            stopSelf(startId)
            return
          }
        }
        else -> {
          if (!appIsOnScreen() && state != "gone") alert("Task finished", "Open the app to see the result.", 0)
          stopSelf(startId)
          return
        }
      }
      if (text != shown) {
        shown = text
        notify(ONGOING_ID, ongoing(text))
      }
      try {
        Thread.sleep(POLL_MS)
      } catch (e: InterruptedException) {
        return
      }
    }
  }

  private fun fetch(url: String): JSONObject? {
    return try {
      val connection = URL(url).openConnection() as HttpURLConnection
      connection.connectTimeout = 4000
      connection.readTimeout = 4000
      try {
        if (connection.responseCode == 404) return JSONObject().put("state", "gone")
        if (connection.responseCode != 200) return null
        JSONObject(connection.inputStream.bufferedReader().readText())
      } finally {
        connection.disconnect()
      }
    } catch (e: IOException) {
      null
    } catch (e: org.json.JSONException) {
      null
    }
  }

  private fun appIsOnScreen(): Boolean {
    val info = RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun createChannels() {
    val manager = NotificationManagerCompat.from(this)
    manager.createNotificationChannel(
      NotificationChannelCompat.Builder(PROGRESS_CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
        .setName("Task progress").build()
    )
    manager.createNotificationChannel(
      NotificationChannelCompat.Builder(ALERT_CHANNEL, NotificationManagerCompat.IMPORTANCE_HIGH)
        .setName("Approval needed").build()
    )
  }

  private fun openApp(): PendingIntent {
    val intent = packageManager.getLaunchIntentForPackage(packageName)!!
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  private fun builder(channel: String, title: String, text: String) =
    NotificationCompat.Builder(this, channel)
      .setSmallIcon(R.drawable.ic_task_watch)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(openApp())
      .setOnlyAlertOnce(true)

  private fun ongoing(text: String) =
    builder(PROGRESS_CHANNEL, "Agent task", text)
      .setOngoing(true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()

  private fun alert(title: String, text: String, timeoutMs: Long) {
    val alert = builder(ALERT_CHANNEL, title, text).setAutoCancel(true)
    // Disappears when the approval can no longer be given.
    if (timeoutMs > 0) alert.setTimeoutAfter(timeoutMs)
    notify(ALERT_ID, alert.build())
  }

  private fun notify(id: Int, notification: android.app.Notification) {
    val manager = NotificationManagerCompat.from(this)
    // Without the permission the service still runs, but the user is not told.
    if (manager.areNotificationsEnabled()) {
      @Suppress("MissingPermission")
      manager.notify(id, notification)
    }
  }
}

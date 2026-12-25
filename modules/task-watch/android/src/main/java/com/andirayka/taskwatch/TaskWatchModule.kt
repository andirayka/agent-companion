package com.andirayka.taskwatch

import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TaskWatchModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("TaskWatch")

    Function("start") { statusUrl: String ->
      val intent = Intent(context, TaskWatchService::class.java).putExtra(TaskWatchService.EXTRA_URL, statusUrl)
      ContextCompat.startForegroundService(context, intent)
    }

    Function("clearAlert") {
      NotificationManagerCompat.from(context).cancel(TaskWatchService.ALERT_ID)
    }
  }
}

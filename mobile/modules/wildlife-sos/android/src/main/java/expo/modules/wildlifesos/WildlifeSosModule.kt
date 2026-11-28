package expo.modules.wildlifesos

import android.app.StatusBarManager
import android.content.ComponentName
import android.graphics.drawable.Icon
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WildlifeSosModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WildlifeSos")
    Events("onActivation")

    Function("consumeActivation") { SosActivation.consume() }
    OnActivityEntersForeground { sendEvent("onActivation") }
    OnNewIntent { sendEvent("onActivation") }

    AsyncFunction("addTile") { label: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || activity == null) {
        promise.resolve("manual")
      } else {
        val statusBar = activity.getSystemService(StatusBarManager::class.java)
        if (statusBar == null) {
          promise.resolve("manual")
        } else {
          statusBar.requestAddTileService(
            ComponentName(activity, WildlifeSosTile::class.java),
            label,
            Icon.createWithResource(activity, R.drawable.ic_wildlife_sos),
            activity.mainExecutor
          ) { result ->
            promise.resolve(when (result) {
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED,
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> "added"
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> "dismissed"
              else -> "manual"
            })
          }
        }
      }
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
  }
}

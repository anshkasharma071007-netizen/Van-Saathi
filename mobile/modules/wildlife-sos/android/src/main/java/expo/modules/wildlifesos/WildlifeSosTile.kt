package expo.modules.wildlifesos

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import java.util.concurrent.atomic.AtomicLong

internal object SosActivation {
  private val activatedAt = AtomicLong(-1)

  fun mark() {
    activatedAt.set(SystemClock.elapsedRealtime())
  }

  fun consume(): Boolean {
    val timestamp = activatedAt.getAndSet(-1)
    return timestamp >= 0 && SystemClock.elapsedRealtime() - timestamp <= 60_000
  }
}

class SosEntryActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (savedInstanceState == null && launch != null) {
      SosActivation.mark()
      startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }
    finish()
  }
}

class WildlifeSosTile : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      updateTile()
    }
  }

  @Suppress("DEPRECATION")
  override fun onClick() {
    super.onClick()
    val open = Runnable {
      val intent = Intent(this, SosEntryActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startActivityAndCollapse(PendingIntent.getActivity(
          this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT
        ))
      } else {
        startActivityAndCollapse(intent)
      }
    }
    if (isLocked) unlockAndRun(open) else open.run()
  }
}

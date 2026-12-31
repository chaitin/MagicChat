package cloud.baizhi.chat

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import cloud.baizhi.rtc.RTCIncomingPushReceiver

/** Only compiled into rtcE2e; the receiver requires the current build's nonce. */
class RTCAppTestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getStringExtra("nonce") != BuildConfig.RTC_E2E_NONCE) return
        when (intent.getStringExtra("operation")) {
            "incoming" -> {
                RTCIncomingPushReceiver().onReceive(context,
                    Intent().putExtra("payload", intent.getStringExtra("payload")))
                resultData = "incoming-dispatched"
            }
            "answer" -> context.getSystemService(NotificationManager::class.java)
                .activeNotifications.single { it.id == 49211 }.notification.actions
                .single { it.actionIntent.isActivity }.actionIntent.send()
            "probe" -> {
                val active = context.getSystemService(NotificationManager::class.java).activeNotifications
                val preferences = context.getSharedPreferences("rtc_system", 0)
                resultData = "incoming=${active.any { it.id == 49211 }},ongoing=${active.any { it.id == 49210 }},stored=${preferences.contains("incoming")},action=${preferences.contains("action")},count=${active.size}"
            }
        }
    }
}

package cloud.baizhi.rtc

import android.app.*
import android.content.*
import android.net.Uri
import android.os.Build
import org.json.JSONObject

internal object RTCIncomingNotification {
    fun show(context: Context, name: String, expires: Double) {
        RTCBridge.armIncomingDeadline(context, RTCBridge.activeCallUUID, expires.toLong())
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel =
            NotificationChannel("rtc_incoming_calls", "通话邀请", NotificationManager.IMPORTANCE_HIGH)
        channel.setSound(
            android.media.RingtoneManager.getDefaultUri(
                android.media.RingtoneManager.TYPE_RINGTONE
            ),
            android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build(),
        )
        channel.enableVibration(true)
        manager.createNotificationChannel(channel)
        val uuid = RTCBridge.activeCallUUID
        fun action(answer: Boolean): PendingIntent {
            if (answer) {
                val launch = Intent(context, RTCIncomingCallActivity::class.java)
                launch
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .setAction("cloud.baizhi.rtc.ANSWER.$uuid")
                    .putExtra("rtcAction", "answer")
                    .putExtra("rtcCallUUID", uuid)
                return PendingIntent.getActivity(
                    context,
                    2,
                    launch,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
            }
            val intent =
                Intent(context, RTCCallActionReceiver::class.java)
                    .putExtra("scope", RTCBridge.activeScope)
                    .putExtra("id", RTCBridge.activeId)
                    .putExtra("call_uuid", uuid)
                    .putExtra("action", "end")
                    .setData(Uri.parse("magicchat://rtc/$uuid/end"))
            return PendingIntent.getBroadcast(
                context,
                0,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
        val open = PendingIntent.getActivity(
            context,
            1,
            Intent(context, RTCIncomingCallActivity::class.java)
                .setAction("cloud.baizhi.rtc.INCOMING.$uuid")
                .putExtra("rtcCallUUID", uuid)
                .putExtra("rtcCallerName", name)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder =
            Notification.Builder(context, "rtc_incoming_calls")
                .setSmallIcon(android.R.drawable.sym_call_incoming)
                .setContentTitle(name)
                .setContentText("即应通话邀请")
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(open)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter((expires.toLong() - System.currentTimeMillis()).coerceIn(1, 30000))
        val fullScreen = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
        // Android rejects incoming CallStyle without a foreground service,
        // user-initiated job or full-screen intent. Ringing must not start a
        // microphone service, so retain ordinary actionable notifications when
        // full-screen permission is unavailable.
        if (Build.VERSION.SDK_INT >= 31 && fullScreen)
            builder.setStyle(
                Notification.CallStyle.forIncomingCall(
                    Person.Builder().setName(name).build(),
                    action(false),
                    action(true),
                )
            )
        else {
            builder.addAction(Notification.Action.Builder(null, "接听", action(true)).build())
            builder.addAction(Notification.Action.Builder(null, "拒绝", action(false)).build())
        }
        if (fullScreen)
            builder.setFullScreenIntent(open, true)
        val notification = builder.build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        manager.notify(49211, notification)
    }

    fun end(context: Context, uuid: String) {
        if (RTCBridge.activeCallUUID != uuid) return
        RTCTelecom.end(uuid)
        context.getSystemService(NotificationManager::class.java).cancel(49211)
        context.stopService(Intent(context, RTCCallService::class.java))
        RTCBridge.activeScope = ""
        RTCBridge.activeId = ""
        RTCBridge.activeCallUUID = ""
        RTCBridge.phase = ""
        RTCBridge.pushGrant = ""
        RTCBridge.pushRoute = ""
        RTCBridge.pushExpires = 0L
        RTCBridge.clearIncomingDeadline()
        context.getSharedPreferences("rtc_system", 0).edit().apply {
            remove("incoming")
            // A local rejection can precede JS and the business cancellation.
            // Retain the same bounded tombstone as a remote cancellation so a
            // queued duplicate cannot ring this invitation again.
            if (uuid.isNotEmpty())
                putLong("cancelled_$uuid", System.currentTimeMillis() + 30000)
        }.apply()
    }
}

/** Explicit same-UID delivery from the vendor receiver; works before JS starts. */
class RTCIncomingPushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val data =
            runCatching { JSONObject(intent.getStringExtra("payload") ?: return) }.getOrNull()
                ?: return
        val uuid = data.optString("call_uuid")
        if (runCatching { java.util.UUID.fromString(uuid) }.isFailure) return
        synchronized(RTCBridge.stateLock) {
            RTCBridge.restore(context)
            val prefs = context.getSharedPreferences("rtc_system", 0)
            if (data.optString("event") == "rtc.invitation.cancelled") {
                prefs.edit().putLong("cancelled_$uuid", System.currentTimeMillis() + 30000).apply()
                if (RTCBridge.phase == "ringing") RTCIncomingNotification.end(context, uuid)
                return
            }
            if (prefs.getLong("cancelled_$uuid", 0) > System.currentTimeMillis()) return
            val expired =
                prefs.all
                    .filter {
                        it.key.startsWith("cancelled_") &&
                            (it.value as? Long ?: 0) <= System.currentTimeMillis()
                    }
                    .keys
            if (expired.isNotEmpty()) prefs.edit().apply { expired.forEach { remove(it) } }.apply()
            val expires = data.optLong("call_expires_at")
            if (!RTCBridge.validIncoming(data)) return
            if (RTCBridge.activeCallUUID.isNotEmpty()) return
            context
                .getSharedPreferences("rtc_system", 0)
                .edit()
                .putString("incoming", data.toString())
                .apply()
            RTCBridge.restore(context)
            RTCBridge.phase = "ringing"
            RTCBridge.action(context, "", uuid, "incoming")
            RTCTelecom.sync(context, uuid, "即应来电", "ringing", expires.toDouble())
            RTCIncomingNotification.show(context, "即应来电", expires.toDouble())
        }
    }
}

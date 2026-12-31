package cloud.baizhi.rtc

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.OutcomeReceiver
import android.telecom.*

/** Android owns the system call; business admission still owns media access. */
internal object RTCTelecom {
    private val handler = Handler(Looper.getMainLooper())
    private var requested = ""
    private var connection: RTCConnection? = null
    private var latestPhase = ""

    private fun handle(context: Context) =
        PhoneAccountHandle(ComponentName(context, RTCConnectionService::class.java), "magicchat")

    fun sync(context: Context, uuid: String, name: String, phase: String, expires: Double) {
        latestPhase = phase
        if (phase == "ended") {
            end(uuid)
            return
        }
        if (requested == uuid) {
            if (phase == "connected") handler.post { connection?.setActive() }
            return
        }
        if (requested.isNotEmpty()) end(requested)
        requested = uuid
        runCatching {
                val telecom = context.getSystemService(TelecomManager::class.java)
                val account = handle(context)
                telecom.registerPhoneAccount(
                    PhoneAccount.builder(account, "即应")
                        .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                        .setSupportedUriSchemes(listOf(PhoneAccount.SCHEME_SIP))
                        .build()
                )
                val extras =
                    Bundle().apply {
                        putString("call_uuid", uuid)
                        putString("name", name)
                    }
                if (phase == "ringing") telecom.addNewIncomingCall(account, extras)
                else
                    telecom.placeCall(
                        Uri.fromParts("sip", uuid, null),
                        Bundle().apply {
                            putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, account)
                            putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, extras)
                        },
                    )
            }
            .onFailure { requested = "" }
        if (phase == "ringing")
            handler.postDelayed(
                {
                    synchronized(RTCBridge.stateLock) {
                        if (requested == uuid && latestPhase == "ringing") {
                            end(uuid)
                            context
                                .getSystemService(android.app.NotificationManager::class.java)
                                .cancel(49211)
                        }
                    }
                },
                (expires.toLong() - System.currentTimeMillis()).coerceIn(1, 30000),
            )
    }

    fun create(context: Context, request: ConnectionRequest, incoming: Boolean): Connection {
        val uuid =
            request.extras?.getString("call_uuid") ?: request.address?.schemeSpecificPart.orEmpty()
        synchronized(RTCBridge.stateLock) {
            if (uuid.isEmpty() || requested != uuid || RTCBridge.activeCallUUID != uuid)
                return Connection.createFailedConnection(DisconnectCause(DisconnectCause.CANCELED))
            return RTCConnection(context.applicationContext, uuid).apply {
                connectionProperties = Connection.PROPERTY_SELF_MANAGED
                connectionCapabilities = Connection.CAPABILITY_MUTE
                setAudioModeIsVoip(true)
                setAddress(Uri.fromParts("sip", uuid, null), TelecomManager.PRESENTATION_ALLOWED)
                setCallerDisplayName(
                    request.extras?.getString("name") ?: "即应通话",
                    TelecomManager.PRESENTATION_ALLOWED,
                )
                connection = this
                if (latestPhase == "connected") setActive()
                else if (incoming) setRinging() else setDialing()
            }
        }
    }

    fun end(uuid: String) {
        if (requested != uuid) return
        requested = ""
        val old = connection
        connection = null
        handler.post {
            old?.setDisconnected(DisconnectCause(DisconnectCause.LOCAL))
            old?.destroy()
        }
    }

    fun speaker(enabled: Boolean, completed: (Boolean) -> Unit) {
        handler.post {
            synchronized(RTCBridge.stateLock) {
                val call = connection
                if (call == null) completed(false)
                else call.selectSpeaker(enabled) { success ->
                    completed(success && connection === call)
                }
            }
        }
    }
}

internal class RTCConnection(
    private val context: Context, private val uuid: String,
    private val endpointRequest: ((CallEndpoint, (Boolean) -> Unit) -> Unit)? = null,
) :
    Connection() {
    private var lastMuted: Boolean? = null
    private var endpoints: List<CallEndpoint> = emptyList()
    private var routeGeneration = 0L

    fun selectSpeaker(enabled: Boolean, completed: (Boolean) -> Unit) {
        val generation = ++routeGeneration
        if (RTCBridge.activeCallUUID != uuid) { completed(false); return }
        if (Build.VERSION.SDK_INT >= 34) {
            val endpoint =
                endpoints.firstOrNull {
                    it.endpointType ==
                        if (enabled) CallEndpoint.TYPE_SPEAKER else CallEndpoint.TYPE_EARPIECE
                } ?: run { completed(false); return }
            val handler = Handler(Looper.getMainLooper())
            var finished = false
            var timeout: Runnable? = null
            fun finish(success: Boolean) {
                synchronized(RTCBridge.stateLock) {
                    if (finished) return
                    finished = true
                    timeout?.let { handler.removeCallbacks(it) }
                    completed(success && RTCBridge.activeCallUUID == uuid && generation == routeGeneration &&
                        endpoints.any { it.identifier == endpoint.identifier })
                }
            }
            timeout = Runnable { finish(false) }
            handler.postDelayed(timeout, 3000)
            try {
                if (endpointRequest != null) endpointRequest.invoke(endpoint) { finish(it) }
                else requestCallEndpointChange(endpoint, context.mainExecutor,
                    object : OutcomeReceiver<Void, CallEndpointException> {
                        override fun onResult(result: Void?) = finish(true)
                        override fun onError(error: CallEndpointException) = finish(false)
                    })
            } catch (_: Exception) { finish(false) }
        } else {
            try {
                setAudioRoute(if (enabled) CallAudioState.ROUTE_SPEAKER else CallAudioState.ROUTE_EARPIECE)
                completed(true)
            } catch (_: Exception) { completed(false) }
        }
    }

    override fun onAvailableCallEndpointsChanged(availableEndpoints: List<CallEndpoint>) {
        endpoints = availableEndpoints
    }

    override fun onMuteStateChanged(isMuted: Boolean) {
        changedMute(isMuted)
    }

    private fun changedMute(muted: Boolean) {
        val previous = lastMuted
        lastMuted = muted
        if (previous != null && previous != muted) action(if (muted) "mute" else "unmute")
    }

    private fun action(name: String) {
        synchronized(RTCBridge.stateLock) {
            if (RTCBridge.activeCallUUID != uuid) return
            RTCBridge.action(context, RTCBridge.activeScope, RTCBridge.activeId, name)
        }
    }

    override fun onAnswer() = onAnswer(0)

    override fun onAnswer(videoState: Int) {
        // Launch before JS requests microphone/camera or starts a foreground service.
        if (!RTCBridge.answer(context, uuid)) return
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            runCatching { context.startActivity(it) }
        }
    }

    override fun onReject() {
        action("end")
        synchronized(RTCBridge.stateLock) { RTCIncomingNotification.end(context, uuid) }
    }

    override fun onDisconnect() {
        action("end")
        synchronized(RTCBridge.stateLock) { RTCIncomingNotification.end(context, uuid) }
    }

    override fun onCallAudioStateChanged(state: CallAudioState) {
        if (Build.VERSION.SDK_INT < 34) changedMute(state.isMuted)
    }
}

class RTCConnectionService : ConnectionService() {
    override fun onCreateIncomingConnection(
        account: PhoneAccountHandle,
        request: ConnectionRequest,
    ): Connection = RTCTelecom.create(this, request, true)

    override fun onCreateOutgoingConnection(
        account: PhoneAccountHandle,
        request: ConnectionRequest,
    ): Connection = RTCTelecom.create(this, request, false)
}

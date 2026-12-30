package cloud.baizhi.sdk

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.magicchat.sdk.AccountStore
import com.magicchat.sdk.Engine
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MagicChatSDKModule : Module() {
  private val engines = mutableMapOf<String, Engine>()
  private var connectivity: ConnectivityManager? = null
  @Volatile private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var destroyed = false
  private var resetOffered = false
  private var productReady = false
  private fun productBuild() = context().packageName in setOf("cloud.baizhi.chat", "cloud.baizhi.chat.sdkcandidate")

  @Synchronized
  private fun prepareProduct(confirmed: Boolean): String {
    check(productBuild() && !LegacyPreflight.ENABLED && !destroyed && engines.isEmpty()) { "reset_unavailable" }
    if (productReady) return "ready"
    check(!confirmed || resetOffered) { "reset_not_offered" }
    // 在允许不可逆操作之前，至少确认 SDK 原生引擎可加载。
    Class.forName(Engine::class.java.name, true, Engine::class.java.classLoader)
    val result = AndroidLegacyStorage(context()).run(confirmed)
    resetOffered = result == "consent" || result == "interrupted"
    productReady = result == "ready"
    return result
  }

  private fun context() = checkNotNull(appContext.reactContext?.applicationContext) {
    "sdk_unavailable"
  }

  @Synchronized
  private fun watchNetwork() {
    if (networkCallback != null) return
    val manager = appContext.reactContext?.getSystemService(ConnectivityManager::class.java) ?: return
    fun publish(available: Boolean) {
      sendEvent("onNetworkAvailable", mapOf("available" to available))
    }
    val callback = object : ConnectivityManager.NetworkCallback() {
      private var current: Network? = null
      private var validated = false

      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        if (networkCallback !== this) return
        val usable = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        // 私有服务器不要求公网探测成功。若建链比 DNS 就绪更早，验证转为成功时再唤醒一次。
        val wake = network != current || (usable && !validated)
        current = network
        validated = usable
        if (wake) publish(true)
      }

      override fun onLost(network: Network) {
        if (networkCallback !== this || network != current) return
        current = null
        validated = false
        publish(false)
      }
    }
    networkCallback = callback
    try {
      // 无默认网络时注册不会收到 onLost，补齐初始状态。
      if (manager.activeNetwork == null) publish(false)
      manager.registerDefaultNetworkCallback(callback)
      connectivity = manager
    } catch (_: RuntimeException) {
      // 系统拒绝注册时仍使用前台定时复核。
      networkCallback = null
    }
  }

  @Synchronized
  private fun stopWatchingNetwork() {
    val callback = networkCallback ?: return
    networkCallback = null
    try {
      connectivity?.unregisterNetworkCallback(callback)
    } catch (_: IllegalArgumentException) {
      // 系统可能已经回收了回调。
    } finally {
      connectivity = null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("MagicChatSDK")
    AsyncFunction("prepareProduct") Coroutine { confirmed: Boolean ->
      withContext(Dispatchers.IO) {
        try { prepareProduct(confirmed) }
        catch (_: Exception) { "blocked" }
        catch (_: LinkageError) { "blocked" }
      }
    }
    AsyncFunction("inspectLegacy") Coroutine { official: String ->
      withContext(Dispatchers.IO) {
        val ctx = context()
        check(LegacyPreflight.ENABLED && ctx.packageName == "cloud.baizhi.chat") { "preflight_disabled" }
        check(synchronized(engines) { !destroyed && engines.isEmpty() }) { "sdk_busy" }
        LegacyPreflight.read(ctx.applicationInfo.dataDir, official, java.time.Year.now(java.time.ZoneOffset.UTC).value)
      }
    }
    Events("onFrame", "onSpeech", "onNetworkAvailable")
    Constant("supportsNetworkRecovery") { true }
    OnStartObserving("onNetworkAvailable") { watchNetwork() }
    OnStopObserving("onNetworkAvailable") { stopWatchingNetwork() }
    AsyncFunction("releaseAppFile") Coroutine { uri: String -> withContext(Dispatchers.IO) { AppReads.releaseFile(uri, context().cacheDir) } }
    AsyncFunction("readAppData") Coroutine { id: String, operation: String, value: String? ->
      val engine = checkNotNull(synchronized(engines) { engines[id] }) { "closed" }
      val response = withContext(Dispatchers.IO) { AppReads.read(engine, operation, value, context().cacheDir) }
      if (!synchronized(engines) { !destroyed && engines[id] === engine }) {
        if (operation == "documentDownload" || operation == "documentOriginal") AppReads.releaseFile(response, context().cacheDir)
        error("closed")
      }
      response
    }
    AsyncFunction("openSpeech") { id: String, stream: String ->
      val engine = checkNotNull(synchronized(engines) { engines[id] })
      engine.openSpeech(stream) { frame ->
        if (synchronized(engines) { !destroyed && engines[id] === engine }) {
          sendEvent("onSpeech", mapOf("id" to id, "stream" to stream, "frame" to frame))
        }
      }
    }
    AsyncFunction("writeSpeech") { id: String, stream: String, pcm: ByteArray ->
      checkNotNull(synchronized(engines) { engines[id] }).writeSpeech(stream, pcm)
    }
    AsyncFunction("closeSpeech") { id: String, stream: String ->
      synchronized(engines) { engines[id] }?.closeSpeech(stream)
      Unit
    }
    AsyncFunction("accountKey") { server: String, url: String, user: String ->
      AccountStore.accountKey(server, url, user)
    }
    AsyncFunction("listAccounts") { AccountStore.listAccounts(context()) }
    AsyncFunction("canOpenOffline") { key: String -> AccountStore.canOpenOffline(context(), key) }
    AsyncFunction("loadAccount") { key: String -> AccountStore.loadAccount(context(), key) }
    AsyncFunction("saveAccount") { key: String, metadata: String ->
      AccountStore.saveAccount(context(), key, metadata)
    }
    AsyncFunction("removeAccount") { key: String, forget: Boolean ->
      AccountStore.removeAccount(context(), key, forget)
    }
    AsyncFunction("logoutSaved") Coroutine { key: String, lastUsedAt: Long ->
      withContext(Dispatchers.IO) { AccountStore.logoutSaved(context(), key, lastUsedAt) }
    }
    AsyncFunction("openEngine") { id: String, server: String, url: String, user: String, session: String? ->
      check(!LegacyPreflight.ENABLED) { "preflight_only" }
      val ctx = context()
      synchronized(engines) {
        check(!productBuild() || productReady) { "reset_required" }
        check(!destroyed && !engines.containsKey(id)) { "sdk_busy" }
        engines[id] = Engine(ctx, server, url, user, session) { frame ->
          val active = synchronized(engines) { !destroyed && engines.containsKey(id) }
          if (active) sendEvent("onFrame", mapOf("id" to id, "frame" to frame))
        }
      }
    }
    AsyncFunction("post") { id: String, frame: String ->
      checkNotNull(synchronized(engines) { engines[id] }).post(frame)
    }
    AsyncFunction("close") { id: String ->
      // 关闭回执仍需转发给原实例，不能由当前活动账号接收。
      synchronized(engines) { engines[id] }?.close()
      Unit
    }
    AsyncFunction("release") { id: String ->
      synchronized(engines) { engines.remove(id) }?.close()
      Unit
    }
    OnDestroy {
      stopWatchingNetwork()
      val pending = synchronized(engines) {
        destroyed = true
        engines.values.toList().also { engines.clear() }
      }
      pending.forEach { it.close() }
    }
  }
}

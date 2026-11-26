package com.xiaoyun.mesh

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.util.concurrent.ConcurrentHashMap

/** The operating system chooses interfaces. The shared policy decides when they can run the household. */
internal class HouseholdNetwork(context: Context, private val changed: () -> Unit) {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val recoveryPeers = ConcurrentHashMap<String, String>()
    @Volatile private var recoveryDiscovery: NsdManager.DiscoveryListener? = null
    private val prefs = context.getSharedPreferences("private", Context.MODE_PRIVATE)
    private val kernel by lazy {
        fun asset(name: String) = context.assets.open("core/$name").bufferedReader().use { it.readText() }
        MeshKernel(asset("mesh-rules.js"), asset("video-clip-gate.js"), asset("household-assist.js"))
    }
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = changed()
        override fun onLost(network: Network) = changed()
        override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = changed()
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = changed()
    }
    @Volatile var status = JSONObject().put("phase", "checking").put("revision", 0)
        private set
    val paused get() = status.optString("phase") != "ready"

    fun start() {
        val networks = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .build()
        manager.registerNetworkCallback(networks, callback)
    }

    fun close() {
        discoverForRecovery(false)
        runCatching { manager.unregisterNetworkCallback(callback) }
    }

    fun recoveryAddresses(): List<String> = recoveryPeers.values.toList()

    /** Browse only. The paused node cannot advertise itself or synchronize household data. */
    @Synchronized fun discoverForRecovery(enabled: Boolean) {
        val previous = recoveryDiscovery
        if (!enabled) {
            recoveryDiscovery = null
            previous?.let { runCatching { nsd.stopServiceDiscovery(it) } }
            recoveryPeers.clear()
            return
        }
        if (previous != null) return
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onStopDiscoveryFailed(type: String, error: Int) {}
            override fun onStartDiscoveryFailed(type: String, error: Int) {
                synchronized(this@HouseholdNetwork) {
                    if (recoveryDiscovery === this) recoveryDiscovery = null
                }
            }
            override fun onServiceLost(service: NsdServiceInfo) {
                synchronized(this@HouseholdNetwork) {
                    if (recoveryDiscovery === this) recoveryPeers.remove(service.serviceName)
                }
            }
            override fun onServiceFound(service: NsdServiceInfo) {
                val discovery = this
                if (recoveryDiscovery !== discovery) return
                runCatching {
                    nsd.resolveService(service, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, error: Int) {}
                        override fun onServiceResolved(info: NsdServiceInfo) {
                            val host = info.host as? Inet4Address ?: return
                            if (host.isLoopbackAddress || !host.isSiteLocalAddress || info.port !in 1..65535) return
                            synchronized(this@HouseholdNetwork) {
                                if (recoveryDiscovery === discovery)
                                    recoveryPeers[info.serviceName] = "http://${host.hostAddress}:${info.port}"
                            }
                        }
                    })
                }
            }
        }
        recoveryDiscovery = listener
        runCatching { nsd.discoverServices("_xiaoyun._tcp.", NsdManager.PROTOCOL_DNS_SD, listener) }
            .onFailure { recoveryDiscovery = null }
    }

    private fun localNetwork(): JSONObject? {
        val active = manager.activeNetwork
        val candidates = (listOfNotNull(active) + manager.allNetworks).distinct()
        for (network in candidates) {
            val caps = manager.getNetworkCapabilities(network) ?: continue
            val kind = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "ethernet"
                else -> continue
            }
            val links = manager.getLinkProperties(network) ?: continue
            val local = links.linkAddresses.firstOrNull {
                val address = it.address
                address is Inet4Address && !address.isLinkLocalAddress && !address.isLoopbackAddress &&
                    !address.isAnyLocalAddress && it.prefixLength in 1..32
            } ?: continue
            val prefix = local.prefixLength
            val bytes = local.address.address
            val subnet = bytes.mapIndexed { index, byte ->
                val bits = (prefix - index * 8).coerceIn(0, 8)
                (byte.toInt() and 255) and ((255 shl (8 - bits)) and 255)
            }.joinToString(".") + "/$prefix"
            val gateway = links.routes.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address }
                ?.gateway?.hostAddress.orEmpty()
            val ssid = (caps.transportInfo as? WifiInfo)?.ssid.orEmpty()
                .trim('"').takeUnless { it == "<unknown ssid>" }.orEmpty()
            return JSONObject().put("transport", kind).put("subnet", subnet)
                .put("gateway", gateway).put("ssid", ssid)
        }
        return null
    }

    /** Run only on the service's lifecycle executor. */
    fun refresh(established: Boolean, decision: String = "", revision: Int = -1): Boolean {
        val previous = status
        val approved = prefs.getString("approvedHouseholdNetwork", null)?.let(::JSONObject)
        val current = localNetwork()
        if (decision.isNotEmpty()) {
            require(previous.optInt("revision") == revision && previous.optString("phase") in setOf("confirm", "repair") &&
                previous.optJSONObject("current")?.toString() == current?.toString()) { "网络又发生了变化，请重新确认。" }
            require(decision != "change" || current != null) { "当前网络没有可用的局域网 IPv4 地址，请先修复连接。" }
        }
        val policy = if (!established) JSONObject().put("phase", "ready") else JSONObject(kernel.call(
            "networkEnvironment", JSONArray().put(approved).put(current)
                .put(prefs.getBoolean("repairHouseholdNetwork", false)).put(decision)
                .put(prefs.getBoolean("holdHouseholdNetwork", false)).toString()
        ))
        val saved = policy.optJSONObject("approved")
        val repairing = policy.optBoolean("repairing")
        val phase = policy.getString("phase")
        val held = phase != "ready"
        if (established && (saved?.toString() != approved?.toString() ||
                repairing != prefs.getBoolean("repairHouseholdNetwork", false) ||
                held != prefs.getBoolean("holdHouseholdNetwork", false))) {
            check(prefs.edit().putString("approvedHouseholdNetwork", saved?.toString())
                .putBoolean("repairHouseholdNetwork", repairing)
                .putBoolean("holdHouseholdNetwork", held).commit()) { "无法保存家庭网络设置。" }
        }
        if (previous.optString("phase") == phase &&
            previous.optJSONObject("approved")?.toString() == saved?.toString() &&
            previous.optJSONObject("current")?.toString() == current?.toString()) return false
        status = JSONObject().put("phase", phase).put("revision", previous.optInt("revision") + 1)
            .put("approved", saved ?: JSONObject.NULL).put("current", current ?: JSONObject.NULL)
        Log.i("HouseholdNetwork", "phase=$phase approvedSubnet=${saved?.optString("subnet")} currentSubnet=${current?.optString("subnet")}")
        return true
    }
}

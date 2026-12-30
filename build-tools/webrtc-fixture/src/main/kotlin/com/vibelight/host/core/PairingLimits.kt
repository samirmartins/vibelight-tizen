package com.vibelight.host.core

enum class PairingStep { FULL, EXHAUSTED }

object LanAddress {
    fun choose(physicalLan: Boolean, vpn: Boolean, addresses: List<String>): String? {
        if (!physicalLan || vpn) return null
        return addresses.firstOrNull { ip ->
            ip.startsWith("192.168.") || ip.startsWith("10.") ||
                (ip.startsWith("172.") && ip.substringAfter('.').substringBefore('.').toIntOrNull() in 16..31)
        }
    }
}

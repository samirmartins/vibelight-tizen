package com.vibelight.host.core

/** The owner's last answer to a TV, kept on screen until the next pairing window or request. */
enum class PairingOutcome { NONE, AUTHORIZED, DECLINED, FAILED }

/** What the pairing card of the phone shows. */
enum class PairingStep { FULL, EXHAUSTED, CLOSED, WAITING, COMPARE, AUTHORIZED, DECLINED, FAILED }

object LanAddress {
    fun choose(physicalLan: Boolean, vpn: Boolean, addresses: List<String>): String? {
        if (!physicalLan || vpn) return null
        return addresses.firstOrNull { ip ->
            ip.startsWith("192.168.") || ip.startsWith("10.") ||
                (ip.startsWith("172.") && ip.substringAfter('.').substringBefore('.').toIntOrNull() in 16..31)
        }
    }
}

object PairingScreen {
    fun step(requestOnScreen: Boolean, windowOpen: Boolean, outcome: PairingOutcome): PairingStep = when {
        requestOnScreen -> PairingStep.COMPARE
        outcome == PairingOutcome.AUTHORIZED -> PairingStep.AUTHORIZED
        outcome == PairingOutcome.DECLINED -> PairingStep.DECLINED
        outcome == PairingOutcome.FAILED -> PairingStep.FAILED
        windowOpen -> PairingStep.WAITING
        else -> PairingStep.CLOSED
    }

    /** An approval counts only when a new TV is in the saved list: the TV may have given up, or the save may have failed. */
    fun outcome(allowed: Boolean, savedBefore: Set<String>, savedAfter: Set<String>): PairingOutcome = when {
        !allowed -> PairingOutcome.DECLINED
        (savedAfter - savedBefore).isNotEmpty() -> PairingOutcome.AUTHORIZED
        else -> PairingOutcome.FAILED
    }
}

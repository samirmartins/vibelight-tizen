package com.vibelight.host.core

import org.json.JSONObject

/**
 * The phone's side of the TV's controller conversation on the "control" data channel (the PC gateway does this in
 * MoonlightInputBridge). The TV announces each controller with gamepad-connected and ends the stream when no
 * controller-status comes back; the phone cannot pass buttons on to the games (no root), so it answers the
 * announcements, keeps a slot per controller, and accepts and drops everything else the TV sends.
 *
 * One link per stream: [close] forgets every controller. [reply] sends text on the channel; a failure there is the
 * channel's own and never stops the link.
 */
class ControllerLink(private val reply: (String) -> Unit, private val log: (String) -> Unit = {}) {
    private val slots = HashMap<Int, Int>() // controller id -> slot

    @Synchronized fun onMessage(text: String) {
        if (text.length > MAX_MESSAGE_CHARS) return
        val message = try { JSONObject(text) } catch (_: Exception) { return }
        if (message.optInt("v", -1) != VERSION) return
        val id = controllerId(message) ?: return
        when (message.optString("type")) {
            "gamepad-connected" -> announce(id)
            "gamepad-disconnected" -> slots.remove(id)
            // Buttons, sticks, pointer, keyboard, text and anything newer: nothing on the phone can use them.
            else -> Unit
        }
    }

    @Synchronized fun close() { slots.clear() }

    private fun controllerId(message: JSONObject): Int? {
        val value = message.opt("controllerId")
        if (value !is Int && value !is Long) return null
        val id = (value as Number).toLong()
        return if (id in 0..Int.MAX_VALUE) id.toInt() else null
    }

    private fun announce(id: Int) {
        val slot = slots[id] ?: (0 until SLOTS).firstOrNull { it !in slots.values }
        if (slot == null) { log("No free controller slot for the TV's controller $id"); return }
        slots[id] = slot
        val mask = slots.values.fold(0) { bits, used -> bits or (1 shl used) }
        val status = JSONObject().put("v", VERSION).put("type", "controller-status").put("controllerId", id).put("controllerSlot", slot)
            .put("activeGamepadMask", mask).put("controllerType", 0).put("capabilities", 0).put("reliableButtons", true)
        try { reply(status.toString()) } catch (error: Exception) { log("Controller status could not be sent: ${error.javaClass.simpleName}") }
    }

    companion object {
        const val VERSION = 2
        const val SLOTS = 16
        /** The TV's own messages are far smaller (its channel limit for what it receives is 8 KB). */
        const val MAX_MESSAGE_CHARS = 65_536
        /** The two data channels the TV expects the host to open, as the PC gateway opens them. */
        const val CONTROL_LABEL = "control"
        const val GAMEPAD_LABEL = "gamepad"
    }
}

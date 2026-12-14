package com.vibelight.host.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the TV needs from the phone on its "control" channel: the TV waits for a controller-status after every
 * gamepad-connected and ends the stream ("PC did not accept the controller") when it does not come. The phone cannot
 * pass buttons on to the games (no root), so everything else the TV sends is accepted and dropped.
 */
class ControllerLinkTest {
    private class Rig {
        val replies = ArrayList<JSONObject>()
        val link = ControllerLink({ replies.add(JSONObject(it)) })
        fun connect(id: Int) = link.onMessage("""{"v":2,"type":"gamepad-connected","controllerId":$id,"id":"Pad $id","mapping":"standard","buttons":17,"axes":4,"dualRumble":false,"triggerRumble":false,"reliableButtons":true,"mouseByStart":false}""")
        fun disconnect(id: Int) = link.onMessage("""{"v":2,"type":"gamepad-disconnected","controllerId":$id}""")
    }

    @Test fun aConnectedControllerIsAnsweredWithTheFieldsTheTvChecks() {
        val r = Rig(); r.connect(7)
        val status = r.replies.single()
        assertEquals(2, status.getInt("v")); assertEquals("controller-status", status.getString("type"))
        assertEquals(7, status.getInt("controllerId")); assertEquals(0, status.getInt("controllerSlot"))
        assertTrue("the TV refuses a status without reliableButtons", status.getBoolean("reliableButtons"))
        assertEquals(1, status.getInt("activeGamepadMask"))
    }

    @Test fun eachControllerGetsItsOwnSlotAndTheMaskGrows() {
        val r = Rig(); r.connect(1); r.connect(2); r.connect(3)
        assertEquals(listOf(0, 1, 2), r.replies.map { it.getInt("controllerSlot") })
        assertEquals(7, r.replies.last().getInt("activeGamepadMask"))
    }

    @Test fun theSameControllerAnnouncedAgainKeepsItsSlot() {
        val r = Rig(); r.connect(1); r.connect(2); r.connect(2)
        assertEquals(listOf(0, 1, 1), r.replies.map { it.getInt("controllerSlot") })
    }

    @Test fun aSlotIsFreedWhenTheControllerLeavesAndTheLowestFreeOneIsUsedNext() {
        val r = Rig(); r.connect(1); r.connect(2); r.connect(3); r.disconnect(2); r.connect(9)
        assertEquals(1, r.replies.last().getInt("controllerSlot"))
        assertEquals(7, r.replies.last().getInt("activeGamepadMask"))
    }

    @Test fun aSeventeenthControllerIsNotAnswered() {
        val r = Rig(); for (id in 1..16) r.connect(id)
        assertEquals((0..15).toList(), r.replies.map { it.getInt("controllerSlot") })
        r.connect(17); assertEquals("only 16 slots exist: the TV is left to report it", 16, r.replies.size)
    }

    @Test fun whatTheTvSendsDuringPlayIsAcceptedAndDropped() {
        val r = Rig(); r.connect(1); val before = r.replies.size
        for (text in listOf(
            """{"v":2,"type":"gamepad-buttons","controllerId":1,"seq":4,"buttons":3,"startHeld":false}""",
            """{"v":2,"type":"gamepad-state","controllerId":1,"leftTrigger":0,"rightTrigger":0,"leftStickX":0,"leftStickY":0,"rightStickX":0,"rightStickY":0}""",
            """{"v":2,"type":"pointer","x":1,"y":2,"buttons":0}""",
            """{"v":2,"type":"keyboard","key":"a","pressed":true,"modifiers":0}""",
            """{"v":2,"type":"wheel-hires","amount":120}""",
            """{"v":2,"type":"text","text":"hello"}""",
            """{"v":2,"type":"something-new"}"""
        )) r.link.onMessage(text)
        assertEquals(before, r.replies.size)
    }

    @Test fun messagesThatAreNotValidAreIgnoredWithoutFailing() {
        val r = Rig()
        for (text in listOf("", "not json", "[]", "{}", """{"v":1,"type":"gamepad-connected","controllerId":1}""",
            """{"v":2,"type":"gamepad-connected"}""", """{"v":2,"type":"gamepad-connected","controllerId":"1"}""",
            """{"v":2,"type":"gamepad-connected","controllerId":1.5}""", """{"v":2,"type":"gamepad-connected","controllerId":-1}""",
            "x".repeat(70_000))) r.link.onMessage(text)
        assertTrue(r.replies.isEmpty())
    }

    @Test fun aSendThatFailsDoesNotBreakTheLink() {
        var failures = 0
        val link = ControllerLink({ failures++; throw java.io.IOException("channel closed") })
        link.onMessage("""{"v":2,"type":"gamepad-connected","controllerId":1}""")
        assertEquals(1, failures)
        link.onMessage("""{"v":2,"type":"gamepad-connected","controllerId":2}""")
        assertEquals(2, failures)
    }

    @Test fun closingTheLinkForgetsEveryController() {
        val r = Rig(); r.connect(1); r.connect(2); r.link.close(); r.connect(5)
        assertEquals("a new stream starts again from slot 0", 0, r.replies.last().getInt("controllerSlot"))
    }
}

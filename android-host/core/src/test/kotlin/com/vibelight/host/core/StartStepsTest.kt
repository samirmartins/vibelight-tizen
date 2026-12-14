package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Test

class StartStepsTest {
    private fun next(mic: Boolean, notifications: Boolean, asked: Set<StartStep>, sdk: Int = 34) =
        StartSteps.next(mic, notifications, asked, sdk)

    @Test fun optionalPermissionsAreAskedOnceAndThenTheCapture() {
        assertEquals(StartStep.ASK_MICROPHONE, next(false, false, emptySet()))
        // Refused: it must move on instead of asking again for ever.
        assertEquals(StartStep.ASK_NOTIFICATIONS, next(false, false, setOf(StartStep.ASK_MICROPHONE)))
        assertEquals(StartStep.ASK_CAPTURE, next(false, false, setOf(StartStep.ASK_MICROPHONE, StartStep.ASK_NOTIFICATIONS)))
    }

    @Test fun whatIsAlreadyGrantedIsNotAsked() {
        assertEquals(StartStep.ASK_CAPTURE, next(true, true, emptySet()))
        assertEquals("Android 12 has no notification permission", StartStep.ASK_CAPTURE, next(true, false, emptySet(), sdk = 32))
    }
}

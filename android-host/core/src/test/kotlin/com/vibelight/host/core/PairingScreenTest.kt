package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Test

class PairingScreenTest {
    private fun step(request: Boolean = false, open: Boolean = false, outcome: PairingOutcome = PairingOutcome.NONE) =
        PairingScreen.step(request, open, outcome)

    @Test fun theCardFollowsTheWindowUntilATvAsks() {
        assertEquals(PairingStep.CLOSED, step())
        assertEquals(PairingStep.WAITING, step(open = true))
        assertEquals(PairingStep.COMPARE, step(request = true, open = true))
    }

    @Test fun anAnswerStaysOnScreenAndANewRequestReplacesIt() {
        assertEquals(PairingStep.AUTHORIZED, step(open = true, outcome = PairingOutcome.AUTHORIZED))
        assertEquals(PairingStep.DECLINED, step(open = true, outcome = PairingOutcome.DECLINED))
        assertEquals(PairingStep.FAILED, step(outcome = PairingOutcome.FAILED))
        assertEquals(PairingStep.COMPARE, step(request = true, open = true, outcome = PairingOutcome.AUTHORIZED))
    }

    @Test fun approvalIsASuccessOnlyWhenTheTvWasSaved() {
        assertEquals(PairingOutcome.AUTHORIZED, PairingScreen.outcome(true, setOf("a"), setOf("a", "b")))
        // The TV gave up, the time ran out or the phone could not save: never shown as a success.
        assertEquals(PairingOutcome.FAILED, PairingScreen.outcome(true, setOf("a"), setOf("a")))
        assertEquals(PairingOutcome.FAILED, PairingScreen.outcome(true, setOf("a"), emptySet()))
        assertEquals(PairingOutcome.DECLINED, PairingScreen.outcome(false, setOf("a"), setOf("a")))
    }
}

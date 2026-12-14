package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Test

class StartTraceTest {
    @Test fun stepsAreListedInOrder() {
        assertEquals("asked capture", StartTrace.add("", "asked capture"))
        assertEquals("asked capture → capture allowed", StartTrace.add("asked capture", "capture allowed"))
    }

    @Test fun onlyTheLastStepsAreKeptAndEachIsShort() {
        var trace = ""
        for (step in 1..20) trace = StartTrace.add(trace, "s$step")
        assertEquals("s13 → s14 → s15 → s16 → s17 → s18 → s19 → s20", trace)
        assertEquals(160, StartTrace.add("", "x".repeat(500)).length)
        assertEquals("one line", "a b", StartTrace.add("", "a\nb"))
    }
}

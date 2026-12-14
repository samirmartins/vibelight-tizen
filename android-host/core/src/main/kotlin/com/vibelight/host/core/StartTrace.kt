package com.vibelight.host.core

/** The last attempt to turn the host on as short steps, so the screen can say where it stopped. */
object StartTrace {
    private const val SEPARATOR = " → "
    private const val STEPS = 8
    private const val LENGTH = 160

    fun add(trace: String, step: String): String =
        (trace.split(SEPARATOR).filter { it.isNotEmpty() } + step.replace('\n', ' ').take(LENGTH)).takeLast(STEPS).joinToString(SEPARATOR)
}

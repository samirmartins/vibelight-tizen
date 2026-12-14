package com.vibelight.host.core

/** What the app does next when the owner turns the host on. */
enum class StartStep { ASK_MICROPHONE, ASK_NOTIFICATIONS, ASK_CAPTURE }

object StartSteps {
    // The microphone (game sound) and notifications are optional: each is asked once, and a refusal does not stop the start.
    fun next(microphoneGranted: Boolean, notificationsGranted: Boolean, asked: Set<StartStep>, sdk: Int): StartStep = when {
        !microphoneGranted && StartStep.ASK_MICROPHONE !in asked -> StartStep.ASK_MICROPHONE
        sdk >= 33 && !notificationsGranted && StartStep.ASK_NOTIFICATIONS !in asked -> StartStep.ASK_NOTIFICATIONS
        else -> StartStep.ASK_CAPTURE
    }
}

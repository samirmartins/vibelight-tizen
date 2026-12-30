package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What can be said about the app's Kotlin without the Android SDK: delimiters balance, what it imports from the core exists,
 * and the resources it names are there. Not a compiler, but it catches the slips that would cost a long build to find.
 */
class AppSourceAuditTest {
    @Test fun appSearchReusesRowsAndKeepsItsEditor() {
        val code = appSources.single { it.name == "MainActivity.kt" }.readText()
        assertTrue(code.contains("ListAdapter<AppRow"))
        assertTrue(code.contains("submitList("))
        assertTrue(!code.contains("list.removeAllViews()"))
        assertTrue(!code.contains("filter = mode; render()"))
    }
    @Test fun homeKeepsActionsAboveOptionalDiagnostics() {
        val home = appSources.single { it.name == "MainActivity.kt" }.readText().substringAfter("private fun home()").substringBefore("private fun appIcon")
        assertTrue(home.contains("runtime.registry.list()"))
        assertTrue(home.contains("showTab(1)") && home.contains("showTab(2)"))
        assertTrue(home.indexOf("runtime.lastError") in 0 until home.indexOf("if (detailsOpen)"))
        assertTrue(home.indexOf("runtime.prefs.streamLog") > home.indexOf("if (detailsOpen)"))
    }
    @Test fun factoryRequestsImmediateVideoWithBoundedPlayout() {
        val engine = appSources.single { it.name == "AndroidMediaEngine.kt" }.readText()
        assertTrue(engine.substringBefore(".createPeerConnectionFactory()").contains(".setFieldTrials(\"WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:50/\")"))
    }
    @Test fun senderReportsRefusedLimits() {
        val engine = appSources.single { it.name == "AndroidMediaEngine.kt" }.readText()
        assertTrue(engine.contains("if (!state.peer.setBitrate("))
        assertTrue(engine.contains("if (!sender.setParameters("))
        assertTrue(engine.contains("verifySenderLimits(state)"))
    }
    private val repo = File(System.getProperty("vibelight.repoRoot"))
    private val appSources = File(repo, "android-host/app/src/main/java").walkTopDown().filter { it.extension == "kt" }.toList()
    private val coreSources = File(repo, "android-host/core/src/main/kotlin").walkTopDown().filter { it.extension == "kt" }.joinToString("\n") { it.readText() }

    /** Delimiters left over after skipping comments, string literals and character literals. */
    private fun unbalanced(text: String): String? {
        val stack = ArrayDeque<Char>(); var i = 0; var commentDepth = 0
        val pairs = mapOf(')' to '(', ']' to '[', '}' to '{')
        while (i < text.length) {
            val c = text[i]
            when {
                commentDepth > 0 -> when {
                    text.startsWith("/*", i) -> { commentDepth++; i++ }
                    text.startsWith("*/", i) -> { commentDepth--; i++ }
                }
                text.startsWith("//", i) -> { while (i < text.length && text[i] != '\n') i++ }
                text.startsWith("/*", i) -> { commentDepth = 1; i++ }
                text.startsWith("\"\"\"", i) -> { i = text.indexOf("\"\"\"", i + 3).let { if (it < 0) return "unterminated raw string" else it + 2 } }
                c == '"' -> { i++; while (i < text.length && text[i] != '"') { if (text[i] == '\\') i++; if (i < text.length && text[i] == '\n') return "newline in a string"; i++ } }
                c == '\'' -> { i++; while (i < text.length && text[i] != '\'') { if (text[i] == '\\') i++; i++ } }
                c in "([{" -> stack.addLast(c)
                c in ")]}" -> if (stack.isEmpty() || stack.removeLast() != pairs[c]) return "unexpected '$c' near offset $i"
            }
            i++
        }
        return if (stack.isNotEmpty()) "unclosed '${stack.last()}'" else if (commentDepth > 0) "unterminated comment" else null
    }

    @Test fun theAddressIsShownWithoutThePort() {
        // The TV assumes port 8000, so the owner types only the address.
        for (file in appSources) assertTrue(file.name, !file.readText().contains(":\${HostRuntime.PORT}"))
    }

    @Test fun theCaptureAsksForTheWholeScreen() {
        // From Android 14 the system offers "a single app", which leaves this app in the background when the host must start.
        assertTrue(appSources.any { it.readText().contains("createConfigForDefaultDisplay()") })
    }

    private val mediaEngine: String get() = appSources.single { it.name == "AndroidMediaEngine.kt" }.readText()

    @Test fun theMediaEngineOpensTheTvsControllerChannelsBeforeItMakesTheOffer() {
        // The TV ends a stream ten seconds after it starts when the host never opens these two channels, and only a phone
        // can show that they open, so the source is held to the shape the PC gateway gives them (main.cpp).
        val build = mediaEngine.substringAfter("private fun build(").substringBefore("private fun captureSize(")
        val offer = build.indexOf("createOffer(state")
        val control = build.indexOf("createDataChannel(ControllerLink.CONTROL_LABEL")
        val gamepad = build.indexOf("createDataChannel(ControllerLink.GAMEPAD_LABEL")
        assertTrue("both channels are created before the offer is made", control in 1 until offer && gamepad in 1 until offer)
        val tracks = build.indexOf("addTransceiver(videoTrack")
        assertTrue("after the media sections, so the data section is the last one", tracks in 1 until control && tracks in 1 until gamepad)
        assertTrue("the control channel is ordered and reliable", Regex("""CONTROL_LABEL,\s*DataChannel\.Init\(\)\.apply\s*\{\s*ordered\s*=\s*true\s*\}""").containsMatchIn(build))
        assertTrue("the gamepad channel is unordered with no retransmissions", Regex("""GAMEPAD_LABEL,\s*DataChannel\.Init\(\)\.apply\s*\{\s*ordered\s*=\s*false;\s*maxRetransmits\s*=\s*0\s*\}""").containsMatchIn(build))
        assertTrue("what the TV sends on the control channel reaches the link", build.contains("link.onMessage("))
        assertTrue("the link answers on the control channel", build.contains("control.send("))
    }

    @Test fun theCaptureStartsOnlyOnceTheMediaConnectionIsUp() {
        // Started earlier, the first frame (the keyframe) leaves while the transport is closed and is lost; the screen is
        // often still, no second frame comes, and the TV shows nothing while the sound plays.
        val build = mediaEngine.substringAfter("private fun build(").substringBefore("private fun captureSize(")
        assertTrue("build() must not start the capture", !build.contains(".startCapture("))
        val connected = mediaEngine.substringAfter("PeerConnection.PeerConnectionState.CONNECTED ->").substringBefore("PeerConnection.PeerConnectionState.FAILED")
        assertTrue("the capture starts when the connection is up", connected.contains("startCapture(state)"))
        assertTrue(mediaEngine.substringAfter("private fun startCapture(").contains("capturer.startCapture("))
    }

    @Test fun aRotationBeforeTheCaptureStartsDoesNotTouchTheCapturer() {
        val rotation = mediaEngine.substringAfter("override fun screenChanged()").substringBefore("/** Once a second")
        assertTrue(rotation.contains("captureStarted"))
    }

    @Test fun theWatchdogReadsTheSendersCountersAndActsOnWhatItSays() {
        val engine = mediaEngine
        for (part in listOf("VideoWatchdog(", "watchdog.start(", "watchdog.sample(", "VideoWatchdog.Action.Nudge", "VideoWatchdog.Action.Fail", "\"pliCount\"", "\"encoderImplementation\"", "\"media-source\""))
            assertTrue("the engine does not use $part", engine.contains(part))
        assertTrue("a failure ends the stream with the watchdog's own words", engine.substringAfter("VideoWatchdog.Action.Fail").take(160).contains("sink.failed("))
    }

    @Test fun theEnginesLogIsKeptAndShownSoAStreamThatFailsCanBeDiagnosed() {
        // It was a function that did nothing: a stream with sound and no picture left no trace on the phone or anywhere else.
        val runtime = appSources.single { it.name == "HostRuntime.kt" }.readText()
        assertTrue("the engine's log must not be discarded", !runtime.contains("AndroidMediaEngine(app, captureSource, gate) { }"))
        assertTrue(runtime.contains("fun recordStream("))
        val screen = appSources.single { it.name == "MainActivity.kt" }.readText()
        assertTrue(screen.contains("prefs.streamLog") && screen.contains("R.string.last_stream"))
    }

    @Test fun theControllerChannelsAreReleasedWithTheStream() {
        val release = mediaEngine.substringAfter("private fun release(")
        assertTrue(release.contains("state.link?.close()"))
        assertTrue(release.contains("state.controlChannel") && release.contains("state.gamepadChannel"))
    }

    @Test fun everyFileHasBalancedDelimiters() {
        assertTrue(appSources.size >= 8)
        for (file in appSources) assertEquals(file.name, null, unbalanced(file.readText()))
    }

    @Test fun everythingImportedFromTheCoreExists() {
        for (file in appSources) for (match in Regex("import com\\.vibelight\\.host\\.core\\.((?:\\w+\\.)*)(\\w+)").findAll(file.readText())) {
            val name = match.groupValues[2]
            val declared = Regex("""(class|object|interface|enum class|typealias)\s+$name\b|fun\s+$name\b""").containsMatchIn(coreSources)
            assertTrue("${file.name} imports $name, which the core does not declare", declared)
        }
    }

    @Test fun everyDrawableAndMipmapNamedExists() {
        val resources = File(repo, "android-host/app/src/main/res")
        for (file in appSources) for (match in Regex("R\\.(mipmap|drawable)\\.(\\w+)").findAll(file.readText())) {
            val found = resources.walkTopDown().any { it.isFile && it.nameWithoutExtension == match.groupValues[2] && it.parentFile.name.startsWith(match.groupValues[1]) }
            assertTrue("${file.name}: R.${match.groupValues[1]}.${match.groupValues[2]}", found)
        }
    }

    @Test fun theCoreInterfacesTheAppImplementsAreImplementedWholly() {
        // CaptureSource and MediaEngine are the two seams the app fills in; a missing member only shows at compile time.
        val capture = File(repo, "android-host/app/src/main/java/com/vibelight/host/service/HostRuntime.kt").readText()
        assertTrue(capture.contains("override fun projectionData()") && capture.contains("override fun captureStopped()"))
        val engine = File(repo, "android-host/app/src/main/java/com/vibelight/host/media/AndroidMediaEngine.kt").readText()
        for (member in listOf("start(", "applyAnswer(", "addCandidate(", "stop(", "screenChanged(")) assertTrue("AndroidMediaEngine.$member", engine.contains("override fun $member"))
    }

    @Test fun theAuditCatchesWhatItIsMeantTo() {
        assertEquals(null, unbalanced("fun f() { val s = \"}\" ; /* ( */ // [ \n }"))
        assertTrue(unbalanced("fun f() { (1 + 2 }") != null); assertTrue(unbalanced("fun f() {") != null); assertTrue(unbalanced("}") != null)
    }
}

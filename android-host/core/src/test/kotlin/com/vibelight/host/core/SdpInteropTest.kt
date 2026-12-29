package com.vibelight.host.core

import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.TimeUnit

/** The reshaped offers, judged by the TV's own verifyMediaSdp. */
class SdpInteropTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun theTvAcceptsTheOffersForEveryModeThePhoneAdvertises() {
        val node = try { ProcessBuilder("node", "--version").start().waitFor() == 0 } catch (_: Exception) { false }
        assumeTrue("Node is not installed", node)
        val repo = File(System.getProperty("vibelight.repoRoot"))
        val raw = javaClass.getResource("/libwebrtc-offer.sdp")!!.readText()
        val dir = folder.newFolder("sdp"); File(dir, "raw").mkdirs(); File(dir, "raw/libwebrtc-offer.sdp").writeText(raw)
        for (mode in AndroidProfile.modes) for (codec in listOf("h264", "hevc")) for (bounds in listOf(false, true)) {
            val settings = StreamSettings(mode.width, mode.height, mode.fps, codec, mode.defaultBitrateKbps, false, false, 0, 2, false, true)
            File(dir, "${mode.width}x${mode.height}@${mode.fps}-$codec-$bounds.sdp").writeText(SdpMunger.forTv(raw, AndroidProfile.effective(settings).copy(captureBounds = bounds),
                minimum = CaptureSize.minimum(2400, 1080, mode.width, mode.height)))
        }
        val process = ProcessBuilder("node", "--test", "--test-reporter=spec", File(repo, "android-host/core/src/test/interop/sdp-verify.interop.mjs").path).redirectErrorStream(true)
            .also { it.environment()["REPO_ROOT"] = repo.path; it.environment()["SDP_DIR"] = dir.path }.start()
        val output = process.inputStream.bufferedReader().readText()
        assertTrue(process.waitFor(60, TimeUnit.SECONDS))
        assertTrue("the TV rejected an offer:\n$output", process.exitValue() == 0)
    }
}

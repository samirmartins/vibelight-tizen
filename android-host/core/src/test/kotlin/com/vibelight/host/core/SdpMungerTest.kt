package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SdpMungerTest {
    private val offer: String = javaClass.getResource("/libwebrtc-offer.sdp")!!.readText()

    private fun settings(width: Int = 1920, height: Int = 1080, fps: Int = 60) =
        StreamSettings(width, height, fps, "h264", 20000, false, false, 0, 2, false, true)

    private fun section(sdp: String, kind: String): List<String> {
        val sections = sdp.split(Regex("\r\n(?=m=)"))
        return sections.single { it.startsWith("m=$kind ") }.split("\r\n")
    }

    private fun payloads(section: List<String>) = section[0].split(" ").drop(3)

    private fun names(section: List<String>) = section.mapNotNull { Regex("^a=rtpmap:(\\d+) (\\S+)$").find(it) }.associate { it.groupValues[1] to it.groupValues[2] }

    @Test fun keepsOnlyH264AndItsRetransmissionInVideo() {
        val video = section(SdpMunger.forTv(offer, settings()), "video")
        val codecs = names(video)
        assertTrue(codecs.values.toSet().subtract(setOf("H264/90000", "rtx/90000")).toString(), codecs.values.all { it == "H264/90000" || it == "rtx/90000" })
        assertTrue(codecs.values.any { it == "H264/90000" })
        assertEquals("the payload list matches the kept mappings", codecs.keys, payloads(video).toSet())
        assertTrue(video.none { it.contains("VP8") || it.contains("VP9") || it.contains("AV1") || it.contains("H265") })
        val rtxTargets = video.filter { it.startsWith("a=fmtp:") && "apt=" in it }.map { it.substringAfter("apt=") }
        assertTrue("every rtx points at a kept H.264 payload", rtxTargets.all { codecs[it] == "H264/90000" })
    }

    @Test fun dropsPacketizationModeZeroAndOrdersHighProfileFirst() {
        val video = section(SdpMunger.forTv(offer, settings()), "video")
        val h264 = payloads(video).filter { names(video)[it] == "H264/90000" }
        val fmtp = video.filter { it.startsWith("a=fmtp:") }.associate { it.substringAfter("a=fmtp:").substringBefore(" ") to it }
        assertTrue(h264.all { "packetization-mode=1" in fmtp[it]!! })
        assertTrue("High profile is offered first: ${fmtp[h264[0]]}", "profile-level-id=64" in fmtp[h264[0]]!!)
        assertTrue("a Constrained Baseline fallback follows", h264.any { "profile-level-id=42" in fmtp[it]!! })
    }

    @Test fun declaresTheLevelTheModeNeeds() {
        fun levels(s: StreamSettings) = section(SdpMunger.forTv(offer, s), "video").filter { "profile-level-id" in it }.map { it.substringAfter("profile-level-id=").take(6) }
        assertTrue(levels(settings(1920, 1080, 60)).all { it.endsWith("2a") })
        assertTrue(levels(settings(1920, 1080, 30)).all { it.endsWith("28") })
        assertTrue(levels(settings(1280, 720, 30)).all { it.endsWith("1f") })
        assertEquals("the profile itself is untouched", setOf("64", "42", "4d"), levels(settings()).map { it.take(2) }.toSet())
    }

    @Test fun declaresTheSamsungVideoModeExactlyOnceForTheFirstPayload() {
        val video = section(SdpMunger.forTv(offer, settings(1280, 720, 30)), "video")
        val first = payloads(video)[0]
        val image = video.filter { it.startsWith("a=imageattr:") }
        assertEquals(listOf("a=imageattr:$first send [x=[1280:1280],y=[720:720],fps=[30:30]]"), image)
    }

    @Test fun removesRembAndKeepsTheOtherFeedback() {
        val video = section(SdpMunger.forTv(offer, settings()), "video")
        assertFalse(video.any { "goog-remb" in it })
        assertTrue(video.any { "transport-cc" in it } && video.any { it.endsWith("nack pli") })
    }

    @Test fun audioIsStereoOpusAtTenMilliseconds() {
        val audio = section(SdpMunger.forTv(offer, settings()), "audio")
        assertEquals(mapOf("111" to "opus/48000/2"), names(audio))
        assertEquals(listOf("111"), payloads(audio))
        val params = audio.single { it.startsWith("a=fmtp:111 ") }.substringAfter("a=fmtp:111 ").split(";").associate { it.substringBefore("=") to it.substringAfter("=") }
        assertEquals("1", params["stereo"]); assertEquals("1", params["sprop-stereo"]); assertEquals("10", params["minptime"]); assertEquals("1", params["useinbandfec"])
        assertEquals(listOf("a=ptime:10"), audio.filter { it.startsWith("a=ptime:") })
    }

    @Test fun existingStereoParametersAreReplacedNotDuplicated() {
        val tweaked = offer.replace("a=fmtp:111 minptime=10;useinbandfec=1", "a=fmtp:111 minptime=10;stereo=0;useinbandfec=1;a=ptime:20".substringBefore(";a=ptime"))
        val audio = section(SdpMunger.forTv(tweaked, settings()), "audio")
        val line = audio.single { it.startsWith("a=fmtp:111 ") }
        assertEquals(1, Regex("stereo=").findAll(line.replace("sprop-stereo", "")).count()); assertTrue("stereo=1" in line)
    }

    @Test fun requiresThePlayoutDelayExtensionAndAddsItWhenMissing() {
        assertTrue(section(SdpMunger.forTv(offer, settings()), "video").any { it.endsWith("playout-delay") })
        val without = offer.replace("a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\n", "")
        val video = section(SdpMunger.forTv(without, settings()), "video")
        val added = video.single { it.endsWith("playout-delay") }
        val ids = video.filter { it.startsWith("a=extmap:") }.map { it.substringAfter("a=extmap:").substringBefore(" ") }
        assertEquals("the new id is not reused", ids.size, ids.toSet().size); assertTrue(added.startsWith("a=extmap:"))
    }

    @Test fun keepsTheSessionStructureAndEndsWithCrLf() {
        val out = SdpMunger.forTv(offer, settings())
        assertTrue(out.endsWith("\r\n") && !out.endsWith("\r\n\r\n"))
        assertTrue("a=group:BUNDLE 0 1 2" in out && "a=mid:0" in out && "a=mid:1" in out && "a=mid:2" in out && out.contains("a=sendonly"))
        assertFalse("no bare line feeds", Regex("(?<!\r)\n").containsMatchIn(out))
        assertEquals(1, Regex("(?m)^m=video ").findAll(out).count()); assertEquals(1, Regex("(?m)^m=audio ").findAll(out).count())
    }

    @Test fun isStableWhenAppliedTwiceAndAcceptsBareLineFeeds() {
        val once = SdpMunger.forTv(offer, settings())
        assertEquals(once, SdpMunger.forTv(once, settings()))
        assertEquals(once, SdpMunger.forTv(offer.replace("\r\n", "\n"), settings()))
    }

    @Test fun refusesAnOfferThePhoneCannotServe() {
        val noH264 = offer.lines().filterNot { "H264" in it }.joinToString("\r\n")
        try { SdpMunger.forTv(noH264, settings()); fail() } catch (error: SdpException) { assertTrue(error.message!!.contains("H.264")) }
        val noOpus = offer.replace("opus/48000/2", "isac/16000")
        try { SdpMunger.forTv(noOpus, settings()); fail() } catch (error: SdpException) { assertTrue(error.message!!.contains("Opus")) }
        try { SdpMunger.forTv("v=0\r\n", settings()); fail() } catch (_: SdpException) { }
    }

    @Test fun refusesAnOfferWithoutADataChannelBecauseTheTvWaitsForItsControllerChannels() {
        // The TV ends the stream ten seconds after it starts when the host never opens its control channels. An offer
        // without the data section can only lead there, so the phone says so at the start instead.
        val withoutData = offer.replace(Regex("(?s)\r?\nm=application .*"), "").replace("a=group:BUNDLE 0 1 2", "a=group:BUNDLE 0 1")
        try { SdpMunger.forTv(withoutData, settings()); fail("an offer without a data channel was accepted") }
        catch (error: SdpException) { assertTrue(error.message, error.message!!.contains("data channel")) }
    }

    @Test fun keepsTheDataChannelSectionAndItsPlaceInTheBundle() {
        val out = SdpMunger.forTv(offer, settings())
        val data = section(out, "application")
        assertTrue(data[0], data[0].endsWith("UDP/DTLS/SCTP webrtc-datachannel"))
        assertTrue("a=sctp-port:5000" in data)
        val mid = data.single { it.startsWith("a=mid:") }.removePrefix("a=mid:")
        assertTrue("the data section's mid is in the BUNDLE group", Regex("(?m)^a=group:BUNDLE(.*)$").find(out)!!.groupValues[1].trim().split(" ").contains(mid))
        assertEquals(1, Regex("(?m)^m=application ").findAll(out).count())
    }

    @Test fun theLevelCanBeLeftAsLibwebrtcWroteIt() {
        val video = section(SdpMunger.forTv(offer, settings(), adjustLevel = false), "video")
        assertTrue(video.filter { "profile-level-id" in it }.map { it.substringAfter("profile-level-id=").take(6) }.all { it.endsWith("1f") })
    }

    @Test fun recognisesThePlayoutDelayExtensionInTheTvsAnswer() {
        val answer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\na=mid:1\r\n"
        assertTrue(SdpMunger.playoutDelayNegotiated(answer))
        assertFalse("in the audio section it does not count", SdpMunger.playoutDelayNegotiated(answer.replace("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0", "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\na=mid:0").replace("a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\na=mid:1", "a=mid:1")))
        assertTrue(SdpMunger.playoutDelayNegotiated(answer.replace("extmap:5 ", "extmap:5/sendrecv ")))
        assertFalse(SdpMunger.playoutDelayNegotiated("v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=mid:1\r\n")); assertFalse(SdpMunger.playoutDelayNegotiated(""))
    }

    @Test fun onlyNewReceiversGetRotationBounds() {
        val size = CaptureSize.Size(480, 864)
        assertTrue(SdpMunger.forTv(offer, settings(), minimum = size).contains("x=[1920:1920],y=[1080:1080]"))
        assertTrue(SdpMunger.forTv(offer, settings().copy(captureBounds = true), minimum = size).contains("x=[480:1920],y=[864:1080]"))
    }
}

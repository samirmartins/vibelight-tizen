package com.vibelight.host.core

class SdpException(message: String) : RuntimeException(message)

/**
 * Turns the offer libwebrtc writes into the one the TV's client accepts (verifyMediaSdp on the TV): H.264 only, stereo Opus
 * with 10 ms packets, the Samsung video-mode line and the playout-delay extension. Pure text, so it is tested on any machine.
 */
object SdpMunger {
    private const val PLAYOUT_DELAY = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"

    private class Section(val lines: MutableList<String>) {
        val kind: String get() = lines[0].removePrefix("m=").substringBefore(' ')
        fun payloads(): List<String> = lines[0].split(" ").drop(3)
        fun codecOf(pt: String): String? = lines.firstNotNullOfOrNull { Regex("^a=rtpmap:$pt (\\S+)$").find(it)?.groupValues?.get(1) }
        fun fmtp(pt: String): String? = lines.firstOrNull { it.startsWith("a=fmtp:$pt ") }?.substringAfter("a=fmtp:$pt ")
    }

    /** [adjustLevel] false leaves profile-level-id as libwebrtc wrote it (the fallback if the stack refuses the rewritten level). */
    /** True when the TV's answer maps the playout-delay extension in its video section (what the TV's own facts check says). */
    fun playoutDelayNegotiated(answer: String): Boolean {
        val video = Regex("m=video [\\s\\S]*?(?=\\r?\\nm=|$)").find(answer)?.value ?: return false
        return Regex("^a=extmap:\\d+(?:/\\w+)? " + Regex.escape(PLAYOUT_DELAY) + "\\s*$", RegexOption.MULTILINE).containsMatchIn(video)
    }

    fun forTv(sdp: String, settings: StreamSettings, adjustLevel: Boolean = true, minimum: CaptureSize.Size? = null): String {
        val lines = sdp.replace("\r\n", "\n").split("\n").dropLastWhile { it.isEmpty() }
        val firstMedia = lines.indexOfFirst { it.startsWith("m=") }
        if (firstMedia < 0) throw SdpException("The offer has no media")
        val head = lines.subList(0, firstMedia)
        val sections = ArrayList<Section>()
        for (line in lines.subList(firstMedia, lines.size)) { if (line.startsWith("m=")) sections.add(Section(mutableListOf(line))) else sections.last().lines.add(line) }
        val video = sections.singleOrNull { it.kind == "video" } ?: throw SdpException("The offer has no video")
        val audio = sections.singleOrNull { it.kind == "audio" } ?: throw SdpException("The offer has no audio")
        // The TV opens its controller input on data channels the host creates; without them the TV ends the stream after ten seconds.
        sections.singleOrNull { it.kind == "application" } ?: throw SdpException("The offer has no data channel for the TV's controller")
        shapeVideo(video, settings, adjustLevel, minimum.takeIf { settings.captureBounds })
        shapeAudio(audio)
        return (head + sections.flatMap { it.lines }).joinToString("\r\n") + "\r\n"
    }

    private fun profileRank(profile: String): Int = when {
        profile.startsWith("6400") -> 0
        profile.startsWith("640c") -> 1
        profile.startsWith("4d") -> 2
        profile.startsWith("42c0") || profile.startsWith("42e0") -> 3
        else -> 4
    }

    /** The H.264 level the mode needs, as the two hex digits of profile-level-id. */
    private fun levelFor(settings: StreamSettings): String {
        val macroblocksPerSecond = ((settings.width + 15) / 16) * ((settings.height + 15) / 16) * settings.fps
        return when {
            macroblocksPerSecond <= 108_000 -> "1f" // level 3.1: up to 720p30
            macroblocksPerSecond <= 245_760 -> "28" // level 4.0: up to 1080p30 and 720p60
            else -> "2a"                             // level 4.2: 1080p60
        }
    }

    private fun shapeVideo(video: Section, settings: StreamSettings, adjustLevel: Boolean, minimum: CaptureSize.Size?) {
        val all = video.payloads()
        val h264 = all.filter { video.codecOf(it) == "H264/90000" && video.fmtp(it)?.contains("packetization-mode=1") == true }
        if (h264.isEmpty()) throw SdpException("The phone's encoder does not offer H.264")
        val ordered = h264.sortedBy { profileRank(Regex("profile-level-id=([0-9a-fA-F]{6})").find(video.fmtp(it)!!)?.groupValues?.get(1) ?: "") }
        val rtx = all.filter { pt -> video.codecOf(pt) == "rtx/90000" && video.fmtp(pt)?.substringAfter("apt=", "")?.substringBefore(';') in h264 }
        val kept = (ordered + rtx).toSet()
        val level = levelFor(settings)
        val rewritten = ArrayList<String>()
        for (line in video.lines.drop(1)) {
            val pt = Regex("^a=(?:rtpmap|fmtp|rtcp-fb):(\\d+) ").find(line)?.groupValues?.get(1)
            if (pt != null && pt !in kept) continue
            if (line.startsWith("a=rtcp-fb:") && line.contains("goog-remb")) continue
            if (line.startsWith("a=imageattr:")) continue
            rewritten.add(if (adjustLevel && pt != null && pt in h264 && line.startsWith("a=fmtp:")) line.replace(Regex("profile-level-id=([0-9a-fA-F]{4})[0-9a-fA-F]{2}"), "profile-level-id=$1$level") else line)
        }
        video.lines[0] = video.lines[0].split(" ").take(3).joinToString(" ") + " " + (ordered + rtx).joinToString(" ")
        video.lines.subList(1, video.lines.size).clear()
        video.lines.addAll(rewritten)
        // The Samsung mode line goes right after the codec's own attributes, once.
        val lastRtpmap = video.lines.indexOfLast { it.startsWith("a=rtpmap:") || it.startsWith("a=fmtp:") || it.startsWith("a=rtcp-fb:") }
        video.lines.add(lastRtpmap + 1, "a=imageattr:${ordered[0]} send [x=[${minimum?.width ?: settings.width}:${settings.width}],y=[${minimum?.height ?: settings.height}:${settings.height}],fps=[${settings.fps}:${settings.fps}]]")
        if (video.lines.none { it.startsWith("a=extmap:") && it.endsWith(PLAYOUT_DELAY) }) {
            val used = video.lines.filter { it.startsWith("a=extmap:") }.map { it.substringAfter("a=extmap:").substringBefore(' ').substringBefore('/').toInt() }.toSet()
            val id = (1..14).firstOrNull { it !in used } ?: throw SdpException("No free header extension id")
            val at = video.lines.indexOfLast { it.startsWith("a=extmap:") }.let { if (it < 0) video.lines.indexOfFirst { l -> l.startsWith("a=mid:") } + 1 else it + 1 }
            video.lines.add(at, "a=extmap:$id $PLAYOUT_DELAY")
        }
    }

    private fun shapeAudio(audio: Section) {
        val opus = audio.payloads().firstOrNull { audio.codecOf(it) == "opus/48000/2" } ?: throw SdpException("The offer has no Opus audio")
        val rewritten = ArrayList<String>()
        for (line in audio.lines.drop(1)) {
            val pt = Regex("^a=(?:rtpmap|fmtp|rtcp-fb):(\\d+) ").find(line)?.groupValues?.get(1)
            if (pt != null && pt != opus) continue
            if (line.startsWith("a=ptime:") || line.startsWith("a=maxptime:")) continue
            if (pt == opus && line.startsWith("a=fmtp:")) {
                val parameters = LinkedHashMap<String, String>()
                for (item in line.substringAfter("a=fmtp:$opus ").split(";").filter { it.isNotBlank() }) parameters[item.substringBefore("=").trim()] = item.substringAfter("=", "").trim()
                parameters["stereo"] = "1"; parameters["sprop-stereo"] = "1"; parameters.putIfAbsent("minptime", "10"); parameters.putIfAbsent("useinbandfec", "1")
                rewritten.add("a=fmtp:$opus " + parameters.entries.joinToString(";") { "${it.key}=${it.value}" })
            } else rewritten.add(line)
        }
        if (rewritten.none { it.startsWith("a=fmtp:") }) rewritten.add(rewritten.indexOfLast { it.startsWith("a=rtpmap:") } + 1, "a=fmtp:$opus minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1")
        val at = rewritten.indexOfLast { it.startsWith("a=rtpmap:") || it.startsWith("a=fmtp:") || it.startsWith("a=rtcp-fb:") }
        rewritten.add(at + 1, "a=ptime:10")
        audio.lines[0] = audio.lines[0].split(" ").take(3).joinToString(" ") + " " + opus
        audio.lines.subList(1, audio.lines.size).clear(); audio.lines.addAll(rewritten)
    }
}

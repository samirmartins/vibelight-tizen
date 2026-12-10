package com.vibelight.host.media

object SdpTuning {
    /**
     * Tunes a WebRTC SDP offer for Samsung Tizen TV compatibility:
     * - Removes goog-remb feedback lines to prevent erratic bitrate drops.
     * - Sets Opus packetization time (ptime:10) for lower audio latency.
     */
    fun tuneForSamsungTv(sdp: String): String {
        val lines = sdp.replace("\r\n", "\n").split("\n")
        val out = mutableListOf<String>()
        var inAudio = false
        var hasPtime = false
        for (line in lines) {
            if (line.startsWith("m=")) {
                if (inAudio && !hasPtime) {
                    out.add("a=ptime:10")
                }
                inAudio = line.startsWith("m=audio ")
                hasPtime = false
            }
            if (line.contains("goog-remb", ignoreCase = true)) {
                continue
            }
            if (inAudio && line.startsWith("a=ptime:")) {
                out.add("a=ptime:10")
                hasPtime = true
                continue
            }
            out.add(line)
        }
        if (inAudio && !hasPtime) {
            out.add("a=ptime:10")
        }
        return out.joinToString("\r\n")
    }
}

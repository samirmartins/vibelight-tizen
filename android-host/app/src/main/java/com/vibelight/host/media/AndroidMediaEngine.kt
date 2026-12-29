package com.vibelight.host.media

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.projection.MediaProjection
import android.os.Build
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import com.vibelight.host.core.CaptureSize
import com.vibelight.host.core.ControllerLink
import com.vibelight.host.core.MediaEngine
import com.vibelight.host.core.MediaSink
import com.vibelight.host.core.PcmRing
import com.vibelight.host.core.ProjectionGate
import com.vibelight.host.core.SdpException
import com.vibelight.host.core.SdpMunger
import com.vibelight.host.core.SenderTiming
import com.vibelight.host.core.StreamHealth
import com.vibelight.host.core.StreamSettings
import com.vibelight.host.core.VideoWatchdog
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer

/** What the engine needs from the service: the permission result for this capture and the log. */
interface CaptureSource {
    /** The Intent the system returned when the owner allowed screen capture, or null when none is held. */
    fun projectionData(): Intent?
    /** The system or the owner ended the capture. */
    fun captureStopped()
}

/**
 * Streams the phone's screen (and what it plays) to the TV with libwebrtc, as the sending side of the PC gateway's
 * conversation. Each stream builds everything and [stop] releases everything, so one stream never leaks into the next.
 */
class AndroidMediaEngine(
    private val context: Context,
    private val source: CaptureSource,
    private val gate: ProjectionGate,
    private val log: (String) -> Unit
) : MediaEngine {
    private val lock = Any()
    // A failure ends the connection, and libwebrtc crashes if that happens inside one of its own callbacks.
    private val endings = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "vibelight-media-end").also { t -> t.isDaemon = true } }
    // What the TV sends on its control channel is answered off libwebrtc's own thread.
    private val controlWork = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "vibelight-control").also { t -> t.isDaemon = true } }
    private var running: Running? = null

    private class Running(
        val egl: EglBase, val factory: PeerConnectionFactory, val audioModule: JavaAudioDeviceModule, val peer: PeerConnection,
        val capturer: ScreenCapturerAndroid, val helper: SurfaceTextureHelper, val ring: PcmRing, var mids: List<String> = emptyList()
    ) {
        var audioCapture: PlaybackAudioCapture? = null
        var videoSource: org.webrtc.VideoSource? = null
        var audioSource: org.webrtc.AudioSource? = null
        var videoTrack: org.webrtc.VideoTrack? = null
        var audioTrack: org.webrtc.AudioTrack? = null
        var videoSender: RtpSender? = null
        var link: ControllerLink? = null
        var sink: MediaSink? = null
        var watchdog: VideoWatchdog? = null
        @Volatile var captureStarted = false
        @Volatile var nudging = false
        @Volatile var released = false
        @Volatile var timing: SenderTiming? = null
        var polls = 0
        var controlChannel: DataChannel? = null
        var gamepadChannel: DataChannel? = null
        var settings: StreamSettings? = null
        var health: StreamHealth? = null
        var poller: java.util.concurrent.ScheduledExecutorService? = null
    }

    override fun start(appId: String, settings: StreamSettings, sink: MediaSink) {
        startStream(appId, settings, object : MediaSink by sink {
            override fun failed(reason: String) { log(reason); endings.execute { sink.failed(reason) } }
        })
    }

    private fun startStream(appId: String, settings: StreamSettings, sink: MediaSink) {
        synchronized(lock) {
            if (running != null) throw IllegalStateException("A stream is already running")
            val data = source.projectionData()
            if (data == null || !gate.acquire()) throw IllegalStateException("Allow screen capture on the phone, then start again")
            try { running = build(data, settings, sink) }
            catch (error: Exception) { running = null; gate.release(); throw error }
        }
    }

    private fun build(data: Intent, settings: StreamSettings, sink: MediaSink): Running {
        ensureInitialised()
        val egl = EglBase.create()
        val ring = PcmRing(PlaybackAudioCapture.FRAME_BYTES * 20) // 200 ms at most
        val audioModule = JavaAudioDeviceModule.builder(context)
            .setUseStereoInput(true).setSampleRate(PlaybackAudioCapture.SAMPLE_RATE)
            .setUseHardwareAcousticEchoCanceler(false).setUseHardwareNoiseSuppressor(false)
            // The microphone is only the clock: what goes out is the sound the phone plays, copied over the mic's buffer.
            .setAudioBufferCallback { buffer, audioFormat, channelCount, sampleRate, bytesRead, captureTimeNs -> fillFromPlayback(ring, buffer, audioFormat, channelCount, sampleRate, bytesRead); captureTimeNs }
            .createAudioDeviceModule()
        val factory = PeerConnectionFactory.builder().setAudioDeviceModule(audioModule)
            .setFieldTrials("WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:50/")
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true)).setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.DISABLED
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            enableCpuOveruseDetection = false // A game stream must not be downscaled behind the TV's back.
        }
        lateinit var state: Running
        val observer = object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) { sink.candidate(candidate.sdp, candidate.sdpMid ?: "0") }
            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                log("Media connection: $newState")
                when (newState) {
                    PeerConnection.PeerConnectionState.CONNECTED -> { sink.streaming(); startCapture(state); startPolling(state) }
                    PeerConnection.PeerConnectionState.FAILED, PeerConnection.PeerConnectionState.CLOSED -> sink.failed("The media connection to the TV was lost")
                    else -> Unit
                }
            }
            override fun onSignalingChange(p0: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(p0: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(p0: Boolean) {}
            override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) {}
            override fun onAddStream(p0: org.webrtc.MediaStream?) {}
            override fun onRemoveStream(p0: org.webrtc.MediaStream?) {}
            override fun onDataChannel(p0: org.webrtc.DataChannel?) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(p0: org.webrtc.RtpReceiver?, p1: Array<out org.webrtc.MediaStream>?) {}
        }
        val peer = factory.createPeerConnection(config, observer) ?: throw IllegalStateException("WebRTC could not create the connection")
        val helper = SurfaceTextureHelper.create("VibeLightScreenCapture", egl.eglBaseContext)
        val capturer = ScreenCapturerAndroid(data, object : MediaProjection.Callback() {
            override fun onStop() { gate.revoke(); source.captureStopped(); sink.failed("Screen capture was stopped on the phone") }
        })
        state = Running(egl, factory, audioModule, peer, capturer, helper, ring)
        state.settings = settings
        state.sink = sink
        state.health = StreamHealth({ frames, mean, max -> sink.hostStats(frames, mean, max) }, { poor -> sink.connection(poor) })
        try {
            val videoSource = factory.createVideoSource(false)
            state.videoSource = videoSource
            capturer.initialize(helper, context, videoSource.capturerObserver)
            // The capture (and the game sound that rides on its projection) starts once the media connection is up, see
            // startCapture: started earlier, the first frame, the keyframe, leaves while the transport is closed and is lost,
            // and a still screen draws no second one.
            val constraints = MediaConstraints().apply {
                for (name in listOf("googEchoCancellation", "googAutoGainControl", "googHighpassFilter", "googNoiseSuppression")) mandatory.add(MediaConstraints.KeyValuePair(name, "false"))
            }
            val audioSource = factory.createAudioSource(constraints); state.audioSource = audioSource
            val audioTrack = factory.createAudioTrack("vibelight-audio", audioSource); state.audioTrack = audioTrack
            val videoTrack = factory.createVideoTrack("vibelight-screen-v0", videoSource); state.videoTrack = videoTrack
            val send = RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf("vibelight-stream"))
            peer.addTransceiver(audioTrack, send)
            val videoTransceiver = peer.addTransceiver(videoTrack, send)
            state.videoSender = videoTransceiver.sender
            // The TV opens its controller input on two data channels the host creates, as the PC gateway does (main.cpp), and it
            // ends the stream ten seconds in when they never open. They come after the media sections, so the data section is
            // the last one of the offer. The phone cannot pass buttons on to the games, so the link only answers and drops.
            lateinit var control: DataChannel
            val link = ControllerLink({ text -> control.send(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8)), false)) }, log)
            control = peer.createDataChannel(ControllerLink.CONTROL_LABEL, DataChannel.Init().apply { ordered = true })
                ?: throw IllegalStateException("WebRTC could not open the controller channel")
            control.registerObserver(object : DataChannel.Observer {
                override fun onBufferedAmountChange(previous: Long) {}
                override fun onStateChange() { log("Controller channel: ${control.state()}") }
                override fun onMessage(buffer: DataChannel.Buffer) {
                    if (buffer.binary) return
                    val bytes = ByteArray(buffer.data.remaining()); buffer.data.get(bytes)
                    controlWork.execute { link.onMessage(String(bytes, Charsets.UTF_8)) }
                }
            })
            val gamepad = peer.createDataChannel(ControllerLink.GAMEPAD_LABEL, DataChannel.Init().apply { ordered = false; maxRetransmits = 0 })
                ?: throw IllegalStateException("WebRTC could not open the gamepad channel")
            state.link = link; state.controlChannel = control; state.gamepadChannel = gamepad
            createOffer(state, settings, sink)
        } catch (error: Exception) { release(state); throw error }
        return state
    }

    /** The size to capture for the screen as it is now, portrait or landscape, fitted into the TV's mode without stretching. */
    private fun screenMetrics(): DisplayMetrics {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        (context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)
        return metrics
    }

    private fun captureSize(settings: StreamSettings): Pair<Int, Int> {
        val metrics = screenMetrics()
        val size = CaptureSize.fit(metrics.widthPixels, metrics.heightPixels, settings.width, settings.height)
        return size.width to size.height
    }

    /** The phone was turned: the capture follows the new shape instead of squeezing the old one. */
    override fun screenChanged() {
        val state = synchronized(lock) { running } ?: return
        val settings = state.settings ?: return
        if (!state.captureStarted || state.nudging) return
        val (width, height) = captureSize(settings)
        try { state.capturer.changeCaptureFormat(width, height, settings.fps) } catch (error: Exception) { log("Capture could not follow the rotation: ${error.javaClass.simpleName}") }
    }

    /** Once a second while connected: the encoder's own counters become host-stats and connection-status. */
    private fun startPolling(state: Running) {
        synchronized(lock) {
            if (state.poller != null || running !== state) return
            val executor = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { Thread(it, "vibelight-stats").also { t -> t.isDaemon = true } }
            state.poller = executor
            executor.scheduleAtFixedRate({ poll(state) }, 1, 1, java.util.concurrent.TimeUnit.SECONDS)
        }
    }

    var timingEnabled: Boolean
        get() = synchronized(lock) { running?.timing != null }
        set(value) = synchronized(lock) { running?.timing = if (value) SenderTiming() else null }

    private fun poll(state: Running) {
        val health = state.health ?: return
        val sink = state.sink ?: return
        try {
            state.peer.getStats { report ->
                val timing = state.timing
                var sendDelay: Double? = null
                var framesSent: Long? = null
                var frames = 0L; var encodeSeconds = 0.0; var sent = 0L; var lost = 0L; var roundTripMs: Double? = null
                var captured = 0L; var bytes = 0L; var pli = 0L; var width = 0; var height = 0; var encoder: String? = null
                for (stat in report.statsMap.values) {
                    val members = stat.members
                    val video = members["kind"] == "video" || members["mediaType"] == "video"
                    if (stat.type == "outbound-rtp" && video) {
                        if (timing != null) {
                            sendDelay = (members["totalPacketSendDelay"] as? Number)?.toDouble()
                            framesSent = (members["framesSent"] as? Number)?.toLong()
                        }
                        frames = (members["framesEncoded"] as? Number)?.toLong() ?: 0; encodeSeconds = (members["totalEncodeTime"] as? Number)?.toDouble() ?: 0.0
                        sent = (members["packetsSent"] as? Number)?.toLong() ?: 0
                        bytes = (members["bytesSent"] as? Number)?.toLong() ?: 0; pli = (members["pliCount"] as? Number)?.toLong() ?: 0
                        width = (members["frameWidth"] as? Number)?.toInt() ?: 0; height = (members["frameHeight"] as? Number)?.toInt() ?: 0
                        encoder = members["encoderImplementation"] as? String
                    } else if (stat.type == "remote-inbound-rtp" && video) {
                        lost = (members["packetsLost"] as? Number)?.toLong() ?: 0; roundTripMs = (members["roundTripTime"] as? Number)?.toDouble()?.times(1000.0)
                    } else if (stat.type == "media-source" && video) {
                        captured = (members["frames"] as? Number)?.toLong() ?: 0
                    }
                }
                health.sample(StreamHealth.Sample(frames, encodeSeconds, sent, lost, roundTripMs))
                val watchdog = state.watchdog ?: return@getStats
                val sample = VideoWatchdog.Sample(SystemClock.elapsedRealtime(), captured, frames, bytes, pli, width, height, encoder)
                val waitMs = timing?.sample(sent, sendDelay)
                if (++state.polls % 5 == 1) {
                    log(watchdog.describe(sample))
                    if (timing != null && state.timing === timing && !state.released) {
                        val wait = waitMs?.let { "%.2f".format(java.util.Locale.ROOT, it) } ?: "--"
                        log("Video frames sent: ${framesSent ?: "--"}, RTP send wait: $wait ms/packet")
                    }
                }
                when (val action = watchdog.sample(sample)) {
                    is VideoWatchdog.Action.Nudge -> { log("The screen is made to draw a frame: ${action.why}. ${watchdog.describe(sample)}"); nudge(state) }
                    is VideoWatchdog.Action.Fail -> { log("${action.message} ${watchdog.describe(sample)}"); sink.failed(action.message) }
                    VideoWatchdog.Action.None -> Unit
                }
            }
        } catch (error: Exception) { log("Stats could not be read: ${error.javaClass.simpleName}") }
    }

    /**
     * The media connection is up: the screen capture starts, so its first frame meets a ready encoder, and with it the game
     * sound, which rides on the capture's projection.
     */
    private fun startCapture(state: Running) {
        synchronized(lock) { if (state.released || state.captureStarted) return; state.captureStarted = true }
        val settings = state.settings ?: return
        try {
            val (width, height) = captureSize(settings)
            state.capturer.startCapture(width, height, settings.fps)
            log("Screen capture started at ${width}x$height, ${settings.fps} fps")
            // Game sound only if the owner allowed the microphone permission it needs; the stream is valid without it.
            val projection = state.capturer.mediaProjection
            if (Build.VERSION.SDK_INT >= 29 && projection != null) {
                val capture = PlaybackAudioCapture(projection, state.ring, log)
                if (capture.start()) state.audioCapture = capture
            }
            val watchdog = VideoWatchdog()
            watchdog.start(SystemClock.elapsedRealtime())
            state.watchdog = watchdog
        } catch (error: Exception) {
            log("The screen capture could not start: ${error.javaClass.simpleName}")
            state.sink?.failed("The phone's screen capture could not start")
        }
    }

    /**
     * A still screen gives the encoder no frame, so a keyframe the TV asks for never comes. Changing the capture size for a
     * moment makes the screen draw again (and the encoder start a new keyframe); the size goes back right after.
     */
    private fun nudge(state: Running) {
        val settings = state.settings ?: return
        synchronized(lock) { if (state.released || !state.captureStarted || state.nudging) return; state.nudging = true }
        val (width, height) = captureSize(settings)
        val shorter = if (height > 32) height - 16 else height + 16
        try {
            state.capturer.changeCaptureFormat(width, shorter, settings.fps)
            val back = Runnable {
                try { if (!state.released) state.capturer.changeCaptureFormat(width, height, settings.fps) } catch (_: Exception) { } finally { state.nudging = false }
            }
            val poller = state.poller
            if (poller != null) poller.schedule(back, 500, java.util.concurrent.TimeUnit.MILLISECONDS) else back.run()
        } catch (error: Exception) { state.nudging = false; log("The capture size could not be changed: ${error.javaClass.simpleName}") }
    }

    private fun createOffer(state: Running, settings: StreamSettings, sink: MediaSink) {
        state.peer.createOffer(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) {
                log("Raw offer: ${description.description.length} bytes")
                applyLocal(state, description, settings, sink, adjustLevel = true)
            }
            override fun onCreateFailure(error: String?) { sink.failed("Could not prepare the stream: ${error ?: "unknown"}") }
            override fun onSetSuccess() {}
            override fun onSetFailure(error: String?) {}
        }, MediaConstraints())
    }

    private fun applyLocal(state: Running, raw: SessionDescription, settings: StreamSettings, sink: MediaSink, adjustLevel: Boolean) {
        val minimum = if (settings.captureBounds) screenMetrics().let {
            CaptureSize.minimum(it.widthPixels, it.heightPixels, settings.width, settings.height)
        } else null
        val shaped = try { SdpMunger.forTv(raw.description, settings, adjustLevel, minimum) } catch (error: SdpException) { sink.failed(error.message ?: "The phone cannot offer this format"); return }
        state.mids = Regex("(?m)^a=mid:(\\S+)").findAll(shaped).map { it.groupValues[1] }.toList()
        state.peer.setLocalDescription(object : SdpObserver {
            override fun onSetSuccess() { limitBitrate(state, settings); sink.offer(shaped) }
            override fun onSetFailure(error: String?) {
                // A stack that refuses the rewritten level still gets the same offer with libwebrtc's own level.
                if (adjustLevel) { log("Local offer refused ($error); retrying without the level change"); applyLocal(state, raw, settings, sink, adjustLevel = false) }
                else sink.failed("The phone's encoder refused the offer: ${error ?: "unknown"}")
            }
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onCreateFailure(p0: String?) {}
        }, SessionDescription(SessionDescription.Type.OFFER, shaped))
    }

    /** The bitrate the TV asked for from the first second, and a steady frame rate over sharpness. */
    private fun limitBitrate(state: Running, settings: StreamSettings) {
        val bits = settings.bitrateKbps * 1000
        try {
            if (!state.peer.setBitrate(bits / 2, bits, bits)) log("Connection bitrate limits refused")
            val sender = state.videoSender ?: return
            val parameters = sender.parameters
            parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
            for (encoding in parameters.encodings) { encoding.maxBitrateBps = bits; encoding.minBitrateBps = bits / 2; encoding.maxFramerate = settings.fps; encoding.scaleResolutionDownBy = 1.0 }
            if (!sender.setParameters(parameters)) log("Video sender limits refused")
        } catch (error: Exception) { log("Bitrate limits were not applied: ${error.javaClass.simpleName}") }
    }

    private fun verifySenderLimits(state: Running) {
        val settings = state.settings ?: return
        try {
            val bits = settings.bitrateKbps * 1000
            val encodings = state.videoSender?.parameters?.encodings ?: return
            if (encodings.isEmpty() || encodings.any {
                    it.maxBitrateBps != bits || it.minBitrateBps != bits / 2 ||
                        it.maxFramerate != settings.fps || it.scaleResolutionDownBy != 1.0
                }) log("Negotiated video sender limits differ from requested settings")
        } catch (error: IllegalStateException) {
            if (!state.released) log("Video sender limits unavailable")
        }
    }

    override fun applyAnswer(sdp: String) {
        val state = synchronized(lock) { running } ?: return
        state.peer.setRemoteDescription(object : SdpObserver {
            override fun onSetSuccess() { if (!state.released) verifySenderLimits(state) }
            override fun onSetFailure(error: String?) { log("The TV's answer was refused: $error") }
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onCreateFailure(p0: String?) {}
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    override fun addCandidate(candidate: String, mid: String) {
        val state = synchronized(lock) { running } ?: return
        val index = state.mids.indexOf(mid).takeIf { it >= 0 } ?: 0
        state.peer.addIceCandidate(IceCandidate(mid, index, candidate))
    }

    override fun stop() {
        val state = synchronized(lock) { val current = running; running = null; current } ?: return
        release(state)
        gate.release()
    }

    private fun release(state: Running) {
        state.released = true
        try { state.poller?.shutdownNow() } catch (_: Exception) { }
        try { state.audioCapture?.stop() } catch (_: Exception) { }
        try { state.link?.close() } catch (_: Exception) { }
        for (channel in listOf(state.controlChannel, state.gamepadChannel)) {
            try { channel?.unregisterObserver(); channel?.close(); channel?.dispose() } catch (_: Exception) { }
        }
        try { state.capturer.stopCapture() } catch (_: Exception) { }
        try { state.peer.close() } catch (_: Exception) { }
        try { state.capturer.dispose() } catch (_: Exception) { }
        try { state.videoTrack?.dispose() } catch (_: Exception) { }
        try { state.audioTrack?.dispose() } catch (_: Exception) { }
        try { state.videoSource?.dispose() } catch (_: Exception) { }
        try { state.audioSource?.dispose() } catch (_: Exception) { }
        try { state.peer.dispose() } catch (_: Exception) { }
        try { state.helper.dispose() } catch (_: Exception) { }
        try { state.factory.dispose() } catch (_: Exception) { }
        try { state.audioModule.release() } catch (_: Exception) { }
        try { state.egl.release() } catch (_: Exception) { }
    }

    private fun fillFromPlayback(ring: PcmRing, buffer: ByteBuffer, audioFormat: Int, channelCount: Int, sampleRate: Int, bytesRead: Int) {
        val frame = ByteArray(bytesRead)
        // Only the format the capture produces can be copied as is; anything else goes out as silence rather than noise.
        if (audioFormat == AudioFormat.ENCODING_PCM_16BIT && channelCount == 2 && sampleRate == PlaybackAudioCapture.SAMPLE_RATE) ring.readFrame(frame, bytesRead)
        buffer.rewind(); buffer.put(frame, 0, bytesRead); buffer.rewind()
    }

    companion object {
        @Volatile private var initialised = false
    }

    /** libwebrtc's one-time setup for the process. */
    private fun ensureInitialised() {
        if (initialised) return
        synchronized(Companion) {
            if (initialised) return
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).setEnableInternalTracer(false).createInitializationOptions())
            initialised = true
        }
    }
}

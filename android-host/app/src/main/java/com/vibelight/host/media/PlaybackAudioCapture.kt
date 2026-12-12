package com.vibelight.host.media

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import androidx.annotation.RequiresApi
import com.vibelight.host.core.PcmRing

/**
 * What the phone is playing (games, video; apps that forbid capture stay silent), as 48 kHz stereo PCM for [PcmRing].
 * Needs the RECORD_AUDIO permission and the screen-capture permission already granted.
 */
@RequiresApi(29)
class PlaybackAudioCapture(private val projection: MediaProjection, private val ring: PcmRing, private val log: (String) -> Unit) {
    private var record: AudioRecord? = null
    private var thread: Thread? = null
    @Volatile private var running = false

    @SuppressLint("MissingPermission") // The caller checks RECORD_AUDIO; a missing grant is reported through the exception below.
    fun start(): Boolean {
        return try {
            val config = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build()
            val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
            val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
            val created = AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(maxOf(minimum, FRAME_BYTES * 20)).setAudioPlaybackCaptureConfig(config).build()
            if (created.state != AudioRecord.STATE_INITIALIZED) { created.release(); log("Playback capture could not be initialised"); return false }
            record = created; running = true
            created.startRecording()
            thread = Thread({
                val chunk = ByteArray(FRAME_BYTES)
                while (running) {
                    val read = created.read(chunk, 0, chunk.size)
                    if (read > 0) ring.write(chunk, 0, read) else if (read < 0) { log("Playback capture stopped: $read"); break }
                }
            }, "vibelight-playback-capture").also { it.isDaemon = true; it.start() }
            true
        } catch (error: SecurityException) { log("Playback capture needs the microphone permission"); false }
        catch (error: Exception) { log("Playback capture failed: ${error.javaClass.simpleName}"); false }
    }

    fun stop() {
        running = false
        try { record?.stop() } catch (_: Exception) { }
        thread?.join(500); thread = null
        try { record?.release() } catch (_: Exception) { }
        record = null
        ring.clear()
    }

    companion object {
        const val SAMPLE_RATE = 48_000
        /** 10 ms of 16-bit stereo, the unit WebRTC's audio thread works in. */
        const val FRAME_BYTES = SAMPLE_RATE / 100 * 2 * 2
    }
}

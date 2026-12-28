// Exercise the production Moonlight audio queue/decoder without sockets or host operation.
#define PltDecryptMessage harnessDecryptMessage
#include "../third_party/moonlight-common-c/src/AudioStream.c"
#undef PltDecryptMessage

static void (*realAudioCallback)(char*, int);
static void (*lossObserver)(void);
static void observeAudio(char* data, int length) {
    if (data == NULL && length == 0 && lossObserver) lossObserver();
    realAudioCallback(data, length);
}
bool harnessDecryptMessage(PPLT_CRYPTO_CONTEXT ctx, int algorithm, int flags,
    unsigned char* key, int keyLength, unsigned char* iv, int ivLength,
    unsigned char* tag, int tagLength, unsigned char* inputData, int inputDataLength,
    unsigned char* outputData, int* outputDataLength) {
    (void)ctx;(void)algorithm;(void)flags;(void)key;(void)keyLength;(void)iv;(void)ivLength;(void)tag;(void)tagLength;
    if (inputDataLength <= 0 || inputData[0] == 0xee) return false;
    memcpy(outputData, inputData, inputDataLength);*outputDataLength=inputDataLength;return true;
}
int audioHarnessInit(AUDIO_RENDERER_CALLBACKS* callbacks, int encrypted, int direct, void (*observer)(void)) {
    AudioCallbacks=*callbacks;realAudioCallback=callbacks->decodeAndPlaySample;lossObserver=observer;
    AudioCallbacks.decodeAndPlaySample=observeAudio;
    if (direct) AudioCallbacks.capabilities|=CAPABILITY_DIRECT_SUBMIT;
    AudioEncryptionEnabled=encrypted;return initializeAudioStream();
}
static PQUEUED_AUDIO_PACKET makePacket(int value, int lost, unsigned short sequence) {
    PQUEUED_AUDIO_PACKET packet=calloc(1,sizeof(*packet));
    if (!packet) return NULL;
    packet->header.size=lost?0:sizeof(RTP_PACKET)+3;
    if (!lost) {
        PRTP_PACKET rtp=(PRTP_PACKET)packet->data;rtp->sequenceNumber=sequence;
        unsigned char* payload=(unsigned char*)(rtp+1);payload[0]=(unsigned char)value;payload[1]=0x23;payload[2]=0x45;
    }
    return packet;
}
int audioHarnessOffer(int value, int lost, unsigned short sequence) {
    PQUEUED_AUDIO_PACKET packet=makePacket(value,lost,sequence);
    if (!packet) return 0;
    int accepted=queuePacketToLbq(&packet);if (packet) free(packet);return accepted;
}
int audioHarnessDecode(void) {
    PQUEUED_AUDIO_PACKET packet=NULL;
    if (LbqPollQueueElement(&packetQueue,(void**)&packet)!=LBQ_SUCCESS) return 0;
    decodeInputData(packet);free(packet);return 1;
}
void audioHarnessDirect(int value) {
    PQUEUED_AUDIO_PACKET packet=makePacket(value,0,0);
    if (packet) {decodeInputData(packet);free(packet);}
}
void audioHarnessDestroy(void) {
    // The harness has no receive/decoder threads, but must honor the same queue
    // shutdown contract as stopAudioStream() before destroying a queued stream.
    if ((AudioCallbacks.capabilities & CAPABILITY_DIRECT_SUBMIT) == 0)
        LbqSignalQueueShutdown(&packetQueue);
    destroyAudioStream();lossObserver=NULL;
}

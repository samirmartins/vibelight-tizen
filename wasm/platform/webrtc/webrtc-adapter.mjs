// Adapter bridging the v0.1.2 WebRTC client engine into the unified VibeLight Tizen app.
// Strictly lazy: importing this module creates no sockets, timers, workers or peer connections.
import * as GatewayClient from './src/gateway-client.mjs';
import * as SessionController from './src/session-controller.mjs';
import * as PairingController from './src/pairing-controller.mjs';
import * as DiscoveryController from './src/discovery-controller.mjs';
import * as LanDiscovery from './src/lan-discovery.mjs';
import * as TrustStore from './src/trust-store.mjs';
import * as MediaNegotiation from './src/media-negotiation.mjs';
import * as GameplayInput from './src/gameplay-input.mjs';
import * as Rumble from './src/rumble.mjs';
import * as DiagnosticsSampler from './src/diagnostics-sampler.mjs';
import * as WebRtcMedia from './src/webrtc-media.mjs';
import * as GatewayAddress from './src/gateway-address.mjs';
import * as ConnectionErrors from './src/connection-errors.mjs';
import * as NativeWebSocket from './src/native-websocket.mjs';
import * as ControllerMapping from './src/controller-mapping.mjs';
import * as Preferences from './src/preferences.mjs';

export const WakeAdapter = {
  // Reuse the existing native WASM Wake-on-LAN bridge (wasm/wakeonlan.hpp)
  // so the unified WGT needs no second wake-only WASM binary.
  send(macAddress, broadcastAddress) {
    if (typeof sendMessage !== 'function') {
      return Promise.reject(new Error('WASM Wake-on-LAN bridge unavailable'));
    }
    return sendMessage('wakeOnLan', [String(macAddress || ''), String(broadcastAddress || '')]);
  }
};

const api = {
  GatewayClient,
  SessionController,
  PairingController,
  DiscoveryController,
  LanDiscovery,
  TrustStore,
  MediaNegotiation,
  GameplayInput,
  Rumble,
  DiagnosticsSampler,
  WebRtcMedia,
  GatewayAddress,
  ConnectionErrors,
  NativeWebSocket,
  ControllerMapping,
  Preferences,
  WakeAdapter
};

if (typeof globalThis !== 'undefined') {
  globalThis.VibeLightWebRtc = api;
} else if (typeof window !== 'undefined') {
  window.VibeLightWebRtc = api;
}

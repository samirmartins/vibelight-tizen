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
import {describeMediaFacts} from './src/media-facts.mjs';
import * as DiagnosticsSampler from './src/diagnostics-sampler.mjs';
import * as DiagnosticReport from './src/diagnostic-report.mjs';
import { diagnosticId } from './src/diagnostics-store.mjs';
import { WasmHistoryStore, migrateWebRtcRecords } from './src/diagnostic-history-store.mjs';
import * as WebRtcMedia from './src/webrtc-media.mjs';
import * as ConnectionErrors from './src/connection-errors.mjs';
import * as NativeWebSocket from './src/native-websocket.mjs';
import * as ControllerMapping from './src/controller-mapping.mjs';
import * as Preferences from './src/preferences.mjs';
import { tvNetworkInfo } from './src/tv-platform.mjs';
import { installGlobalThis } from './src/compatibility.mjs';

installGlobalThis(typeof window !== 'undefined' ? window : undefined);

const api = {
  GatewayClient,
  SessionController,
  PairingController,
  DiscoveryController,
  LanDiscovery,
  TrustStore,
  MediaNegotiation,
  GameplayInput,
  describeMediaFacts,
  DiagnosticsSampler,
  DiagnosticReport,
  diagnosticId,
  WasmHistoryStore,
  migrateWebRtcRecords,
  WebRtcMedia,
  ConnectionErrors,
  NativeWebSocket,
  ControllerMapping,
  Preferences,
  tvNetworkInfo
};

if (typeof globalThis !== 'undefined') {
  globalThis.VibeLightWebRtc = api;
} else if (typeof window !== 'undefined') {
  window.VibeLightWebRtc = api;
}

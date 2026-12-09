import {hasOwn} from './compatibility.mjs';
// Only fixed public messages reach the UI; never display native paths, tokens or server text.
const messages=Object.freeze({
  'native-sockets-unavailable':'Native TV networking is unavailable. Check the Tizen runtime.',
  'native-runtime-load':'TV network files could not load. Check the app installation.',
  'native-runtime-failed':'TV networking could not start. Close and reopen the app.',
  'native-runtime-memory':'TV network shared memory is unavailable (N01).',
  'native-wasm-load':'TV network binary could not load (N02).',
  'native-wasm-compile':'TV network binary could not initialize (N03).',
  'native-runtime-start':'TV network runtime or thread could not start (N04).',
  'native-command-failed':'TV network socket command failed (N05).',
  'native-network-initialization':'TV sockets could not start. Close and reopen the app.',
  'worker-unavailable':'TV network worker could not start. Check the app installation.',
  'tv-randomness-unavailable':'Secure TV randomness is unavailable. Check the app runtime.',
  'invalid-gateway':'Enter the PC name or IP, without a URL, and the gateway port.',
  'gateway-dns':'PC name could not be resolved. Try its local IP address.',
  'gateway-lan-address':"Enter the PC's local IPv4, IPv6 or LAN hostname shown in the gateway.",
  'gateway-unreachable':'Gateway unreachable. Check Start gateway, the address and private-network firewall access.',
  'gateway-timeout':'Gateway connection timed out. Check its address and private-network access.',
  'gateway-tls':'Secure connection failed. Check the gateway and compare its certificate again.',
  'certificate-mismatch':'PC certificate changed. Compare it again before pairing.',
  'gateway-websocket':'Gateway signaling could not open. Check the gateway port.',
  'network-cancelled':'Connection cancelled.',
  'invalid-network-request':'Invalid network request. Close and reopen the app.',
  'pairing-unavailable':'Pairing unavailable. Check Pair a TV on the PC and close other pairing requests.',
  'pairing-pc-dialog':'PC approval window could not open. Check the gateway on the PC.',
  'pairing-denied':'Pairing was declined on the PC. Start a new request to retry.',
  'pairing-pc-storage':'PC could not save TV access. Check the gateway private storage.',
  'pairing-tv-storage':'TV could not save pairing. Check the app storage and retry.',
  'pairing-approval-timeout':'PC approval timed out. Open Pair a TV and try again.',
  'pairing-closed':'Pairing connection closed. Check the pairing window on the PC.',
  'pairing-response':'Invalid pairing response. Close and reopen the gateway, then retry.',
  'pairing-cancelled':'Pairing cancelled.',
  'discovery-unavailable':'PC search unavailable. Enter the PC name or IP below.',
  'discovery-network-info':'TV network information is unavailable. Enter the PC address below.',
  'discovery-range':'Local network is too large for automatic search. Enter the PC address below.',
  'discovery-response':'Invalid PC search response. Enter the PC address manually.',
  'connection-failed':'Gateway connection failed. Close and reopen the app, then retry.'
});
// Errors that mean no answer came from the PC at all, as opposed to a PC that answered and was refused.
export const NOT_REACHED_CODES=Object.freeze(['gateway-unreachable','gateway-timeout']);
export class ConnectionError extends Error {
  constructor(code){const safe=typeof code==='string'&&hasOwn(messages,code)?code:'connection-failed';super(messages[safe]);this.code=safe;}
}
export function connectionFailure(error,fallback='connection-failed'){
  return error instanceof ConnectionError?error:new ConnectionError(fallback);
}
export const connectionMessage=error=>connectionFailure(error).message;

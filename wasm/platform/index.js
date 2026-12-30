// Initialize global variables and constants
var appInfo = tizen.application.getAppInfo(); // Retrieve the application information
var platformVer = tizen.systeminfo.getCapability("http://tizen.org/feature/platform.version"); // Retrieve the device platform version
var modelSeries = webapis.productinfo.getModel(); // Retrieve the device model series
var modelName = webapis.productinfo.getRealModel(); // Retrieve the device model name
// Only "System info" shows it. A TV or emulator that refuses the call must not stop the app from loading.
var modelGroup = ''; // Retrieve the device model group
try { modelGroup = webapis.productinfo.getModelCode(); } catch (e) { console.warn('Model code unavailable'); }
var is4kPanel = typeof webapis.productinfo.isUdPanelSupported === 'function' && webapis.productinfo.isUdPanelSupported(); // Check if the device supports 4K panel
var is8kPanel = typeof webapis.productinfo.is8KPanelSupported === 'function' && webapis.productinfo.is8KPanelSupported(); // Check if the device supports 8K panel

var maxSupportedWidth = 1920;
var maxSupportedHeight = 1080;
try {
  if (is8kPanel) {
    maxSupportedWidth = 7680;
    maxSupportedHeight = 4320;
  } else if (is4kPanel) {
    maxSupportedWidth = 3840;
    maxSupportedHeight = 2160;
  } else {
    // Check if the physical screen resolution happens to be 1440p
    if (window.screen.width >= 2560 || window.screen.height >= 1440) {
      maxSupportedWidth = 2560;
      maxSupportedHeight = 1440;
    }
  }
} catch (e) {
  console.error('Operation failed; private details omitted.');
}
var isHdrCapable = webapis.avinfo.isHdrTvSupport(); // Check if the device supports HDR
var hosts = {}; // Hosts is an associative array of NvHTTP objects, keyed by server UID
var activePolls = {}; // Hosts currently being polled. An associated array of polling IDs, keyed by server UID
var pairingCert; // Loads the generated certificate
var myUniqueid;
var api; // The `api` should only be set if we're in a host-specific screen, on the initial screen it should always be null
var isInGame = false; // Flag indicating whether the game has started, initial value is false
var isDialogOpen = false; // Flag indicating whether the dialog is open, initial value is false
var isPairingInProgress = false; // Flag indicating whether a pairing process is in progress, initial value is false
var wasPairingCanceled = false; // Flag indicating whether the current pairing process was canceled by the user, initial value is false
var isClickPrevented = false; // Flag indicating whether the click event should be prevented, initial value is false
var hostOpenRequest = null; // Deduplicate asynchronous PC opening, not just clicks.
var resFpsWarning = false; // Flag indicating whether the video resolution and frame rate warning message has shown, initial value is false
var bitrateWarning = false; // Flag indicating whether the video bitrate warning message has shown, initial value is false
var audioWarning = false; // Flag indicating whether the audio configuration warning message has shown, initial value is false
var codecWarning = false; // Flag indicating whether the video codec warning message has shown, initial value is false
var startupScanTimer = 0;
const BUILD_TYPE = '__BUILD_TYPE__'; // Placeholder for build type, which should be replaced during the build process
const BUILD_COMMIT = '__BUILD_COMMIT__'; // Placeholder for build commit, which should be replaced during the build process
const DEFAULT_AUDIO_JITTER_MS = '100';
const AUDIO_JITTER_DEFAULT_REVISION = 2;

// Called by the common.js module
function attachListeners() {
  changeUiModeForWasmLoad();
  initIpAddressFields();
  filterUnsupportedResolutions();

  $('#addHostContainer').on('click', addHostDialog);
  $('#scanHostsContainer').on('click', searchForPcsCard);
  $('#settingsBtn').on('click', showSettings);
  $('#goBackBtn').on('click', function() { if (!ConsoleLibrary.back()) showHosts(); });
  $('#restoreDefaultsBtn').on('click', restoreDefaultsDialog);
  $('#quitRunningAppBtn').on('click', quitAppDialog);
  $('#bitrateSlider').on('input', saveBitrate);
  $('#ipAddressFieldModeSwitch').on('click', saveIpAddressFieldMode);
  $('#ipAddressTextInput').on('input', updateIpAddressInputValidationState);
  $('#sortAppsListSwitch').on('click', saveSortAppsList);
  if (typeof WakeAndPlay !== 'undefined') {
    var wakePlayButton = document.getElementById('wakePlayPolicyBtn');
    WakeAndPlay.show(wakePlayButton, localStorage);
    $('#wakePlayPolicyBtn').on('click', function() { WakeAndPlay.cycle(wakePlayButton, localStorage); });
  }
  $('#optimizeGamesSwitch').on('click', saveOptimizeGames);
  $('#removeAllHostsBtn').on('click', deleteAllHostsDialog);
  $('#removeAllProfilesBtn').on('click', deleteAllProfilesDialog);
  $('#rumbleFeedbackSwitch').on('click', saveRumbleFeedback);
  $('#mouseEmulationSwitch').on('click', saveMouseEmulation);
  $('#controllerMappingBtn').on('click', function() { ControllerMappingMenu.open(); });
  $('#jitterSlider').on('input', saveAudioJitter);
  // Material wraps range inputs; their clicks must stay inside the open popup.
  $('.videoBitrateMenu, .audioJitterMenu').on('click', event => event.stopPropagation());
  $('#playHostAudioSwitch').on('click', savePlayHostAudio);
  $('#hdrModeSwitch').on('click', saveHdrMode);
  $('#fullRangeSwitch').on('click', saveFullRange);
  $('#gameModeSwitch').on('click', saveGameMode);
  $('#framePacingSwitch').on('click', saveFramePacing);
  $('#disableWarningsSwitch').on('click', saveDisableWarnings);
  $('#diagnosticsReportBtn').on('click', SessionDiagnostics.show);
  $('#diagnosticsHistoryBtn').on('click', DiagnosticView.history);
  $('#languageSettingsBtn').on('click', function(){MenuI18n.openSettings();});
  $('#layoutSettingsBtn').on('click', function(){if (typeof VibeLightThemes !== 'undefined') VibeLightThemes.openLayoutSettings();});
  $('#themeSettingsBtn').on('click', function(){if (typeof VibeLightThemes !== 'undefined') VibeLightThemes.openSettings();});
  $('#navigationGuideBtn').on('click', GuideHelp.open);
  $('#restartAppBtn').on('click', restartAppDialog);

  const registerMenu = (elementId, view, onSelect) => {
    const button = document.getElementById(elementId);
    const menu = button.closest('.setting-option').querySelector('.mdl-menu');
    if (!menu.MaterialMenu) componentHandler.upgradeElement(menu, 'MaterialMenu');
    const instance = menu.MaterialMenu, hide = instance.hide;
    const outside = event => {
      if (!menu.contains(event.target) && !button.contains(event.target)) instance.hide();
    };
    // Material may close by option click, outside click, Escape, or the opener.
    // Release this view once, and never pop a newer dialog or category.
    instance.show = function() {
      this.settingsOpen = true;
      menu.style.clip = 'auto';
      menu.parentElement.classList.add('is-visible');
      document.addEventListener('click', outside);
    };
    instance.hide = function() {
      this.settingsOpen = false;
      document.removeEventListener('click', outside);
      hide.call(this);
      if (Navigation.isCurrent(view)) {
        Navigation.pop();
        focusElement(elementId);
      }
    };
    if (onSelect) menu.addEventListener('click', event => {
      const item = event.target.closest('.mdl-menu__item');
      if (!item) return;
      // Select immediately; Material's delayed cleanup can close a later opening.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (item.hasAttribute('disabled')) return;
      if (String($(item).data('value')) !== String($(button).data('value'))) onSelect.call(item);
      instance.hide();
    }, true);
    button.addEventListener('click', event => {
      if (instance.settingsOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        instance.hide();
      } else {
        closeActiveVisibleMenu();
        const parent = button.closest('#audioSettings') ? Views.AudioSettings : Views.BasicSettings;
        if (!Navigation.isCurrent(parent)) Navigation.change(parent);
        unmark(parent.view.current());
        parent.view.index = parent.view.func().indexOf(elementId);
        if (onSelect) {
          const value = String($(button).data('value'));
          const selected = view.view.func().findIndex(item => String($(item).data('value')) === value);
          if (selected >= 0) view.view.index = selected;
        }
        focusElement(elementId);
        Navigation.push(view);
      }
    }, true);
  }

  registerMenu('selectResolution', Views.SelectResolutionMenu, saveResolution);
  registerMenu('selectFramerate', Views.SelectFramerateMenu, saveFramerate);
  registerMenu('selectBitrate', Views.SelectBitrateMenu);
  registerMenu('selectAudioJitter', Views.SelectAudioJitterMenu);
  registerMenu('selectAudio', Views.SelectAudioMenu, saveAudioConfiguration);
  registerMenu('selectCodec', Views.SelectCodecMenu, saveVideoCodec);

  $(window).resize(fullscreenWasmModule);

  Controller.startWatching();
  window.addEventListener('gamepadinputchanged', (e) => {
    // Streaming input belongs to the native thread; the menu handler owns the
    // complete menu-only mapping, including repeats and release gates.
    if (isInGame) return;
    LibraryNavigation.handle(e.detail);
  });
}

function changeUiModeForWasmLoad() {
  $('#main-header').hide();
  $('#main-header').children().hide();
  $('#main-content').children().not('#listener, #wasmSpinner').hide();
  $('#wasmSpinner').css('display', 'inline-block');
  $('#wasmSpinnerLogo').show();
  $('#wasmSpinnerMessage').text('Loading VibeLight...');
}

function moduleDidLoad() {
  loadHTTPCerts();
}

// Formats the build version string based on the build type and commit information
function getBuildVersion(version) {
  // Append pre-release identifier and short commit SHA to the version number for development builds
  if (BUILD_TYPE === 'development' && /^[a-f0-9]{7,40}$/.test(BUILD_COMMIT)) {
    return `${version} (pre-${BUILD_COMMIT})`;
  }
  // Return only the version number without any additional metadata for production builds
  return version;
}

// Updates the host status indicator based on the host's online and paired status
function deviceHint(host) {
  if (host.online) return host.paired ? 'Online' : 'Found · Pair';
  return host.paired ? 'Paired · Offline · OK: Wake PC' : 'Offline';
}
function updateHostStatusIndicator(host) {
  WakeHost.hostUpdated(host);
  var hint = document.getElementById('host-wake-' + host.serverUid);
  if (hint) hint.textContent = deviceHint(host);
  var indicator = document.querySelector('#host-status-' + host.serverUid);
  // If the indicator element is not found, exit the function early
  if (!indicator) {
    return;
  }
  // Set the appropriate status indicator based on the host status
  if (host.online === undefined || host.online === null) {
    indicator.style.display = 'none';
  } else if (!host.online) {
    indicator.style.display = 'block';
    indicator.innerHTML = 'warning';
  } else if (host.online && !host.paired) {
    indicator.style.display = 'block';
    indicator.innerHTML = 'lock';
  } else {
    indicator.style.display = 'none';
    indicator.innerHTML = '';
  }
}

// Each menu visit owns a cancellable scope, including requests still in flight.
var hostPollScopes = {};

function beginBackgroundPollingOfHost(host) {
  endBackgroundPollingOfHost(host);
  if (isInGame) return;
  var uid = host.serverUid;
  var scope = createMenuRequestScope();
  hostPollScopes[uid] = scope;
  var current = function() {
    return scope.active && !isInGame && hostPollScopes[uid] === scope &&
      hosts[uid] === host;
  };
  var update = function() {
    if (!current()) return;
    var cell = document.getElementById('host-' + uid);
    if (cell) cell.classList.toggle('host-cell-inactive', !host.online);
    updateHostStatusIndicator(host);
  };
  // One check per PC-list visit. There is no periodic availability polling.
  host.connect(scope).then(function() {
    if (!current()) return;
    host.online = true;
    host._consecutivePollFailures = 0;
    update();
  }, function(error) {
    if (!current()) return;
    if (error && error.clientStreamStopping) return;
    host.online = false;
    host._memCachedApplist = null;
    update();
    // The PC may have a new IP from the router: search the local network, then check it again.
    if (typeof findMovedPc === 'function') {
      findMovedPc(host, function() { if (current()) beginBackgroundPollingOfHost(host); });
    }
  });
}

function startPollingHosts() {
  if (isInGame) return;
  for (var uid in hosts) beginBackgroundPollingOfHost(hosts[uid]);
}

function endBackgroundPollingOfHost(host) {
  var uid = host.serverUid;
  if (hostPollScopes[uid]) {
    hostPollScopes[uid].cancel();
    delete hostPollScopes[uid];
  }
  window.clearTimeout(activePolls[uid]);
  delete activePolls[uid];
  host._pollCompletionCallbacks = [];
}

function stopPollingHosts() {
  for (var uid in hostPollScopes) {
    hostPollScopes[uid].cancel();
    delete hostPollScopes[uid];
  }
  for (var activeUid in activePolls) window.clearTimeout(activePolls[activeUid]);
  activePolls = {};
  for (var hostUid in hosts) hosts[hostUid]._pollCompletionCallbacks = [];
}

function appendWarningNotice(message) {
  var dialog = document.getElementById('warningDialog');
  if (!dialog || !dialog.open) return false;
  var body = document.getElementById('warningDialogText');
  var text = typeof MenuI18n !== 'undefined' ? MenuI18n.text(message) : message;
  if (body.textContent.indexOf(text) === -1) {
    var line = document.createElement('p');
    line.textContent = text;
    body.appendChild(line);
  }
  return true;
}

function snackbarLog(givenMessage) {
  console.log('%c[index.js, snackbarLog]', 'color: green;', givenMessage);
  if (typeof StreamStartup !== 'undefined' && StreamStartup.active()) { StreamStartup.stage(givenMessage); return; }
  if (appendWarningNotice(givenMessage)) return;
  var data = {
    message: givenMessage,
    timeout: 2500
  };
  document.querySelector('#snackbar').MaterialSnackbar.showSnackbar(data);
}

function snackbarLogLong(givenMessage) {
  console.log('%c[index.js, snackbarLogLong]', 'color: green;', givenMessage);
  if (typeof StreamStartup !== 'undefined' && StreamStartup.active()) { StreamStartup.stage(givenMessage); return; }
  if (appendWarningNotice(givenMessage)) return;
  var data = {
    message: givenMessage,
    timeout: 5000
  };
  document.querySelector('#snackbar').MaterialSnackbar.showSnackbar(data);
}

// Handle layout elements when displaying the Hosts view
function showHostsMode(startup) {
  console.log('%c[index.js, showHostsMode]', 'color: green;', 'Entering "Show Hosts" mode.');
  $('#header-title').html('Devices');
  $('#header-logo').show();
  $('#main-header').show();
  $('.nav-menu-parent').show();
  $('#settingsBtn').show();
  $('#main-content').children().not('#listener, #loadingSpinner, #wasmSpinner').show();
  $('#settings-list').hide();
  $('#game-grid').hide();
  $('#goBackBtn').hide();
  $('#restoreDefaultsBtn').hide();
  $('#quitRunningAppBtn').hide();
  $('#connection-warnings').css('display', 'none');
  $('#performance-stats').css('display', 'none');
  $('#main-content').removeClass('fullscreen');
  $('#listener').removeClass('fullscreen');

  ConsoleLibrary.hide();
  ConsoleLibrary.showHomeButton();
  Navigation.start();
  Navigation.pop();
  Navigation.change(Views.Hosts);
  // Cancel the previous visit's checks before starting this visit's single check per PC.
  stopPollingHosts();
  startPollingHosts();
  scheduleHostDiscovery(startup, 1000);
}

function discoveryFeedback(searching, empty) {
  if (!document.getElementById) return;
  var status = document.getElementById('discoveryStatus');
  if (!status) return;
  status.textContent = searching ? 'Searching for devices...' : '';
  if (searching) return;
  function label(id, card, value) {
    var node = document.getElementById(id), parent = document.getElementById(card);
    if (node) node.textContent = value;
    if (parent && parent.setAttribute) parent.setAttribute('aria-label', value);
  }
  label('addDeviceLabel','addHostContainer',empty ? 'Enter IP' : 'Add device');
  label('scanDeviceLabel','scanHostsContainer',empty ? 'Search again' : 'Find devices');
}
var discoveryVisit = 0;
function stopHostDiscoveryTimer() {
  ++discoveryVisit;
  clearTimeout(startupScanTimer);
  startupScanTimer = 0;
}

function scheduleHostDiscovery(startup, delay) {
  stopHostDiscoveryTimer();
  var visit = discoveryVisit;
  startupScanTimer = setTimeout(function scan() {
    startupScanTimer = 0;
    if (visit !== discoveryVisit || document.hidden || isInGame || activePcCardSearch) return;
    if (!Navigation.isCurrent(Views.Hosts) && !(Views.HostsNav && Navigation.isCurrent(Views.HostsNav))) {
      if (isDialogOpen) startupScanTimer = setTimeout(scan, 2000);
      return;
    }
    if (isDialogOpen) {
      startupScanTimer = setTimeout(scan, 2000);
      return;
    }
    var rtc = typeof WebRtcBridge !== 'undefined' && WebRtcBridge.enabled();
    var scanPc = startup && !Object.keys(hosts).length;
    if (!scanPc && !rtc) return;
    discoveryFeedback(true);
    // Start the PC scan first because it cancels an older gateway sweep.
    var pc = scanPc ? new Promise(function(done) {
      if (!searchForPcs(done)) done(0);
    }) : 0;
    Promise.all([pc, rtc ? WebRtcBridge.discoverGateways({automatic:true}) : 0]).then(function(counts) {
      if (visit !== discoveryVisit || document.hidden || isInGame) return;
      discoveryFeedback(false, !counts[0] && !counts[1]);
      if (rtc) scheduleHostDiscovery(false, 12000);
    });
  }, delay);
}

// Show the Hosts grid
function showHosts() {
  hostOpenRequest = null;
  ConsoleLibrary.hide();
  $('#wasmSpinner, #loadingSpinner').hide();
  $('#main-header').children().show();
  $('#main-header').css({'backgroundColor': '#333846', 'boxShadow': 'none'});
  showHostsMode();
  Navigation.switch();
}

function restoreUiAfterWasmLoad() {
  $('#wasmSpinner, #loadingSpinner').hide();
  $('#main-header').children().show();
  Navigation.push(Views.Hosts);
  showHostsMode(true);
  ConsoleLibrary.ready('runtime');
}

function hostChosen(host) {
  if (hostOpenRequest || isInGame || isDialogOpen) return;
  if (isPairingInProgress) {
    snackbarLogLong('A pairing request is currently in progress. Please wait for it to timeout or finish before trying again.');
    return;
  }

  // If the host is already offline or fails to connect, notify the user.
  if (!host.online) {
    WakeHost.open(host);
    return;
  }

  var request = { host: host };
  hostOpenRequest = request;
  var current = function() { return hostOpenRequest === request && hosts[host.serverUid] === host && !isInGame; };
  var finish = function() { if (hostOpenRequest === request) hostOpenRequest = null; };
  var openLibrary = function() {
    if (!current()) { finish(); return; }
    Navigation.push(Views.Apps);
    var opened;
    try { opened = showApps(host); } catch (error) { finish(); console.error('Operation failed; private details omitted.'); return; }
    opened.then(function() {
      if (!current() || !ConsoleLibrary.visible() || api !== host || isDialogOpen) return;
      if (!Navigation.isCurrent || !Navigation.isCurrent(Views.AppsNav)) Navigation.change(Views.Apps);
    }).catch(function() { console.error('Library request failed.'); }).then(finish, finish);
  };

  // Avoid delay from other polling during pairing
  stopPollingHosts();

  api = host;
  // If the host is not yet paired or has been removed from the server, go to the pairing flow.
  if (!host.paired) {
    // Continue with the pairing flow
    pairingDialog(host, function() {
      if (!current()) { finish(); return; }
      // After pairing the host, save the host object, show the apps, and navigate to the Apps view
      saveHosts();
      openLibrary();
    }, function() {
      if (!current()) { finish(); return; }
      finish();
      // Start polling the host after pairing flow
      startPollingHosts();
    });
  } else {
    // But if the host is already paired and online, then we show the apps and navigate to the Apps view as usual.
    openLibrary();
  }
}

// Handles the change of input mode based on the state of the IP address field mode switch
function handleIpAddressFieldMode() {
  // Finds the existing switch, input field, and select fields elements
  const ipAddressFieldModeSwitch = document.getElementById('ipAddressFieldModeSwitch');
  const ipAddressInputField = document.getElementById('ipAddressInputField');
  const ipAddressSelectFields = document.getElementById('ipAddressSelectFields');
  const ipAddressInput = document.getElementById('ipAddressTextInput');
  const textField = ipAddressInput ? ipAddressInput.closest('.mdl-textfield') : null;

  // Checks if the IP address field mode switch is checked
  if (ipAddressFieldModeSwitch.checked) {
    // Hides the input field and shows the select field
    ipAddressInputField.style.display = 'none';
    ipAddressSelectFields.style.display = 'block';
    if (ipAddressInput && textField) {
      ipAddressInput.setCustomValidity('');
      textField.classList.remove('is-invalid');
    }
  } else {
    // Shows the input field and hides the select field
    ipAddressInputField.style.display = 'block';
    ipAddressSelectFields.style.display = 'none';
    updateIpAddressInputValidationState();
  }
}

// Populates the select IP address fields with options from a specified range
function populateSelectFields(element, start, end, selectedValue) {
  // Iterate through the range from start to end
  for (let i = start; i <= end; i++) {
    // Create a new option element
    const option = document.createElement('option');
    // Set the value and text of the option to the current iteration value
    option.value = i;
    option.text = i;
    // Checks if the current iteration value matches the selected value
    if (i === selectedValue) {
      // Mark the option as selected
      option.selected = true;
    }
    // Append the created option to the select element
    element.appendChild(option);
  }
}

// Initialize the IP address select fields with predefined values
function initIpAddressFields() {
  // Find the existing select fields elements and set the values
  const ipAddressFields = [
    { element: 'ipAddressField1', selectedValue: 192 },
    { element: 'ipAddressField2', selectedValue: 168 },
    { element: 'ipAddressField3', selectedValue: 0 },
    { element: 'ipAddressField4', selectedValue: 0 },
  ];

  // Populate each IP address field with the selected values
  ipAddressFields.forEach(ipAddressField => {
    const element = document.getElementById(ipAddressField.element);
    element.options.length = 0;
    populateSelectFields(element, 0, 255, ipAddressField.selectedValue);
  });
}

function filterUnsupportedResolutions() {
  $('.videoResolutionMenu li').each(function() {
    var resData = $(this).data('value');
    if (resData) {
      var resWidth = parseInt(resData.split(':')[0], 10);
      if (resWidth > maxSupportedWidth) {
        $(this).addClass('mdl-menu__item--full-bleed-divider unsupported-resolution');
        $(this).attr('disabled', 'disabled');
        $(this).text($(this).text() + ' [Unsupported]');
      }
    }
  });
}

function isValidPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function isValidHostAddress(address) {
  if (!address) {
    return false;
  }

  // IPv4 regex
  const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
  
  // IPv6 regex
  const ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
  
  // Hostname regex (FQDN or short hostname)
  const hostnameRegex = /^(([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9\-]*[a-zA-Z0-9])\.)*([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9\-]*[A-Za-z0-9])$/;

  return ipv4Regex.test(address) || ipv6Regex.test(address) || hostnameRegex.test(address);
}

function isPotentialAddressWithOptionalPort(rawInput) {
  const input = (rawInput || '').trim();
  if (!input) {
    return true;
  }

  // Relaxed validation while typing: allow alphanumeric, dots, hyphens, colons, and brackets
  return /^[a-zA-Z0-9.:\[\]\-]*$/.test(input);
}

function updateIpAddressInputValidationState() {
  const ipAddressInput = document.getElementById('ipAddressTextInput');
  const textField = ipAddressInput ? ipAddressInput.closest('.mdl-textfield') : null;
  const usingSelectFields = $('#ipAddressFieldModeSwitch').prop('checked');

  if (!ipAddressInput || !textField || usingSelectFields) {
    return;
  }

  const inputValue = ipAddressInput.value;
  const isPotentialValue = isPotentialAddressWithOptionalPort(inputValue);

  if (!inputValue.trim()) {
    ipAddressInput.setCustomValidity('');
    textField.classList.remove('is-invalid');
    return;
  }

  if (isPotentialValue) {
    ipAddressInput.setCustomValidity('');
    textField.classList.remove('is-invalid');
  } else {
    ipAddressInput.setCustomValidity('invalid-host');
    textField.classList.add('is-invalid');
  }
}

function parseHostAndPortInput(rawInput) {
  const input = (rawInput || '').trim();

  if (!input) {
    return { valid: false, error: 'Please enter a valid host address!' };
  }

  let hostPart = input;
  let portPart = '';

  // Check for IPv6 with port like [fe80::1]:47989
  const ipv6PortMatch = input.match(/^\[(.*)\]:(\d+)$/);
  // Check for IPv6 surrounded by brackets without port like [fe80::1]
  const ipv6BracketMatch = input.match(/^\[(.*)\]$/);
  
  if (ipv6PortMatch) {
    hostPart = ipv6PortMatch[1];
    portPart = ipv6PortMatch[2];
  } else if (ipv6BracketMatch) {
    hostPart = ipv6BracketMatch[1];
  } else {
    // Check if it has a port but is not an IPv6 address
    const firstColon = input.indexOf(':');
    const lastColon = input.lastIndexOf(':');
    
    if (firstColon > 0 && firstColon === lastColon) {
      hostPart = input.substring(0, firstColon).trim();
      portPart = input.substring(firstColon + 1).trim();
    } else {
      hostPart = input;
    }
  }

  if (!hostPart) {
    return { valid: false, error: 'Please enter a valid host address!' };
  }

  if (!isValidHostAddress(hostPart)) {
    return { valid: false, error: 'Please enter a valid host address!' };
  }

  if (portPart) {
    if (!/^\d{1,5}$/.test(portPart)) {
      return { valid: false, error: 'Port must be a numeric value between 1 and 65535!' };
    }

    const parsedPort = parseInt(portPart, 10);
    if (!isValidPort(parsedPort)) {
      return { valid: false, error: 'Please enter a valid port number between 1 and 65535!' };
    }

    return { valid: true, addr: hostPart, port: parsedPort };
  }

  return { valid: true, addr: hostPart, port: 47989 };
}

// The "Find PCs" card: asks the local network for PCs again (the first start does it only when no
// PC is saved), so a PC turned on after the app opened can be paired without typing its address.
var activePcCardSearch = null;

function searchForPcsCard() {
  var card = document.getElementById('scanHostsContainer');
  if (!card || isInGame || card.getAttribute('aria-disabled') === 'true' || typeof searchForPcs !== 'function') return;
  // WebRTC gateways (a PC with the gateway, a phone) are looked for at the same time, on the same network.
  stopHostDiscoveryTimer();
  var scanWebRtc = typeof WebRtcBridge !== 'undefined' && WebRtcBridge.enabled();
  var started;
  var pcScan = new Promise(function(done) {
    started = searchForPcs(done);
    if (!started) done(0);
  });
  if (!started && !scanWebRtc) return;
  discoveryFeedback(true);
  var search = activePcCardSearch = {};
  card.setAttribute('aria-disabled', 'true');
  card.classList.add('host-cell-inactive');
  snackbarLog('Scanning the local network to discover new hosts...');
  var gatewayScan = scanWebRtc ? WebRtcBridge.discoverGateways({ onProgress: function(progress) {
    if (activePcCardSearch !== search || isInGame) return;
    if (progress.complete !== undefined) search.gatewayComplete = progress.complete;
    if (progress.phase === 'fallback' && search.phase !== 'fallback') {
      snackbarLog('Continuing the search for slower gateways. You can select any host already found.');
    } else if (progress.count > (search.count || 0)) {
      snackbarLog(progress.count + ' gateway(s) found so far. Select one while the search continues.');
    }
    search.phase = progress.phase;
    search.count = progress.count;
  } }) : 0;
  Promise.all([pcScan, gatewayScan]).then(function(counts) {
    if (activePcCardSearch !== search) return;
    activePcCardSearch = null;
    card.setAttribute('aria-disabled', 'false');
    card.classList.remove('host-cell-inactive');
    discoveryFeedback(false, !counts[0] && !counts[1]);
    if (counts[0] === null || isInGame) return;
    if (scanWebRtc) scheduleHostDiscovery(false, 12000);
    var total = counts[0] + (counts[1] || 0);
    if (search.gatewayComplete === false) {
      snackbarLogLong(total > 0 ? total + ' new device(s) found. Search incomplete; select one or search again.' :
        'Search incomplete. Try again or enter an IP address.');
      return;
    }
    snackbarLogLong(total > 0 ? total + ' new device(s) found. Select one to pair.' :
      'No new devices found. Check the network or enter an IP address.');
  });
}

function cancelPcSearchCard() {
  if (!activePcCardSearch) return false;
  activePcCardSearch = null;
  discoveryFeedback(false);
  stopSubnetScanner();
  var card = document.getElementById('scanHostsContainer');
  if (card) {
    card.setAttribute('aria-disabled', 'false');
    card.classList.remove('host-cell-inactive');
  }
  return true;
}

// Keep the original 1.5 s dual-mode detection window for a responding Sunshine PC.
// Without a WASM response, let the gateway use its full connection timeout.
async function probeAddHostGateway(address, port, wasmAttempt, attempt) {
  if (typeof WebRtcBridge === 'undefined' || !WebRtcBridge.enabled()) return null;
  var gateway = WebRtcBridge.probeForAddHost(address, port, attempt);
  var timer;
  var grace = new Promise(function(resolve) { timer = setTimeout(resolve, 1500); });
  var fallback = Promise.all([wasmAttempt, grace]).then(function(results) {
    return results[0] ? null : gateway;
  });
  try {
    var result = await Promise.race([gateway, fallback]);
    if (!result && attempt.cancel) attempt.cancel();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// If the `Add Host +` is selected on the host grid, then show the 
// Add Host dialog to enter the connection details for the host PC
function addHostDialog() {
  if (typeof clearTimeout === 'function') stopHostDiscoveryTimer();
  if (!cancelPcSearchCard() && typeof stopSubnetScanner === 'function') stopSubnetScanner();
  var closed = false, pending = false, attempt = {};
  var progress = document.querySelector('#addressProgress');
  function checking(value) {
    pending = value;
    if (progress) progress.hidden = !value;
    $('#continueAddHost').prop('disabled', value);
  }
  checking(false);
  // Find the existing overlay and dialog elements
  var addHostOverlay = document.querySelector('#addHostDialogOverlay');
  var addHostDialog = document.querySelector('#addHostDialog');
  
  // Show the dialog and push the view
  addHostOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(addHostDialog, 'cancelAddHost', Views.AddHostDialog);
  addHostDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.AddHostDialog);
  updateIpAddressInputValidationState();
  // Remove focus from any current active element
  document.activeElement.blur();

  // Cancel the operation if the Cancel button is pressed
  $('#cancelAddHost').off('click');
  $('#cancelAddHost').on('click', function() {
    if (closed) return;
    if (pending) {
      var cancelled = attempt;
      attempt = {};
      checking(false);
      $('#continueAddHost').removeClass('mdl-button--disabled');
      if (cancelled.cancel) { cancelled.cancel(); cancelled.cancel = null; }
      if (Views.AddHostDialog) Views.AddHostDialog.enter(true);
      return;
    }
    closed = true;
    console.log('%c[index.js, addHostDialog]', 'color: green;', 'Closing app dialog and returning.');
    addHostOverlay.style.display = 'none';
    addHostDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    if (typeof clearTimeout === 'function') scheduleHostDiscovery(false, 2000);
    // Re-enable the Continue button after canceling the operation
    $('#continueAddHost').removeClass('mdl-button--disabled').prop('disabled', false);
    // Clear the input field after canceling the operation
    $('#ipAddressTextInput').val('');
    updateIpAddressInputValidationState();
    initIpAddressFields();
  });

  // Send a connection request if the Continue button is pressed
  $('#continueAddHost').off('click');
  $('#continueAddHost').on('click', async function() {
    if (pending || closed) return;
    console.log('%c[index.js, addHostDialog]', 'color: gray;', 'Operation recorded; private details omitted.');
    // Get the IP address value from the input field or select fields
    var inputHost;
    if ($('#ipAddressFieldModeSwitch').prop('checked')) {
      var ipAddressField1 = $('#ipAddressField1').val();
      var ipAddressField2 = $('#ipAddressField2').val();
      var ipAddressField3 = $('#ipAddressField3').val();
      var ipAddressField4 = $('#ipAddressField4').val();
      inputHost = ipAddressField1 + '.' + ipAddressField2 + '.' + ipAddressField3 + '.' + ipAddressField4;
    } else {
      inputHost = $('#ipAddressTextInput').val();
    }
    // Get the IP address and port from the input and validate them
    var parsedHostInput;
    if ($('#ipAddressFieldModeSwitch').prop('checked')) {
      // Select fields only provide IP octets, so always use default HTTP port
      parsedHostInput = { valid: true, addr: inputHost, port: 47989 };
    } else {
      parsedHostInput = parseHostAndPortInput(inputHost);
    }
    // If the input is invalid, show an error message and return early
    if (!parsedHostInput.valid) {
      snackbarLog(parsedHostInput.error);
      return;
    }
    checking(true);
    $('#continueAddHost').addClass('mdl-button--disabled').prop('disabled', true);
    var current = attempt = {};
    try {
      // Send a connection request to the Host object based on the given IP address
      var _nvhttpHost = new NvHTTP(parsedHostInput.addr, myUniqueid, parsedHostInput.addr);
      _nvhttpHost.httpPort = parsedHostInput.port;
      console.log('%c[index.js, addHostDialog]', 'color: gray;', 'Operation recorded; private details omitted.');
      var closeAddHostDialog = function() {
        closed = true;
        $('#continueAddHost').removeClass('mdl-button--disabled').prop('disabled', false);
        console.log('%c[index.js, addHostDialog]', 'color: green;', 'Closing app dialog and returning.');
        addHostOverlay.style.display = 'none';
        addHostDialog.close();
        isDialogOpen = false;
        Navigation.pop();
      };
      var resetAddHostDialog = function() {
        // Re-enable the Continue button and clear the input field
        $('#continueAddHost').removeClass('mdl-button--disabled').prop('disabled', false);
        $('#ipAddressTextInput').val('');
        updateIpAddressInputValidationState();
        initIpAddressFields();
      };
      // The WASM side of pairing, once the PC answered: the dialog closes and the PIN dialog opens. `callbacks` lets the
      // dual flow wait for the result; the WASM-only path passes nothing and behaves as always.
      var pairWasmHost = function(callbacks) {
        snackbarLog('Connecting to ' + _nvhttpHost.hostname + '...');
        // Check if we already have record of this host. If so, we'll
        // need the PPK string to ensure our pairing status is accurate.
        if (hosts[_nvhttpHost.serverUid] != null) {
          // Update the addresses
          hosts[_nvhttpHost.serverUid].address = _nvhttpHost.address;
          hosts[_nvhttpHost.serverUid].userEnteredAddress = _nvhttpHost.userEnteredAddress;
          hosts[_nvhttpHost.serverUid].httpPort = _nvhttpHost.httpPort;
          // Use the host in the array directly to ensure the PPK propagates after pairing
          pairingDialog(hosts[_nvhttpHost.serverUid], function() {
            saveHosts();
            if (callbacks) callbacks.paired(hosts[_nvhttpHost.serverUid]);
          }, callbacks ? callbacks.failed : undefined);
        } else {
          pairingDialog(_nvhttpHost, function() {
            // Host must be in the grid before starting background polling
            addHostToGrid(_nvhttpHost);
            beginBackgroundPollingOfHost(_nvhttpHost);
            saveHosts();
            if (callbacks) callbacks.paired(_nvhttpHost);
          }, callbacks ? callbacks.failed : undefined);
        }
      };
      var wasmAttempt = _nvhttpHost.refreshServerInfoAtAddress(parsedHostInput.addr).then(function() { return true; }, function() { return false; });
      var rtcPort = parsedHostInput.port && parsedHostInput.port !== 47989 ? parsedHostInput.port : 8000;
      var rtc = await probeAddHostGateway(parsedHostInput.addr, rtcPort, wasmAttempt, attempt);
      // A phone cannot offer a Sunshine library. Do not wait for its HTTP timeout.
      var wasmOk = rtc && rtc.deviceKind === 'android' ? false : await wasmAttempt;
      if (closed || current !== attempt) return;
      if (!rtc && !wasmOk) {
        snackbarLogLong(attempt.error || 'Failed to connect to the host. Check the address and try again.');
        return;
      }
      closeAddHostDialog();
      if (!rtc) {
        pairWasmHost();
        resetAddHostDialog();
      } else {
        var result = await WebRtcBridge.routeAddHost({
          address: parsedHostInput.addr, wasmOk: wasmOk, rtc: rtc,
          startWasm: function() {
            return new Promise(function(resolve) {
              pairWasmHost({ paired: function(host) { resolve(host); }, failed: function() { resolve(null); } });
            });
          }
        });
        if (typeof clearTimeout === 'function') scheduleHostDiscovery(false, 12000);
        if (result && ['webrtc','wasm','both'].includes(result.status)) resetAddHostDialog();
      }
    } catch (error) {
      if (current === attempt && (!closed || !isDialogOpen)) snackbarLogLong('Failed to connect to the host. Check the address and try again.');
    } finally {
      if (!closed && current === attempt) {
        checking(false);
        $('#continueAddHost').removeClass('mdl-button--disabled');
      }
    }

  });
}

// Show the Pairing dialog before pairing with the given NvHTTP host object. Returns whether the pairing was successful or failed.
function pairingDialog(nvhttpHost, onSuccess, onFailure) {
  if (!onFailure) {
    onFailure = function() {}
  }

  if (!pairingCert) {
    console.warn('%c[index.js, pairingDialog]', 'color: green;', 'Warning: Pairing certificate is not generated yet. Please ensure Wasm is initialized properly!');
    snackbarLogLong('Something went wrong with the pairing certificate. Please try pairing with the host PC again.');
    onFailure();
    return;
  }

  nvhttpHost.pollServer(function(returnedNvHTTPHost) {
    if (!returnedNvHTTPHost.online) {
      console.error('%c[index.js, pairingDialog]', 'color: gray;', 'Operation failed; private details omitted.'); // Logging both object (for console) and toString-ed object (for text logs)
      snackbarLogLong('Failed to connect to ' + nvhttpHost.hostname + '. Ensure Sunshine is running on your host PC or GameStream is enabled in the GeForce Experience SHIELD settings.');
      onFailure();
      return;
    }

    if (nvhttpHost.paired) {
      onSuccess();
      return;
    }

    if (nvhttpHost.currentGame != 0) {
      snackbarLogLong(nvhttpHost.hostname + ' is currently in a game session. Please quit the running app or restart the computer, then try again.');
      onFailure();
      return;
    }

    // Find the existing overlay and dialog elements
    var pairingOverlay = document.querySelector('#pairingDialogOverlay');
    var pairingDialog = document.querySelector('#pairingDialog');
    var randomNumber = String('0000' + (Math.random() * 10000 | 0)).slice(-4);

    // Rollback to 'Cancel' button text when opening
    $('#cancelPairing').text('Cancel');

    // Change the dialog text element to include the random PIN number
    $('#pairingDialogText').html(
      'Enter this PIN in the VibeShine or Sunshine web interface on your PC.' +
      '<b class="pair-pin">' + randomNumber + '</b>'
    );
    const extra = document.getElementById('pairExtra');
    const options = document.getElementById('pairOptions');
    extra.hidden = true;
    options.setAttribute('aria-expanded', 'false');
    options.onclick = function() {
      extra.hidden = !extra.hidden;
      options.setAttribute('aria-expanded', String(!extra.hidden));
    };

    // Show the dialog and push the view
    pairingOverlay.style.display = 'flex';
    if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(pairingDialog, 'cancelPairing', Views.PairingDialog);
    pairingDialog.showModal();
    isDialogOpen = true;
    Navigation.push(Views.PairingDialog);

    isPairingInProgress = true;
    wasPairingCanceled = false;

    // Cancel the operation if the Cancel button is pressed
    $('#cancelPairing').off('click');
    $('#cancelPairing').on('click', function() {
      console.log('%c[index.js, pairingDialog]', 'color: green;', 'Closing app dialog and returning.');
      sendMessage('cancelRequest', []);
      wasPairingCanceled = true;
      pairingOverlay.style.display = 'none';
      pairingDialog.close();
      isDialogOpen = false;
      Navigation.pop();
      onFailure(); // Release the PC-opening guard even if native cancel is late.
    });

    console.log('%c[index.js, pairingDialog]', 'color: gray;', 'Operation recorded; private details omitted.');
    nvhttpHost.pair(randomNumber).then(function() {
      isPairingInProgress = false;
      if (wasPairingCanceled) return;
      snackbarLog('Successfully paired with ' + nvhttpHost.hostname);
      // Close the dialog if the pairing was successful
      console.log('%c[index.js, pairingDialog]', 'color: green;', 'Closing app dialog and returning.');
      pairingOverlay.style.display = 'none';
      pairingDialog.close();
      isDialogOpen = false;
      Navigation.pop();
      onSuccess();
    }, function(failedPairing) {
      isPairingInProgress = false;
      if (wasPairingCanceled) {
        console.log('%c[index.js, pairingDialog]', 'color: green;', 'Ignored pairing failure due to cancellation.');
        return;
      }
      console.error('%c[index.js, pairingDialog]', 'color: gray;', 'Operation failed; private details omitted.'); // Logging both object (for console) and toString-ed object (for text logs)
      
      // Keep the modal opened, but change the button for "Close"
      $('#cancelPairing').text('Close');
      
      snackbarLog('Failed to pair with ' + nvhttpHost.hostname);
      // If the host is already in a streaming session or failed during pairing,
      // change the dialog text element to include the hostname and display the returned error message
      if (nvhttpHost.currentGame != 0) {
        $('#pairingDialogText').html('Error: ' + escapeHTML(nvhttpHost.hostname) + ' is currently busy!<br><br>You must stop the running app in order to pair with the host.');
      } else {
        $('#pairingDialogText').html('Error: Failed to pair with ' + escapeHTML(nvhttpHost.hostname) + '.<br><br>Please, try pairing with the host again.');
      }
      onFailure();
    });
  });
}

// Add the new NvHTTP Host object inside the host grid
function addHostToGrid(host, ismDNSDiscovered) {
  // Create the host container with the appropriate attributes for the host card
  var hostContainer = $('<div>', {
    id: 'host-container-' + host.serverUid,
    class: 'host-container mdl-card mdl-shadow--4dp',
    role: 'link',
    tabindex: 0,
    'aria-label': host.hostname
  });

  // Create the host cell to serve as a holder for the host box
  var hostCell = $('<div>', {
    id: 'host-' + host.serverUid,
    class: 'mdl-card__title mdl-card--expand'
  });

  // Create the host title wrapper to hold the host title text
  var hostTitle = $('<div>', {
    class: 'host-title mdl-card__title-text'
  });

  // Create the host text placeholder that will contain the host name
  var hostText = $('<span>', {
    class: 'host-text',
    text: host.hostname
  });

  // Create the host menu button with the appropriate attributes for the host menu
  var hostMenu = $('<div>', {
    id: 'hostMenuButton-' + host.serverUid,
    class: 'host-menu',
    role: 'button',
    tabindex: 0,
    'aria-label': host.hostname + ' menu'
  });

  // Create the host center icon to indicate the host's status (online/offline/unpaired)
  var hostStatusIndicator = $('<i>', {
    id: 'host-status-' + host.serverUid,
    class: 'material-icons host-center-icon'
  });

  // Append the host text to the host title wrapper
  hostTitle.append(hostText);

  // Handle animation state based on host title text length
  if (host.hostname.length <= 26) {
    // For host title text of 26 characters or less, disable scrolling text animation
    hostText.addClass('disable-animation');
  } else {
    // For host title text longer than 26 characters, enable scrolling text animation
    hostText.removeClass('disable-animation');
  }

  // Append the host title to the host cell
  hostCell.append(hostTitle);

  // Append the host cell to the host container
  hostContainer.append(hostCell);

  // Append the host menu button to the host container
  hostContainer.append(hostMenu);

  // Append the host status indicator to the host container
  hostContainer.append(hostStatusIndicator);
  hostContainer.append($('<span>', {
    id: 'host-wake-' + host.serverUid, class: 'host-wake-hint',
    text: deviceHint(host)
  }));

  // Set initial status
  updateHostStatusIndicator(host);

  // Attach the click event listener to the host container
  hostContainer.off('click');
  hostContainer.on('click', function() {
    // Prevent further clicks
    if (isClickPrevented) {
      return;
    }
    // Block subsequent clicks immediately
    isClickPrevented = true;
    // Select the host when the Click key is pressed
    hostChosen(host);
    // Reset the click flag after 2 second delay
    setTimeout(() => isClickPrevented = false, 2000);
  });

  // Attach the click event listener to the host menu button
  hostMenu.off('click');
  hostMenu.on('click', function(e) {
    // Prevent the click event from propagating to the host container
    e.stopPropagation();
    // Select the host menu button when the Click key is pressed
    hostMenuDialog(host);
  });

  // Append the host container to the host grid
  $('#host-grid').append(hostContainer);
  if (typeof WebRtcBridge !== 'undefined') WebRtcBridge.decorateHostCard(hostContainer, host);

  // Store the host object in the hosts array using its server UID as the key
  hosts[host.serverUid] = host;

  // Update the host's external IPv4 address if it was discovered via mDNS
  if (ismDNSDiscovered) {
    hosts[host.serverUid].updateExternalAddressIP4();
  }
}

// Function to correctly update and store the valid MAC address of the host in IndexedDB
function updateMacAddress(host) {
  var mac = normalizeWakeMac(host.macAddress);
  if (!mac || isInGame || hosts[host.serverUid] !== host) return;
  host.macAddress = mac;
  // Preserve the separately stored user override; never log either address.
  saveHosts();
}

// Show the Host Menu dialog with host button options
// Actions of a PC card menu, in display order (also the controller order).
function hostMenuActions(host) {
  // A host that only speaks WebRTC has its own short menu.
  if (host && host.webrtcOnly && typeof WebRtcBridge !== 'undefined') return WebRtcBridge.menuActionsFor(host);
  return [
    {
      id: 'refreshApps-' + host.hostname,
      class: 'host-menu-button',
      text: 'Refresh games',
      action: function() {
        // Refresh the list of apps for the target host
        snackbarLogLong('Refreshing the list of games from ' + host.hostname + '...');
        host.clearBoxArt();
        host.getAppListWithCacheFlush();
      }
    },
    {
      id: 'wakeHost-' + host.hostname,
      class: 'host-menu-button',
      text: 'Wake PC (Wake-on-LAN)',
      action: function() {
        setTimeout(function() { WakeHost.open(host); }, 100);
      }
    },
    {
      id: 'streamProfile-' + host.hostname,
      class: 'host-menu-button',
      text: 'Stream profile',
      action: function() {
        setTimeout(function() { openStreamProfileEditor('host', host); }, 100);
      }
    },
    {
      id: 'deleteHost-' + host.hostname,
      class: 'host-menu-button',
      text: 'Delete PC',
      action: function() {
        // Remove the selected host from the list
        setTimeout(() => deleteHostDialog(host), 100);
      }
    },
    {
      id: 'viewDetails-' + host.hostname,
      class: 'host-menu-button',
      text: 'View Details',
      action: function() {
        // View details of the selected host
        setTimeout(() => hostDetailsDialog(host), 100);
      }
    },
  ].concat(typeof WebRtcBridge !== 'undefined' ? WebRtcBridge.extraHostMenuActions(host) : []);
}

function hostMenuDialog(host) {
  // Create an overlay for the dialog and append it to the body
  var hostMenuDialogOverlay = $('<div>', {
    id: 'hostMenuDialogOverlay-' + host.serverUid,
    class: 'dialog-overlay'
  }).appendTo(document.body);

  // Create the dialog element and append it to the overlay
  var hostMenuDialog = $('<dialog>', {
    id: 'hostMenuDialog-' + host.serverUid,
    class: 'mdl-dialog'
  }).appendTo(hostMenuDialogOverlay);

  // Add the dialog title with the host's name
  $('<h3>', {
    id: 'hostMenuDialogTitle-' + host.serverUid,
    class: 'mdl-dialog__title',
    text: host.hostname
  }).appendTo(hostMenuDialog);

  // Create a content section inside the dialog
  var hostMenuDialogContent = $('<div>', {
    class: 'mdl-dialog__content'
  }).appendTo(hostMenuDialog);

  // The menu actions, with their button ids, in the order they are shown
  var hostMenuDialogOptions = hostMenuActions(host);

  // Loop through each option to create a button in the dialog
  hostMenuDialogOptions.forEach(function(menuOption) {
    var hostMenuDialogOption = $('<button>', {
      type: 'button',
      id: menuOption.id,
      class: 'mdl-button mdl-js-button mdl-button--raised mdl-button--colored mdl-js-ripple-effect ' + menuOption.class,
      text: menuOption.text
    });
    // Trigger the action if the Option button is pressed
    hostMenuDialogOption.off('click');
    hostMenuDialogOption.click(function() {
      $(hostMenuDialogOverlay).css('display', 'none');
      hostMenuDialog[0].close();
      hostMenuDialogOverlay.remove();
      isDialogOpen = false;
      Navigation.pop();
      menuOption.action();
    });
    // Append the button to the dialog content
    hostMenuDialogOption.appendTo(hostMenuDialogContent);
  });

  // Create the actions section inside the dialog
  var hostMenuDialogActions = $('<div>', {
    class: 'mdl-dialog__actions'
  }).appendTo(hostMenuDialog);

  // Create and set up the Close button
  var closeHostMenuDialog = $('<button>', {
    type: 'button',
    id: 'closeHostMenu',
    class: 'mdl-button mdl-js-button mdl-button--raised mdl-button--colored mdl-js-ripple-effect',
    text: 'Close'
  });

  // Close the dialog if the Close button is pressed
  closeHostMenuDialog.off('click');
  closeHostMenuDialog.click(function() {
    console.log('%c[index.js, hostMenuDialog]', 'color: green;', 'Closing app dialog and returning.');
    $(hostMenuDialogOverlay).css('display', 'none');
    hostMenuDialog[0].close();
    hostMenuDialogOverlay.remove();
    isDialogOpen = false;
    Navigation.pop();
  }).appendTo(hostMenuDialogActions);

  // If the dialog element doesn't support the showModal method, register it with dialogPolyfill
  if (!hostMenuDialog[0].showModal) {
    dialogPolyfill.registerDialog(hostMenuDialog[0]);
  }

  // Show the dialog and push the view
  $(hostMenuDialogOverlay).css('display', 'flex');
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(hostMenuDialog[0], 'closeHostMenu', Views.HostMenuDialog,{opener:'host-container-'+host.serverUid});
  hostMenuDialog[0].showModal();
  isDialogOpen = true;
  Navigation.push(Views.HostMenuDialog, host.hostname);
  setTimeout(() => Navigation.switch(), 5);
}

// Show a confirmation with the Delete Host dialog before removing the host object
function deleteHostDialog(host) {
  // Find the existing overlay and dialog elements
  var deleteHostOverlay = document.querySelector('#deleteHostDialogOverlay');
  var deleteHostDialog = document.querySelector('#deleteHostDialog');

  // Change the dialog title and text elements to include the hostname
  document.getElementById('deleteHostDialogTitle').innerHTML = 'Delete Host';
  document.getElementById('deleteHostDialogText').textContent = 'Are you sure you want to delete ' + host.hostname + '?';

  // Show the dialog and push the view
  deleteHostOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(deleteHostDialog, 'cancelDeleteHost', Views.DeleteHostDialog);
  deleteHostDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.DeleteHostDialog);

  // Cancel the operation if the Cancel button is pressed
  $('#cancelDeleteHost').off('click');
  $('#cancelDeleteHost').on('click', function() {
    console.log('%c[index.js, deleteHostDialog]', 'color: green;', 'Closing app dialog and returning.');
    deleteHostOverlay.style.display = 'none';
    deleteHostDialog.close();
    isDialogOpen = false;
    Navigation.pop();
  });

  // Remove the host object if the Continue button is pressed
  // locally remove the hostname/ip from the saved `hosts` array
  // NOTE: this does not make the host forget the pairing to us
  // This means we can re-add the host, and will still be paired
  $('#continueDeleteHost').off('click');
  $('#continueDeleteHost').on('click', function() {
    console.log('%c[index.js, deleteHostDialog]', 'color: gray;', 'Operation recorded; private details omitted.');
    // Remove the host container from the grid
    $('#host-container-' + host.serverUid).remove();
    // Stop background polling for removed host
    endBackgroundPollingOfHost(host);
    // Remove the host from the hosts object
    delete hosts[host.serverUid];
    // Save the updated hosts
    saveHosts();
    if (typeof WebRtcBridge !== 'undefined') WebRtcBridge.onWasmHostRemoved(host);
    // The PC's streaming profiles go with it
    if (typeof StreamProfiles !== 'undefined') StreamProfiles.forgetHost(String(host.serverUid));
    // If host removed, show snackbar message
    snackbarLog(host.hostname + ' has been deleted successfully.');
    deleteHostOverlay.style.display = 'none';
    deleteHostDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    // Reset the Hosts view navigation index to prevent possible out-of-bounds errors
    Views.Hosts.view.reset();
    Navigation.switch();
  });
}

// Show a confirmation with the Delete Host dialog before removing all hosts objects
function deleteAllHostsDialog() {
  if (Object.keys(hosts).length === 0 && !(typeof WebRtcBridge !== 'undefined' && WebRtcBridge.count() > 0)) {
    // If there are no hosts, show snackbar message
    snackbarLog('No host exists.');
    return;
  } else {
    // Find the existing overlay and dialog elements
    var deleteHostOverlay = document.querySelector('#deleteHostDialogOverlay');
    var deleteHostDialog = document.querySelector('#deleteHostDialog');

    // Change the dialog title and text elements
    document.getElementById('deleteHostDialogTitle').innerHTML = 'Delete All Hosts';
    document.getElementById('deleteHostDialogText').innerHTML = 'Are you sure you want to delete all existing hosts?';
    
    // Show the dialog and push the view
    deleteHostOverlay.style.display = 'flex';
    if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(deleteHostDialog, 'cancelDeleteHost', Views.DeleteHostDialog, {opener:'removeAllHostsBtn'});
    deleteHostDialog.showModal();
    isDialogOpen = true;
    Navigation.push(Views.DeleteHostDialog);
  
    // Cancel the operation if the Cancel button is pressed
    $('#cancelDeleteHost').off('click');
    $('#cancelDeleteHost').on('click', function() {
      console.log('%c[index.js, deleteAllHostsDialog]', 'color: green;', 'Closing app dialog and returning.');
      deleteHostOverlay.style.display = 'none';
      deleteHostDialog.close();
      isDialogOpen = false;
      Navigation.pop();
      Navigation.switch();
    });
  
    // Remove all existing hosts if the Continue button is pressed
    $('#continueDeleteHost').off('click');
    $('#continueDeleteHost').on('click', function() {
      console.log('%c[index.js, deleteAllHostsDialog]', 'color: green;', 'Removing all hosts, closing app dialog, and returning.');
      // Stop background polling for all hosts before removing them
      stopPollingHosts();
      // Iterate through all hosts and remove them
      for (var serverUid in hosts) {
        if (hosts.hasOwnProperty(serverUid)) {
          var host = hosts[serverUid];
          // Remove the host container from the grid
          $('#host-container-' + host.serverUid).remove();
          // Remove the host from the hosts object
          delete hosts[host.serverUid];
          // Save the updated hosts (empty hosts object)
          saveHosts();
        }
      }
      // Without PCs no profile applies
      if (typeof StreamProfiles !== 'undefined') StreamProfiles.clearAll();
      if (typeof WebRtcBridge !== 'undefined') WebRtcBridge.onAllHostsRemoved();
      // If all hosts removed, show snackbar message
      snackbarLog('All hosts have been deleted successfully.');
      deleteHostOverlay.style.display = 'none';
      deleteHostDialog.close();
      isDialogOpen = false;
      Navigation.pop();
      // Reset the Hosts view navigation index to prevent possible out-of-bounds errors
      Views.Hosts.view.reset();
      Navigation.switch();
    });
  }
}

// Confirms removing every PC and game profile; PCs, pairings and Settings stay.
function deleteAllProfilesDialog() {
  var counts = typeof StreamProfiles !== 'undefined' ? StreamProfiles.count() : {hosts: 0, games: 0};
  if (counts.hosts === 0 && counts.games === 0) {
    snackbarLog('No streaming profiles exist.');
    return;
  }
  var overlay = document.querySelector('#deleteHostDialogOverlay');
  var dialog = document.querySelector('#deleteHostDialog');
  document.getElementById('deleteHostDialogTitle').innerHTML = 'Remove All Profiles';
  document.getElementById('deleteHostDialogText').textContent =
    'Remove all PC and game profiles? Your Settings and PC pairings are kept.';
  overlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(dialog, 'cancelDeleteHost', Views.DeleteHostDialog, {opener: 'removeAllProfilesBtn'});
  dialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.DeleteHostDialog);
  function closeDialog() {
    overlay.style.display = 'none';
    dialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
  }
  $('#cancelDeleteHost').off('click');
  $('#cancelDeleteHost').on('click', closeDialog);
  $('#continueDeleteHost').off('click');
  $('#continueDeleteHost').on('click', function() {
    var removed = StreamProfiles.clearAll();
    closeDialog();
    snackbarLog(removed ? 'All streaming profiles have been removed.' : 'Could not remove the profiles. Check storage and try again.');
  });
}

// Show the Host Details dialog with host information details
function hostDetailsDialog(host) {
  // Create an overlay for the dialog and append it to the body
  var hostDetailsDialogOverlay = $('<div>', {
    id: 'hostDetailsDialogOverlay-' + host.serverUid,
    class: 'dialog-overlay'
  }).appendTo(document.body);

  // Create the dialog element and append it to the overlay
  var hostDetailsDialog = $('<dialog>', {
    id: 'hostDetailsDialog-' + host.serverUid,
    class: 'mdl-dialog'
  }).appendTo(hostDetailsDialogOverlay);

  // Add a dialog title named Host Details
  $('<h3>', {
    id: 'hostDetailsDialogTitle-' + host.serverUid,
    class: 'mdl-dialog__title',
    text: 'Host Details'
  }).appendTo(hostDetailsDialog);

  // Create a content section inside the dialog
  var hostDetailsDialogContent = $('<div>', {
    class: 'mdl-dialog__content'
  }).appendTo(hostDetailsDialog);

  // Add a paragraph with multiple lines of text
  $('<p>', {
    id: 'hostDetailsDialogText-' + host.serverUid,
    class: 'host-details-text',
    css: { 'white-space': 'pre-line' },
    text: 'Name: ' + host.hostname + '\n' +
          'State: ' + (host.online ? 'ONLINE' : 'OFFLINE') + '\n' +
          'Active Address: ' + (host.address && host.externalPort ? host.address + ':' + host.externalPort : 'NULL') + '\n' +
          'UUID: ' + (host.serverUid ? host.serverUid : 'NULL') + '\n' +
          'Local Address: ' + (host.localAddress && host.externalPort ? host.localAddress + ':' + host.externalPort : 'NULL') + '\n' +
          'MAC Address: ' + (host.macAddress ? host.macAddress : 'NULL') + '\n' +
          'Pair State: ' + (host.paired ? 'PAIRED' : 'UNPAIRED') + '\n' +
          'Running Game ID: ' + host.currentGame + '\n' +
          'HTTP Port: ' + (host.httpPort ? host.httpPort : 'NULL') + '\n' +
          'HTTPS Port: ' + (host.httpsPort ? host.httpsPort : 'NULL')
  }).appendTo(hostDetailsDialogContent);

  // Create the actions section inside the dialog
  var hostDetailsDialogActions = $('<div>', {
    class: 'mdl-dialog__actions'
  }).appendTo(hostDetailsDialog);

  // Create and set up the Close button
  var closeHostDetailsDialog = $('<button>', {
    type: 'button',
    id: 'closeHostDetails',
    class: 'mdl-button mdl-js-button mdl-button--raised mdl-button--colored mdl-js-ripple-effect',
    text: 'Close'
  });

  // Close the dialog if the Close button is pressed
  closeHostDetailsDialog.off('click');
  closeHostDetailsDialog.click(function() {
    console.log('%c[index.js, hostDetailsDialog]', 'color: green;', 'Closing app dialog and returning.');
    $(hostDetailsDialogOverlay).css('display', 'none');
    hostDetailsDialog[0].close();
    hostDetailsDialogOverlay.remove();
    isDialogOpen = false;
    Navigation.pop();
  }).appendTo(hostDetailsDialogActions);

  // If the dialog element doesn't support the showModal method, register it with dialogPolyfill
  if (!hostDetailsDialog[0].showModal) {
    dialogPolyfill.registerDialog(hostDetailsDialog[0]);
  }

  // Show the dialog and push the view
  $(hostDetailsDialogOverlay).css('display', 'flex');
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(hostDetailsDialog[0], 'closeHostDetails', Views.HostDetailsDialog,{opener:'host-container-'+host.serverUid});
  hostDetailsDialog[0].showModal();
  isDialogOpen = true;
  Navigation.push(Views.HostDetailsDialog);
  setTimeout(() => Navigation.switch(), 5);
}


// Handle layout elements when displaying the Settings view
function showSettingsMode() {
  stopHostDiscoveryTimer();
  stopSubnetScanner();
  console.log('%c[index.js, showSettingsMode]', 'color: green;', 'Entering "Show Settings" mode.');
  $('#header-title').html('Settings');
  $('#header-logo').show();
  $('#main-header').show();
  $('#goBackBtn').show();
  $('#restoreDefaultsBtn').show();
  $('#main-content').children().not('#listener, #loadingSpinner, #wasmSpinner').show();
  $('#host-grid').hide();
  $('#game-grid').hide();
  $('.nav-menu-parent').hide();
  $('#settingsBtn').hide();
  $('#quitRunningAppBtn').hide();
  $('#connection-warnings').css('display', 'none');
  $('#performance-stats').css('display', 'none');
  $('#main-content').removeClass('fullscreen');
  $('#listener').removeClass('fullscreen');

  stopPollingHosts();
  Navigation.start();
}

// Show the Settings list
function showSettings() {
  var transport = typeof TransportRouter !== 'undefined' ? TransportRouter.current() : 'wasm';
  ConsoleLibrary.settings();
  $('#wasmSpinner, #loadingSpinner').hide();
  $('#main-header').children().show();
  $('#main-header').css({'backgroundColor': '#333846', 'boxShadow': 'none'});
  $('#settings-list').removeClass('hide-container').css('display', 'flex');
  Navigation.push(Views.Settings);
  showSettingsMode();
  ConsoleLibrary.hide();
  if (typeof WebRtcBridge !== 'undefined' && WebRtcBridge.applySettingsModeBadges) WebRtcBridge.applySettingsModeBadges(transport);
}

// Reset the current settings view by clearing the selection and hiding the right pane
function resetSettingsView() {
  closeActiveVisibleMenu();
  // Hide all settings options from the right pane
  document.querySelectorAll('.settings-options').forEach(function(settingsOption) {
    settingsOption.style.display = 'none';
  });

  // Remove the 'selected' class from all settings categories
  document.querySelectorAll('.settings-category').forEach(function(settingsCategory) {
    settingsCategory.classList.remove('selected');
  });
}

// Navigate to the provided settings view by pushing the target view and set the focus to the setting
function navigateSettingsView(view) {
  Navigation.pop();
  Navigation.push(view);
  setTimeout(() => Navigation.switch(), 250);
}

// Handle category selection, display appropriate options, and navigate to the provided settings pane
function handleSettingsView(category) {
  // Reset the current settings view before navigating to the next settings view
  resetSettingsView();

  // Show appropriate settings options in the target pane based on the selected settings category
  const targetPaneOptions = document.getElementById(category);
  const selectedCategory = document.querySelector(`.settings-category[data-category="${category}"]`);

  // Show the target pane options if the target pane exists
  if (targetPaneOptions) {
    // Show the pane view
    targetPaneOptions.style.display = 'block';
  } else {
    // Otherwise, exit early
    return;
  }

  // Add the 'selected' class to the clicked settings category
  if (selectedCategory) {
    // Mark the category as selected
    selectedCategory.classList.add('selected');
  } else {
    // Otherwise, exit early
    return;
  }

  // Navigate to the corresponding settings view
  switch (category) {
    case 'basicSettings': // Navigate to the BasicSettings view
      navigateSettingsView(Views.BasicSettings);
      break;
    case 'hostSettings': // Navigate to the HostSettings view
      navigateSettingsView(Views.HostSettings);
      break;
    case 'inputSettings': // Navigate to the InputSettings view
      navigateSettingsView(Views.InputSettings);
      break;
    case 'audioSettings': // Navigate to the AudioSettings view
      navigateSettingsView(Views.AudioSettings);
      break;
    case 'advancedSettings': // Navigate to the AdvancedSettings view
      navigateSettingsView(Views.AdvancedSettings);
      break;
    case 'aboutSettings': // Navigate to the AboutSettings view
      navigateSettingsView(Views.AboutSettings);
      break;
    default:
      break;
  }
}

// Show the Navigation Guide dialog
function navigationGuideDialog(onClose) {
  // Find the existing overlay and dialog elements
  var navGuideDialogOverlay = document.querySelector('#navGuideDialogOverlay');
  var navGuideDialog = document.querySelector('#navGuideDialog');

  // Show the dialog and push the view
  navGuideDialogOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(navGuideDialog, 'closeNavGuide', Views.NavigationGuideDialog, {opener:'navigationGuideBtn'});
  navGuideDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.NavigationGuideDialog);
  if (typeof ControllerIdentity !== 'undefined') ControllerIdentity.localizeGuide();

  // Close the dialog if the Close button is pressed
  $('#closeNavGuide').off('click');
  $('#closeNavGuide').on('click', function() {
    console.log('%c[index.js, navigationGuideDialog]', 'color: green;', 'Closing app dialog and returning.');
    navGuideDialogOverlay.style.display = 'none';
    navGuideDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
    if (typeof onClose === 'function') onClose();
  });
}


// Show a confirmation with the Restore Defaults dialog before restoring the default settings
function restoreDefaultsDialog() {
  // Find the existing overlay and dialog elements
  var restoreDefaultsDialogOverlay = document.querySelector('#restoreDefaultsDialogOverlay');
  var restoreDefaultsDialog = document.querySelector('#restoreDefaultsDialog');

  // Show the dialog and push the view
  restoreDefaultsDialogOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(restoreDefaultsDialog, 'cancelRestoreDefaults', Views.RestoreDefaultsDialog, {opener:'restoreDefaultsBtn'});
  restoreDefaultsDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.RestoreDefaultsDialog);

  // Cancel the operation if the Cancel button is pressed
  $('#cancelRestoreDefaults').off('click');
  $('#cancelRestoreDefaults').on('click', function() {
    console.log('%c[index.js, restoreDefaultsDialog]', 'color: green;', 'Closing app dialog and returning.');
    restoreDefaultsDialogOverlay.style.display = 'none';
    restoreDefaultsDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
  });

  // Restore all default settings if the Continue button is pressed
  $('#continueRestoreDefaults').off('click');
  $('#continueRestoreDefaults').on('click', function() {
    console.log('%c[index.js, restoreDefaultsDialog]', 'color: green;', 'Restoring default settings, closing app dialog, and returning.');
    // Reset any settings to their default state and save the updated values
    restoreDefaultsSettingsValues();
    // If the settings have been reset to default, show snackbar message
    snackbarLog('Settings have been restored to their default values.');
    restoreDefaultsDialogOverlay.style.display = 'none';
    restoreDefaultsDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
    // Show the required Restart Moonlight dialog and push the view
    setTimeout(() => requiredRestartAppDialog(), 2000);
  });
}

// Show the Warning dialog
function warningDialog(title, message) {
  // Find the existing overlay and dialog elements
  var warningDialogOverlay = document.querySelector('#warningDialogOverlay');
  var warningDialog = document.querySelector('#warningDialog');

  // Change the dialog title and text element with a custom warning message
  document.getElementById('warningDialogTitle').innerHTML = title;
  document.getElementById('warningDialogText').innerHTML = message;
  // Update the visible warning without stacking another navigation view.
  if (warningDialog.open) return;

  // Show the dialog and push the view
  warningDialogOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(warningDialog, 'closeWarning', Views.WarningDialog);
  warningDialog.showModal();
  document.body.classList.add('warning-open');
  isDialogOpen = true;
  if (typeof StreamStartup !== 'undefined') StreamStartup.cover(true);
  Navigation.push(Views.WarningDialog);

  // Cancel the operation if the Close button is pressed
  warningDialog.oncancel = function(event) {
    event.preventDefault();
    document.getElementById('closeWarning').click();
  };
  $('#closeWarning').off('click');
  $('#closeWarning').on('click', function() {
    console.log('%c[index.js, warningDialog]', 'color: green;', 'Closing app dialog and returning.');
    warningDialogOverlay.style.display = 'none';
    warningDialog.close();
    document.body.classList.remove('warning-open');
    isDialogOpen = false;
    Navigation.pop();
    var returning = pendingWarningReturn;
    pendingWarningReturn = null;
    if (returning && returning === api && !document.hidden && !isInGame &&
        !(typeof StreamStartup !== 'undefined' && StreamStartup.active())) {
      showApps(returning);
    } else if (isInGame && !(typeof StreamStartup !== 'undefined' && StreamStartup.active())) {
      document.getElementById('wasm_module').focus();
    } else {
      Navigation.switch();
      if (typeof StreamStartup !== 'undefined') StreamStartup.cover(false);
    }
  });
}

// Restart the application
function restartApplication() {
  var restartApplication = window.location;
  restartApplication.reload(true);
}

// Show the Restart Moonlight dialog
function restartAppDialog() {
  // Find the existing overlay and dialog elements
  var restartAppDialogOverlay = document.querySelector('#restartAppDialogOverlay');
  var restartAppDialog = document.querySelector('#restartAppDialog');

  // Change the dialog text element to confirm whether the user wants to restart the application
  document.getElementById('restartAppDialogText').innerHTML = 'Are you sure you want to restart VibeLight?';

  // Show the dialog and push the view
  restartAppDialogOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(restartAppDialog, 'cancelRestartApp', Views.RestartMoonlightDialog, {opener:'restartAppBtn'});
  restartAppDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.RestartMoonlightDialog);

  // Cancel the operation if the Cancel button is pressed
  $('#cancelRestartApp').off('click');
  $('#cancelRestartApp').on('click', function() {
    console.log('%c[index.js, restartAppDialog]', 'color: green;', 'Closing app dialog and returning.');
    restartAppDialogOverlay.style.display = 'none';
    restartAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
  });

  // Restart the application if the Restart button is pressed
  $('#continueRestartApp').off('click');
  $('#continueRestartApp').on('click', function() {
    console.log('%c[index.js, restartAppDialog]', 'color: green;', 'Closing app dialog, restarting application, and returning.');
    restartAppDialogOverlay.style.display = 'none';
    restartAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    restartApplication();
  });
}

// Show the required Restart Moonlight dialog
function requiredRestartAppDialog() {
  // Find the existing overlay and dialog elements
  var restartAppDialogOverlay = document.querySelector('#restartAppDialogOverlay');
  var restartAppDialog = document.querySelector('#restartAppDialog');

  // Change the dialog text element to inform the user that a restart is required
  document.getElementById('restartAppDialogText').innerHTML = 'In order for your changes to take effect, a restart of the application is required.'
  + '<br><br>' + 'Would you like to proceed with the restart?';

  // Show the dialog and push the view
  restartAppDialogOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(restartAppDialog, 'cancelRestartApp', Views.RestartMoonlightDialog, {opener:'restartAppBtn'});
  restartAppDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.RestartMoonlightDialog);

  // Cancel the operation if the Cancel button is pressed
  $('#cancelRestartApp').off('click');
  $('#cancelRestartApp').on('click', function() {
    console.log('%c[index.js, restartAppDialog]', 'color: green;', 'Closing app dialog and returning.');
    restartAppDialogOverlay.style.display = 'none';
    restartAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.switch();
  });

  // Restart the application if the Restart button is pressed
  $('#continueRestartApp').off('click');
  $('#continueRestartApp').on('click', function() {
    console.log('%c[index.js, restartAppDialog]', 'color: green;', 'Closing app dialog, restarting application, and returning.');
    restartAppDialogOverlay.style.display = 'none';
    restartAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    restartApplication();
  });
}

// Exit the application
function exitApplication() {
  var exitApplication = tizen.application.getCurrentApplication();
  exitApplication.exit();
}

// Show the Exit Moonlight dialog
function exitAppDialog() {
  // Find the existing overlay and dialog elements
  var exitAppOverlay = document.querySelector('#exitAppDialogOverlay');
  var exitAppDialog = document.querySelector('#exitAppDialog');

  // Show the dialog and push the view
  exitAppOverlay.style.display = 'flex';
  if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(exitAppDialog, 'cancelExitApp', Views.ExitMoonlightDialog);
  exitAppDialog.showModal();
  isDialogOpen = true;
  Navigation.push(Views.ExitMoonlightDialog);

  // Cancel the operation if the Cancel button is pressed
  $('#cancelExitApp').off('click');
  $('#cancelExitApp').on('click', function() {
    console.log('%c[index.js, exitAppDialog]', 'color: green;', 'Closing app dialog and returning');
    exitAppOverlay.style.display = 'none';
    exitAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    Navigation.change(ConsoleLibrary.visible() ? Views.Apps : Views.Hosts);
  });

  // Exit the application if the Exit button is pressed
  $('#continueExitApp').off('click');
  $('#continueExitApp').on('click', function() {
    console.log('%c[index.js, exitAppDialog]', 'color: green;', 'Closing app dialog, exiting application, and returning to Smart Hub.');
    exitAppOverlay.style.display = 'none';
    exitAppDialog.close();
    isDialogOpen = false;
    Navigation.pop();
    exitApplication();
  });
}


// Handle layout elements when displaying the Apps view
function showAppsMode() {
  console.log('%c[index.js, showAppsMode]', 'color: green;', 'Entering "Show Apps" mode.');
  // Every menu return owns the end of the stream overlay, including launches
  // that fail before native termination. The native stream still owns teardown.
  if (typeof StreamSession !== 'undefined') StreamSession.reset();
  if (typeof StreamOverlay !== 'undefined') StreamOverlay.close(true);
  $('#header-title').html('Apps');
  $('#header-logo').show();
  $('#main-header').show();
  $('#goBackBtn').show();
  $('#quitRunningAppBtn').show();
  $('#main-content').children().not('#listener, #loadingSpinner, #wasmSpinner').show();
  $('#host-grid').hide();
  $('#settings-list').hide();
  $('.nav-menu-parent').hide();
  $('#settingsBtn').hide();
  $('#restoreDefaultsBtn').hide();
  $('#connection-warnings').css('display', 'none');
  $('#performance-stats').css('display', 'none');
  $('#main-content').removeClass('fullscreen');
  $('#listener').removeClass('fullscreen');
  $('#loadingSpinner').css('display', 'none');
  $('body').css('backgroundColor', '#282C38');
  $('#wasm_module').css('display', 'none');

  isInGame = false;
  if (typeof ControllerIdentity !== 'undefined') ControllerIdentity.refreshPlayers();
  SessionDiagnostics.finish('Returned to menu');
  // A failed launch can return here without ever creating a native stream, so
  // there may be no cleanup callback to close the gesture-created context.
  stopAudioScheduler(true);
  startDisplayRefreshEstimator();
  // Resume the JavaScript gamepad polling that showStreamMode() stopped, so the
  // pads drive UI navigation again. Calling this when already running is a no-op.
  Controller.startWatching();
  // We want to eventually poll on the app screen, but we can't now because
  // it slows down box art loading and we don't update the UI live anyway.
  stopPollingHosts();
  Navigation.start();
}

// Show the Apps grid
var pendingWarningReturn = null;
function showApps(host) {
  // A native failure can terminate while its warning still owns the screen.
  // Resume the single menu return when that warning is dismissed.
  if (isDialogOpen && document.getElementById('warningDialog').open) {
    pendingWarningReturn = host;
    return Promise.resolve();
  }
  pendingWarningReturn = null;
  return ConsoleLibrary.open(host);
}

// Show a confirmation with the Quit App dialog before stopping the running app
function quitAppDialog() {
  var host = api, appID = host && host.currentGame;
  if (!appID) { snackbarLog('No app is currently running.'); return Promise.resolve(); }
  var sequence = quitAppDialog.sequence = (quitAppDialog.sequence || 0) + 1;
  var lifecycle = typeof AppLifecycle !== 'undefined' ? AppLifecycle.epoch() : 0;
  function current() {
    return api === host && host.currentGame === appID && quitAppDialog.sequence === sequence &&
      (typeof AppLifecycle === 'undefined' || AppLifecycle.current(lifecycle));
  }
  return Promise.resolve().then(function() { return host.getAppById(appID); }).then(function(game) {
    if (!current()) return;
    if (!game) throw new Error('Unknown running game');
    var overlay = document.querySelector('#quitAppDialogOverlay');
    var dialog = document.querySelector('#quitAppDialog');
    document.getElementById('quitAppDialogText').textContent = 'Are you sure you want to quit ' + game.title + '? All unsaved data will be lost.';
    if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(dialog, 'cancelQuitApp', Views.QuitAppDialog);
    overlay.style.display = 'flex'; dialog.showModal(); isDialogOpen = true;
    Navigation.push(Views.QuitAppDialog);
    function close() {
      overlay.style.display = 'none'; dialog.close(); isDialogOpen = false;
      Navigation.pop();
    }
    $('#cancelQuitApp').off('click').on('click', function() { quitAppDialog.sequence++; close(); Navigation.switch(); });
    $('#continueQuitApp').off('click').on('click', function() {
      var accepted = current(); quitAppDialog.sequence++; close();
      if (!accepted) return;
      return stopGame(host, function() { if (api === host) Navigation.switch(); });
    });
  }).catch(function() { if (current()) snackbarLogLong('Could not identify the running game.'); });
}

// Handle layout elements when displaying the Stream view
function showStreamMode() {
  console.log('%c[index.js, showStreamMode]', 'color: green;', 'Entering "Show Stream" mode.');
  stopSubnetScanner();
  ConsoleLibrary.suspend();
  stopHostDiscoveryTimer();
  $('#main-header').hide();
  $('#main-content').children().not('#listener, #loadingSpinner').hide();
  $('#main-content').addClass('fullscreen');
  $('#listener').addClass('fullscreen');
  $('#loadingSpinner').css('display', typeof StreamStartup !== 'undefined' && StreamStartup.active() ? 'none' : 'inline-block');

  isInGame = true;
  stopPollingHosts();
  WakeHost.cancel();
  SessionDiagnostics.start();
  stopDisplayRefreshEstimator();
  // Stop the JavaScript gamepad polling for the duration of the stream. It runs
  // on the main thread alongside the media element, and the native input thread
  // already covers the pads while streaming.
  Controller.stopWatching();
  fullscreenWasmModule();
  handleOnScreenOverlays();
  Navigation.stop();
  if (typeof StreamStartup !== 'undefined') StreamStartup.cover(false);
}

// Maximize the size of the Wasm module by scaling and resizing appropriately
function fullscreenWasmModule() {
  var streamWidth = $('#selectResolution').data('value').split(':')[0];
  var streamHeight = $('#selectResolution').data('value').split(':')[1];
  var screenWidth = window.innerWidth;
  var screenHeight = window.innerHeight;

  var xRatio = screenWidth / streamWidth;
  var yRatio = screenHeight / streamHeight;

  var zoom = Math.min(xRatio, yRatio);

  var module = $('#wasm_module')[0];
  module.width = zoom * streamWidth;
  module.height = zoom * streamHeight;
  module.style.marginTop = ((screenHeight - module.height) / 2) + 'px';
}

// Handle on-screen overlays when the streaming session starts
function handleOnScreenOverlays() {
  // Find the existing toggle switch elements
  const disableWarningsSwitch = document.getElementById('disableWarningsSwitch');

  // Check if the disable warnings switch is checked, then hide or show the connection warning messages
  disableWarningsSwitch.checked ? $('#connection-warnings').css('display', 'none') : $('#connection-warnings').css('display', 'inline-block');

  // Check if the performance stats switch is checked, then show or hide the performance statistics information
  $('#performance-stats').css('display', 'none');
}

// Start the given appID. If another app is running, offer to quit it. Otherwise, if the given app is already running, just resume it.
function prepareStreamAudio() {
  // Create the AudioContext here, while still running synchronously inside the
  // user gesture handler. Creating it later, from a Promise callback or a WASM
  // proxied call, puts it outside the gesture and Tizen's autoplay policy makes
  // the constructor block indefinitely.
  try {
    if (window._mlAudioCtx) {
      stopAudioScheduler(true);
    }
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      try {
        window._mlAudioCtx = new AudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
      } catch (e) {
        window._mlAudioCtx = new AudioCtx();
      }
    } else {
      console.error('%c[index.js, startGame]', 'color: gray;', 'Operation failed; private details omitted.');
      window._mlAudioCtx = null;
    }
  } catch (e) {
    console.error('%c[index.js, startGame]', 'color: gray;', 'Operation failed; private details omitted.');
    window._mlAudioCtx = null;
  }

}

function startGame(host, appID, audioPrepared) {
  if (startGame.pending) startGame.pending.cancel();
  if (!host || !host.paired) return Promise.resolve();
  var launchScope = createMenuRequestScope();
  startGame.pending = launchScope;
  if(typeof StreamStartup !== 'undefined') StreamStartup.begin(host,function(){launchScope.cancel();});
  var lifecycleEpoch = typeof AppLifecycle !== 'undefined' ? AppLifecycle.epoch() : 0;
  var settled = false, handedOff = false, closeDialog = null;
  var launchStep = 'pc';
  function launchCurrent() {
    return launchScope.active && startGame.pending === launchScope &&
      (typeof AppLifecycle === 'undefined' || AppLifecycle.current(lifecycleEpoch));
  }
  function releasePreparedAudio() {
    if (settled) return;
    settled = true;
    if(typeof StreamStartup !== 'undefined') StreamStartup.finish();
    if (closeDialog) closeDialog(false);
    isInGame = false;
    $('#loadingSpinnerMessage').text('');
    if (typeof stopAudioScheduler === 'function') stopAudioScheduler(true);
  }
  var cancelRequests = launchScope.cancel;
  launchScope.cancel = function() {
    if (!handedOff && startGame.pending === launchScope) releasePreparedAudio();
    cancelRequests();
    if (startGame.pending === launchScope) startGame.pending = null;
  };
  if (!audioPrepared) prepareStreamAudio();
  if (typeof ControllerMapping !== 'undefined') ControllerMapping.prepareSession();
  if (typeof ControllerTuning !== 'undefined') ControllerTuning.configureSession();
  startAudioScheduler();

  function confirmSwitch(appToStart, currentApp) {
    if (!currentApp) throw new Error('Unknown running app');
    return new Promise(function(resolve) {
      var overlay = document.querySelector('#quitAppDialogOverlay');
      var dialog = document.querySelector('#quitAppDialog');
      document.getElementById('quitAppDialogText').textContent = currentApp.title +
        ' is already running. Would you like to quit it and start ' + appToStart.title + '?';
      if (typeof MenuDialogs !== 'undefined') MenuDialogs.prepare(dialog, 'cancelQuitApp', Views.QuitAppDialog);
      overlay.style.display = 'flex'; dialog.showModal(); isDialogOpen = true;
      if(typeof StreamStartup !== 'undefined') StreamStartup.cover(true);
      Navigation.push(Views.QuitAppDialog);
      closeDialog = function(accepted) {
        closeDialog = null;
        overlay.style.display = 'none'; dialog.close(); isDialogOpen = false;
        Navigation.pop();
        if(typeof StreamStartup !== 'undefined') StreamStartup.cover(false);
        resolve(accepted);
      };
      $('#cancelQuitApp').off('click').on('click', function() { launchScope.cancel(); });
      $('#continueQuitApp').off('click').on('click', function() {
        if (!launchCurrent() || !closeDialog) return;
        closeDialog(true);
      });
    }).then(function(accepted) {
      if (!accepted || !launchCurrent()) return false;
      var stopped = false;
      return stopGame(host, function() { stopped = true; }, launchScope).then(function() {
        if (launchCurrent() && !stopped) throw new Error('Could not close the running game');
        return launchCurrent() && stopped;
      });
    });
  }

  var closing = typeof AppLifecycle !== 'undefined' ? AppLifecycle.waitForStreamStop(launchScope) : null;
  if (closing) snackbarLog('Finishing previous session...');
  return Promise.resolve(closing).then(function() {
    if (!launchCurrent()) return;
    return launchScope.request(function() { return host.refreshServerInfo(launchScope); }, 10000);
  }).then(function() {
    if (!launchCurrent()) return;
    if(typeof StreamStartup !== 'undefined') StreamStartup.stage('Loading game information...');
    launchStep = 'app';
    return launchScope.request(function() { return host.getAppById(appID); }, 10000);
  }).then(function(appToStart) {
    if (!launchCurrent()) return;
    if (!appToStart || typeof appToStart.title !== 'string') throw new Error('Unknown app');
    var ready = Promise.resolve(true);
    if (host.currentGame != 0 && host.currentGame != appID) {
      launchStep = 'quit';
      ready = launchScope.request(function() { return host.getAppById(host.currentGame); }, 10000)
        .then(function(currentApp) {
          if (!launchCurrent()) return false;
          return confirmSwitch(appToStart, currentApp);
        });
    }
    return ready.then(function(accepted) {
      if (!accepted || !launchCurrent()) return;
      // Retrieve all stream configuration options from the Settings view
      var settings = currentStreamSettings();
      var streamWidth = settings.resolution.split(':')[0];
      var streamHeight = settings.resolution.split(':')[1];
      var frameRate = settings.frameRate;
      var bitrate = settings.bitrate * 1000;
      var audioConfig = settings.audio;
      var videoCodec = settings.codec;
      var hdrMode = settings.hdr ? 1 : 0;
      // A PC or game profile replaces only its own fields; without one these
      // values stay exactly the Settings values.
      var streamProfile = effectiveStreamProfile(host, appID, settings);
      var profileSuffix = '';
      if (streamProfile) {
        streamWidth = streamProfile.values.resolution.split(':')[0];
        streamHeight = streamProfile.values.resolution.split(':')[1];
        frameRate = streamProfile.values.frameRate;
        bitrate = streamProfile.values.bitrate * 1000;
        videoCodec = streamProfile.values.codec;
        hdrMode = streamProfile.values.hdr ? 1 : 0;
        audioConfig = streamProfile.values.audio;
        profileSuffix = streamProfileSuffix(streamProfile);
      }
      // Experimental 120 FPS reaches the stream only on a panel measured near 120 Hz; anywhere else
      // it becomes 60 and the user is told. A 120 FPS start is guarded until it connects.
      if (typeof HighRefresh !== 'undefined') {
        var wantedRate = String(frameRate);
        frameRate = HighRefresh.effective(frameRate, typeof window !== 'undefined' ? window._mlDisplayRefreshX100 : 0);
        if (frameRate !== wantedRate) snackbarLogLong('120 FPS needs a display that reports 120 Hz. Starting at 60 FPS.');
        if (frameRate === HighRefresh.RATE) HighRefresh.arm(localStorage);
      }
      var rikey = generateRemoteInputKey();
      var rikeyid = generateRemoteInputKeyId();
      var gamepadMask = getConnectedGamepadMask();
      var clientRefreshRateX100 = getDisplayRefreshRateX100(frameRate);
      setDisplayStreamReference(frameRate, clientRefreshRateX100);
      // Freeze the pacing preference for this stream; Play and Resume share it.
      const framePacing = $('#framePacingSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const optimizeGames = $('#optimizeGamesSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const rumbleFeedback = $('#rumbleFeedbackSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const mouseEmulation = $('#mouseEmulationSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const audioJitterMs = parseInt($('#jitterSlider').val());
      const playHostAudio = $('#playHostAudioSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const fullRange = $('#fullRangeSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const gameMode = $('#gameModeSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const disableWarnings = $('#disableWarningsSwitch').parent().hasClass('is-checked') ? 1 : 0;
      const performanceStats = 0; // Statistics require explicit activation in this game.

      console.log('%c[index.js, startGame]', 'color: gray;', 'Operation recorded; private details omitted.');

      // Hide on-screen overlays until the streaming session begins
      $('#connection-warnings, #performance-stats').css('background', 'transparent').text('');

      // Shows a loading message to launch the application and start stream mode
      if(typeof StreamStartup !== 'undefined') StreamStartup.stage('Starting ' + appToStart.title + '...' + profileSuffix);
      else $('#loadingSpinnerMessage').text('Starting ' + appToStart.title + '...' + profileSuffix);
      showStreamMode();
      SessionDiagnostics.configure({game:appToStart.title,config:{pacing:!!framePacing,hdr:!!hdrMode,gameMode:!!gameMode,bitrate:bitrate/1000,audio:audioConfig,audioLimitMs:audioJitterMs}});
      launchStep = 'host';

      return launchScope.request(function() {
        var mode = streamWidth + 'x' + streamHeight + 'x' + frameRate;
        if (host.currentGame == appID) {
          return host.resumeApp(mode, optimizeGames, rikey, rikeyid, hdrMode, playHostAudio, 0x030002, gamepadMask);
        }
        return host.launchApp(appID, mode, optimizeGames, rikey, rikeyid, hdrMode, playHostAudio, 0x030002, gamepadMask);
      }, 30000).then(function(launchResult) {
        if (!launchCurrent()) return;
        var $xml = $($.parseXML(String(launchResult)));
        var $root = $xml.find('root');
        var code = $root.attr('status_code');
        if (String(code) !== '200') throw new Error('Host rejected the stream');
        if (!$root.find('sessionUrl0').text().trim()) throw new Error('Missing stream URL');
        if(typeof StreamStartup !== 'undefined'){StreamStartup.stage('Starting video and audio...');StreamStartup.native();}
        launchStep = 'player';
        return sendMessage('startRequest', [
            host.address, host.httpPort, streamWidth, streamHeight, frameRate, bitrate.toString(), rikey, rikeyid.toString(),
            host.appVersion, host.gfeVersion, $root.find('sessionUrl0').text().trim(), host.serverCodecModeSupport,
            framePacing, optimizeGames, rumbleFeedback, mouseEmulation,
            audioConfig, audioJitterMs, playHostAudio, videoCodec, hdrMode, fullRange, gameMode, disableWarnings,
            performanceStats, clientRefreshRateX100
        ]).then(function() {
          if (!launchCurrent()) return;
          handedOff = true;
          settled = true;
          startGame.pending = null;
          cancelRequests();
        });
      });
    });
  }).catch(function(error) {
    if (!launchCurrent()) return;
    releasePreparedAudio();
    launchScope.cancel();
    var blockedAudio = 'Audio cleanup did not complete safely. Restart VibeLight.';
    var message = typeof StreamStartup !== 'undefined' ? StreamStartup.failure(launchStep,error) :
      error === blockedAudio || (error && error.message === blockedAudio) ? blockedAudio : error && error.clientStreamStopping ?
      'Previous stream is still closing. Retry shortly.' : 'Could not start the stream. Please try again.';
    if (typeof StreamStartup !== 'undefined' && typeof warningDialog === 'function') {
      warningDialog('Could not start the stream',message);
      if (typeof MenuI18n !== 'undefined') MenuI18n.connectionDialog();
    } else snackbarLogLong(message);
    return Promise.resolve(showApps(host)).then(function() {
      if (typeof isDialogOpen !== 'undefined' && isDialogOpen) return;
      if (startGame.pending || isInGame || (typeof api !== 'undefined' && api !== host) ||
          (typeof AppLifecycle !== 'undefined' && !AppLifecycle.current(lifecycleEpoch))) return;
      if (!Navigation.isCurrent || !Navigation.isCurrent(Views.AppsNav)) Navigation.change(Views.Apps);
    }).catch(function() { snackbarLogLong('Could not restore the game library.'); });
  });
}

// The Settings values a stream starts with when no profile applies.
function currentStreamSettings() {
  return {
    resolution: $('#selectResolution').data('value'),
    frameRate: $('#selectFramerate').data('value').toString(),
    bitrate: parseFloat($('#bitrateSlider').val()),
    codec: $('#selectCodec').data('value').toString(),
    hdr: $('#hdrModeSwitch').parent().hasClass('is-checked'),
    audio: $('#selectAudio').data('value').toString()
  };
}

// Read the common menu preferences for the external transport. Leave the
// native launcher and its saved preferences independent and unchanged.
function currentWebRtcSettings() {
  var result = currentStreamSettings();
  var switches = { rumble: 'rumbleFeedbackSwitch', mouseByStart: 'mouseEmulationSwitch',
    fullRange: 'fullRangeSwitch', playHostAudio: 'playHostAudioSwitch',
    optimizeGames: 'optimizeGamesSwitch', disableWarnings: 'disableWarningsSwitch',
    sortAppsDescending: 'sortAppsListSwitch', ipAddressFieldMode: 'ipAddressFieldModeSwitch' };
  Object.keys(switches).forEach(function(key) {
    result[key] = $('#' + switches[key]).parent().hasClass('is-checked');
  });
  return result;
}

// Opens the profile popup for a PC (scope 'host') or for one of its games.
function openStreamProfileEditor(scope, host, app) {
  if (typeof StreamProfileMenu === 'undefined') return false;
  var request = {
    scope: scope, uid: host.serverUid, title: scope === 'host' ? host.hostname : app.title,
    settings: currentStreamSettings(), limits: {maxWidth: maxSupportedWidth},
    opener: scope === 'host' ? 'host-container-' + host.serverUid : 'libraryProfile'
  };
  if (host.deviceKind) request.deviceKind = host.deviceKind;
  if (scope === 'game') request.appId = app.id;
  return StreamProfileMenu.open(request);
}

// Stream values for this PC and game, or null when no profile applies.
function effectiveStreamProfile(host, appID, settings) {
  if (typeof StreamProfiles === 'undefined') return null;
  try {
    var result = StreamProfiles.effective(host.serverUid, appID, settings, {maxWidth: maxSupportedWidth});
    return result.source === 'none' ? null : result;
  } catch (e) { return null; }
}

// " · Game profile: 720p · 25 Mbps" after the start message; the origin is the most specific layer.
function streamProfileSuffix(profile) {
  var words = function(text) { return typeof MenuI18n !== 'undefined' && MenuI18n.text ? MenuI18n.text(text) : text; };
  var parts = typeof StreamProfileEditor !== 'undefined' ? StreamProfileEditor.describe(profile, words) : [];
  var text = ' · ' + words(profile.source === 'game' ? 'Game profile' : 'PC profile') + (parts.length ? ': ' + parts.join(' · ') : '');
  profile.notes.forEach(function(note) { text += ' · ' + words(streamProfileNotice(note)); });
  return text;
}

function streamProfileNotice(note) {
  return note === 'resolution-over-panel-limit' ?
    'This TV cannot show the profile resolution; using the Settings resolution.' :
    'HDR is off in this profile: it needs HEVC or AV1.';
}

// Stop the running app title, refresh the server info, and then return to Apps grid
function stopGame(host, callbackFunction, requestScope) {
  var epoch = typeof AppLifecycle !== 'undefined' ? AppLifecycle.epoch() : 0;
  var current = function() { return (!requestScope || requestScope.active) &&
    (typeof AppLifecycle === 'undefined' || AppLifecycle.current(epoch)); };
  isInGame = false;
  if (!host.paired) return Promise.resolve();
  function finished(title) {
    if (!current()) return;
    if (title) snackbarLog('Successfully quit ' + title);
    return showApps(host).then(function() {
      if (current() && typeof callbackFunction === 'function') callbackFunction();
    });
  }
  return host.refreshServerInfo(requestScope).then(function() {
    if (!current()) return;
    // The user or host may already have closed it before this check.
    if (host.currentGame === 0) return finished();
    return host.getAppById(host.currentGame).then(function(runningApp) {
      if (!current()) return;
      if (!runningApp) throw new Error('Unknown running app');
      snackbarLog('Quitting ' + runningApp.title + '...');
      var quit = requestScope ? requestScope.request(function() { return host.quitApp(); }, 15000) : host.quitApp();
      return quit.then(function() { return finished(runningApp.title); });
    });
  }).catch(function() {
    if (current()) snackbarLogLong('Could not close the game on the PC.');
  });
}

// Send the Escape key using the keyboard event to the host
function sendEscapeKeyToHost() {
  Module.sendKeyboardEvent(0x80 << 8 | 0x1B, 0x03, 0); // Key down
  Module.sendKeyboardEvent(0x80 << 8 | 0x1B, 0x04, 0); // Key up
}

let indexedDB = null;
const dbVersion = 1.0;
let db = null;
const dbName = 'GameStreamingDB';
const storeName = 'GameStreamingStore';

// Based on example from https://hacks.mozilla.org/2012/02/storing-images-and-files-in-indexeddb/
function createObjectStore(dataBase) {
  if (!dataBase.objectStoreNames.contains(storeName)) {
    dataBase.createObjectStore(storeName);
  }
}

var storageOpening = null;
var storageReadErrors = new Set();
var failedSaves = new Set();
function reportSaveResult(key, result) {
  if (result.status === 'ok') { failedSaves.delete(key); return; }
  var first = failedSaves.size === 0;
  failedSaves.add(key);
  if (first) snackbarLogLong('Could not save changes on this TV. Check storage and try again.');
}
function storageOnce(callback) {
  var done = false;
  return function(result) {
    if (done) return;
    done = true;
    if (callback) callback(result);
  };
}
function openIndexDB(callback) {
  if (db) { callback({status: 'ok'}); return; }
  if (storageOpening) { storageOpening.push(callback); return; }
  var listeners = storageOpening = [callback];
  var finish = storageOnce(function(result) {
    if (storageOpening === listeners) storageOpening = null;
    listeners.forEach(function(cb) { cb(result); });
  });
  try {
    indexedDB = self.indexedDB || self.webkitIndexedDB || self.mozIndexedDB || self.OIndexedDB || self.msIndexedDB;
    if (!indexedDB) throw new Error('Storage unavailable');
    var request = indexedDB.open(dbName, dbVersion);
    request.onerror = request.onblocked = function() { finish({status: 'error', code: 'open'}); };
    request.onupgradeneeded = function(e) {
      try { createObjectStore(e.target.result); }
      catch (error) { e.target.transaction.abort(); finish({status: 'error', code: 'upgrade'}); }
    };
    request.onsuccess = function() {
      // A blocked request may finish after the attempt was already rejected.
      var opened = request.result;
      if (storageOpening !== listeners) { opened.close(); return; }
      db = opened;
      db.onversionchange = function() { opened.close(); if (db === opened) db = null; };
      finish({status: 'ok'});
    };
  } catch (e) { finish({status: 'error', code: 'open'}); }
}

function getData(key, callbackFunction) {
  var finish = storageOnce(function(result) {
    if (result.status === 'error') storageReadErrors.add(key);
    else storageReadErrors.delete(key);
    callbackFunction(result);
  });
  openIndexDB(function(opened) {
    if (opened.status !== 'ok') { finish(opened); return; }
    try {
      var transaction = db.transaction(storeName, 'readonly');
      var request = transaction.objectStore(storeName).get(key);
      var result;
      request.onsuccess = function() {
        try {
          result = request.result === undefined ? {status: 'missing'} :
            {status: 'ok', value: JSON.parse(request.result)};
        } catch (e) { finish({status: 'error', code: 'parse'}); }
      };
      request.onerror = transaction.onerror = transaction.onabort = function() {
        finish({status: 'error', code: 'read'});
      };
      transaction.oncomplete = function() { finish(result || {status: 'error', code: 'read'}); };
    } catch (e) { finish({status: 'error', code: 'read'}); }
  });
}

// Preferences may use temporary defaults, but never overwrite a failed read.
function getPreferenceData(key, callback) {
  getData(key, function(result) {
    if (result.status === 'ok' && result.value !== null &&
        (!['string', 'number', 'boolean'].includes(typeof result.value) ||
        (key === 'resolution' && typeof result.value !== 'string'))) {
      result = {status: 'error', code: 'shape'};
      storageReadErrors.add(key);
    }
    var previous = {};
    previous[key] = result.status === 'ok' ? result.value : null;
    callback(previous, result);
  });
}

function storeData(key, data, callbackFunction) {
  var finish = storageOnce(function(result) {
    if (callbackFunction) callbackFunction(result);
    else reportSaveResult(key, result);
  });
  if (storageReadErrors.has(key)) { finish({status: 'error', code: 'read-pending'}); return; }
  openIndexDB(function(opened) {
    if (opened.status !== 'ok') { finish(opened); return; }
    try {
      var transaction = db.transaction(storeName, 'readwrite');
      var request = transaction.objectStore(storeName).put(JSON.stringify(data), key);
      request.onerror = transaction.onerror = transaction.onabort = function() { finish({status: 'error', code: 'write'}); };
      transaction.oncomplete = function() { finish({status: 'ok'}); };
    } catch (e) { finish({status: 'error', code: 'write'}); }
  });
}

// Storing data takes the data as an object, and shoves it into JSON to store.
// Unfortunately, objects with function instances (classes) are stripped of their function instances
// when converted to a raw object, so we cannot forget to revive the object after we load it.
function saveHosts() {
  storeData('hosts', hosts, null);
}

function saveResolution() {
  var chosenResolution = $(this).data('value');
  $('#selectResolution').text($(this).text()).data('value', chosenResolution);
  console.log('%c[index.js, saveResolution]', 'color: green;', 'Saving resolution value: ' + chosenResolution);
  storeData('resolution', chosenResolution, null);

  // Update the bitrate value based on the selected resolution
  standardBitratePresets();
  // Trigger warning check after changing video resolution
  warnResolutionFramerate();
}

// A saved 120 waits here until the display measurement says the panel can show it.
var highRefreshStored;

// Restores the saved frame rate. A 120 FPS start that did not finish returns to 60 once; a saved 120
// is applied later, by applyHighRefresh, when the panel is known to support it.
function restoreFramerate(saved) {
  if (saved == null) return;
  if (typeof HighRefresh !== 'undefined') {
    var recovery = HighRefresh.recover(localStorage, saved);
    if (recovery.recovered) {
      saved = recovery.rate;
      storeData('frameRate', saved, null);
      snackbarLogLong('The last 120 FPS start did not finish. Back to 60 FPS.');
    } else if (String(saved) === HighRefresh.RATE) {
      highRefreshStored = HighRefresh.RATE;
      return;
    }
  }
  $('.videoFramerateMenu li').each(function() {
    if ($(this).data('value') === saved || String($(this).data('value')) === String(saved)) {
      // Update the video frame rate field based on the given value
      $('#selectFramerate').text($(this).text()).data('value', saved);
    }
  });
}

// The display measurement arrived (or changed): list 120 FPS only on a panel near 120 Hz.
function applyHighRefresh(x100) {
  if (typeof HighRefreshMenu === 'undefined' || typeof HighRefresh === 'undefined') return;
  HighRefreshMenu.sync({
    document: document,
    menu: document.querySelector('.videoFramerateMenu'),
    button: document.getElementById('selectFramerate'),
    x100: x100,
    stored: highRefreshStored,
    value: function() { return String($('#selectFramerate').data('value')); },
    choose: function(rate) { $('#selectFramerate').data('value', rate); highRefreshStored = undefined; },
    onReset: function() {
      // Show 60 for now but keep the saved 120: a later measurement near 120 Hz brings it back.
      highRefreshStored = HighRefresh.RATE;
      snackbarLogLong('120 FPS is not available on this display. Using 60 FPS.');
    }
  });
}

function saveFramerate() {
  var chosenFramerate = $(this).data('value');
  // A labelled option (120 FPS, Experimental) shows its badge like the audio options do.
  if (typeof HighRefreshMenu !== 'undefined') HighRefreshMenu.render(document.getElementById('selectFramerate'), this);
  else $('#selectFramerate').text($(this).text());
  $('#selectFramerate').data('value', chosenFramerate);
  highRefreshStored = undefined; // a choice made now replaces a value waiting for the display measurement
  console.log('%c[index.js, saveFramerate]', 'color: green;', 'Saving framerate value: ' + chosenFramerate);
  storeData('frameRate', chosenFramerate, null);
  if (String(chosenFramerate) === '120') snackbarLogLong('Experimental: 120 FPS depends on your TV and PC. If the picture freezes, choose 60 FPS.');

  // Update the bitrate value based on the selected frame rate
  standardBitratePresets();
  // Trigger warning check after changing video frame rate
  warnResolutionFramerate();
}

function warnResolutionFramerate() {
  var chosenResolutionWidth = $('#selectResolution').data('value').split(':')[0];
  var chosenResolutionHeight = $('#selectResolution').data('value').split(':')[1];
  var chosenFramerate = $('#selectFramerate').data('value');

  // Video resolution and frame rate warning
  if (!resFpsWarning && chosenResolutionWidth > '1920' && chosenResolutionHeight > '1080' && chosenFramerate > '60') {
    // Warn only if video resolution is greater than 1080p and frame rate is greater than 60 FPS
    snackbarLogLong('Warning: This resolution and frame rate may not perform well on lower-end devices or slower connections!');
    // Set flag for video resolution and frame rate warning
    resFpsWarning = true;
  } else if (resFpsWarning && (chosenResolutionWidth <= '1920' || chosenResolutionHeight <= '1080' || chosenFramerate <= '60')) {
    // Reset the flag for video resolution and frame rate warning if the condition goes back to normal (1080p and 60 FPS)
    resFpsWarning = false;
  }
}

function saveBitrate() {
  var chosenBitrate = $('#bitrateSlider').val();
  $('#selectBitrate').html(chosenBitrate + ' Mbps');
  console.log('%c[index.js, saveBitrate]', 'color: green;', 'Saving bitrate value: ' + chosenBitrate);
  storeData('bitrate', chosenBitrate, null);

  // Trigger warning check after changing video bitrate
  warnBitrate();
}

function warnBitrate() {
  var chosenBitrate = $('#bitrateSlider').val();

  // Video bitrate warning
  if (!bitrateWarning && chosenBitrate > 100) {
    // Warn only if video bitrate is greater than 100 Mbps
    snackbarLogLong('Warning: Higher bitrate may cause playback interruptions and performance issues, please try with caution!');
    // Set flag for video bitrate warning
    bitrateWarning = true;
  } else if (bitrateWarning && chosenBitrate <= 100) {
    // Reset the flag for video bitrate warning if the condition goes back to normal (100 Mbps)
    bitrateWarning = false;
  }
}

function standardBitratePresets() {
  console.log('%c[index.js, standardBitratePresets]', 'color: green;', 'Applying standard bitrate presets...');
  var res = $('#selectResolution').data('value');
  var frameRate = $('#selectFramerate').data('value').toString();

  var bitrate = BitratePresets(res, frameRate);
  if (bitrate !== null) $('#bitrateSlider')[0].MaterialSlider.change(String(bitrate));

  // Update the bitrate value
  saveBitrate();
}



function saveIpAddressFieldMode() {
  setTimeout(() => {
    const chosenIpAddressFieldMode = $('#ipAddressFieldModeSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveIpAddressFieldMode]', 'color: gray;', 'Operation recorded; private details omitted.');
    storeData('ipAddressFieldMode', chosenIpAddressFieldMode, null);
  }, 100);
}

function saveSortAppsList() {
  setTimeout(() => {
    const chosenSortAppsList = $('#sortAppsListSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveSortAppsList]', 'color: green;', 'Saving sort apps list state: ' + chosenSortAppsList);
    storeData('sortAppsList', chosenSortAppsList, null);
  }, 100);
}

function saveOptimizeGames() {
  setTimeout(() => {
    const chosenOptimizeGames = $('#optimizeGamesSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveOptimizeGames]', 'color: green;', 'Saving optimize games state: ' + chosenOptimizeGames);
    storeData('optimizeGames', chosenOptimizeGames, null);
  }, 100);
}

function saveRumbleFeedback() {
  setTimeout(() => {
    const chosenRumbleFeedback = $('#rumbleFeedbackSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveRumbleFeedback]', 'color: green;', 'Saving rumble feedback state: ' + chosenRumbleFeedback);
    storeData('rumbleFeedback', chosenRumbleFeedback, null);
  }, 100);
}

function saveMouseEmulation() {
  setTimeout(() => {
    const chosenMouseEmulation = $('#mouseEmulationSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveMouseEmulation]', 'color: green;', 'Saving mouse emulation state: ' + chosenMouseEmulation);
    storeData('mouseEmulation', chosenMouseEmulation, null);
  }, 100);
}

// Keep the selected label and optional badge separate for live localization.
function renderAudioConfiguration(option, value) {
  var source = $(option);
  var button = $('#selectAudio').empty().append(source.find('.audio-option-label').clone());
  var badge = source.find('.badge').clone();
  if (badge.length) button.append(' ').append(badge);
  button.data('value', value);
}

function saveAudioConfiguration() {
  var chosenAudioConfig = $(this).data('value');
  renderAudioConfiguration(this, chosenAudioConfig);
  console.log('%c[index.js, saveAudioConfiguration]', 'color: green;', 'Saving audioConfig value: ' + chosenAudioConfig);
  storeData('audioConfig', chosenAudioConfig, null);

  // Trigger warning check after changing audio configuration
  warnAudioConfiguration();
}

function warnAudioConfiguration() {
  var chosenAudioConfig = $('#selectAudio').data('value');

  // Audio configuration warning
  if (!audioWarning && (chosenAudioConfig === '71Surround' || chosenAudioConfig === '51Surround')) {
    // Warn only if audio configuration is selected to 5.1 or 7.1 Surround
    snackbarLogLong('Warning: 5.1 or 7.1 Surround sound may not be supported by your host PC and may increase audio latency!');
    // Set flag for audio configuration warning
    audioWarning = true;
  } else if (audioWarning && (chosenAudioConfig === 'Stereo')) {
    // Reset the flag for audio configuration warning if the condition goes back to normal (Stereo)
    audioWarning = false;
  }
}

function saveAudioJitter() {
  var chosenJitter = $('#jitterSlider').val();
  $('#selectAudioJitter').html(chosenJitter + ' ms');
  console.log('%c[index.js, saveAudioJitter]', 'color: green;', 'Saving audio jitter buffer value: ' + chosenJitter);
  storeData('audioJitterMs', chosenJitter, null);
  // Marks this as an explicit post-v3.3.3 choice. It prevents a user who later
  // selects 50 ms deliberately from being mistaken for the old 50 ms default.
  storeData('audioJitterDefaultRevision', AUDIO_JITTER_DEFAULT_REVISION, null);
}

function savePlayHostAudio() {
  setTimeout(() => {
    const chosenPlayHostAudio = $('#playHostAudioSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, savePlayHostAudio]', 'color: gray;', 'Operation recorded; private details omitted.');
    storeData('playHostAudio', chosenPlayHostAudio, null);
  }, 100);
}

function saveVideoCodec() {
  var chosenVideoCodec = $(this).data('value');
  const selectedH264Codec = $('#h264').data('value');
  const enabledHdrMode = $('#hdrModeSwitch').parent().hasClass('is-checked');

  // Check if HDR mode is enabled and prevent any incompatible HDR codec from being selected
  if (enabledHdrMode && chosenVideoCodec === selectedH264Codec) { // Selecting H.264 while HDR mode is enabled
    // H.264 does not support HDR profile, so stay on H.264 codec
    updateVideoCodec('#h264', selectedH264Codec);
    snackbarLog('HDR has been disabled due to unsupported H.264 codec.');
    // Turn off the HDR mode switch and save the state
    $('#hdrModeSwitch').parent().removeClass('is-checked');
    updateHdrMode();
  } else { // Selecting other video codecs while HDR mode is disabled
    // Continue to select the SDR profile of other video codecs
    updateVideoCodec(this, chosenVideoCodec);
  }
}

function updateVideoCodec(chosenCodecId, chosenCodecValue) {
  $('#selectCodec').text($(chosenCodecId).text()).data('value', chosenCodecValue);
  console.log('%c[index.js, updateVideoCodec]', 'color: green;', 'Saving video codec value: ' + chosenCodecValue);
  storeData('videoCodec', chosenCodecValue, null);

  // Update the bitrate value based on the selected codec
  // Trigger warning check after changing video codec
  warnVideoCodec();
}

function warnVideoCodec() {
  var chosenVideoCodec = $('#selectCodec').data('value');

  // Video codec warning
  if (!codecWarning && (chosenVideoCodec === 'AV1')) {
    // Warn only if video codec is selected to AV1
    snackbarLogLong('Warning: Selected codec may not be supported by your host PC and may significantly slow down performance!');
    // Set flag for video codec warning
    codecWarning = true;
  } else if (codecWarning && (chosenVideoCodec === 'HEVC' || chosenVideoCodec === 'H264')) {
    // Reset the flag for video codec warning if the condition goes back to normal (HEVC or H.264)
    codecWarning = false;
  }
}

function saveHdrMode() {
  setTimeout(() => {
    var selectedVideoCodec = $('#selectCodec').data('value');
    const chosenH264Codec = $('#h264').data('value');
    const chosenHevcCodec = $('#hevc').data('value');
    const chosenAv1Codec = $('#av1').data('value');

    // Handle HDR mode switch based on the selected codec
    if (selectedVideoCodec === chosenH264Codec) { // H.264
      // H.264 does not support HDR profile, so stay on H.264 codec
      snackbarLog('H.264 codec does not support the HDR profile.');
      // Turn off the HDR mode switch and save the state
      $('#hdrModeSwitch').parent().removeClass('is-checked');
      updateHdrMode();
    } else if (selectedVideoCodec === chosenHevcCodec) { // HEVC
      // Select the HDR profile of the HEVC codec (HEVC Main10)
      // Toggle the HDR mode switch and save the state
      updateHdrMode();
    } else if (selectedVideoCodec === chosenAv1Codec) { // AV1
      // Select the HDR profile of the AV1 codec (AV1 Main10)
      // Toggle the HDR mode switch and save the state
      updateHdrMode();
    } else { // Undefined
      // Unknown codec format does not support HDR profile
      snackbarLog('Selected codec does not support the HDR profile.');
      // Turn off the HDR mode switch and save the state
      $('#hdrModeSwitch').parent().removeClass('is-checked');
      updateHdrMode();
    }
  }, 100);
}

function updateHdrMode() {
  setTimeout(() => {
    const chosenHdrMode = $('#hdrModeSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, updateHdrMode]', 'color: green;', 'Saving HDR mode state: ' + chosenHdrMode);
    storeData('hdrMode', chosenHdrMode, null);

    // Update the bitrate value based on the selected HDR state
  }, 100);
}

function saveFullRange() {
  setTimeout(() => {
    const chosenFullRange = $('#fullRangeSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveFullRange]', 'color: green;', 'Saving full range state: ' + chosenFullRange);
    storeData('fullRange', chosenFullRange, null);
  }, 100);
}

function saveGameMode() {
  setTimeout(() => {
    const chosenGameMode = $('#gameModeSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveGameMode]', 'color: green;', 'Saving game mode state: ' + chosenGameMode);
    storeData('gameMode', chosenGameMode, null);

    // Warning for Tizen 9.0 and newer when enabling game mode
    if (parseFloat(platformVer) >= 9.0 && chosenGameMode) {
      // Show the Warning dialog and push the view
      setTimeout(() => {
        // Show a warning message when enabling game mode on Tizen 9.0 and newer
        warningDialog('Compatibility Warning',
          'Game Mode (Ultra Low Latency) is not compatible with Tizen ' + platformVer + ' due to platform changes introduced by Samsung. Enabling this option may result in video freezing on the first rendered frame, black screen, unstable performance, and other streaming issues.<br><br>' +
          'For more information about this incompatibility, including available workarounds and potential limitations, please refer to the <b>Known Issues &amp; Limitations</b> page on the Wiki.'
        );
      }, 250);
    } else if (parseFloat(platformVer) < 9.0 && !chosenGameMode) { // Warning other Tizen versions when disabling game mode
      // Show a warning message when disabling game mode
      snackbarLogLong('Warning: Disabling game mode may increase latency and affect your game streaming performance!');
    }
  }, 100);
}

function saveFramePacing() {
  setTimeout(() => {
    storeData('framePacingExperimental',
      $('#framePacingSwitch').parent().hasClass('is-checked'), null);
  }, 100);
}




function saveDisableWarnings() {
  setTimeout(() => {
    const chosenDisableWarnings = $('#disableWarningsSwitch').parent().hasClass('is-checked');
    console.log('%c[index.js, saveDisableWarnings]', 'color: green;', 'Saving disable warnings state: ' + chosenDisableWarnings);
    storeData('disableWarnings', chosenDisableWarnings, null);
  }, 100);
}

// Reset all settings to their default state and save the value data
function restoreDefaultsSettingsValues() {
  // 1080p is the sensible starting point on a modern TV panel. 720p left the
  // picture soft on hardware that decodes 1080p without effort.
  const defaultResolution = '1920:1080';
  $('#selectResolution').text('1920 x 1080 (1080p)').data('value', defaultResolution);
  storeData('resolution', defaultResolution, null);

  const defaultFramerate = '60';
  $('#selectFramerate').text('60 FPS').data('value', defaultFramerate);
  storeData('frameRate', defaultFramerate, null);

  // The requested default applies to new preferences and explicit resets only.
  const defaultBitrate = '30';
  $('#selectBitrate').html(defaultBitrate + ' Mbps');
  $('#bitrateSlider')[0].MaterialSlider.change(defaultBitrate);
  storeData('bitrate', defaultBitrate, null);

  const defaultIpAddressFieldMode = true;
  document.querySelector('#ipAddressFieldModeBtn').MaterialSwitch.on();
  storeData('ipAddressFieldMode', defaultIpAddressFieldMode, null);
  handleIpAddressFieldMode();

  const defaultSortAppsList = false;
  document.querySelector('#sortAppsListBtn').MaterialSwitch.off();
  storeData('sortAppsList', defaultSortAppsList, null);

  if (typeof WakeAndPlay !== 'undefined') WakeAndPlay.reset(document.getElementById('wakePlayPolicyBtn'), localStorage);
  if (typeof VibeLightThemes !== 'undefined') VibeLightThemes.reset();

  // Matches DEFAULT_SOPS in moonlight-android: let the host pick game settings
  // that suit the stream.
  const defaultOptimizeGames = true;
  document.querySelector('#optimizeGamesBtn').MaterialSwitch.on();
  storeData('optimizeGames', defaultOptimizeGames, null);

  // Default ON for new preferences and explicit resets; preserve saved choices.
  const defaultRumbleFeedback = true;
  document.querySelector('#rumbleFeedbackBtn').MaterialSwitch.on();
  storeData('rumbleFeedback', defaultRumbleFeedback, null);

  // Conservative default: Start keeps its normal controller meaning unless the
  // user explicitly enables the long-press mouse mode.
  const defaultMouseEmulation = false;
  document.querySelector('#mouseEmulationBtn').MaterialSwitch.off();
  storeData('mouseEmulation', defaultMouseEmulation, null);

  const defaultAudioConfig = 'Stereo';
  $('#selectAudio').text('Stereo').data('value', defaultAudioConfig);
  storeData('audioConfig', defaultAudioConfig, null);

  // This is an adaptive ceiling. Playback still starts at two Opus frames and
  // grows only after an underrun, but hardware testing found that allowing it
  // to reach 100 ms produces the most stable result on Tizen.
  const defaultAudioJitterMs = DEFAULT_AUDIO_JITTER_MS;
  $('#jitterSlider')[0].MaterialSlider.change(defaultAudioJitterMs);
  $('#selectAudioJitter').html(defaultAudioJitterMs + ' ms');
  storeData('audioJitterMs', defaultAudioJitterMs, null);
  storeData('audioJitterDefaultRevision', AUDIO_JITTER_DEFAULT_REVISION, null);

  const defaultPlayHostAudio = false;
  document.querySelector('#playHostAudioBtn').MaterialSwitch.off();
  storeData('playHostAudio', defaultPlayHostAudio, null);

  const defaultVideoCodec = 'H264';
  $('#selectCodec').text('H.264').data('value', defaultVideoCodec);
  storeData('videoCodec', defaultVideoCodec, null);

  const defaultHdrMode = false;
  document.querySelector('#hdrModeBtn').MaterialSwitch.off();
  storeData('hdrMode', defaultHdrMode, null);

  const defaultFullRange = false;
  document.querySelector('#fullRangeBtn').MaterialSwitch.off();
  storeData('fullRange', defaultFullRange, null);

  // Game Mode defaults off on every platform version.
  //
  // This switch selects the EMSS ultra low latency mode, and it is the setting
  // that freezes playback on the first frame on some models. It is also the
  // switch that must stay off in the ForceGM build, where the panel is put into
  // Game Mode by the widget metadata instead. Defaulting it on meant a fresh
  // install could land on the one combination that does not work.
  const defaultGameMode = false;
  document.querySelector('#gameModeBtn').MaterialSwitch.off();
  storeData('gameMode', defaultGameMode, null);
  document.querySelector('#framePacingBtn').MaterialSwitch.on();
  storeData('framePacingExperimental', true, null);
  if (parseFloat(platformVer) === 5.5) {
    // Tizen 5.5 has no support for it at all, so the switch is not offered
    document.querySelector('#gameModeBtn').MaterialSwitch.disable();
  }



  const defaultDisableWarnings = false;
  document.querySelector('#disableWarningsBtn').MaterialSwitch.off();
  storeData('disableWarnings', defaultDisableWarnings, null);

  const defaultPerformanceStats = false;

}

function initSamsungKeys() {
  console.log('%c[index.js, initSamsungKeys]', 'color: green;', 'Initializing TV keys...');

  // For explanation on ordering, see: https://developer.samsung.com/smarttv/develop/guides/user-interaction/keyboardime.html
  var handler = {
    initRemoteController: true,
    buttonsToRegister: [
      'ColorF0Red',      // F1
      'ColorF1Green',    // F2
      'ColorF2Yellow',   // F3
      'ColorF3Blue',     // F4
      //'SmartHub',      // F5
      'Source',          // F6
      'ChannelList',     // F7
      //'VolumeMute',    // F8
      //'VolumeDown',    // F9
      //'VolumeUp',      // F10
      'ChannelDown',     // F11
      'ChannelUp',       // F12
    ],
    onKeydownListener: remoteControllerHandler
  };

  console.log('%c[index.js, initSamsungKeys]', 'color: green;', 'Initializing TV platform...');
  platformOnLoad(handler);
}

function initSpecialKeys() {
  console.log('%c[index.js, initSpecialKeys]', 'color: green;', 'Initializing special TV input keys...');

  // Find the video element that displays the streaming session
  var videoElement = document.getElementById('wasm_module');

  // Listen for keydown events on the video element
  videoElement.addEventListener('keydown', function(e) {
    // Check if the 'Back' key has been pressed and the streaming is currently active
    if (e.key === 'XF86Back' && isInGame === true) {
      // Send the Escape key (ESC) to the host while streaming
      sendEscapeKeyToHost();
      // Simulate mouse to move focus back to the streaming session
      videoElement.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, view: window, clientX: 0, clientY: 0
      }));
    }
  });
}

function loadSystemInfo() {
  console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'Loading system information...');
  const systemInfoPlaceholder = document.getElementById('systemInfoBtn');
  const buildVer = getBuildVersion(appInfo.version);

  // Get the system information from the TV
  if (systemInfoPlaceholder) {
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'App Version: ' + appInfo.name + ' v' + buildVer);
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'Platform Version: Tizen ' + (platformVer ? platformVer : 'Unknown'));
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'TV Model Series: ' + (modelSeries ? modelSeries : 'Unknown'));
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'TV Model Name: ' + (modelName ? modelName : 'Unknown'));
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'TV Model Group: ' + (modelGroup ? modelGroup : 'Unknown'));
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', '4K Panel: ' + (is4kPanel ? 'Yes' : 'No'));
    console.log('%c[index.js, loadSystemInfo]', 'color: green;', 'HDR Capable: ' + (isHdrCapable ? 'Yes' : 'No'));
    // Insert the system information into the placeholder
    systemInfoPlaceholder.innerText =
      'App Version: ' + appInfo.name + ' v' + buildVer + '\n' +
      'Build: ' + (typeof BUILD_COMMIT !== 'undefined' && /^[a-f0-9]{7,40}$/.test(BUILD_COMMIT) ? BUILD_COMMIT.slice(0,12) : 'Unavailable') + '\n' +
      'Platform Version: Tizen ' + (platformVer ? platformVer : 'Unknown') + '\n' +
      'TV Model Series: ' + (modelSeries ? modelSeries : 'Unknown') + '\n' +
      'TV Model Name: ' + (modelName ? modelName : 'Unknown') + '\n' +
      'TV Model Group: ' + (modelGroup ? modelGroup : 'Unknown');
  } else {
    console.error('%c[index.js, loadSystemInfo]', 'color: gray;', 'Operation failed; private details omitted.');
    systemInfoPlaceholder.innerText = 'Failed to load system information!';
  }
}

function loadUserData() {
  console.log('%c[index.js, loadUserData]', 'color: gray;', 'Operation recorded; private details omitted.');
  loadUserDataCb();
}

function loadUserDataCb() {
  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored resolution preferences.');
  getPreferenceData('resolution', function(previousValue) {
    if (previousValue.resolution != null) {
      var resWidth = parseInt(previousValue.resolution.split(':')[0], 10);
      if (resWidth > maxSupportedWidth) {
        previousValue.resolution = maxSupportedWidth >= 3840 ? '3840:2160' : '1920:1080';
        storeData('resolution', previousValue.resolution, null);
      }
      $('.videoResolutionMenu li').each(function() {
        if ($(this).data('value') === previousValue.resolution) {
          // Update the video resolution field based on the given value
          $('#selectResolution').text($(this).text()).data('value', previousValue.resolution);
        }
      });
    }
  });


  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored frameRate preferences.');
  getPreferenceData('frameRate', function(previousValue) {
    restoreFramerate(previousValue.frameRate);
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored bitrate preferences.');
  getPreferenceData('bitrate', function(previousValue) {
    $('#bitrateSlider')[0].MaterialSlider.change(previousValue.bitrate != null ? previousValue.bitrate : '30');
    // Update the video bitrate field based on the given value
    $('#selectBitrate').html($('#bitrateSlider').val() + ' Mbps');
  });


  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored ipAddressFieldMode preferences.');
  getPreferenceData('ipAddressFieldMode', function(previousValue) {
    if (previousValue.ipAddressFieldMode === false) {
      document.querySelector('#ipAddressFieldModeBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#ipAddressFieldModeBtn').MaterialSwitch.on();
    }
    // Handle the IP address field visibility based on switch state
    handleIpAddressFieldMode();
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored sortAppsList preferences.');
  getPreferenceData('sortAppsList', function(previousValue) {
    if (previousValue.sortAppsList == null) {
      document.querySelector('#sortAppsListBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.sortAppsList == false) {
      document.querySelector('#sortAppsListBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#sortAppsListBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored optimizeGames preferences.');
  getPreferenceData('optimizeGames', function(previousValue) {
    if (previousValue.optimizeGames == null) {
      document.querySelector('#optimizeGamesBtn').MaterialSwitch.on(); // Set the default state
    } else if (previousValue.optimizeGames == false) {
      document.querySelector('#optimizeGamesBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#optimizeGamesBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored rumbleFeedback preferences.');
  getPreferenceData('rumbleFeedback', function(previousValue) {
    if (previousValue.rumbleFeedback == null) {
      document.querySelector('#rumbleFeedbackBtn').MaterialSwitch.on(); // Set the default state
    } else if (previousValue.rumbleFeedback == false) {
      document.querySelector('#rumbleFeedbackBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#rumbleFeedbackBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored mouseEmulation preferences.');
  getPreferenceData('mouseEmulation', function(previousValue) {
    if (previousValue.mouseEmulation == null) {
      document.querySelector('#mouseEmulationBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.mouseEmulation == false) {
      document.querySelector('#mouseEmulationBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#mouseEmulationBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored audioConfig preferences.');
  getPreferenceData('audioConfig', function(previousValue) {
    if (previousValue.audioConfig != null) {
      $('.audioConfigMenu li').each(function() {
        if ($(this).data('value') === previousValue.audioConfig) {
          // Update the audio configuration field based on the given value
          renderAudioConfiguration(this, previousValue.audioConfig);
        }
      });
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored audioJitterMs preferences.');
  getPreferenceData('audioJitterDefaultRevision', function(previousRevision, revisionResult) {
    getPreferenceData('audioJitterMs', function(previousValue, jitterResult) {
      var storedValue = previousValue.audioJitterMs != null
        ? String(previousValue.audioJitterMs) : null;
      var isLegacyDefault = previousRevision.audioJitterDefaultRevision == null &&
        storedValue === '50';
      var value = storedValue == null || isLegacyDefault
        ? DEFAULT_AUDIO_JITTER_MS : storedValue;
      $('#jitterSlider')[0].MaterialSlider.change(value);
      $('#selectAudioJitter').html(value + ' ms');

      if (revisionResult.status === 'error' || jitterResult.status === 'error') return;
      if (storedValue !== value) {
        storeData('audioJitterMs', value, null);
      }
      storeData('audioJitterDefaultRevision', AUDIO_JITTER_DEFAULT_REVISION, null);
    });
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored playHostAudio preferences.');
  getPreferenceData('playHostAudio', function(previousValue) {
    if (previousValue.playHostAudio == null) {
      document.querySelector('#playHostAudioBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.playHostAudio == false) {
      document.querySelector('#playHostAudioBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#playHostAudioBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored videoCodec preferences.');
  getPreferenceData('videoCodec', function(previousValue) {
    if (previousValue.videoCodec != null) {
      $('.videoCodecMenu li').each(function() {
        if ($(this).data('value') === previousValue.videoCodec) {
          // Update the video codec field based on the given value
          $('#selectCodec').text($(this).text()).data('value', previousValue.videoCodec);
        }
      });
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored hdrMode preferences.');
  getPreferenceData('hdrMode', function(previousValue) {
    if (previousValue.hdrMode == null) {
      document.querySelector('#hdrModeBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.hdrMode == false) {
      document.querySelector('#hdrModeBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#hdrModeBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored fullRange preferences.');
  getPreferenceData('fullRange', function(previousValue) {
    if (previousValue.fullRange == null) {
      document.querySelector('#fullRangeBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.fullRange == false) {
      document.querySelector('#fullRangeBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#fullRangeBtn').MaterialSwitch.on();
    }
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored gameMode preferences.');
  getPreferenceData('gameMode', function(previousValue) {
    if (previousValue.gameMode == null) {
      // Off on every version: this is the switch that freezes playback on some
      // models, and it must stay off in the ForceGM build
      document.querySelector('#gameModeBtn').MaterialSwitch.off();
      if (parseFloat(platformVer) === 5.5) {
        document.querySelector('#gameModeBtn').MaterialSwitch.disable(); // No support at all on 5.5
      }
    } else if (previousValue.gameMode == false) {
      document.querySelector('#gameModeBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#gameModeBtn').MaterialSwitch.on();
    }
  });


  getPreferenceData('framePacingExperimental', function(previousValue) {
    const control = document.querySelector('#framePacingBtn').MaterialSwitch;
    // Keep the existing storage key and explicit saved choices across updates.
    if (previousValue.framePacingExperimental == null || previousValue.framePacingExperimental === true) control.on();
    else control.off();
  });

  console.log('%c[index.js, loadUserDataCb]', 'color: green;', 'Load stored disableWarnings preferences.');
  getPreferenceData('disableWarnings', function(previousValue) {
    if (previousValue.disableWarnings == null) {
      document.querySelector('#disableWarningsBtn').MaterialSwitch.off(); // Set the default state
    } else if (previousValue.disableWarnings == false) {
      document.querySelector('#disableWarningsBtn').MaterialSwitch.off();
    } else {
      document.querySelector('#disableWarningsBtn').MaterialSwitch.on();
    }
  });


  // Legacy statistics preferences never authorize collection in a new game.

}

function storageInitializationError() {
  $('#loadingSpinnerMessage').text('Could not load saved data. Retry to preserve pairing.');
  snackbarLogLong('Could not load saved data. Retry to preserve pairing.');
  var retry = document.getElementById('storageRetry');
  if (!retry) {
    retry = document.createElement('button');
    retry.id = 'storageRetry';
    retry.textContent = 'Retry';
    document.getElementById('loadingSpinnerMessage').appendChild(retry);
  }
  retry.onclick = loadHTTPCerts;
}

function loadHTTPCerts() {
  if (loadHTTPCerts.pending) return loadHTTPCerts.pending;
  function read(key) {
    return new Promise(function(resolve, reject) {
      getData(key, function(result) {
        if (result.status === 'error') reject(new Error('Saved data unavailable'));
        else resolve(result);
      });
    });
  }
  function write(key, value) {
    return new Promise(function(resolve, reject) {
      storeData(key, value, function(result) {
        if (result.status !== 'ok') reject(new Error('Saved data unavailable'));
        else resolve();
      });
    });
  }
  loadHTTPCerts.pending = Promise.all([read('cert'), read('uniqueid'), read('hosts')]).then(function(values) {
    var cert = values[0], uid = values[1], savedHosts = values[2];
    if ((cert.status === 'ok' && (!cert.value || typeof cert.value.cert !== 'string' || !cert.value.cert ||
        typeof cert.value.privateKey !== 'string' || !cert.value.privateKey)) ||
        (uid.status === 'ok' && (typeof uid.value !== 'string' || !uid.value)) ||
        (savedHosts.status === 'ok' && (!savedHosts.value || typeof savedHosts.value !== 'object' || Array.isArray(savedHosts.value)))) {
      throw new Error('Invalid saved identity');
    }
    var restoredHosts = savedHosts.status === 'ok' ? savedHosts.value : {};
    Object.keys(restoredHosts).forEach(function(key) {
      var host = restoredHosts[key];
      if (!host || typeof host !== 'object' || typeof host.address !== 'string') throw new Error('Invalid saved host');
    });
    var id = uid.status === 'ok' ? uid.value : uniqueid();
    var certificate = cert.status === 'ok' ? Promise.resolve(cert.value) : sendMessage('makeCert', []);
    return certificate.then(function(identity) {
      if (!identity || !identity.cert || !identity.privateKey) throw new Error('Certificate unavailable');
      return Promise.all([
        uid.status === 'missing' ? write('uniqueid', id) : Promise.resolve(),
        cert.status === 'missing' ? write('cert', identity) : Promise.resolve()
      ]).then(function() {
        return sendMessage('httpInit', [identity.cert, identity.privateKey, id]);
      }).then(function() {
        pairingCert = identity;
        myUniqueid = id;
        var revived = {};
        Object.keys(restoredHosts).forEach(function(key) {
          var stored = restoredHosts[key];
          var host = new NvHTTP(stored.address, id, stored.userEnteredAddress, stored.macAddress);
          Object.assign(host, stored);
          host.httpPort = stored.httpPort || ((stored.httpsPort || 47984) + 5);
          host.httpsPort = stored.httpsPort || (host.httpPort - 5);
          host.externalPort = stored.externalPort || host.httpPort;
          revived[key] = host;
        });
        hosts = revived;
        Object.keys(hosts).forEach(function(key) { addHostToGrid(hosts[key]); });
        if (typeof WebRtcBridge !== 'undefined') WebRtcBridge.renderStoredWebRtcHosts();
        restoreUiAfterWasmLoad();
        startPollingHosts();
        ConsoleLibrary.ready('hosts');
      });
    });
  }).catch(storageInitializationError).then(function() { loadHTTPCerts.pending = null; });
  return loadHTTPCerts.pending;
}

function onWindowLoad() {
  console.log('%c[index.js, onWindowLoad]', 'color: green;', 'VibeLight main window loaded.');

  initSamsungKeys();
  initSpecialKeys();
  loadSystemInfo();
  loadUserData();
  startDisplayRefreshEstimator();
  // 120 FPS is listed only once the panel is measured near 120 Hz.
  if (typeof onDisplayRefreshMeasured === 'function') onDisplayRefreshMeasured(applyHighRefresh);
}

window.onload = onWindowLoad;

// Gamepad connected events
window.addEventListener('gamepadconnected', function(e) {
  const connectedGamepad = e.gamepad;
  const gamepadIndex = connectedGamepad.index;
  console.log('%c[index.js, gamepadconnected]', 'color: gray;', 'Operation recorded; private details omitted.');
  snackbarLog('Gamepad ' + gamepadIndex + ' has been connected.');
});

// Gamepad disconnected events
window.addEventListener('gamepaddisconnected', function(e) {
  const disconnectedGamepad = e.gamepad;
  const gamepadIndex = disconnectedGamepad.index;
  console.log('%c[index.js, gamepaddisconnected]', 'color: gray;', 'Operation recorded; private details omitted.');
  snackbarLog('Gamepad ' + gamepadIndex + ' has been disconnected.');
  console.warn('%c[index.js, gamepaddisconnected]', 'color: green;', 'Warning: Lost connection to gamepad ' + gamepadIndex + '. Please reconnect your gamepad!');
});

const hoveredClassName = 'hovered';

// Check if the provided object is an HTML element
function isHtmlElement(el) {
  return (typeof HTMLElement !== 'undefined') && el instanceof HTMLElement;
}

// Resolve various target types to an actual HTML element
function resolveElement(target) {
  // If no target is provided, return null
  if (!target) {
    console.error('%c[navigation.js, resolveElement]', 'color: gray;', 'No target element is provided!', target);
    return null;
  }
  // If the target is already an HTML element, return it directly
  if (isHtmlElement(target)) {
    return target;
  }
  // If the target is a string, treat it as an element ID
  if (typeof target === 'string') {
    return document.getElementById(target);
  }
  // If the target is an array-like object, return the first element
  if (target && target[0] && target[0].nodeType === 1) {
    return target[0];
  }
  // If the target is a DOM node, return it directly
  if (target && target.nodeType === 1) {
    return target;
  }
  // If the target is a wrapper object exposing an 'element' property, return that
  if (target && target.element && isHtmlElement(target.element)) {
    return target.element;
  }
  // If the target is a wrapper object exposing an 'el' property, return that
  if (target && target.el && isHtmlElement(target.el)) {
    return target.el;
  }
  // If the target is a string containing an element ID, retrieve the element by that ID
  if (target && typeof target.id === 'string') {
    return document.getElementById(target.id);
  }
  // If the target cannot be resolved to an element, return null
  console.warn('%c[navigation.js, resolveElement]', 'color: gray;', 'Target element cannot be resolved:', target);
  return null;
}

// Click the target element from the resolved element
function clickElement(target) {
  const element = resolveElement(target);
  // Check if the element exists before clicking
  if (!element) {
    console.error('%c[navigation.js, clickElement]', 'color: gray;', 'Cannot click the unresolved target:', target);
    return;
  }
  // Prevent clicking if the element is disabled based on common disabled states
  if (element.disabled || element.getAttribute('aria-disabled') === 'true' || element.classList.contains('is-disabled')) {
    console.warn('%c[navigation.js, clickElement]', 'color: gray;', 'Cannot click the disabled target element:', element);
    // Check if the disabled element is the Game Mode switch
    if (element.id === 'gameModeBtn' && parseFloat(platformVer) === 5.5) {
      // Show a warning message when attempting to enable game mode on Tizen 5.5 platform
      setTimeout(() => {
        warningDialog('Unsupported Feature',
          'Game Mode (Ultra Low Latency) is not supported on Tizen ' + platformVer + ' due to platform limitations and lack of support from the WASM player. Attempting to enable this option will have no effect, as the decoder will force a fallback to standard Low Latency mode to maintain streaming stability.<br><br>' +
          'Since the Game Mode cannot be enabled, you may experience slightly higher latency while streaming. To further reduce latency, it is highly recommended to open your TV\'s Picture Settings menu and disable post-processing features such as <b>Picture Clarity</b>, <b>Contrast Enhancer</b>, and other video enhancements.'
        );
      }, 250);
    }
    return;
  }
  // If inside an MDL menu, use the menu item itself for proper behavior
  const menuItem = element.closest ? element.closest('.mdl-menu__item') : null;
  // If a clickable menu item is found, use it instead of the container
  if (menuItem && typeof menuItem.click === 'function') {
    menuItem.click();
    return;
  }
  // Search for common toggle switch child elements within the target element
  const toggleSwitch = element.querySelector('input[type="checkbox"], .mdl-switch__input, [role="switch"], [aria-pressed]');
  // If a clickable child element is found, use it instead of the container
  if (toggleSwitch && typeof toggleSwitch.click === 'function') {
    // Dispatching events
    const eventOptions = { view: window, bubbles: true, cancelable: true };
    toggleSwitch.dispatchEvent(new MouseEvent('mousedown', eventOptions));
    toggleSwitch.dispatchEvent(new MouseEvent('mouseup', eventOptions));
    toggleSwitch.dispatchEvent(new MouseEvent('click', eventOptions));
    setTimeout(() => focusElement(toggleSwitch), 250);
    return;
  }
  // Click the resolved element itself if it supports click event
  if (typeof element.click === 'function') {
    element.click();
  }
}

// Mark an element based on various target types
function mark(target) {
  const element = resolveElement(target);
  // Check if the element exists before marking
  if (element) {
    // Add the hovered class and dispatch the event
    element.classList.add(hoveredClassName);
    element.dispatchEvent(new Event('mouseenter'));
  } else {
    console.error('%c[navigation.js, mark]', 'color: gray;', 'Cannot mark the unresolved target:', target);
  }
}

// Unmark an element based on various target types
function unmark(target) {
  const element = resolveElement(target);
  // Check if the element exists before un-marking
  if (element) {
    // Remove the hovered class and dispatch the event
    element.classList.remove(hoveredClassName);
    element.dispatchEvent(new Event('mouseleave'));
  } else {
    console.error('%c[navigation.js, unmark]', 'color: gray;', 'Cannot unmark the unresolved target:', target);
  }
}

// Return a settings popup's option list without depending on Material's
// generated wrapper depth.
function menuItems(id) {
  const opener = document.getElementById(id);
  const option = opener && opener.closest ? opener.closest('.setting-option') : null;
  const menu = option && option.querySelector ? option.querySelector('.mdl-menu') : null;
  return menu ? Array.from(menu.children) : [];
}

// Get the current ID of a target element
function elementId(target) {
  const element = resolveElement(target);
  // Check if the element exists and has an ID
  if (element && element.id) {
    return element.id;
  }
  // If the target is a string, return it directly
  return typeof target === 'string' ? target : '';
}

// Safely add focus to an element
function focusElement(target) {
  const element = resolveElement(target);
  const listener = document.getElementById('listener');
  // Remove focus from the currently focused element first
  blurElement(document.activeElement);
  // Check if the element exists before adding focus
  if (!element) {
    console.error('%c[navigation.js, focusElement]', 'color: gray;', 'Cannot focus the unresolved target:', target);
    return;
  }
  // Check if the element is a SELECT dropdown
  if (element.tagName === 'SELECT') {
    // Delegate focus to the hidden listener element
    if (listener && typeof listener.focus === 'function') {
      listener.focus();
    }
    return;
  }
  // If the element supports focus, add focus to it
  if (typeof element.focus === 'function') {
    element.focus();
  }
}

// Safely remove focus from an element
function blurElement(target) {
  const element = resolveElement(target);
  // Check if the element exists before removing focus
  if (!element) {
    console.error('%c[navigation.js, blurElement]', 'color: gray;', 'Cannot blur the unresolved target:', target);
    return;
  }
  // If the element supports blur, remove focus from it
  if (typeof element.blur === 'function') {
    element.blur();
  }
}

// True while a text field is being edited, where Left must keep moving the cursor.
function textEntryFocused() {
  const active = document.activeElement;
  if (!active) return false;
  if (active.tagName === 'TEXTAREA') return true;
  return active.tagName === 'INPUT' && !active.readOnly &&
    ['text', 'search', 'url', 'tel', 'password', 'email', 'number'].indexOf(String(active.type || 'text').toLowerCase()) !== -1;
}

// Determine if a popup menu container is active
function isPopupMenuActive(id) {
  const element = resolveElement(id);
  const parent = element ? element.parentNode : null;
  const container = parent && parent.querySelector ? parent.querySelector('.mdl-menu__container') : null;
  // Check if the container exists and is visible
  const menu = container && container.querySelector('.mdl-menu');
  return !!(container && ((menu && menu.MaterialMenu && menu.MaterialMenu.settingsOpen) || container.classList.contains('is-visible')));
}

// Close any active visible menu containers
function closeActiveVisibleMenu() {
  let closed = false;
  document.querySelectorAll('.mdl-menu').forEach(menu => {
    if (menu.MaterialMenu && (menu.MaterialMenu.settingsOpen || menu.parentElement.classList.contains('is-visible'))) {
      menu.MaterialMenu.hide();
      closed = true;
    }
  });
  return closed;
}

// Close a specific popup menu container by its ID
function closePopupMenu(id) {
  const opener = resolveElement(id);
  const option = opener && opener.closest('.setting-option');
  const menu = option && option.querySelector('.mdl-menu');
  if (menu && menu.MaterialMenu && (menu.MaterialMenu.settingsOpen || menu.parentElement.classList.contains('is-visible'))) {
    menu.MaterialMenu.hide();
    return true;
  }
  return false;
}

// Handle the state of the IP address text input field
function handleIpTextFieldState(enabled) {
  const listener = document.getElementById('listener');
  const textInput = document.getElementById('ipAddressTextInput');
  // Check if the element exists before modifying
  if (!textInput) {
    console.error('%c[navigation.js, handleIpTextFieldState]', 'color: gray;', 'Cannot find the IP address text input element!', textInput);
    return;
  }
  textInput.readOnly = !enabled;
  // Set or remove focus based on the enabled state
  if (enabled) {
    textInput.focus();
    // Trigger a click to open the virtual keyboard on Tizen devices
    if (typeof textInput.click === 'function') {
      textInput.click();
    }
  } else {
    textInput.blur();
    // In case of blur, set focus back to the hidden listener element
    if (typeof listener.focus === 'function') {
      listener.focus();
    }
  }
}

// Change the value of the IP address numeric field
function changeIpNumericFieldValue(adjust) {
  const currentItem = elementId(this.view.current());
  if (currentItem.startsWith('ipAddressField')) {
    const digitElement = document.getElementById(currentItem);
    let currentValue = parseInt(digitElement.value, 10);
    currentValue = (currentValue + adjust + 256) % 256;
    digitElement.value = currentValue;
    digitElement.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

class ListView {
  constructor(func) {
    this.index = 0;
    this.func = func;
  }

  current() {
    const array = this.func();
    return array[this.index];
  }

  prev() {
    const array = this.func();
    if (this.index > 0) {
      unmark(array[this.index]);
      --this.index;
      mark(array[this.index]);
    }
    return array[this.index];
  }

  next() {
    const array = this.func();
    if (this.index < array.length - 1) {
      unmark(array[this.index]);
      ++this.index;
      mark(array[this.index]);
    }
    return array[this.index];
  }

  prevCategory() {
    const array = this.func();
    if (this.index > 0) {
      unmark(array[this.index]);
      --this.index;
      mark(array[this.index]);
      // Indicate that there are more categories
      return true;
    }
    // Indicate that there are no more categories
    return false;
  }

  nextCategory() {
    const array = this.func();
    if (this.index < array.length - 1) {
      unmark(array[this.index]);
      ++this.index;
      mark(array[this.index]);
      // Indicate that there are more categories
      return true;
    }
    // Indicate that there are no more categories
    return false;
  }

  prevOption() {
    const array = this.func();
    unmark(array[this.index]);
    this.index = (this.index - 1 + array.length) % array.length;
    mark(array[this.index]);
    return array[this.index];
  }

  nextOption() {
    const array = this.func();
    unmark(array[this.index]);
    this.index = (this.index + 1) % array.length;
    mark(array[this.index]);
    return array[this.index];
  }

  prevCard(cardsPerRow) {
    const array = this.func();
    const currentRow = Math.floor(this.index / cardsPerRow);
    // Check if a previous card exists
    if (this.index > 0) {
      unmark(array[this.index]);
      --this.index;
      const newRow = Math.floor(this.index / cardsPerRow);
      mark(array[this.index]);
      if (newRow !== currentRow) {
        this.scrollToCardRow(newRow, cardsPerRow);
      }
    }
    return array[this.index];
  }

  nextCard(cardsPerRow) {
    const array = this.func();
    const currentRow = Math.floor(this.index / cardsPerRow);
    // Check if a next card exists
    if (this.index < array.length - 1) {
      unmark(array[this.index]);
      ++this.index;
      const newRow = Math.floor(this.index / cardsPerRow);
      mark(array[this.index]);
      if (newRow !== currentRow) {
        this.scrollToCardRow(newRow, cardsPerRow);
      }
    }
    return array[this.index];
  }

  currentCardRow(cardsPerRow) {
    const array = this.func();
    // Check if there are any card in the current row
    if (!array || array.length === 0) {
      return;
    }
    // Determine the current row based on the index
    const currentRow = Math.floor(this.index / cardsPerRow);
    // Scroll to the row containing the current card
    this.scrollToCardRow(currentRow, cardsPerRow);
  }

  prevCardRow(cardsPerRow) {
    const array = this.func();
    const currentRow = Math.floor(this.index / cardsPerRow);
    // Check if a previous card row exists
    if (currentRow > 0) {
      unmark(array[this.index]);
      this.index = Math.max(0, this.index - cardsPerRow);
      mark(array[this.index]);
      this.scrollToCardRow(currentRow - 1, cardsPerRow);
      // Indicate that there are more card rows
      return true;
    }
    // Indicate that there are no more card rows
    return false;
  }

  nextCardRow(cardsPerRow) {
    const array = this.func();
    const rows = Math.ceil(array.length / cardsPerRow);
    const currentRow = Math.floor(this.index / cardsPerRow);
    // Check if a next card row exists
    if (currentRow < rows - 1) {
      unmark(array[this.index]);
      this.index = Math.min(array.length - 1, this.index + cardsPerRow);
      mark(array[this.index]);
      this.scrollToCardRow(currentRow + 1, cardsPerRow);
      // Indicate that there are more card rows
      return true;
    }
    // Indicate that there are no more card rows
    return false;
  }

  scrollToCardRow(row, cardsPerRow) {
    const array = this.func();
    const targetCard = array[row * cardsPerRow];
    if (targetCard) {
      requestAnimationFrame(() => {
        targetCard.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });
      });
    }
  }

  reset() {
    this.index = 0;
  }
};

// The action cards at the start of the PC grid ("Add Host" and "Find PCs") are pressed and
// focused themselves; PC cards hold the PC button and its menu button.
function isHostActionCard(item) {
  return !!item && (item.id === 'addHostContainer' || item.id === 'scanHostsContainer');
}

const Views = {
  Hosts: {
    view: new ListView(() => document.getElementById('host-grid').children),
    up: function() {
      // If there are more rows behind, then go to the previous row
      if (this.view.prevCardRow(5)) {
        focusElement(this.view.current());
      } else {
        // If there are no more rows, navigate to the HostsNav view
        Navigation.change(Views.HostsNav);
        // Set focus on the first navigation item in HostsNav view when transitioning from Hosts view
        focusElement(Views.HostsNav.view.current());
      }
    },
    down: function() {
      // If there are more rows after, then go to the next row
      if (this.view.nextCardRow(5)) {
        focusElement(this.view.current());
      }
    },
    left: function() {
      this.view.prevCard(5);
      focusElement(this.view.current());
    },
    right: function() {
      this.view.nextCard(5);
      focusElement(this.view.current());
    },
    accept: function() {
      const currentItem = resolveElement(this.view.current());
      // Check if the current item is an action card (Add Host or Find PCs)
      if (isHostActionCard(currentItem)) {
        // Click the card itself (Add Host dialog, or a new search for PCs)
        clickElement(currentItem);
      } else {
        // If the current item has children, click the first child element (the host card)
        const hostCard = currentItem.children ? currentItem.children[0] : null;
        clickElement(hostCard);
      }
    },
    back: function() {
      // Show the Exit Moonlight dialog and push the view
      if (typeof cancelPcSearchCard === 'function' && cancelPcSearchCard()) return;
      exitAppDialog();
    },
    press: function() {
      const currentItem = resolveElement(this.view.current());
      // Check if the current item is a PC card (action cards have no PC menu)
      if (currentItem && !isHostActionCard(currentItem)) {
        // If the current item has children, set focus on the second child element (the menu button)
        const menuButton = currentItem.children ? currentItem.children[1] : null;
        focusElement(menuButton);
        // Click the Host Menu button, show the Host Menu dialog and push the view
        setTimeout(() => clickElement(menuButton), 250);
      }
    },
    switch: function() {
      const currentItem = resolveElement(this.view.current());
      // Check if the current item is an action card (Add Host or Find PCs)
      if (isHostActionCard(currentItem)) {
        // Set focus on the card itself
        focusElement(currentItem);
      } else {
        // Scroll to the current Host card row to ensure is visible when switching back from another view
        this.view.currentCardRow(5);
        // If the current item has children, set focus on the first child element (the host card)
        const hostCard = currentItem.children ? currentItem.children[0] : null;
        focusElement(hostCard);
      }
    },
    enter: function() {
      mark(this.view.current());
      // Disable the IP address text input field when entering the Hosts view
      handleIpTextFieldState(false);
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  HostsNav: {
    view: new ListView(() => document.getElementById('libraryHomeBtn').style.display === 'none' ? ['themeBtn','languageBtn','settingsBtn'] : ['libraryHomeBtn','themeBtn','languageBtn','settingsBtn']),
    up: function() {},
    down: function() {
      // Navigate to the Hosts view
      Navigation.change(Views.Hosts);
      // Set focus on the first navigation item in Hosts view when transitioning from HostsNav view
      focusElement(Views.Hosts.view.current());
    },
    left: function() {
      this.view.prev();
      focusElement(this.view.current());
    },
    right: function() {
      this.view.next();
      focusElement(this.view.current());
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Navigate to the Hosts view
      Navigation.change(Views.Hosts);
      // Set focus on the first navigation item in Hosts view when transitioning from HostsNav view
      focusElement(Views.Hosts.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  AddHostDialog: {
    digit: function(value) {
      const id = elementId(this.view.current());
      if (!/^ipAddressField[1-4]$/.test(id)) return;
      const now = Date.now();
      if (this.field !== id || now - this.lastDigit > 1500 || this.digits.length === 3) this.digits = '';
      this.field = id;
      this.lastDigit = now;
      const next = this.digits + value;
      if (Number(next) <= 255) {
        this.digits = next;
        resolveElement(id).value = String(Number(next));
      }
    },
    view: new ListView(() => {
      if (document.getElementById('ipAddressFieldModeSwitch').checked) {
        return ['ipAddressField1', 'ipAddressField2', 'ipAddressField3', 'ipAddressField4', 'continueAddHost', 'cancelAddHost'];
      } else {
        return ['ipAddressTextInput', 'continueAddHost', 'cancelAddHost'];
      }
    }),
    up: function() {
      this.digits = '';
      const currentItem = elementId(this.view.current());
      const ipAddressFieldModeSwitch = document.getElementById('ipAddressFieldModeSwitch');
      // If the IP address field mode is enabled and the current item is an IP address numeric field
      if (ipAddressFieldModeSwitch.checked && currentItem.startsWith('ipAddressField')) {
        // Increase the value of the current IP address numeric field
        changeIpNumericFieldValue.call(this, 1);
      } else {
        // Go to the first item in the list (ipAddressTextInput)
        this.view.index = 0;
        focusElement(this.view.current());
      }
    },
    down: function() {
      this.digits = '';
      const currentItem = elementId(this.view.current());
      const ipAddressFieldModeSwitch = document.getElementById('ipAddressFieldModeSwitch');
      // If the IP address field mode switch is enabled and the current item is an IP address numeric field
      if (ipAddressFieldModeSwitch.checked && currentItem.startsWith('ipAddressField')) {
        // Decrease the value of the current IP address numeric field
        changeIpNumericFieldValue.call(this, -1);
      } else if (currentItem !== 'continueAddHost' && currentItem !== 'cancelAddHost') {
        // From the address box, go to the second item in the list (continueAddHost).
        // Down on Continue or Cancel stays where it is.
        this.view.index = 1;
        focusElement(this.view.current());
      }
    },
    left: function() {
      this.digits = '';
      this.view.prev();
      focusElement(this.view.current());
    },
    right: function() {
      this.digits = '';
      this.view.next();
      focusElement(this.view.current());
    },
    accept: function() {
      const currentItem = elementId(this.view.current());
      if (/^ipAddressField[1-4]$/.test(currentItem)) {
        this.right();
        return;
      }
      // Check if the current item is the IP address text input field
      if (currentItem === 'ipAddressTextInput') {
        // Enable the text input field and set focus to it to open the virtual keyboard
        handleIpTextFieldState(true);
        return;
      } else {
        // Disable the text input field and set focus back to the hidden listener element
        handleIpTextFieldState(false);
        clickElement(this.view.current());
      }
    },
    back: function() {
      const currentItem = document.activeElement;
      // Check if the current item is the IP address text input field and it is not read-only
      if (currentItem && currentItem.id === 'ipAddressTextInput' && !currentItem.readOnly) {
        // Disable the text input field and set focus back to the hidden listener element
        handleIpTextFieldState(false);
        return;
      } else {
        // Otherwise, click the Cancel button to close the dialog
        resolveElement('cancelAddHost').click();
      }
    },
    press: function() {},
    switch: function() {
      const currentItem = resolveElement(this.view.current());
      // Check if the current item is either the Continue or Cancel button
      if (currentItem && (currentItem.id === 'continueAddHost' || currentItem.id === 'cancelAddHost')) {
        // Set focus only on the Continue or Cancel button element
        focusElement(currentItem);
      } else {
        // Remove focus from any other focused item element
        blurElement(currentItem);
      }
    },
    enter: function(opening) {
      this.digits = '';
      if (opening) {
        if (this.view.current()) unmark(this.view.current());
        this.view.reset();
      }
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  PairingDialog: {
    view: new ListView(() => [
      'cancelPairing', 'pairOptions'
    ]),
    up: function() {
      this.view.reset(); focusElement('cancelPairing');
    },
    down: function() {
      this.view.reset(); focusElement('cancelPairing');
    },
    left: function() { this.view.next(); focusElement(this.view.current()); },
    right: function() { this.view.prev(); focusElement(this.view.current()); },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelPairing').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      this.view.reset();
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  UtilityDialog: {
    controls: [],
    closeId: '',
    view: new ListView(() => Views.UtilityDialog.controls),
    up: function() { this.view.prevOption(); focusElement(this.view.current()); },
    down: function() { this.view.nextOption(); focusElement(this.view.current()); },
    left: function() { if (document.activeElement.tagName !== 'INPUT') this.up(); },
    right: function() { if (document.activeElement.tagName !== 'INPUT') this.down(); },
    accept: function() {
      var element = resolveElement(this.view.current());
      if (element) { element.focus(); element.click(); }
    },
    back: function() { document.getElementById(this.closeId).click(); },
    press: function() {},
    switch: function() { focusElement(this.view.current()); },
    enter: function() { this.view.index = 0; focusElement(this.view.current()); },
    leave: function() { blurElement(this.view.current()); }
  },
  HostMenuDialog: {
    view: new ListView(() => {
      // The buttons the open menu really has, in the order shown: items added by other modules (WebRTC) are reachable too.
      const open = typeof document.querySelector === 'function' ? document.querySelector('dialog[id^="hostMenuDialog-"]') : null;
      const shown = open ? Array.from(open.querySelectorAll('button.host-menu-button')).map(button => button.id) : [];
      if (shown.length) return shown.concat('closeHostMenu');
      const actions = ['refreshApps', 'wakeHost', 'streamProfile', 'deleteHost', 'viewDetails', 'closeHostMenu'];
      return actions.map(action => action === 'closeHostMenu' ? action : action + '-' + Views.HostMenuDialog.hostname);
    }),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('closeHostMenu').click();
    },
    press: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  // The WebRTC pairing dialog: its buttons change with the step (compare, code, error), so the list is read from the page.
  DualPairingDialog: {
    view: new ListView(() => Array.from(document.querySelectorAll('#dualPairingActions button')).map(button => button.id)),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    left: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    right: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      const cancel = document.getElementById('dualPairCancel');
      if (cancel) cancel.click();
    },
    press: function() {
      focusElement(this.view.current());
    },
    enter: function(opening) {
      if (opening) this.view.reset();
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  DeleteHostDialog: {
    view: new ListView(() => [
      'continueDeleteHost',
      'cancelDeleteHost'
    ]),
    up: function() {},
    down: function() {},
    left: function() {
      this.view.prev();
      focusElement('continueDeleteHost');
    },
    right: function() {
      this.view.next();
      focusElement('cancelDeleteHost');
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelDeleteHost').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      // Confirmations that delete or discard something always open on Cancel.
      this.view.index = 1;
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  HostDetailsDialog: {
    view: new ListView(() => [
      'closeHostDetails'
    ]),
    // One button: Up and Down keep it focused.
    up: function() {
      focusElement('closeHostDetails');
    },
    down: function() {
      focusElement('closeHostDetails');
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('closeHostDetails').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  Settings: {
    view: new ListView(() => document.querySelector('.settings-categories').children),
    up: function() {
      // If there are more categories behind, then go to the previous category
      if (this.view.prevCategory()) {
        focusElement(this.view.current());
      } else {
        // If there are no more categories, navigate to the SettingsNav view
        Navigation.change(Views.SettingsNav);
        // Set focus on the first navigation item in SettingsNav view when transitioning from Settings view
        focusElement(Views.SettingsNav.view.current());
      }
    },
    down: function() {
      // If there are more categories after, then go to the next category
      if (this.view.nextCategory()) {
        focusElement(this.view.current());
      }
    },
    left: function() {},
    // Right opens the focused category, like OK; Left inside a page returns here.
    right: function() {
      clickElement(this.view.current());
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('goBackBtn').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SettingsNav: {
    view: new ListView(() => [
      'goBackBtn',
      'themeBtn',
      'languageBtn'
    ]),
    up: function() {},
    down: function() {
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the first navigation item in Settings view when transitioning from SettingsNav view
      focusElement(Views.Settings.view.current());
    },
    left: function() {
      this.view.prev();
      focusElement(this.view.current());
    },
    right: function() {
      this.view.next();
      focusElement(this.view.current());
    },
    accept: function() {
      const currentItem = resolveElement(this.view.current());
      if (currentItem && currentItem.id === 'goBackBtn') {
        clickElement(currentItem);
      } else {
        clickElement(this.view.current());
      }
    },
    back: function() {
      resolveElement('goBackBtn').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  BasicSettings: {
    view: new ListView(() => [
      'selectResolution',
      'selectFramerate',
      'selectBitrate',
      'selectCodec', 'hdrModeBtn', 'fullRangeBtn', 'framePacingBtn', 'gameModeBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from BasicSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectResolutionMenu: {
    isActive: () => isPopupMenuActive('videoResolutionMenu'),
    view: new ListView(() => 
      menuItems('videoResolutionMenu')),
    up: function() {
      this.view.prevOption();
    },
    down: function() {
      this.view.nextOption();
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectResolution');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectFramerateMenu: {
    isActive: () => isPopupMenuActive('videoFramerateMenu'),
    view: new ListView(() => 
      menuItems('videoFramerateMenu')),
    up: function() {
      this.view.prevOption();
    },
    down: function() {
      this.view.nextOption();
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectFramerate');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectBitrateMenu: {
    isActive: () => isPopupMenuActive('videoBitrateMenu'),
    view: new ListView(() => 
      menuItems('videoBitrateMenu')),
    up: function() {},
    down: function() {},
    left: function() {
      bitrateSlider.stepDown();
      bitrateSlider.dispatchEvent(new Event('input'));
    },
    right: function() {
      bitrateSlider.stepUp();
      bitrateSlider.dispatchEvent(new Event('input'));
    },
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectBitrate');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectAudioJitterMenu: {
    isActive: () => isPopupMenuActive('audioJitterMenu'),
    view: new ListView(() =>
      menuItems('audioJitterMenu')),
    up: function() {},
    down: function() {},
    left: function() {
      jitterSlider.stepDown();
      jitterSlider.dispatchEvent(new Event('input'));
    },
    right: function() {
      jitterSlider.stepUp();
      jitterSlider.dispatchEvent(new Event('input'));
    },
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectAudioJitter');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  HostSettings: {
    view: new ListView(() => [
      'ipAddressFieldModeBtn',
      'optimizeGamesBtn',
      'sortAppsListBtn',
      'wakePlayPolicyBtn',
      'removeAllHostsBtn',
      'removeAllProfilesBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from HostSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  InputSettings: {
    view: new ListView(() => [
      'controllerMappingBtn',
      'rumbleFeedbackBtn',
      'mouseEmulationBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from InputSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  AudioSettings: {
    view: new ListView(() => [
      'selectAudio',
      'selectAudioJitter',
      'playHostAudioBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from AudioSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectAudioMenu: {
    isActive: () => isPopupMenuActive('audioConfigMenu'),
    view: new ListView(() => 
      menuItems('audioConfigMenu')),
    up: function() {
      this.view.prevOption();
    },
    down: function() {
      this.view.nextOption();
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectAudio');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  VideoSettings: {
    view: new ListView(() => [
      'selectCodec',
      'hdrModeBtn',
      'fullRangeBtn',
      'gameModeBtn',
      'framePacingBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from VideoSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  SelectCodecMenu: {
    isActive: () => isPopupMenuActive('videoCodecMenu'),
    view: new ListView(() => 
      menuItems('videoCodecMenu')),
    up: function() {
      this.view.prevOption();
    },
    down: function() {
      this.view.nextOption();
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
      closeActiveVisibleMenu();
    },
    back: function() {
      closePopupMenu('selectCodec');
    },
    press: function() {},
    switch: function() {},
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  AdvancedSettings: {
    view: new ListView(() => [
      'disableWarningsBtn',
      'diagnosticsReportBtn',
      'diagnosticsHistoryBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from AdvancedSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  AboutSettings: {
    view: new ListView(() => [
      'languageSettingsBtn', 'layoutSettingsBtn', 'themeSettingsBtn', 'interfaceSoundsBtn',
      'systemInfoBtn',
      'navigationGuideBtn',
      'restartAppBtn', 'restoreDefaultsBtn'
    ]),
    up: function() {
      this.view.prevOption();
      focusElement(this.view.current());
    },
    down: function() {
      this.view.nextOption();
      focusElement(this.view.current());
    },
    // Left returns to the categories, like Back.
    left: function() { if (!textEntryFocused()) this.back(); },
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      // Remove focus from the current element before changing the view
      blurElement(this.view.current());
      // Reset the current settings view before navigating to the next settings view
      resetSettingsView();
      // Navigate to the Settings view
      Navigation.change(Views.Settings);
      // Set focus on the category item in Settings view when transitioning from AboutSettings view
      focusElement(Views.Settings.view.current());
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
    },
    leave: function() {
      unmark(this.view.current());
    },
  },
  NavigationGuideDialog: {
    view: new ListView(() => [
      'closeNavGuide'
    ]),
    up: function() {
      blurElement('closeNavGuide');
    },
    down: function() {
      focusElement('closeNavGuide');
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('closeNavGuide').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  RestoreDefaultsDialog: {
    view: new ListView(() => [
      'continueRestoreDefaults',
      'cancelRestoreDefaults'
    ]),
    up: function() {},
    down: function() {},
    left: function() {
      this.view.prev();
      focusElement('continueRestoreDefaults');
    },
    right: function() {
      this.view.next();
      focusElement('cancelRestoreDefaults');
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelRestoreDefaults').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      // Confirmations that delete or discard something always open on Cancel.
      this.view.index = 1;
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  Apps: {
    view: new ListView(() => document.getElementById('game-grid').children),
    up: function() { ConsoleLibrary.move(0,-1); },
    down: function() { ConsoleLibrary.move(0,1); },
    left: function() { ConsoleLibrary.move(-1,0); },
    right: function() { ConsoleLibrary.move(1,0); },
    accept: function() { ConsoleLibrary.accept(); },
    back: function() { ConsoleLibrary.backAction(); },
    press: function() { ConsoleLibrary.favorite(); },
    switch: function() { ConsoleLibrary.focusCards(); },
    enter: function() { ConsoleLibrary.focusCards(); },
    leave: function() {},
  },
  AppsNav: {
    up: function() { ConsoleLibrary.navMove('up'); },
    down: function() { ConsoleLibrary.navMove('down'); },
    left: function() { ConsoleLibrary.navMove('left'); },
    right: function() { ConsoleLibrary.navMove('right'); },
    accept: function() { ConsoleLibrary.acceptNav(); },
    back: function() { ConsoleLibrary.backAction(); },
    press: function() { ConsoleLibrary.favorite(); },
    switch: function() { ConsoleLibrary.focusNav(0); },
    enter: function() { ConsoleLibrary.focusNav(0); },
    leave: function() {
      document.querySelectorAll('#console-panel .hovered, #main-header .hovered').forEach(function(node) { node.classList.remove('hovered'); });
    },
  },
  QuitAppDialog: {
    view: new ListView(() => [
      'continueQuitApp',
      'cancelQuitApp'
    ]),
    up: function() {},
    down: function() {},
    left: function() {
      this.view.prev();
      focusElement('continueQuitApp');
    },
    right: function() {
      this.view.next();
      focusElement('cancelQuitApp');
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelQuitApp').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      // Confirmations that delete or discard something always open on Cancel.
      this.view.index = 1;
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  WarningDialog: {
    view: new ListView(() => [
      'closeWarning'
    ]),
    // One button: Up and Down keep it focused.
    up: function() {
      focusElement('closeWarning');
    },
    down: function() {
      focusElement('closeWarning');
    },
    left: function() {},
    right: function() {},
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('closeWarning').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  RestartMoonlightDialog: {
    view: new ListView(() => [
      'continueRestartApp',
      'cancelRestartApp'
    ]),
    up: function() {},
    down: function() {},
    left: function() {
      this.view.prev();
      focusElement('continueRestartApp');
    },
    right: function() {
      this.view.next();
      focusElement('cancelRestartApp');
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelRestartApp').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
  ExitMoonlightDialog: {
    view: new ListView(() => [
      'continueExitApp',
      'cancelExitApp'
    ]),
    up: function() {},
    down: function() {},
    left: function() {
      this.view.prev();
      focusElement('continueExitApp');
    },
    right: function() {
      this.view.next();
      focusElement('cancelExitApp');
    },
    accept: function() {
      clickElement(this.view.current());
    },
    back: function() {
      resolveElement('cancelExitApp').click();
    },
    press: function() {},
    switch: function() {
      focusElement(this.view.current());
    },
    enter: function() {
      mark(this.view.current());
      setTimeout(() => { if (Navigation.isCurrent(this)) focusElement(this.view.current()); }, 100);
    },
    leave: function() {
      unmark(this.view.current());
      setTimeout(() => { if (!Navigation.isCurrent(this)) blurElement(this.view.current()); }, 100);
    },
  },
};

const Navigation = (function() {
  let hasFocus = false;

  function loseFocus() {
    if (hasFocus) {
      hasFocus = false;
      Stack.get().leave();
    }
  }

  function focus() {
    if (!hasFocus) {
      hasFocus = true;
      Stack.get().enter();
    }
  }

  function runOp(name) {
    return () => {
      if (typeof StreamStartup !== 'undefined' && StreamStartup.active() && !isDialogOpen) {
        if (name === 'accept' || name === 'back') StreamStartup.cancel();
        else if (['up','down','left','right'].includes(name)) focusElement('streamStartupCancel');
        return;
      }
      if (!State.isRunning()) {
        return;
      }

      if (!hasFocus) {
        focus();
      }

      const view = Stack.get();
      if (view[name]) {
        view[name]();
      }
    };
  }

  const Stack = (function() {
    const viewStack = [];

    function get() {
      return viewStack[viewStack.length - 1];
    }

    function push(view, hostname) {
      if (typeof LibraryNavigation !== 'undefined') LibraryNavigation.viewChanged();
      if (get()) {
        get().leave();
      }
      if (hostname !== undefined) {
        view.hostname = hostname;
      }
      viewStack.push(view);
      get().enter(true);
    }

    function change(view, options) {
      if (get() !== view && typeof LibraryNavigation !== 'undefined') LibraryNavigation.viewChanged();
      get().leave();
      viewStack[viewStack.length - 1] = view;
      if (!options || !options.focusByCaller) get().enter();
    }

    function pop() {
      if (viewStack.length > 1) {
        if (typeof LibraryNavigation !== 'undefined') LibraryNavigation.viewChanged();
        get().leave();
        viewStack.pop();
        get().enter();
      }
    }

    return {
      get,
      push,
      change,
      pop
    };
  })();

  const State = (function() {
    let running = false;

    function start() {
      if (typeof MenuI18n !== 'undefined') MenuI18n.start();
      if (!running) {
        running = true;
        window.addEventListener('mousemove', loseFocus);
      }
      if (typeof InterfaceSounds !== 'undefined' && typeof InterfaceSounds.start === 'function') InterfaceSounds.start();
    }

    function stop() {
      closeActiveVisibleMenu();
      if (typeof MenuI18n !== 'undefined') MenuI18n.stop();
      if (typeof VibeLightThemes !== 'undefined') VibeLightThemes.close();
      if (typeof InterfaceSounds !== 'undefined' && typeof InterfaceSounds.stop === 'function') InterfaceSounds.stop();
      if (typeof LibraryNavigation !== 'undefined') LibraryNavigation.reset();
      if (running) {
        running = false;
        window.removeEventListener('mousemove', loseFocus);
      }
    }

    function isRunning() {
      return running;
    }

    return {
      start,
      stop,
      isRunning
    };
  })();

  return {
    up: runOp('up'),
    down: runOp('down'),
    left: runOp('left'),
    right: runOp('right'),
    accept: runOp('accept'),
    back: runOp('back'),
    press: runOp('press'),
    switch: runOp('switch'),
    push: Stack.push,
    change: Stack.change,
    pop: Stack.pop,
    start: State.start,
    stop: State.stop,
    isRunning: State.isRunning,
    isCurrent: view => Stack.get() === view,
    current: Stack.get,
  };
})();

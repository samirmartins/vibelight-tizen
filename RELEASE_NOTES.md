# Moonlight Tizen v4.0.8

## What's new

- Faster "PC unavailable": about 3 seconds instead of 6 to 9 when the PC is off, including right after a game.
  A PC that is on is not reported unavailable because of it: Play waits for the check, and the local network
  address is always preferred over the internet one.
- Find PCs: a new card on the PC list searches the network again, so a PC you turned on after opening VibeLight
  can be paired without typing its address.
- A paired PC that got a new IP from the router is found again on its own.
- New stream menu shortcuts: Alt+F4, Ctrl+Shift+Esc and Win+G.
- Lower latency: turn off the TV's picture processing (see
  [TV picture settings](https://github.com/samirmartins/vibelight-tizen/blob/master/TV-PICTURE-SETTINGS.md)).
- Portuguese and Spanish texts for the new card and messages.

## Downloads

- **Normal:** standard build.
- **ForceGM:** same features, with a request to enable TV panel Game Mode.

## Installation

Download one of the `.wgt` files below and follow the
[visual installation guide](https://samirmartins.github.io/vibelight-tizen/#install)
or the [Installation Guide](https://github.com/samirmartins/vibelight-tizen/blob/master/INSTALLATION.md).

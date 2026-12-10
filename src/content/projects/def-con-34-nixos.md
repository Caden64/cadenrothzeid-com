---
slug: def-con-34-nixos
title: DEF CON 34 NixOS
summary: A reproducible NixOS setup for my Framework Laptop 16 at DEF CON 34, built as both an installed system and a bootable live image.
order: 2
tags: [Nix, Linux]
repoUrl: https://github.com/Caden64/dc34-nixos
image: images/def-con-34-nixos.webp
imageAlt: Framework laptop displaying the NixOS logo next to a USB drive
imageWidth: 1280
imageHeight: 720
---

## Why NixOS for DEF CON

I wasn't going to bring my everyday OS to DEF CON 34. The goal wasn't an extreme lockdown build, just a disposable sandbox for my Framework Laptop 16 that only had to hold together for a few days of CTFs.

I had poked around with NixOS before without going deep, so a short conference trip was a good excuse to actually live in it. AI coding agents made the ramp-up practical: even while new to Nix, I could iterate quickly on modules, overlays, and Home Manager options and keep everything reproducible in [dc34-nixos](https://github.com/Caden64/dc34-nixos).

## Flake layout and build targets

The flake targets `nixos-unstable` with Home Manager and builds two `x86_64-linux` configurations from the same shared module graph (`sharedModules` and `common.nix`):

- **Installed laptop (`nixos`):** Combines `common.nix` with machine-specific `configuration.nix` and `hardware-configuration.nix` for boot, disk encryption, and fingerprint login.
- **Bootable live ISO (`iso`):** Layers `common.nix` onto NixOS's minimal installer image (`iso.nix`), disables conflicting `wpa_supplicant` defaults in favor of NetworkManager, and bundles the flake at `/etc/nixos`.

## Disk encryption, networking, and browsers

For storage, `systemd` initrd with `fido2-device=auto` unlocks the encrypted root volume via YubiKey touch, with a silent passphrase fallback. A secondary encrypted Btrfs (`zstd`) projects partition unlocks by keyfile after root mounts. Once booted, the YubiKey stays out of the way while `fprintd` handles login and `sudo`.

On the network side, `firewalld` on `nftables` stays default-deny on Wi-Fi and Ethernet while trusting `tun0` automatically so VPN and CTF listeners work cleanly. It pairs with Mullvad VPN and `openvpn3` over `systemd-resolved` split-DNS.

Declarative policies for Firefox and Brave Nightly turn off telemetry and bundled extras, set Kagi as the search engine, and pre-install uBlock Origin and Proton Pass.

## Working around AI guardrails

The main friction during setup came from Claude flagging offensive cybersecurity tools whenever it saw them in the config, which got in the way of unrelated desktop and system edits.

To separate those edits, I moved the pentesting and CTF packages into `home/tools.nix` and added an explicit rule in `AGENTS.md` instructing Anthropic models not to read that file directly. That boundary let Claude keep working smoothly on the rest of the flake while I maintained the security toolkit on its own:

- **Exploitation and AD:** Metasploit (with passwordless local PostgreSQL socket auth), `impacket`, `netexec`, `certipy`, `bloodhound-py`, and patched `responder`
- **Cracking, web, and reversing:** `hashcat` with ROCm OpenCL, `burpsuite`, `ghidra`, `rockyou`, and `seclists`
- **Scanning and pivoting:** `nmap`, `ligolo-ng`, and `chisel`

Getting those tools running on NixOS's read-only store and `nixos-unstable` also took a few targeted Nix fixes. I baked Responder's TLS certificates at build time and redirected its logs to `/var/lib/responder`, and added scoped overlays in `flake.nix` for upstream `nixos-unstable` breakage in `hyprland` (`glaze 7.2.0`), `netexec`, `certipy-ad`, and `bloodhound-py`.

## Desktop, editor, and TTY

Because the laptop was a conference sandbox, I leaned into customizing the environment with a consistent Catppuccin Mocha theme and Sapphire accent:

- **Bad Apple on the TTY:** A build-time Python derivation packs downsampled 10 fps ASCII frames into a looping `durdraw` animation for the `ly` TUI display manager, with a static ASCII NixOS wallpaper kept ready to swap back.
- **Dual Wayland sessions:** Hyprland (Lua config) and Niri share keybinds, `awww` wallpapers, `hypridle` and `hyprlock` auto-lock, and a custom **Quickshell** QML top bar with workspace indicators, PipeWire audio controls, Wi-Fi and network popups, and a freedesktop notification daemon.
- **System-wide Nixvim:** Installed as a NixOS module so both `caden64` and `root` share Treesitter, Blink completion, linters, formatters, and LSPs for Go, Rust, Python, Zig, Nix, Nim, Bash, and Markdown.

## Outcome

The laptop held up cleanly across DEF CON. I used it to work on a couple of projects during the trip, and whenever I needed a new package or configuration tweak I could add it to the flake without risking my primary OS.

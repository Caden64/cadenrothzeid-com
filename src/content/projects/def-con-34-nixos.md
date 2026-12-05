---
slug: def-con-34-nixos
title: DEF CON 34 NixOS
summary: A reproducible NixOS setup for my Framework Laptop 16 at DEF CON 34, available as an installed system or a bootable live image.
order: 2
tags: [Nix, Linux]
repoUrl: https://github.com/Caden64/dc34-nixos
image: images/def-con-34-nixos.webp
imageAlt: Framework laptop displaying the NixOS logo next to a USB drive
imageWidth: 1280
imageHeight: 720
star:
  situation: Heading to DEF CON 34, I did not want to bring my standard daily OS—not to build an extreme lockdown rig, but to treat the trip as a fun, low-stakes sandbox that only needed to run reliably for a few days of CTFs while giving me a real excuse to learn NixOS.
  task: Put together a declarative NixOS flake for my Framework Laptop 16 with full-disk encryption, a CTF toolkit, and both an installed system and a bootable live ISO generated from one configuration.
  action: Used AI coding agents to accelerate authoring a modular NixOS and Home Manager flake (shared common.nix plus machine-specific configuration.nix and iso.nix), adding YubiKey FIDO2 LUKS encryption, custom Wayland/Quickshell tooling, a Bad Apple ASCII animation on the TTY greeter, and a separate home/tools.nix boundary with AGENTS.md rules so Claude would not get hung up on the security tools while editing the rest of the config.
  result: Ran NixOS smoothly across the trip, used the laptop to work on a couple of projects at DEF CON, and could add new packages and tweaks cleanly without worrying about breaking my main machine.
---

## Why NixOS for DEF CON

Going to DEF CON meant I was not going to run my normal everyday operating system. The goal was not to lock the laptop down as aggressively as humanly possible—it was to build a fun, disposable sandbox that only had to hold together for a few days while supporting CTFs.

I had poked around with NixOS before without going deep, so a short conference trip was the ideal excuse to actually live in it. Using AI coding agents made the ramp-up practical: even while new to Nix, I could iterate on modules, overlays, and Home Manager options quickly and keep the whole setup reproducible in [dc34-nixos](https://github.com/Caden64/dc34-nixos).

## Build options and flake layout

The flake targets `nixos-unstable` with Home Manager and builds two `x86_64-linux` configurations from the same shared module graph (`sharedModules` + `common.nix`):

- **Installed laptop (`nixos`):** Combines `common.nix` with machine-specific `configuration.nix` and `hardware-configuration.nix` for boot, disk encryption, and fingerprint login.
- **Bootable live ISO (`iso`):** Layers `common.nix` onto NixOS's minimal installer image (`iso.nix`), disabling conflicting `wpa_supplicant` defaults in favor of NetworkManager and bundling the flake at `/etc/nixos`.

## Encryption, networking, and daily usability

- **Encrypted storage:** Uses `systemd` initrd with `fido2-device=auto` to unlock the encrypted root volume via YubiKey touch (with a silent passphrase fallback), plus a secondary encrypted Btrfs (`zstd`) projects partition unlocked by keyfile after root mounts. Fingerprint auth (`fprintd`) handles login and `sudo`, while the YubiKey stays boot-only.
- **CTF-friendly networking:** `firewalld` on `nftables` stays default-deny on Wi-Fi and Ethernet while trusting `tun0` automatically so VPN and CTF listeners work cleanly, paired with Mullvad VPN and `openvpn3` over `systemd-resolved` split-DNS.
- **Managed browsers:** Declarative policies for Firefox and Brave Nightly turn off telemetry and bundled extras, set Kagi as the search engine, and pre-install uBlock Origin and Proton Pass.

## Working around AI guardrails on security tools

The main friction during setup came from using Claude to help write the configuration: it was very particular whenever it saw the offensive cybersecurity tools in the config.

To keep moving without fighting refusals on unrelated desktop or system edits, I isolated the pentesting and CTF packages (Metasploit with passwordless local PostgreSQL socket auth, `impacket`, `netexec`, `certipy`, `bloodhound-py`, `hashcat` with ROCm OpenCL, `burpsuite`, `ghidra`, `nmap`, `ligolo-ng`, `chisel`, `rockyou`/`seclists`, and patched `responder`) into `home/tools.nix` and added an explicit rule in `AGENTS.md` instructing Anthropic models not to read that file directly. That clean module boundary let me keep using Claude smoothly on the rest of the flake while managing the security tools separately.

Getting those tools working cleanly on NixOS's read-only store also led to a few targeted Nix fixes—baking Responder's TLS certs at build time and redirecting its logs to `/var/lib/responder`, plus scoped overlays in `flake.nix` for upstream `nixos-unstable` breakage in `hyprland` (`glaze 7.2.0`), `netexec`, `certipy-ad`, and `bloodhound-py`.

## Having fun with the desktop and TTY

Since the laptop was a conference sandbox, I leaned into customizing the environment with a consistent Catppuccin Mocha (Sapphire accent) theme:

- **Bad Apple on the TTY:** A build-time Python derivation packs downsampled 10 fps ASCII frames into a looping `durdraw` animation for the `ly` TUI display manager (with a static ASCII NixOS wallpaper kept ready to swap back).
- **Dual Wayland sessions and custom QML bar:** Both Hyprland (Lua config) and Niri share keybinds, `awww` wallpapers, `hypridle`/`hyprlock` auto-lock, and a custom **Quickshell** QML top bar with workspace indicators, PipeWire audio controls, Wi-Fi/network popups, and a freedesktop notification daemon.
- **System-wide Nixvim:** Installed as a NixOS module so both `caden64` and `root` share Treesitter, Blink completion, linters/formatters, and LSPs for Go, Rust, Python, Zig, Nix, Nim, Bash, and Markdown.

## Outcome

The laptop held up cleanly across DEF CON, let me work on a couple of projects during the trip, and made adding new tools or tweaking configuration straightforward whenever I needed something new—without touching my primary OS.

---
slug: hnh-microlab
title: HnH Microlab
summary: A capture-the-flag lab that gives each team an isolated Firecracker microVM for each challenge.
order: 1
tags: [Ansible, Firecracker, TypeScript, CTF]
repoUrl: https://github.com/Caden64/microlab-ansible
image: images/hnh-microlab.webp
imageAlt: Green-fronted hardware with Ethernet cables connected
imageWidth: 1280
imageHeight: 720
star:
  situation: Running hands-on capture-the-flag labs at local Hackers and Hops meetups required a portable, self-contained LAN environment—DNS, internal PKI, Git hosting, and isolated per-team targets—capable of hosting realistic vulnerabilities like PHP-to-shell.
  task: Build and iterate a two-host CTF lab on a Raspberry Pi and an Intel NUC that provisions isolated challenge environments per team, stays self-contained on venue networks, and remains reliable from prep to event day.
  action: Ran two architectural iterations across the July and November meetups—moving from a custom CTF platform on Ludus (with Forgejo and an APT cache on the Pi) to a forked community platform (rCTF) extended with an agent-built TypeScript/Bun Firecracker microVM instancer and an Ansible suite (microlab-ansible) automating Technitium DNS, step-ca, Caddy ACLs, Forgejo, and vault-encrypted challenge deploys.
  result: Built a reusable, fail-closed microVM CTF stack with automated isolation and scheduling tests, while postmortems from both live meetup failures—unretested late platform changes in July and Raspberry Pi clock drift breaking PKI and DNS after a long power-off in November—directly shaped strict end-to-end and cold-boot validation workflows.
---

## Two attempts at Hackers and Hops

HnH Microlab has gone through two live meetup iterations—both of which failed on event day because of validation gaps, and both of which reshaped how the platform is built.

### Attempt 1 — July meetup (custom platform + Ludus)

The first version paired a completely custom CTF platform built from scratch with **Ludus** under the hood on an Intel NUC, while a Raspberry Pi ran supporting infrastructure including **Forgejo** and a local **APT package cache** for Ludus alongside core network services.

Everything passed manual testing two days before the meetup. Between that test and the event, I made additional changes to the platform and did not re-validate the hand-written challenges through every step afterward. On event day, those changes had silently broken the challenges.

### Attempt 2 — November meetup (rCTF fork + Firecracker)

For the November meetup—the architecture currently in GitHub—I replaced the custom CTF platform and Ludus with an established community platform (**rCTF**) so I was no longer maintaining the scoreboard and auth layers from scratch. To keep full flexibility for realistic OS- and service-level vulnerabilities such as **PHP-to-shell**, I forked [rCTF](https://github.com/Caden64/rctf) and orchestrated a team of AI agents to build a dedicated **Firecracker microVM instancer** extension.

At the meetup, however, the CTF platform was unreachable. Before the event, the hardware went through its longest power-off cycle without a full cold-start rehearsal. Without a battery-backed clock or WAN sync during venue bring-up, a **system time issue on the Raspberry Pi**—which still hosted the internal PKI (`step-ca`) and DNS (Technitium)—broke trust and name resolution across the lab.

## Architecture overview

The current two-host design splits core infrastructure from untrusted player workloads across two Debian hosts on a shared player-accessible LAN:

- **Infrastructure host (Raspberry Pi):** Runs Technitium DNS (authoritative `hnh` zone and `microlab.hnh` services, plus DNS-over-TLS and DNS-over-HTTPS), `step-ca` for the internal certificate authority, Caddy as the reverse proxy with route-level admin ACLs, and Forgejo for self-hosted Git over OpenSSH.
- **Workload host (Intel NUC with KVM):** Runs the custom [rCTF fork](https://github.com/Caden64/rctf) backed by PostgreSQL and Redis behind `rctf-edge` Caddy and a port guard, paired with the Firecracker instancer controller, host agent, and a loopback Traefik router for dynamic challenge endpoints.

## Infrastructure automation

The [microlab-ansible](https://github.com/Caden64/microlab-ansible) repository drives the infrastructure host and challenge deployment through a single `./microlab` CLI (`setup`, `artifacts`, `deploy`, `verify`, `status`, `ca-init`, and `challenges` subcommands):

- **Internal PKI and encrypted DNS:** `step-ca` issues internal certificates and renews Technitium TLS material automatically via systemd timers, while Technitium serves authoritative records for `microlab.hnh` and the `*.fc.rctf.microlab.hnh` challenge namespace.
- **Strict admin boundaries:** Caddy restricts CA and DNS admin endpoints to explicit operator `/32` or VPN CIDRs rather than trusting the player subnet, while loopback backends stay bound to localhost on the infra host.
- **Fail-closed challenge pipeline:** Each challenge pins exact SHA-256 digests and sizes for its `vmlinux` kernel and `rootfs.ext4` image before deployment. Event flags are generated locally, encrypted with Ansible Vault, and injected only at registration time—never committed to Git.
- **Operations and recovery:** Dedicated playbooks handle host verification, offline clock checks, backup capture, isolated restore, and CA recovery, backed by Python and Ansible test suites.

## Firecracker challenge instancer

Instead of sharing containers between players, the rCTF extension (`instancers/firecracker`) built with Bun, TypeScript, and shared Zod protocol schemas schedules **one Firecracker microVM per team per challenge** across KVM hosts.

### Scheduling and recovery

- **Unprivileged controller:** Uses `bun:sqlite` (`BEGIN IMMEDIATE` transactions with uniqueness constraints on live `(teamId, challengeIntegrationId)` rows) to guarantee idempotent instance creation and capacity reservations.
- **Privileged host agent:** Manages KVM launches, TAP interfaces, `nftables` rules, and dynamic Traefik files, mirroring non-secret state files (`0600`, atomic write-and-rename) on disk so running VMs can be re-adopted after an agent restart.
- **Reconciliation and expiry:** Background reconciler and reaper loops expire instances on deadline, adopt or fence ambiguous creates instead of double-provisioning, and clean up orphaned processes, TAP devices, firewall rules, and routing files.

### Isolation and security boundaries

- **Hostile-guest confinement:** MicroVMs run inside Firecracker `jailer` (dedicated UID/GID, chroot, cgroups, default seccomp, disk and network rate limiters) with no `virtio-fs` or `vsock`.
- **Network isolation:** Each VM gets its own `/30` point-to-point subnet with `nftables` forward-drop and anti-spoof rules, plus conntrack quarantine on teardown. Web challenges route through randomized `<prefix>-<instanceId>.fc.rctf.microlab.hnh` hostnames so team identities are never exposed in URLs, while raw TCP challenges map to an isolated port range.
- **Memory-only flags:** Flags stay in request memory and are delivered to guests strictly through Firecracker MMDS—never written to SQLite, state files, kernel command lines, or logs.
- **Control-plane TLS:** Agent and controller communicate over native HTTPS/mTLS with constant-time bearer tokens, verifying key permissions, certificate chains, and key-pair matching at startup with no silent fallback to plaintext.

## Lessons learned and validation

Both meetup failures traced back to treating local progress as live readiness:

- **Re-validate after every change:** Passing a manual run two days earlier means nothing if platform changes land afterward without re-running end-to-end challenge checks from player login through flag submission.
- **Rehearse the real power-off cycle:** Cold-booting an offline Raspberry Pi that anchors PKI and DNS is a distinct failure mode from a warm bench test. Hardware setup needs an actual powered-off bring-up rehearsal—and resilient clock handling—before event day.
- **Separate installation from acceptance:** Both repositories now treat green playbooks and local tests separately from live venue acceptance, pairing nested-KVM `vmtest` and `multihost` suites (jailer launches, restart survival, conntrack quarantine, egress/DNAT isolation, real TLS handshakes) with explicit pre-event acceptance checklists.

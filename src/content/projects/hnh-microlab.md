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
---

## Infrastructure

Ansible configures DNS, certificates, a web proxy and Git hosting on Debian.

## Challenge scheduling

An rCTF extension schedules challenge VMs across hosts, expires them when time runs out and recovers them after interruptions.

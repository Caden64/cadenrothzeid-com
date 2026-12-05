---
title: Focus
summary: The problems in cybersecurity and systems that I spend most of my time on.
---

## Security infrastructure

I'm most interested in the systems that make hands-on security work possible: isolated lab environments, internal DNS and PKI, and the automation that ties them together. [HnH Microlab](/projects/hnh-microlab) is where most of that work happens today.

## Reproducible systems

I want machines I can rebuild from source and test before I depend on them. That's why I use declarative configuration, from NixOS flakes to Ansible playbooks.

## Validation and postmortems

Both live runs of my CTF lab failed on event day, once from untested late changes and once from clock drift after a long power-off. Each failure became a write-up and a new end-to-end or cold-boot check, and that habit now shapes how I build everything else.

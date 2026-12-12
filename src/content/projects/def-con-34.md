---
slug: def-con-34
aliases: [def-con-34-nixos]
title: DEF CON 34
summary: A debrief of the DEF CON 34 trip — LineCon, talks, hangout rooms, Meshtastic, and the AI-built NixOS laptop.
order: 2
tags: [Nix, Linux, DEF CON, Hacking, Cybersecurity]
repoUrl: https://github.com/Caden64/dc34-nixos
image: images/def-con-34-nixos.webp
imageAlt: Framework 16 laptop displaying the NixOS logo next to a USB drive
imageWidth: 1280
imageHeight: 720
---

## Early is one time

DEF CON was a really fun experience for me. I started off by getting there about a day early.

I went to the r/DEFCON meetup which was a lot of fun talking to so many different people duing just as many different things. The dext day I experienced LineCon for the first time and after just walked around a bit and friends at dinner. It was amazing to Meshtastic at it's best. I think I saw about 1,000 nodes on Meshtastic at some point during DEF CON. It was overall just an incredible couple of days.

## Talks

The talk that stood out the most to me was from Cloud Village. It was a couple of presenters going over abusing the cloud terminal in AWS, Azure, and GCP.

## Red Team Village

It was great learning about Mythic C2 and having some hands on time with it. Mythic has been a C2 framework I have been trying to learn more about for a while and this was a really good intro going into the different options and being able to ask good baseline questions

## The NixOS build

And so during the conference I used different drives than my normal ones, and I decided to just AI slop some NixOS together for it, because I've never really used NixOS — so it was a kind of interesting process. I mostly used Claude Code, mostly just having it lay out all of the stuff I had done tons of research on before; I kind of knew the architecture I wanted, as much as possible. Nix along with Home Manager, and since I normally use Linux, I just kept my normal set of programs but put them into a different kind of setup — just seeing how far the AI slop could go.

The main challenge I faced with that was that I used Claude, not Codex: basically all of the hacking tools went into a specific file, and I gave explicit instructions in AGENTS.md for Claude not to read that file, so it wouldn't drop me down to, I think, Sonnet at the time — or it might have been Opus. I forget which one. But I ran into problems over and over again of it trying to read that file, thinking, "oh, that's where everything… happens." I couldn't figure out the solution, and it would spin up sub-agents to tell it what was in that file, which told it: hey, it has hacking tools in here — and killed it and stuff like that. An interesting experience for sure, trying to get NixOS to kind of work and get everything going. It was pretty successful, all things considered.

At the event, the only thing I changed was I installed the AWS CLI package to work on the cloud computing CTF. And that was about it. Would go again.

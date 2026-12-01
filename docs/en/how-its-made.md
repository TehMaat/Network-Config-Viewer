# How it's made

[Italiano](../it/how-its-made.md)

[![Full Vibe Coded](https://img.shields.io/badge/Full-Vibe%20Coded-8a2be2)](#full-vibe-coded)

## Full Vibe Coded

Network Config Viewer is **Full Vibe Coded**: code, tests, workflows, documentation and screenshots are written by an AI coding assistant (Claude Code). A person decides what to do, tries the app, reads the pull requests and merges them.

## How the work is done

- Every proposal is analyzed and becomes an issue; work starts only after the okay. The rules are in [CLAUDE.md](../../CLAUDE.md): at the top the ones shared by all the projects, from the [shared standard](https://github.com/TehMaat/unified-docs), below those of Network Config Viewer.
- Every change is recorded in the [changelog](../../CHANGELOG.md), with versions following Semantic Versioning. Every pull request that changes the app is a version: on merge the CI creates the tag and the [release](https://github.com/TehMaat/Network-Config-Viewer/releases) with the notes of the changelog by itself.
- Dependabot opens one pull request a month to update the dependencies; the branches of merged pull requests are deleted by themselves.
- On every pull request GitHub Actions runs lint, type checks, tests, build, Docker image and browser tests on the container, with Chromium, Firefox and WebKit, including the archive that stays after the container restarts and updates. Nothing is published.

## Disclaimer

It is a personal project. It works, it is tested and it is updated often, but nobody guarantees support or timing. Use it knowing how it's made, and keep a copy of the customers by exporting them from the app.

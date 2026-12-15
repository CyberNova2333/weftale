---
title: "Web vs Native App"
description: "Practical side-by-side comparison of browser gameplay versus Tauri native desktop/mobile builds for players and creators."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/platforms) as the authoritative reference.
:::

# Web vs Native App

Weftale treats the **browser build as its complete feature baseline**, while Tauri native packaging only bridges OS-level desktop and mobile capabilities. Story playback, staging effects, save slots, skins, and offline workflows work identically in modern browsers rather than shipping as a stripped-down demo.

## Side-by-Side Comparison

| Everyday Feature | Web Edition (Modern Browsers) | Tauri Native App (Desktop / Android) |
| :--- | :--- | :--- |
| **How to Launch** | Open directly in a browser; supports offline launch once prepared | Install native package and launch offline immediately |
| **Importing Packs** | Pick a folder or `.zip` archive via browser picker; caches saved outputs when OPFS is available | Native file picker plus automatic listing from app data `packs/` |
| **Writing Converted Packs** | Requires OPFS + Web Locks + file `createWritable`; still supports in-session mode or reading external ZIPs if unsupported | Writes directly to native `packs/`, ideal for large media packs |
| **Offline Continuity** | Once marked ready after first online load, survives browser restarts without network | Works offline from initial install |
| **Trust Store Isolation** | Isolated via a separate HTTPS trust origin so extension scripts cannot tamper with approvals | Held directly by native Rust storage, unreachable from web scripts |
| **Online Credentials** | Requires split HTTPS trust origin for isolated credential vaults; safely disabled on single-origin static previews | Held securely by native vault with isolated payment verification |
| **Controls & Layout** | Supports keyboard, mouse, gamepads, multi-touch gestures, and responsive 16:9 / portrait mobile layout | Identical responsive UI plus OS back-key and platform integration |

## Which One Should You Pick?

- **Quick sharing, zero install, or cross-device testing**: start with the **Web Edition**.
- **Heavy multi-hundred-MiB asset packs, frequent offline conversions, or dedicated local saves**: choose the **Tauri Native App**.

> [!NOTE]
> Looking for host capability matrices (`caps:*`), dual-origin CSP headers, or automated Web/Tauri testing architecture? See the developer specification: [Web vs Tauri Host Matrix (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/platform/host-matrix).

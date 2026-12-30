# NOTICE / Attribution

## github.com/Johorion/magpie-qwenapp

- Repository: https://github.com/Johorion/magpie-qwenapp
- License: MIT (see `LICENSE.johorion`, Copyright (c) 2026 johorion).
- Adapted into this DSH plugin (pure local, client-independent design):
  - `lib/wsg.js`: WSG record derivation, WSG HMAC-SHA1 sign (`uint16BE(secureNo) || HMAC-SHA1`), `buildSignWg` (X-U-SIGN-WG AES-128-CBC encryption), and chat2 canonical `value_to_sign` construction, adapted from the repository's `src/wsg.mjs`.
  - `lib/credential.js`: Windows native account import ideas (`qianwen_user_info` envelope decode: WSG AES-CBC outer layer + Chromium OSCrypt AES-256-GCM inner layer, stable random local device id), adapted from `src/desktop-import.mjs`.
  - `lib/quota-notice.js`: quota/membership notice detection wording and patterns, adapted from `src/quota-notice.mjs`.
  - Protocol details (native `/v1/chat/completions` query layout and `X-U-*` auth headers): informed by `src/protocol.mjs` and `src/runtime.mjs`.
- No personal credentials, cookies, tickets or tokens from the upstream repository are included. Only public non-personal WSG ciphertext/key=IV constants and algorithm structure are reused.

## Other names

千问 / Qianwen are trademarks of their respective owners. This plugin is an unofficial local interoperability adapter for DeepSeek Harness.

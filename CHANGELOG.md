# Changelog

All notable changes to the LinkMe React Native SDK.

## 0.3.0 - 2026-12-28

- iOS no longer reads or clears the clipboard on launch. Offer an explicit invite action or verified account recovery. Android retains Play Install Referrer support.
- Integrate LinkMeKit 0.4.0 and LinkMe Android 0.3.0. First-open measurement requires compatible Edge support and an explicit consent state.

## 0.2.16 - 2026-11-30

- Bound HTTP fetch/body operations to a configurable 15-second default and expose `cancelPendingRequests()`. Reconfigure, dispose and identity changes cancel pending work; late responses and reentrant lifecycle changes cannot deliver stale routes.

- Preserve optional `navigationAllowed` and suppress routing callbacks/browser launches when false. Accept campaign-only inferred receipts without exposing a CID or private route.

- Preserve additive claim ID, method, confidence, attribution status, payload contract version, and claim policy version in routing payloads.

- Add per-host `pathPrefixes` to the Expo plugin for Android apps sharing a link domain; reject conflicting existing filters and preserve idempotent prebuilds.
- Upgrade the Expo config plugin tooling to 58.0.10.
- Upgrade the example to Expo SDK 58.1 and React Native 0.88.1, with React 19.3 and Jest 30.
- Regenerate native example projects and enable Metro package exports required by the current React Native runtime.
- Avoid Xcode 27 quiet-mode diagnostics and redundant scene launches in iOS consumer tests.
- Keep the Expo example's React and React DOM versions aligned so clean npm installs resolve without legacy peer handling.

## 0.2.15

- Drops in-flight link and deferred-claim responses after disposal or reconfiguration so an older app configuration cannot emit stale payloads.
- Resets cached payload and identity state when a new configuration starts, with regression coverage for cross-configuration response isolation.

## 0.2.14

- Adds Jest regression coverage, early initial-link queuing, payload validation, disposal, and consistent forced-web handling.
- Removes the release INSTALL_REFERRER receiver, updates the Expo example to SDK 57/RN 0.86, and supports `setUserId(null)`.
- Preserves `cid`/`duplicate` attribution fields and falls through from unusable referrer/pasteboard claims to fingerprint matching.
- Upgrades the test/build toolchain to Jest 30, TypeScript 6, Node type definitions 26, and rimraf 6; production builds exclude tests.

## 0.2.13

- Tightens pasteboard deferred claim parsing to LinkMe hosts/token format only (iOS).
- Clears consumed pasteboard CIDs after successful deferred claim (iOS).
- Bumps native iOS and Android dependencies to 0.2.13.

## 0.2.12

- Adds support for force-web redirect payloads (`forceRedirectWeb=true` + `webFallbackUrl`).
- Bumps native iOS and Android dependencies to 0.2.12.

## 0.2.11

- Internal reliability improvements for link resolution.
- Bumps native dependencies to 0.2.11.

## 0.2.9

- Improved handling of edge redirect scenarios.
- Bumps native dependencies to 0.2.9.

## 0.2.8

- Detox test runner added for end-to-end testing.
- General stability and bug fixes.

## 0.2.7

- Adds `isLinkMe` and `url` fields to payloads to distinguish LinkMe-managed links from basic universal links.

## 0.2.5

- Relaxes pasteboard parsing (iOS) to accept branded LinkMe domains and structured tokens.

## 0.2.4

- SDK alignment release across all platforms.

## 0.2.3

- Internal improvements to deferred claim handling.

## 0.2.1

- Adds `debug` flag to config for verbose instrumentation.
- New `debugVisitUrl` helper for testing deferred claim flows.
- Fingerprint-based deferred claim improvements.

## 0.2.0

- Deferred deep linking: pasteboard (iOS), Install Referrer (Android), fingerprint fallback.
- Expo config plugin for automatic Associated Domains (iOS) and App Links (Android) setup.
- `setReady()` to control when queued URLs are processed.
- Analytics event tracking with `track()`.
- User ID association and advertising consent toggles.

## 0.1.0

- Initial public release on npm.
- Core deep linking: `configure`, `getInitialLink`, `onLink`, `handleUrl`.

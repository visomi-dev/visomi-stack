---
title: Native applications
status: Proposed; decisions below taken by the product owner, document pending approval
date: 2026-12-30
owners: Product owner
related: [VIS-683, VIS-335]
---

# Native applications

## Context

The five native apps need platform UI and a common vault protocol. See the
[persistence v1 contract](../contracts/persistence-v1.md).

## Decisions taken by the product owner on 2026-12-30

| Platform  | UI and application language                      | Go vault integration |
| --------- | ------------------------------------------------ | -------------------- |
| `apple`   | Swift and SwiftUI for iOS and macOS              | `gomobile`           |
| `android` | Kotlin and Compose                               | `gomobile`           |
| `windows` | C# and WinUI 3                                   | C shared library     |
| `linux`   | KDE with Go logic and Qt 6 QML/Kirigami via MIQT | Direct Go import     |

Use one Swift code base for iOS and macOS. Linux requires Wayland and excludes
GTK. Where MIQT lacks a needed binding, write only that piece as a thin C layer
over Qt.

All five apps share the Go core in `libs/go/vault` for encryption, the membership
log, sync and code pairing. Screens, network transport and stored key custody
belong to each platform. The Go core has no Qt dependency. The contracts and
fixtures in `libs/shared/db` remain the source of truth.

Put apps in `apps/<apple|android|windows|linux>/<name>` with `<name>-e2e` siblings.
Organise features by domain (`auth`, `cloud`, `vault`, `push`). Native clients
depend on the published API contract (`libs/shared/api-contract`) and have no
dependency on API source.

Keep lint and type checks in pre-push. SwiftUI and WinUI are the only type checks
that run on GitHub because WSL cannot run them. Both checks are required before
merge. Run unit and E2E tests on GitHub.

The vault emits no telemetry. The first native release emits none anywhere.
Push notifications never carry private content.

## Alternatives rejected

- Fyne for all platforms was rejected because it lacks push and passkeys and
  its text inputs are not exposed to screen readers.
- The product owner rejected GTK.

## Licences

MIQT is MIT-licensed. Use Qt modules available under LGPLv3 and use Kirigami under
the LGPL. Link dynamically, ship notices and licence texts, and comply with the
LGPL's source and library replacement requirements.
[MIQT licence](https://github.com/mappu/miqt#license),
[Kirigami plugin source](https://raw.githubusercontent.com/KDE/kirigami/v6.24.0/src/kirigamiplugin.cpp),
[Qt's LGPL obligations](https://www.qt.io/development/open-source-lgpl-obligations).

Avoid modules whose open-source option requires GPLv3. The Qt 6.10 licensing
overview lists Qt CoAP, Qt Graphs, Qt GRPC, Qt HTTP Server, Qt Lottie Animation,
Qt MQTT, Qt Network Authorization, Qt Qml Compiler, Qt Quick 3D, Qt Quick 3D
Physics, Qt Quick Timeline, Qt Virtual Keyboard and Qt Wayland Compositor.
The respective module docs also identify Qt Charts and Qt Data Visualization.
[Qt 6.10 licensing](https://doc.qt.io/qt-6.10/licensing.html),
[Qt Charts](https://doc.qt.io/qt-6.10/qtcharts-index.html#licenses),
[Qt Data Visualization](https://doc.qt.io/qt-6.10/qtdatavisualization-index.html#licenses-and-attributions).
The Linux app uses the LGPLv3 option for the Wayland client integration plugin.
[Qt Wayland Client](https://doc.qt.io/qt-6.10/qtwaylandclient-index.html#licenses-and-attributions).

A project created from Stack inherits its layout and conformance rules. Any
copied Stack code retains its MIT copyright and permission notices. The project
chooses a licence for its own code and follows the licences of the dependencies
it distributes. [Stack licence](../../../libs/tooling/nx-stack/LICENSE).

## What MIQT covers and what needs our own layer

The experiment used MIQT 0.15, Qt 6.10.2, Kirigami 6.24 and Go 1.26.8 in Ubuntu
26.04 CI containers. Testing was limited to two virtual sessions.

- Plasma ran `kwin_wayland` nested on a virtual X display with `plasmashell`
  running.
- Xfce ran `xfce4-session` on `labwc` with a headless backend. Ubuntu 26.04
  lacks an `xfwl4` package, so Xfce's own Wayland compositor went untested.

In both sessions, Qt reported the `wayland` platform and the Kirigami window
rendered. The tests used AT-SPI (the Linux accessibility interface) to find the
named PIN field, submit a PIN and observe the reply and a new list row. QML and
Go used a property map for the PIN round trip and a list model to show the new
row in QML. The experiment worked without a C layer.

MIQT 0.15 covers property maps, context properties, list models, Qt resources
and the translator. It lacks bindings for Qt D-Bus, `QQuickStyle`, the Quick
Controls C++ API and `qmlRegisterType`. It also lacks a public API to declare
custom signals or expose Go slots to QML. Write the thin C layer only when a
screen needs one of these.

In Qt 6.10.2, a Quick Controls `TextField` in password mode always has an empty
accessible name, even when one is assigned. The Linux app needs its own password
field based on `TextInput` with a visible label. The experiment used that field.
Qt Quick text fields expose the AT-SPI `Text` interface and omit `EditableText`
from the advertised interfaces. UI tests must allow for this. Setting the text
directly through AT-SPI still worked.

## Consequences and risks

Sharing the core gives the five apps one implementation to test against the
same fixtures. The bridges and platform-specific UI, transport and custody still
need verification on their target platforms. The external cryptography review
(VIS-335) must also cover the Go core before any use with real data. No independent
audit was found for the Go OPAQUE library.

If the bridges fail in phase 1, each language could implement the protocol
against the same fixtures. The product owner will decide then whether to adopt
that fallback.

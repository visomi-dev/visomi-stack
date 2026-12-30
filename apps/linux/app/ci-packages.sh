#!/bin/sh
set -eu

apt-get --snapshot "${UBUNTU_SNAPSHOT:?}" install -y --no-install-recommends \
  build-essential pkg-config \
  qt6-base-dev qt6-declarative-dev qt6-declarative-dev-tools qt6-wayland \
  qml6-module-qtqml-workerscript qml6-module-qtquick qml6-module-qtquick-controls \
  qml6-module-qtquick-layouts qml6-module-qtquick-templates qml6-module-qtquick-window \
  qml6-module-org-kde-kirigami fonts-dejavu-core libgl1-mesa-dri \
  labwc dbus libglib2.0-bin at-spi2-core python3-pyatspi wayland-utils

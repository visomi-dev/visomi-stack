import QtQuick
import QtQuick.Controls as Controls
import org.kde.kirigami as Kirigami

Kirigami.ApplicationWindow {
    id: window

    width: 480
    height: 320
    visible: true
    title: "Visomi Stack"

    Controls.Label {
        anchors.centerIn: parent
        text: window.title
        Accessible.role: Accessible.StaticText
        Accessible.name: text
    }
}

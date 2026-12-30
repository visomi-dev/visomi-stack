import QtQuick
import QtQuick.Controls as Controls
import QtQuick.Layouts
import org.kde.kirigami as Kirigami

Kirigami.ApplicationWindow {
    id: window
    width: 520
    height: 380
    visible: true
    title: "VIS-683 Wayland Spike"

    pageStack.initialPage: Kirigami.Page {
        title: "PIN check"

        ColumnLayout {
            anchors.fill: parent
            spacing: Kirigami.Units.largeSpacing

            Controls.TextField {
                id: pin
                Layout.fillWidth: true
                placeholderText: "Synthetic PIN"
                Accessible.name: "Synthetic PIN"
                echoMode: TextInput.Password
                inputMethodHints: Qt.ImhDigitsOnly
                maximumLength: 4
            }

            Controls.Button {
                text: "Submit PIN"
                Accessible.name: text
                onClicked: {
                    exchange.submittedPin = pin.text
                    exchange.submittedPin = ""
                    pin.clear()
                    exchange.displayedReply = result.text
                }
            }

            Controls.Label {
                id: result
                text: exchange.reply
                Accessible.role: Accessible.StaticText
                Accessible.name: text
            }

            ListView {
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                Accessible.role: Accessible.List
                Accessible.name: "PIN submissions"
                model: submissions

                delegate: Controls.Label {
                    required property string display
                    width: ListView.view.width
                    text: display
                    Accessible.role: Accessible.ListItem
                    Accessible.name: text
                }
            }
        }
    }
}

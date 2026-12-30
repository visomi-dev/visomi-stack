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

            Controls.Label {
                id: pinLabel
                text: "Synthetic PIN"
                Accessible.name: text
            }

            // TextField sets an attached flag that suppresses the name in Qt 6.10.2.
            // TextInput retains the password role through its echo mode.
            TextInput {
                id: pin
                Layout.fillWidth: true
                Accessible.role: Accessible.EditableText
                Accessible.name: pinLabel.text
                Accessible.labelledBy: pinLabel
                echoMode: TextInput.Password
                inputMethodHints: Qt.ImhDigitsOnly
                maximumLength: 4
                activeFocusOnTab: true
                padding: Kirigami.Units.smallSpacing
                clip: true
                color: palette.text
                selectionColor: palette.highlight
                selectedTextColor: palette.highlightedText

                Rectangle {
                    anchors.fill: parent
                    z: -1
                    color: pin.palette.base
                    border.color: pin.activeFocus ? pin.palette.highlight : pin.palette.mid
                    border.width: pin.activeFocus ? 2 : 1
                }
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

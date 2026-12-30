package main

import (
	"fmt"
	"os"
	"runtime"

	"github.com/mappu/miqt/qt6"
	"github.com/mappu/miqt/qt6/qml"
)

func main() {
	runtime.LockOSThread()
	os.Exit(run())
}

func run() int {
	app := qt6.NewQGuiApplication(os.Args)
	defer app.Delete()
	qt6.QCoreApplication_SetApplicationName("VIS-683 Wayland Spike")
	fmt.Printf("{\"event\":\"qt_platform\",\"platform\":%q}\n", qt6.QGuiApplication_PlatformName())

	exchange := qml.NewQQmlPropertyMap()
	defer exchange.Delete()
	model := qt6.NewQStringListModel()
	defer model.Delete()
	root := qt6.NewQModelIndex()
	defer root.Delete()
	engine := qml.NewQQmlApplicationEngine()
	defer engine.Delete()

	setProperty := func(key, text string) {
		value := qt6.NewQVariant14(text)
		defer value.Delete()
		exchange.Insert(key, value)
	}
	setProperty("submittedPin", "")
	setProperty("reply", "Enter the synthetic PIN")
	setProperty("displayedReply", "")

	var pendingReply string
	exchange.OnValueChanged(func(key string, value *qt6.QVariant) {
		switch key {
		case "submittedPin":
			pin := value.ToString()
			if pin == "" {
				return
			}
			if pin != "2468" {
				setProperty("reply", "PIN rejected")
				return
			}

			index := model.RowCount(root)
			row := qt6.NewQVariant14(fmt.Sprintf("Accepted submission %d", index+1))
			defer row.Delete()
			if !model.InsertRows(index, 1, root) {
				setProperty("reply", "Could not add a row")
				return
			}
			item := model.Index(index, 0, root)
			defer item.Delete()
			if !model.SetData(item, row, int(qt6.EditRole)) {
				model.RemoveRows(index, 1, root)
				setProperty("reply", "Could not update the row")
				return
			}

			pendingReply = fmt.Sprintf("PIN accepted (%d)", index+1)
			setProperty("reply", pendingReply)
		case "displayedReply":
			if pendingReply != "" && value.ToString() == pendingReply {
				pendingReply = ""
				fmt.Println(`{"event":"pin_round_trip","status":"ok"}`)
			}
		}
	})

	engine.RootContext().SetContextProperty("exchange", exchange.QObject)
	engine.RootContext().SetContextProperty("submissions", model.QObject)
	engine.LoadWithFilePath("Main.qml")
	if len(engine.RootObjects()) == 0 {
		fmt.Fprintln(os.Stderr, "Could not load Main.qml")
		return 1
	}
	return qt6.QGuiApplication_Exec()
}

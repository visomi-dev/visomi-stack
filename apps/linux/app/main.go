package main

import (
	_ "embed"
	"fmt"
	"os"
	"runtime"

	"github.com/mappu/miqt/qt6"
	"github.com/mappu/miqt/qt6/qml"
	"github.com/visomi-dev/visomi-stack/apps/linux/app/internal/wayland"
)

//go:embed Main.qml
var mainQML []byte

func main() {
	runtime.LockOSThread()
	os.Exit(run())
}

func run() int {
	app := qt6.NewQGuiApplication(os.Args)
	defer app.Delete()

	platform := qt6.QGuiApplication_PlatformName()
	if err := wayland.ValidatePlatform(platform); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	qt6.QCoreApplication_SetApplicationName("Visomi Stack")

	engine := qml.NewQQmlApplicationEngine()
	defer engine.Delete()
	engine.LoadData(mainQML)
	if len(engine.RootObjects()) == 0 {
		fmt.Fprintln(os.Stderr, "Could not load Main.qml")
		return 1
	}
	fmt.Printf("Qt platform: %s\n", platform)
	return qt6.QGuiApplication_Exec()
}

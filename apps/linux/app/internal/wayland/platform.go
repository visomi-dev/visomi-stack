// Package wayland validates the display backend independently of Qt.
package wayland

import "fmt"

func ValidatePlatform(name string) error {
	if name != "wayland" {
		return fmt.Errorf("expected Qt platform wayland, got %q", name)
	}
	return nil
}

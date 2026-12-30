package wayland

import "testing"

func TestValidatePlatform(t *testing.T) {
	if err := ValidatePlatform("wayland"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "xcb", "offscreen", "wayland-egl"} {
		if ValidatePlatform(name) == nil {
			t.Errorf("accepted Qt platform %q", name)
		}
	}
}

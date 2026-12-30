import SwiftUI

enum Home {
  static let title = "Visomi Stack"
}

@main
struct VisomiStackApp: App {
  var body: some Scene {
    WindowGroup {
      Text(Home.title)
        .font(.largeTitle)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("home-title")
        .padding(24)
    }
  }
}

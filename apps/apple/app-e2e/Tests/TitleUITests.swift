import XCTest

final class TitleUITests: XCTestCase {
  @MainActor
  func testShowsAccessibleTitle() {
    let app = XCUIApplication()
    app.launch()

    let title = app.descendants(matching: .any).matching(identifier: "home-title").firstMatch
    XCTAssertTrue(title.waitForExistence(timeout: 10))
    XCTAssertEqual(title.label, "Visomi Stack")
  }
}

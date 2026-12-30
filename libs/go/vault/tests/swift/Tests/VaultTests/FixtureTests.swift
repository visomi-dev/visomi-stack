import Foundation
import VaultMobile
import XCTest

final class FixtureTests: XCTestCase {
    private let expected = [
        "crypto-v1.json": 2, "data-matrix-v1.json": 7, "devices-v1.json": 2, "devices-history-v1.json": 3,
        "pin-v1.json": 1, "negative-v1.json": 19, "checkpoint-v1.json": 7, "sync-v1.json": 44
    ]

    func testFixtures() throws {
        let root = try XCTUnwrap(ProcessInfo.processInfo.environment["VAULT_FIXTURES"])
        let directory = URL(fileURLWithPath: root, isDirectory: true)
        let paths = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        XCTAssertEqual(Set(paths.map(\.lastPathComponent)), Set(expected.keys))
        let files = try Dictionary(uniqueKeysWithValues: paths.map { url in
            (url.lastPathComponent, try Data(contentsOf: url).base64EncodedString())
        })
        let bundle = try JSONSerialization.data(withJSONObject: files)
        var count = 0
        for (name, cases) in expected.sorted(by: { $0.key < $1.key }) {
            let value = try XCTUnwrap(ConformancebridgeCheckFixture(name, bundle))
            XCTAssertEqual(value.failure, "", name)
            XCTAssertEqual(value.count, String(cases), name)
            count += 1
        }
        XCTAssertEqual(count, 8)
    }

    func testProductionBindingReportsErrors() throws {
        let session = try XCTUnwrap(VaultbridgeNewSession())
        defer { session.close() }
        let result = try XCTUnwrap(session.invoke("deserialize", input: Data("{}".utf8)))
        XCTAssertEqual(result.code, "malformed")
        XCTAssertNil(result.data)
    }
}

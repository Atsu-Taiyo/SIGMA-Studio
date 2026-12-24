import Foundation
import zlib

/// Writes a ZIP, one file after another. The system makes one only of a whole folder (`NSFileCoordinator`, `.forUploading`): that
/// folder is then in it as well, and its names are not marked as UTF-8, which Windows needs to read Japanese ones.
struct ZipFile {
    private let file: FileHandle
    private let written: [UInt16]
    private var list = Data()
    private var count: UInt16 = 0

    init(_ url: URL, on date: Date = Date()) throws {
        try Data().write(to: url)
        file = try FileHandle(forWritingTo: url)
        let now = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        written = [now.hour! << 11 | now.minute! << 5 | now.second! / 2, (now.year! - 1980) << 9 | now.month! << 5 | now.day!].map(UInt16.init)
    }

    /// `stored`: it is not made smaller, as it would not become so.
    mutating func add(_ name: String, _ data: Data, stored: Bool = false) throws {
        let packed = stored || data.isEmpty ? data : try (data as NSData).compressed(using: .zlib) as Data
        guard let start = try UInt32(exactly: file.offset()), let small = UInt32(exactly: packed.count), let whole = UInt32(exactly: data.count)
        else { throw CocoaError(.fileWriteOutOfSpace) }
        let check = data.withUnsafeBytes { crc32(0, $0.bindMemory(to: UInt8.self).baseAddress, whole) }
        // Told with the file, and again in the list at the end: version 2.0, a name in UTF-8, how it is packed, when, and the sizes.
        let path = Data(name.utf8), method: UInt16 = stored || data.isEmpty ? 0 : 8
        let about = bytes([20, 0x0800, method] + written) + bytes([UInt32(check), small, whole]) + bytes([UInt16(path.count), 0])
        try file.write(contentsOf: bytes([0x0403_4B50] as [UInt32]) + about + path)
        try file.write(contentsOf: packed)
        list += bytes([0x0201_4B50] as [UInt32]) + bytes([20] as [UInt16]) + about + bytes([0, 0, 0] as [UInt16]) + bytes([0, start]) + path
        count += 1
    }

    mutating func close() throws {
        guard let start = try UInt32(exactly: file.offset()) else { throw CocoaError(.fileWriteOutOfSpace) }
        try file.write(contentsOf: list + bytes([0x0605_4B50] as [UInt32]) + bytes([0, 0, count, count]) + bytes([UInt32(list.count), start]) + bytes([0] as [UInt16]))
        try file.close()
    }

    /// Numbers as a ZIP has them, the smallest byte first.
    private func bytes<Number: FixedWidthInteger>(_ numbers: [Number]) -> Data {
        numbers.reduce(into: Data()) { data, number in withUnsafeBytes(of: number.littleEndian) { data.append(contentsOf: $0) } }
    }
}

import Foundation
import zlib

/// RFC 1952 gzip compression and decompression backed by system `zlib`.
nonisolated enum Gzip {
    enum Failure: Error, Equatable {
        case deflate(Int32)
        case inflate(Int32)
    }

    private static let chunkSize = 16_384

    static func compress(_ input: Data) throws(Failure) -> Data {
        var stream = z_stream()
        let initStatus = deflateInit2_(
            &stream,
            Z_DEFAULT_COMPRESSION,
            Z_DEFLATED,
            MAX_WBITS + 16,
            8,
            Z_DEFAULT_STRATEGY,
            ZLIB_VERSION,
            Int32(MemoryLayout<z_stream>.size)
        )
        guard initStatus == Z_OK else { throw .deflate(initStatus) }
        defer { deflateEnd(&stream) }

        var output = Data()
        var buffer = [UInt8](repeating: 0, count: chunkSize)
        let status: Int32 = input.withUnsafeBytes { rawInput in
            stream.next_in = rawInput.bindMemory(to: Bytef.self).baseAddress.map { UnsafeMutablePointer(mutating: $0) }
            stream.avail_in = uInt(input.count)
            var result: Int32 = Z_OK
            repeat {
                let written: Int = buffer.withUnsafeMutableBufferPointer { buf in
                    stream.next_out = buf.baseAddress
                    stream.avail_out = uInt(buf.count)
                    result = deflate(&stream, Z_FINISH)
                    return buf.count - Int(stream.avail_out)
                }
                if written > 0 { output.append(buffer, count: written) }
            } while result == Z_OK
            return result
        }
        guard status == Z_STREAM_END else { throw .deflate(status) }
        return output
    }

    static func decompress(_ input: Data) throws(Failure) -> Data {
        var stream = z_stream()
        let initStatus = inflateInit2_(
            &stream,
            MAX_WBITS + 16,
            ZLIB_VERSION,
            Int32(MemoryLayout<z_stream>.size)
        )
        guard initStatus == Z_OK else { throw .inflate(initStatus) }
        defer { inflateEnd(&stream) }

        var output = Data()
        var buffer = [UInt8](repeating: 0, count: chunkSize)
        let status: Int32 = input.withUnsafeBytes { rawInput in
            stream.next_in = rawInput.bindMemory(to: Bytef.self).baseAddress.map { UnsafeMutablePointer(mutating: $0) }
            stream.avail_in = uInt(input.count)
            var result: Int32 = Z_OK
            repeat {
                let written: Int = buffer.withUnsafeMutableBufferPointer { buf in
                    stream.next_out = buf.baseAddress
                    stream.avail_out = uInt(buf.count)
                    result = inflate(&stream, Z_NO_FLUSH)
                    return buf.count - Int(stream.avail_out)
                }
                if written > 0 { output.append(buffer, count: written) }
            } while result == Z_OK
            return result
        }
        guard status == Z_STREAM_END else { throw .inflate(status) }
        return output
    }
}

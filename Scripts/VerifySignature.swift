// Verify a detached Sparkle Ed25519 signature using only the trusted public key.
import CryptoKit
import Foundation

guard CommandLine.arguments.count == 4 else {
    fputs("usage: swift Scripts/VerifySignature.swift PUBLIC_KEY FILE SIGNATURE_FILE\n", stderr)
    exit(2)
}

func decoded(_ path: String) throws -> Data {
    let value = try String(contentsOfFile: path, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    guard let data = Data(base64Encoded: value) else { throw CocoaError(.fileReadCorruptFile) }
    return data
}

do {
    let key = try Curve25519.Signing.PublicKey(rawRepresentation: decoded(CommandLine.arguments[1]))
    let file = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]), options: .mappedIfSafe)
    guard try key.isValidSignature(decoded(CommandLine.arguments[3]), for: file) else {
        throw CocoaError(.fileReadCorruptFile)
    }
} catch {
    fputs("签名验证失败。请核对文件与 SunPig 更新公钥。\n", stderr)
    exit(1)
}

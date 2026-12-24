import Foundation
import Darwin
import Dispatch

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.isEmpty || (arguments.count == 2 && arguments[0] == "--bind") else {
    fputs("Usage: swift apple/Probe/MacProbe.swift [--bind private-ipv4]\n", stderr)
    exit(1)
}
let address = arguments.isEmpty ? "127.0.0.1" : arguments[1]
var ip = in_addr()
let parts = address.split(separator: ".").compactMap { UInt8($0) }
guard inet_pton(AF_INET, address, &ip) == 1, parts.count == 4,
      address == "127.0.0.1" || parts[0] == 10 ||
      (parts[0] == 172 && (16...31).contains(parts[1])) ||
      (parts[0] == 192 && parts[1] == 168) else {
    fputs("Choose loopback or a private IPv4 address.\n", stderr)
    exit(1)
}
let fd = socket(AF_INET, SOCK_STREAM, 0)
guard fd >= 0 else { exit(1) }
var endpoint = sockaddr_in()
endpoint.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
endpoint.sin_family = sa_family_t(AF_INET)
endpoint.sin_addr = ip
let result = withUnsafePointer(to: &endpoint) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
}
guard result == 0, listen(fd, 4) == 0 else { perror("listener"); exit(1) }
var length = socklen_t(MemoryLayout<sockaddr_in>.size)
_ = withUnsafeMutablePointer(to: &endpoint) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
}
let port = UInt16(bigEndian: endpoint.sin_port)
// The Bonjour local hostname can differ from the system hostname.
let localName = Process()
localName.executableURL = URL(fileURLWithPath: "/usr/sbin/scutil")
localName.arguments = ["--get", "LocalHostName"]
let localNameOutput = Pipe()
localName.standardOutput = localNameOutput
localName.standardError = FileHandle.nullDevice
var bonjourHost: String?
do {
    try localName.run()
    let data = localNameOutput.fileHandleForReading.readDataToEndOfFile()
    localName.waitUntilExit()
    let name = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if localName.terminationStatus == 0 && !name.isEmpty {
        bonjourHost = "\(name).local"
    }
} catch {
    // IP access remains available when the Bonjour hostname is unavailable.
}

let advertisement = Process()
if address != "127.0.0.1" {
    advertisement.executableURL = URL(fileURLWithPath: "/usr/bin/dns-sd")
    advertisement.arguments = ["-R", "Pacefold connectivity probe", "_pacefold-probe._tcp", "local.", String(port)]
    advertisement.standardOutput = FileHandle.nullDevice
    advertisement.standardError = FileHandle.nullDevice
    do {
        try advertisement.run()
    } catch {
        fputs("Could not start Bonjour advertisement.\n", stderr)
        close(fd)
        exit(1)
    }
}
// Stop the child advertisement even when this process receives SIGTERM.
signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)
let signalSources = [SIGINT, SIGTERM].map { number in
    let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
    source.setEventHandler {
        if advertisement.isRunning {
            advertisement.terminate()
            advertisement.waitUntilExit()
        }
        close(fd)
        exit(0)
    }
    source.resume()
    return source
}
print("Probe listening at http://\(address):\(port)/. Press Control-C to stop.")
fflush(stdout)
while true {
    let client = accept(fd, nil, nil)
    guard client >= 0 else { continue }
    var timeout = timeval(tv_sec: 3, tv_usec: 0)
    _ = setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    var buffer = [UInt8](repeating: 0, count: 4096)
    let count = recv(client, &buffer, buffer.count, 0)
    let request = count > 0 ? String(decoding: buffer.prefix(count), as: UTF8.self) : ""
    let lines = request.components(separatedBy: "\r\n")
    let host = lines.filter { $0.lowercased().hasPrefix("host:") }
    let validHosts = ([address, "localhost", ProcessInfo.processInfo.hostName.lowercased()] +
                      (bonjourHost.map { [$0] } ?? [])).map { "\($0):\(port)" }
    let hostname = host.count == 1 ? host[0].dropFirst(5).trimmingCharacters(in: .whitespaces).lowercased() : ""
    let valid = lines.first == "GET / HTTP/1.1" && request.contains("\r\n\r\n") && validHosts.contains(hostname)
    let body = valid ? "Pacefold connectivity check: fictional data only.\n" : "Request refused.\n"
    let response = "HTTP/1.1 \(valid ? "200 OK" : "400 Bad Request")\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    _ = response.withCString { send(client, $0, response.utf8.count, 0) }
    close(client)
}

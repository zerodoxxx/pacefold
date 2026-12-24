import AppKit
import CoreImage
import Foundation

let input = FileHandle.standardInput.readDataToEndOfFile()
guard input.count <= 4096, let filter = CIFilter(name: "CIQRCodeGenerator") else { exit(1) }
filter.setValue(input, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
guard let code = filter.outputImage else { exit(1) }
let bounds = code.extent.insetBy(dx: -4, dy: -4)
let background = CIImage(color: CIColor(red: 1, green: 1, blue: 1)).cropped(to: bounds)
let image = code.composited(over: background).cropped(to: bounds)
    .transformed(by: CGAffineTransform(scaleX: 8, y: 8))
guard let cg = CIContext().createCGImage(image, from: image.extent) else { exit(1) }
let bitmap = NSBitmapImageRep(cgImage: cg)
guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
FileHandle.standardOutput.write(png)

import AppKit

// Use the shared SIGMA artwork. iPadOS supplies the icon mask, so fill the square tile.
let source = try String(contentsOfFile: CommandLine.arguments[1], encoding:.utf8)
let svg = source.replacingOccurrences(of: "viewBox=\"0 0 1024 1024\"", with: "viewBox=\"100 100 824 824\"")
    .replacingOccurrences(of: "rx=\"185.4\" ry=\"185.4\"", with: "")
    .replacingOccurrences(of: "stroke-opacity=\"0.09\"", with: "stroke-opacity=\"0\"")
let logo = NSImage(data:Data(svg.utf8))!
let space = CGColorSpace(name: CGColorSpace.sRGB)!
let context = CGContext(data:nil, width:1024, height:1024, bitsPerComponent:8, bytesPerRow:0,
                        space:space, bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(cgContext:context, flipped:false)
logo.draw(in:NSRect(x:0, y:0, width:1024, height:1024))
NSGraphicsContext.restoreGraphicsState()
let bitmap = NSBitmapImageRep(cgImage: context.makeImage()!)
try bitmap.representation(using:.png, properties:[:])!.write(to:URL(fileURLWithPath:CommandLine.arguments[2]))

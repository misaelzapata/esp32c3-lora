// Render the same radio bars as the shared client with a full-bleed square background.
import CoreGraphics
import Foundation
import ImageIO

let ctx = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
ctx.scaleBy(x: 1024.0 / 96.0, y: 1024.0 / 96.0)
ctx.setFillColor(red: 8.0/255, green: 87.0/255, blue: 68.0/255, alpha: 1)
ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 96))
ctx.setStrokeColor(red: 218.0/255, green: 254.0/255, blue: 151.0/255, alpha: 1)
ctx.setLineWidth(8)
ctx.setLineCap(.round)
for (x, y) in [(20, 46), (34, 34), (48, 21), (62, 34), (76, 46)] {
    ctx.move(to: CGPoint(x: x, y: y))
    ctx.addLine(to: CGPoint(x: x, y: 96 - y))
    ctx.strokePath()
}
let url = URL(fileURLWithPath: "App/Assets.xcassets/AppIcon.appiconset/LoRaPhone.png")
let sink = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(sink, ctx.makeImage()!, nil)
precondition(CGImageDestinationFinalize(sink))

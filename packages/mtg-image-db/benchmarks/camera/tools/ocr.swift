import Foundation
import Vision
import AppKit
// usage: ocr <dir> -> prints "<file>\t<text of top strip>" per jpg
let dir = CommandLine.arguments[1]
let files = try FileManager.default.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".jpg") }.sorted()
for f in files {
  guard let img = NSImage(contentsOfFile: dir + "/" + f), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
  let h = cg.height, w = cg.width
  guard let top = cg.cropping(to: CGRect(x: 0, y: 0, width: Int(Double(w) * 0.82), height: Int(Double(h) * 0.12))) else { continue }
  let req = VNRecognizeTextRequest(); req.recognitionLevel = .accurate; req.usesLanguageCorrection = false
  try? VNImageRequestHandler(cgImage: top).perform([req])
  let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  print("\(f)\t\(lines.joined(separator: " | "))")
}

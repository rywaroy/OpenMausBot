import Foundation
import NaturalLanguage

struct Input: Decodable {
    let query: String
    let texts: [String]
}

guard let model = NLEmbedding.sentenceEmbedding(for: .simplifiedChinese) else {
    fatalError("请先安装 macOS 简体中文句向量模型")
}
let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
let scores = input.texts.map { 1 - model.distance(between: input.query, and: $0) }
print(String(decoding: try JSONEncoder().encode(scores), as: UTF8.self))

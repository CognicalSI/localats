// A tiny synthetic ONNX graph with the production reader's input/output shapes.
function varint(n: number) {
  const bytes: number[] = [];
  while (n > 127) { bytes.push((n & 127) | 128); n >>>= 7; }
  return Buffer.from([...bytes, n]);
}
function number(field: number, value: number) {
  return Buffer.concat([varint(field * 8), varint(value)]);
}
function bytes(field: number, value: string | Buffer) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([varint(field * 8 + 2), varint(data.length), data]);
}
const together = (...parts: Buffer[]) => Buffer.concat(parts);

function value(name: string, type: number, shape: (number | string)[]) {
  const dims = together(...shape.map((dim) => bytes(1, typeof dim === "number" ? number(1, dim) : bytes(2, dim))));
  return together(bytes(1, name), bytes(2, bytes(1, together(number(1, type), bytes(2, dims)))));
}

function intTensor(name: string, value: number) {
  const raw = Buffer.alloc(8);
  raw.writeBigInt64LE(BigInt(value));
  return together(number(1, 1), number(2, 7), bytes(8, name), bytes(9, raw));
}

function floatTensor(name: string, values: number[]) {
  const raw = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => raw.writeFloatLE(v, i * 4));
  return together(number(1, 1), number(1, values.length), number(2, 1), bytes(8, name), bytes(9, raw));
}

function node(op: string, inputs: string[], output: string, intAttribute?: [string, number]) {
  return together(...inputs.map((input) => bytes(1, input)), bytes(2, output), bytes(4, op),
    ...(intAttribute ? [bytes(5, together(bytes(1, intAttribute[0]), number(3, intAttribute[1]), number(20, 2)))] : []));
}

export function readerOnnx(logits: [number, number, number, number], bioContextThreshold?: number): Buffer {
  const zero = intTensor("zero", 0);
  const one = intTensor("one", 1);
  const five = intTensor("five", 5);
  const scores = floatTensor("scores", logits);
  const contextWeights = bioContextThreshold === undefined ? [] : [
    intTensor("context_threshold", bioContextThreshold),
    floatTensor("begin_required", [0, 9, 0, 0, 0]),
    floatTensor("outside", [9, 0, 0, 0, 0]),
  ];
  const bio = bioContextThreshold === undefined
    ? [node("ConstantOfShape", ["bio_shape"], "req_bio_logits")]
    : [
      node("Gather", ["token_shape", "one"], "token_count"),
      node("Greater", ["token_count", "context_threshold"], "long_context"),
      node("Where", ["long_context", "begin_required", "outside"], "bio_scores"),
      node("Expand", ["bio_scores", "bio_shape"], "req_bio_logits"),
    ];
  const nodes = [
    node("Shape", ["input_ids"], "token_shape"),
    node("Shape", ["req_membership"], "membership_shape"),
    node("Gather", ["membership_shape", "zero"], "req_count"),
    node("Concat", ["token_shape", "five"], "bio_shape", ["axis", 0]),
    ...bio,
    node("Concat", ["req_count", "one"], "repeats", ["axis", 0]),
    node("Tile", ["scores", "repeats"], "support_logits"),
    node("Identity", ["req_membership"], "evidence_logits"),
  ];
  const input = [value("input_ids", 7, [1, "n"]), value("attention_mask", 7, [1, "n"]),
    value("resume_mask", 1, [1, "n"]), value("req_membership", 1, ["r", "n"])];
  const output = [value("req_bio_logits", 1, [1, "n", 5]), value("support_logits", 1, ["r", 4]),
    value("evidence_logits", 1, ["r", "n"])];
  const graph = together(...nodes.map((n) => bytes(1, n)), bytes(2, "localats-t1-reader"),
    ...[zero, one, five, scores, ...contextWeights].map((init) => bytes(5, init)),
    ...input.map((v) => bytes(11, v)), ...output.map((v) => bytes(12, v)));
  return together(number(1, 8), bytes(7, graph), bytes(8, number(2, 13)));
}

// Printable ASCII without JavaScript string escapes. Each five characters
// carry four bytes of the upstream WASM's Brotli stream.
const wasmAlphabet =
  "!#$%&()*+,-./0123456789:;=?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz|";

export function packWasm(contents: Uint8Array): string {
  const padding = (4 - contents.length % 4) % 4;
  const bytes = Buffer.concat([contents, Buffer.alloc(padding)]);
  const digits = Buffer.alloc(bytes.length / 4 * 5 + 1);
  digits[0] = 48 + padding;
  for (let input = 0, output = 1; input < bytes.length; input += 4, output += 5) {
    let word = bytes.readUInt32BE(input);
    for (let digit = 4; digit >= 0; digit--) {
      digits[output + digit] = wasmAlphabet.charCodeAt(word % 85);
      word = Math.floor(word / 85);
    }
  }
  return digits.toString("ascii");
}

export function unpackWasm(payload: string): Uint8Array {
  const padding = Number(payload[0]);
  const bytes = Buffer.allocUnsafe((payload.length - 1) / 5 * 4);
  for (let input = 1, output = 0; input < payload.length; input += 5, output += 4) {
    let word = 0;
    for (let digit = 0; digit < 5; digit++) word = word * 85 + wasmAlphabet.indexOf(payload[input + digit]);
    bytes.writeUInt32BE(word, output);
  }
  return bytes.subarray(0, bytes.length - padding);
}

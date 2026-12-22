import { decode as decodePng } from "fast-png";
import encodeJpeg from "jpeg-js/lib/encoder.js";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 4_000_000;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isJpeg(bytes) {
 return bytes?.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

function instagramJpeg(bytes) {
 if (!bytes?.length || bytes.length > MAX_BYTES) throw Error("unsupported Instagram input size");
 if (isJpeg(bytes)) return bytes;
 if (bytes.length < 33 || !PNG.every((value, i) => bytes[i] === value)) throw Error("unsupported Instagram photo format");
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
 const width = view.getUint32(16), height = view.getUint32(20);
 if (!width || !height || width * height > MAX_PIXELS) throw Error("unsupported Instagram PNG dimensions");
 const png = decodePng(bytes);
 if (png.width !== width || png.height !== height || png.depth !== 8 || png.palette || png.transparency || ![1, 2, 3, 4].includes(png.channels)) {
  throw Error("unsupported Instagram PNG color format");
 }
 const rgba = new Uint8Array(width * height * 4);
 const gray = png.channels <= 2, alpha = png.channels === 2 || png.channels === 4;
 for (let i = 0, j = 0; j < rgba.length; i += png.channels, j += 4) {
  const a = alpha ? png.data[i + png.channels - 1] : 255;
  for (let k = 0; k < 3; k++) rgba[j + k] = Math.round((png.data[i + (gray ? 0 : k)] * a + 255 * (255 - a)) / 255);
  rgba[j + 3] = 255;
 }
 const { data } = encodeJpeg({ data: rgba, width, height }, 86);
 if (!isJpeg(data) || data.length > MAX_BYTES) throw Error("Instagram JPEG encoding failed");
 return data;
}

export { instagramJpeg, isJpeg };

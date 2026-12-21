import { describe, expect, it } from "vitest";
import { imageSize } from "@/lib/files";

const png = (w: number, h: number) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
};

describe("imageSize", () => {
  it("reads a PNG's IHDR", () => {
    expect(imageSize(png(400, 120))).toEqual({ width: 400, height: 120 });
  });
  it("walks a JPEG's segments to the frame header", () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, 2 bytes of data
      0xff, 0xc4, 0x00, 0x03, 0x00, // DHT (a table, not a frame)
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x96, 0x01, 0x2c, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, // SOF0 150 x 300
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 300, height: 150 });
  });
  it("is null for a header it can't read", () => {
    expect(imageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(imageSize(png(0, 10))).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

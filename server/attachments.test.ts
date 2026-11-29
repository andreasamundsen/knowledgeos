import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AttachmentError,
  attachmentFilePath,
  createAttachment,
  detectImageType,
} from "./attachments";

const roots: string[] = [];

async function scratchRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-attachments-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const GIF = Buffer.from("GIF89a\u0001\u0000\u0001\u0000", "binary");
const WEBP = Buffer.from("RIFF\u001a\u0000\u0000\u0000WEBPVP8 ", "binary");

describe("attachments", () => {
  it("detects supported image formats from their bytes", () => {
    expect(detectImageType(PNG)?.mime).toBe("image/png");
    expect(detectImageType(JPEG)?.mime).toBe("image/jpeg");
    expect(detectImageType(GIF)?.mime).toBe("image/gif");
    expect(detectImageType(WEBP)?.mime).toBe("image/webp");
    expect(detectImageType(Buffer.from("<svg></svg>"))).toBeNull();
  });

  it("stores a generated attachment under the bundle", async () => {
    const root = await scratchRoot();
    const stored = await createAttachment(root, PNG);

    expect(stored.path).toMatch(/^attachments\/[a-f0-9]{32}\.png$/);
    expect(stored.mime).toBe("image/png");
    expect(stored.bytes).toBe(PNG.length);
    await expect(fs.readFile(path.join(root, stored.path))).resolves.toEqual(PNG);
  });

  it("rejects empty, oversized, and non-image uploads", async () => {
    const root = await scratchRoot();
    await expect(createAttachment(root, Buffer.alloc(0))).rejects.toMatchObject({
      status: 400,
    });
    await expect(createAttachment(root, PNG, 4)).rejects.toMatchObject({
      status: 413,
    });
    await expect(
      createAttachment(root, Buffer.from("<!doctype html>")),
    ).rejects.toBeInstanceOf(AttachmentError);
  });

  it("resolves only supported files inside the attachments directory", async () => {
    const root = await scratchRoot();
    expect(attachmentFilePath(root, "abc.png")).toBe(
      path.join(path.resolve(root), "attachments", "abc.png"),
    );
    expect(attachmentFilePath(root, "../abc.png")).toBeNull();
    expect(attachmentFilePath(root, "..\\abc.png")).toBeNull();
    expect(attachmentFilePath(root, "abc.svg")).toBeNull();
    expect(attachmentFilePath(root, "abc.png.exe")).toBeNull();
  });
});

import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export const ATTACHMENTS_DIR = "attachments";
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

export type AttachmentMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export interface StoredAttachment {
  path: string;
  fileName: string;
  mime: AttachmentMime;
  bytes: number;
}

export class AttachmentError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "AttachmentError";
    this.status = status;
  }
}

const MIME_BY_EXTENSION: Record<string, AttachmentMime> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const FILE_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

function startsWith(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  return bytes.every((byte, index) => buffer[index] === byte);
}

/**
 * Identify the image format from its file signature. The upload's declared
 * Content-Type and file name are only hints; the stored extension comes from
 * the bytes so a renamed HTML or SVG file can never become a renderable asset.
 */
export function detectImageType(buffer: Buffer): { mime: AttachmentMime; extension: string } | null {
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: "image/png", extension: ".png" };
  }
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return { mime: "image/jpeg", extension: ".jpg" };
  }
  if (
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString("ascii") === "GIF87a" ||
      buffer.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return { mime: "image/gif", extension: ".gif" };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mime: "image/webp", extension: ".webp" };
  }
  return null;
}

export async function createAttachment(
  bundleRoot: string,
  buffer: Buffer,
  maxBytes = MAX_ATTACHMENT_BYTES,
): Promise<StoredAttachment> {
  if (buffer.length === 0) {
    throw new AttachmentError("The image file is empty.");
  }
  if (buffer.length > maxBytes) {
    throw new AttachmentError(
      `Images are limited to ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
      413,
    );
  }

  const type = detectImageType(buffer);
  if (!type) {
    throw new AttachmentError("Only PNG, JPEG, GIF, and WebP images are supported.");
  }

  const fileName = `${crypto.randomBytes(16).toString("hex")}${type.extension}`;
  const directory = path.join(bundleRoot, ATTACHMENTS_DIR);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, fileName), buffer, { flag: "wx" });

  return {
    path: `${ATTACHMENTS_DIR}/${fileName}`,
    fileName,
    mime: type.mime,
    bytes: buffer.length,
  };
}

export function attachmentMime(fileName: string): AttachmentMime | null {
  return MIME_BY_EXTENSION[path.extname(fileName).toLowerCase()] ?? null;
}

/**
 * Resolve a served attachment without ever allowing the name to escape the
 * attachments directory. Generated names are hex, but the check also covers
 * manually placed files and encoded separators.
 */
export function attachmentFilePath(bundleRoot: string, fileName: string): string | null {
  if (!fileName || !FILE_NAME_PATTERN.test(fileName) || fileName.includes("..")) {
    return null;
  }
  const extension = path.extname(fileName).toLowerCase();
  if (!MIME_BY_EXTENSION[extension]) return null;

  const directory = path.resolve(bundleRoot, ATTACHMENTS_DIR);
  const candidate = path.resolve(directory, fileName);
  if (candidate === directory || !candidate.startsWith(`${directory}${path.sep}`)) {
    return null;
  }
  return candidate;
}

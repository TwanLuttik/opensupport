import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareUpload, signMessageMedia, signUploadPath, UploadStore, uploadGrantValid, UPLOAD_CHUNK_BYTES, UPLOAD_MAX_BYTES, UPLOAD_TTL_MS } from "./uploads.js";

test("a file is stored in 5 MB chunks and assembled on disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osb-upload-"));
  const uploads = new UploadStore(dir);
  const size = UPLOAD_CHUNK_BYTES + 32;
  const file = prepareUpload("report.pdf", "application/pdf", size);
  assert.equal(file.chunkCount, 2);
  const started = uploads.begin("cnv_1", file);
  assert.equal(started.chunkSize, UPLOAD_CHUNK_BYTES);

  const first = Buffer.alloc(UPLOAD_CHUNK_BYTES, 1);
  const second = Buffer.alloc(32, 2);
  const one = await uploads.writeChunk(started.id, "cnv_1", 0, first);
  assert.deepEqual(one, { received: 1, total: 2 });
  let incomplete = false;
  try {
    uploads.finish(started.id, "cnv_1");
  } catch (error) {
    incomplete = error instanceof Error && /incomplete/.test(error.message);
  }
  assert.equal(incomplete, true);
  await uploads.writeChunk(started.id, "cnv_1", 1, second);

  const attachment = uploads.finish(started.id, "cnv_1");
  assert.equal(attachment.name, "report.pdf");
  assert.equal(attachment.mimeType, "application/pdf");
  assert.equal(attachment.size, size);
  assert.equal(attachment.url, `/uploads/${attachment.id}.pdf`);
  const stored = readFileSync(join(dir, `${attachment.id}.pdf`));
  assert.equal(stored.length, size);
  assert.equal(stored[0], 1);
  assert.equal(stored[stored.length - 1], 2);
  uploads.close();
});

test("files over 50 MB and unknown types are refused before any bytes are stored", () => {
  assert.throws(() => prepareUpload("big.zip", "application/zip", UPLOAD_MAX_BYTES + 1), /50 MB/);
  assert.throws(() => prepareUpload("script.exe", "application/octet-stream", 10), /Unsupported file type/);
  assert.throws(() => prepareUpload("notes.txt", "image/png", 10), /does not match/);
});

test("a signed upload URL expires and does not open a different file", () => {
  const now = 1_700_000_000_000;
  const url = signUploadPath("/uploads/abc.png", "secret", now, 60_000);
  const params = new URL(url, "http://desk.local").searchParams;
  assert.equal(uploadGrantValid("/uploads/abc.png", params.get("exp"), params.get("sig"), "secret", now), true);
  assert.equal(uploadGrantValid("/uploads/other.png", params.get("exp"), params.get("sig"), "secret", now), false);
  assert.equal(uploadGrantValid("/uploads/abc.png", params.get("exp"), `${params.get("sig")}x`, "secret", now), false);
  const expired = signUploadPath("/uploads/abc.png", "secret", now, 0);
  const old = new URL(expired, "http://desk.local").searchParams;
  assert.equal(uploadGrantValid("/uploads/abc.png", old.get("exp"), old.get("sig"), "secret", now), false);

  const message = signMessageMedia(
    { attachments: [{ id: "abc", name: "a.png", mimeType: "image/png", size: 4, url: "/uploads/abc.png" }] },
    "secret",
    now,
  );
  assert.match(message.attachments[0]!.url, /^\/uploads\/abc\.png\?exp=\d+&sig=/);
});

test("sweep removes a finished upload that was never attached", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osb-upload-"));
  const expired: string[] = [];
  const uploads = new UploadStore(dir, (ids) => expired.push(...ids));
  const started = uploads.begin("cnv_1", prepareUpload("note.txt", "text/plain", 4));
  await uploads.writeChunk(started.id, "cnv_1", 0, Buffer.from("abcd"));
  const attachment = uploads.finish(started.id, "cnv_1");
  const stored = join(dir, `${attachment.id}.txt`);
  assert.equal(existsSync(stored), true);

  uploads.sweep(Date.now());
  assert.equal(existsSync(stored), true, "a fresh upload stays until the TTL");

  uploads.sweep(Date.now() + UPLOAD_TTL_MS + 1);
  assert.equal(existsSync(stored), false);
  assert.deepEqual(expired, [attachment.id]);
  uploads.close();
});

test("a finished upload that was attached is not deleted by the sweep", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osb-upload-"));
  const expired: string[] = [];
  const uploads = new UploadStore(dir, (ids) => expired.push(...ids));
  const started = uploads.begin("cnv_1", prepareUpload("kept.txt", "text/plain", 4));
  await uploads.writeChunk(started.id, "cnv_1", 0, Buffer.from("keep"));
  const attachment = uploads.finish(started.id, "cnv_1");
  const stored = join(dir, `${attachment.id}.txt`);
  uploads.keep(attachment.id);
  uploads.sweep(Date.now() + UPLOAD_TTL_MS + 1);
  assert.equal(existsSync(stored), true);
  assert.equal(readFileSync(stored).toString(), "keep");
  assert.deepEqual(expired, []);
  uploads.close();
});

test("sweep still removes an incomplete upload after the TTL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osb-upload-"));
  const uploads = new UploadStore(dir);
  const started = uploads.begin("cnv_1", prepareUpload("partial.txt", "text/plain", 4));
  await uploads.writeChunk(started.id, "cnv_1", 0, Buffer.from("abcd"));
  const incoming = join(dir, "incoming", started.id);
  assert.equal(existsSync(incoming), true);
  uploads.sweep(Date.now());
  assert.equal(existsSync(incoming), true);
  uploads.sweep(Date.now() + UPLOAD_TTL_MS + 1);
  assert.equal(existsSync(incoming), false);
  uploads.close();
});

test("a chunk for another conversation is not accepted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osb-upload-"));
  const uploads = new UploadStore(dir);
  const started = uploads.begin("cnv_1", prepareUpload("a.txt", "text/plain", 4));
  await assert.rejects(() => uploads.writeChunk(started.id, "cnv_2", 0, Buffer.from("abcd")), /not found/);
  uploads.close();
});

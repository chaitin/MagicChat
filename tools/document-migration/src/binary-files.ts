import { createHash } from "node:crypto";
import { createReadStream, constants } from "node:fs";
import { copyFile, mkdir, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";

export type BinaryFile = { path: string; size: number; sha256: string };
export type UploadFile = BinaryFile & { absolute: string };
export const MAX_BINARY_BYTES = 500 * 1024 * 1024;

export async function checkedFile(
  root: string,
  file: BinaryFile,
): Promise<UploadFile> {
  if (
    !file ||
    typeof file.path !== "string" ||
    isAbsolute(file.path) ||
    file.path.includes("\\") ||
    file.path.split("/").includes("..") ||
    !Number.isSafeInteger(file.size) ||
    file.size < 0 ||
    file.size > MAX_BINARY_BYTES ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  )
    throw new Error("Invalid binary file reference");
  const base = await realpath(root),
    absolute = await realpath(resolve(base, file.path));
  if (!absolute.startsWith(base + sep))
    throw new Error("Binary file outside package");
  const info = await stat(absolute);
  if (!info.isFile() || info.size !== file.size)
    throw new Error("Binary file size mismatch");
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(absolute)) {
    size += chunk.length;
    if (size > file.size) throw new Error("Binary file changed");
    hash.update(chunk);
  }
  if (size !== file.size || hash.digest("hex") !== file.sha256)
    throw new Error("Binary file checksum mismatch");
  return { ...file, absolute };
}

export async function copyBinary(
  root: string,
  output: string,
  file: BinaryFile,
): Promise<void> {
  if (
    !/^blobs\/[a-f0-9]{64}$/.test(file.path) ||
    file.path !== "blobs/" + file.sha256
  )
    throw new Error("Invalid blob path");
  const source = await checkedFile(root, file);
  const target = resolve(output, file.path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  try {
    await copyFile(source.absolute, target, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const copied = await checkedFile(output, file);
  const handle = await open(copied.absolute, "r");
  try {
    await handle.chmod(0o600);
    await handle.sync();
  } finally {
    await handle.close();
  }
  const directory = await open(dirname(target), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

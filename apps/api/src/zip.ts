import yauzl from 'yauzl';
import { classify, MAX_FILE_BYTES, type ProjectFiles } from '@coach/checker';

/** A problem with the upload that the person can fix. The message is safe to show. */
export class UploadRejected extends Error {}

export interface ZipLimits {
  maxEntries: number;
  maxUncompressedBytes: number;
  /** Only applied to entries larger than 1 MB, where a huge ratio means a ZIP bomb. */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 2000,
  maxUncompressedBytes: 100 * 1024 * 1024,
  maxRatio: 100,
};

export interface ZipBundle {
  files: ProjectFiles;
  embeddedBlueprintRaw?: string;
  embeddedOpenApiRaw?: string;
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MAX_EMBEDDED_SPEC_BYTES = 512 * 1024;
const BLUEPRINT_ENTRY_RE = /(^|\/)blueprint\.json$/;
const DOCS_OPENAPI_ENTRY_RE = /(^|\/)docs\/openapi\.json$/;
const ROOT_OPENAPI_ENTRY_RE = /^openapi\.json$/;
const SINGLE_FOLDER_OPENAPI_RE = /^[^/]+\/openapi\.json$/;

const isSymlink = (entry: yauzl.Entry) => ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

function normalizeEntryPath(fileName: string): string {
  return fileName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** Reuses @coach/checker's ignored-directory rules without duplicating directory lists. */
function isIgnoredDirPath(cleanPath: string): boolean {
  const slash = cleanPath.lastIndexOf('/');
  if (slash === -1) return false;
  return classify(`${cleanPath.slice(0, slash)}/package.json`) === 'skip';
}

function isBetterSpecPath(candidate: string, current: string | null): boolean {
  if (!current) return true;
  const cDepth = candidate.split('/').length;
  const curDepth = current.split('/').length;
  if (cDepth !== curDepth) return cDepth < curDepth;
  if (candidate.length !== current.length) return candidate.length < current.length;
  return candidate < current;
}

/**
 * Reads a ZIP into memory without ever writing it to disk or running anything in it.
 * Rejects path traversal, symbolic links, encrypted files, too many files and ZIP bombs.
 * Files it will not analyse (node_modules, images, secrets) are never inflated;
 * secret files are listed with empty content so the report can warn about them.
 * Embedded `blueprint.json` and `docs/openapi.json` (or root `openapi.json`) up to 512 KB
 * are extracted separately from `files`.
 */
export function readZipBundle(buffer: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ZipBundle> {
  if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
    return Promise.reject(new UploadRejected('That file is not a ZIP. Compress your project folder as a .zip and upload that.'));
  }

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: false }, (openError, zip) => {
      if (openError || !zip) {
        const unsafe = /relative path|absolute path/i.test(openError?.message ?? '');
        return reject(new UploadRejected(unsafe ? 'The ZIP contains paths that point outside the project folder, so it was rejected.' : 'The ZIP could not be opened. It may be damaged. Try zipping the folder again.'));
      }

      const files: ProjectFiles = {};
      const firstSegments = new Set<string>();
      let bestBlueprint: { path: string; raw: string } | null = null;
      let bestAlwaysOpenApi: { path: string; raw: string } | null = null;
      let singleFolderOpenApi: { path: string; raw: string } | null = null;
      let total = 0;
      let seen = 0;
      let settled = false;

      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(new UploadRejected(message));
      };

      const readEntryUtf8 = (entry: yauzl.Entry, maxBytes: number, onDone: (text: string) => void) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail('A file in the ZIP could not be read. Try zipping the folder again.');
          const chunks: Buffer[] = [];
          let readBytes = 0;
          stream.on('data', (chunk: Buffer) => {
            readBytes += chunk.length;
            if (readBytes > maxBytes) {
              stream.destroy();
              return fail('A file in the ZIP exceeded its allowed size limit.');
            }
            chunks.push(chunk);
          });
          stream.on('error', () => fail('A file in the ZIP could not be read. Try zipping the folder again.'));
          stream.on('end', () => {
            if (!settled) onDone(Buffer.concat(chunks).toString('utf8'));
          });
        });
      };

      zip.on('error', (error) => {
        const unsafe = /relative path|absolute path/i.test(error.message);
        fail(unsafe ? 'The ZIP contains paths that point outside the project folder, so it was rejected.' : 'The ZIP could not be read. It may be damaged. Try zipping the folder again.');
      });

      zip.on('end', () => {
        if (settled) return;
        settled = true;
        const bundle: ZipBundle = { files };
        if (bestBlueprint) bundle.embeddedBlueprintRaw = bestBlueprint.raw;
        const openApiRaw = bestAlwaysOpenApi?.raw ?? (firstSegments.size === 1 ? singleFolderOpenApi?.raw : undefined);
        if (openApiRaw !== undefined) bundle.embeddedOpenApiRaw = openApiRaw;
        resolve(bundle);
      });

      zip.on('entry', (entry: yauzl.Entry) => {
        seen++;
        if (seen > limits.maxEntries) return fail(`The ZIP has more than ${limits.maxEntries} files. Leave out folders like node_modules and try again.`);
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        if (entry.isEncrypted()) return fail('The ZIP is password-protected. Upload one without a password.');
        if (isSymlink(entry)) return fail('The ZIP contains symbolic links, which are not allowed.');

        total += entry.uncompressedSize;
        if (total > limits.maxUncompressedBytes) return fail('The project is too large once unpacked. Leave out folders like node_modules and try again.');
        if (entry.uncompressedSize > 1024 * 1024 && entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > limits.maxRatio) {
          return fail('A file in the ZIP is suspiciously compressed, so the upload was rejected.');
        }

        const cleanPath = normalizeEntryPath(entry.fileName);
        const slashIdx = cleanPath.indexOf('/');
        firstSegments.add(slashIdx === -1 ? '' : cleanPath.slice(0, slashIdx));

        const kind = classify(entry.fileName);
        if (kind === 'secret') {
          files[entry.fileName] = '';
          return zip.readEntry();
        }

        if (kind === 'read' && entry.uncompressedSize <= MAX_FILE_BYTES) {
          return readEntryUtf8(entry, MAX_FILE_BYTES, (text) => {
            files[entry.fileName] = text;
            zip.readEntry();
          });
        }

        if (!isIgnoredDirPath(cleanPath) && entry.uncompressedSize <= MAX_EMBEDDED_SPEC_BYTES) {
          if (BLUEPRINT_ENTRY_RE.test(cleanPath) && isBetterSpecPath(cleanPath, bestBlueprint?.path ?? null)) {
            return readEntryUtf8(entry, MAX_EMBEDDED_SPEC_BYTES, (text) => {
              bestBlueprint = { path: cleanPath, raw: text };
              zip.readEntry();
            });
          }
          if (
            (DOCS_OPENAPI_ENTRY_RE.test(cleanPath) || ROOT_OPENAPI_ENTRY_RE.test(cleanPath)) &&
            isBetterSpecPath(cleanPath, bestAlwaysOpenApi?.path ?? null)
          ) {
            return readEntryUtf8(entry, MAX_EMBEDDED_SPEC_BYTES, (text) => {
              bestAlwaysOpenApi = { path: cleanPath, raw: text };
              zip.readEntry();
            });
          }
          if (SINGLE_FOLDER_OPENAPI_RE.test(cleanPath) && !bestAlwaysOpenApi && isBetterSpecPath(cleanPath, singleFolderOpenApi?.path ?? null)) {
            return readEntryUtf8(entry, MAX_EMBEDDED_SPEC_BYTES, (text) => {
              singleFolderOpenApi = { path: cleanPath, raw: text };
              zip.readEntry();
            });
          }
        }

        return zip.readEntry();
      });

      zip.readEntry();
    });
  });
}

export async function readZip(buffer: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ProjectFiles> {
  const { files } = await readZipBundle(buffer, limits);
  return files;
}

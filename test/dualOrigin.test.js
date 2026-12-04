import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SITE_URL } from "../lib/constants.js";
import { NETWORK_URL } from "../lib/network.js";
import { parseArgs } from "../lib/commands.js";
import { readAssetUploadCandidate } from "../lib/assets.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

test("lumine-cli defaults to twinkle.network while keeping --site-url override", () => {
  assert.equal(DEFAULT_SITE_URL, "https://www.twinkle.network");
  assert.equal(NETWORK_URL, "https://www.twinkle.network/app/2742");
  const defaultOpts = parseArgs(["whoami"]);
  assert.equal(defaultOpts.siteUrl, "https://www.twinkle.network");
  const explicitOpts = parseArgs(["whoami", "--site-url", "https://www.twin-kle.com"]);
  assert.equal(explicitOpts.siteUrl, "https://www.twin-kle.com");
});

test("glTF external asset validation accepts both twin-kle.com and twinkle.network and rejects untrusted hosts", async () => {
  const dir = await fs.mkdtemp(path.join(TEST_DIR, ".tmp-dual-origin-"));
  try {
    const validDual = path.join(dir, "valid.gltf");
    await fs.writeFile(
      validDual,
      JSON.stringify({
        asset: { version: "2.0" },
        images: [
          { uri: "https://www.twinkle.network/attachments/optimized/a.png" },
          { uri: "https://www.twin-kle.com/attachments/build-runtime/b.png" }
        ]
      })
    );
    const ok = await readAssetUploadCandidate(validDual);
    assert.equal(ok.referencedGltfAssetUrls.length, 2);

    const invalidHost = path.join(dir, "bad.gltf");
    await fs.writeFile(
      invalidHost,
      JSON.stringify({
        asset: { version: "2.0" },
        images: [{ uri: "https://evil.example/attachments/optimized/a.png" }]
      })
    );
    await assert.rejects(() => readAssetUploadCandidate(invalidHost));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
